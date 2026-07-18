import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  chatCompletionStream,
  chatCompletionWithTools,
} from "@/lib/mlx";
import { TOOL_DEFINITIONS, executeTool } from "@/lib/ai-tools";
import { appendChatMessage } from "@/lib/chat-memory";
import { buildAssistantSystemPrompt } from "@/lib/assistant-context";
import { getAssistantConfig } from "@/lib/assistant-config";
import { streamAssistantText } from "@/lib/assistant-provider";
import { getAssistantBackend } from "@/lib/assistant-backend";
import { streamClaudeChat } from "@/lib/claude-cli";
import { query } from "@/lib/db";

interface ChatRequestBody {
  message: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
}

const MAX_TOOL_ROUNDS = 5;

export async function POST(req: Request) {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const body: ChatRequestBody = await req.json();

    if (!body.message?.trim()) {
      return NextResponse.json(
        { error: "Message is required" },
        { status: 400 }
      );
    }

    const [systemPrompt, assistantConfig] = await Promise.all([
      buildAssistantSystemPrompt(),
      getAssistantConfig(),
    ]);

    // Build message history for the tool-calling loop
    const messages: Array<{
      role: string;
      content: string | null;
      tool_call_id?: string;
      name?: string;
      tool_calls?: Array<{
        id: string;
        type: string;
        function: { name: string; arguments: string };
      }>;
    }> = [{ role: "system", content: systemPrompt }];

    // Add conversation history (last 20 messages max)
    if (body.history) {
      const recent = body.history.slice(-20);
      for (const msg of recent) {
        messages.push({ role: msg.role, content: msg.content });
      }
    }

    // Add the new user message
    messages.push({ role: "user", content: body.message });

    // Save user message to DB
    await appendChatMessage("user", body.message);

    if (assistantConfig.backend === "openclaw") {
      const sidecarMessages = messages
        .filter((message) =>
          message.role === "system" ||
          message.role === "user" ||
          message.role === "assistant"
        )
        .map((message) => ({
          role: message.role as "system" | "user" | "assistant",
          content: message.content ?? "",
        }));

      try {
        const stream = await streamAssistantText(sidecarMessages, {
          disableOpenClawFallback: true,
        });
        let fullResponse = "";

        const transformedStream = new ReadableStream({
          async start(controller) {
            const reader = stream.getReader();
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                fullResponse += value;
                controller.enqueue(new TextEncoder().encode(value));
              }
              controller.close();

              if (fullResponse.trim()) {
                await appendChatMessage("assistant", fullResponse);
              }
            } catch (error) {
              console.error("[chat] Sidecar stream error:", error);
              controller.error(error);
            }
          },
        });

        return new Response(transformedStream, {
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Transfer-Encoding": "chunked",
            "Cache-Control": "no-cache",
          },
        });
      } catch (error) {
        console.warn(
          "[chat] OpenClaw unavailable, falling back to MLX tool flow:",
          error
        );
      }
    }

    // ─── Claude backend (Max subscription via claude -p) ──
    // When selected, delegate the whole turn (including tool use via the MCP
    // bridge) to Claude Code and stream its text back. No fallback to MLX:
    // a failure here surfaces to the client and the server log.
    const backend = await getAssistantBackend();
    if (backend === "claude") {
      const { stream, done } = await streamClaudeChat({
        systemPrompt,
        history: body.history,
        userMessage: body.message,
      });

      const transformed = new ReadableStream({
        async start(controller) {
          const reader = stream.getReader();
          try {
            while (true) {
              const { done: finished, value } = await reader.read();
              if (finished) break;
              controller.enqueue(new TextEncoder().encode(value));
            }
          } catch (err) {
            console.error("[chat:claude] Stream error:", err instanceof Error ? err.message : err);
            controller.error(err);
            return;
          }
          controller.close();

          const final = await done;
          if (final.actions.length > 0) {
            console.log(`[chat:claude] Actions: ${final.actions.join("; ")}`);
          }
          if (final.error) {
            console.error(`[chat:claude] ${final.error}`);
            return; // do not persist a failed turn
          }
          if (final.fullText.trim()) {
            await query(
              `INSERT INTO chat_messages (role, content) VALUES ('assistant', $1)`,
              [final.fullText]
            );
          }
        },
      });

      return new Response(transformed, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Transfer-Encoding": "chunked",
          "Cache-Control": "no-cache",
        },
      });
    }

    // ─── Tool-calling loop ────────────────────────────────
    // Try tool-calling first (non-streaming). If the model uses tools,
    // execute them and loop. Once we get a text response, stream it.
    let toolRounds = 0;
    const actionsTaken: string[] = [];

    while (toolRounds < MAX_TOOL_ROUNDS) {
      toolRounds++;

      let result;
      try {
        result = await chatCompletionWithTools(messages, TOOL_DEFINITIONS);
      } catch (err) {
        // If tool-calling fails (model doesn't support it), fall through to streaming
        console.warn("[chat] Tool-calling failed, falling back to streaming:", err);
        break;
      }

      // If no tool calls, we have our final text response
      if (!result.toolCalls || result.toolCalls.length === 0) {
        // If the model gave us a text response in the tool loop, use it directly
        if (result.content) {
          // Save to DB
          await appendChatMessage("assistant", result.content);

          // Return as a stream-like response for the client
          return new Response(result.content, {
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "no-cache",
            },
          });
        }
        break;
      }

      // Execute each tool call
      console.log(
        `[chat] Tool round ${toolRounds}: ${result.toolCalls.length} tool call(s)`
      );

      // Add the assistant message with tool_calls to the conversation
      messages.push({
        role: "assistant",
        content: null,
        tool_calls: result.toolCalls.map((tc) => ({
          id: tc.id,
          type: tc.type,
          function: tc.function,
        })),
      });

      for (const toolCall of result.toolCalls) {
        let args: Record<string, unknown>;
        try {
          args = JSON.parse(toolCall.function.arguments);
        } catch {
          args = {};
        }

        const toolResult = await executeTool(toolCall.function.name, args);

        // Track actions for logging
        actionsTaken.push(
          `${toolCall.function.name}(${toolCall.function.arguments}) → ${toolResult.success ? "OK" : toolResult.error}`
        );

        // Add tool result to messages
        messages.push({
          role: "tool",
          content: JSON.stringify(toolResult),
          tool_call_id: toolCall.id,
          name: toolCall.function.name,
        });
      }
    }

    if (actionsTaken.length > 0) {
      console.log(`[chat] Actions taken: ${actionsTaken.join("; ")}`);
    }

    // ─── Final streaming response ─────────────────────────
    // Either the model didn't use tools, or we've completed tool execution
    // and need the final summary. Stream the response.
    const streamMessages = messages.map((m) => ({
      role: m.role as "system" | "user" | "assistant",
      content: m.content ?? "",
    }));

    const stream = await chatCompletionStream(streamMessages);

    // Collect the full response for saving to DB
    let fullResponse = "";
    const transformedStream = new ReadableStream({
      async start(controller) {
        const reader = stream.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            fullResponse += value;
            controller.enqueue(new TextEncoder().encode(value));
          }
          controller.close();

          // Save assistant response to DB after streaming completes
          if (fullResponse.trim()) {
            await appendChatMessage("assistant", fullResponse);
          }
        } catch (err) {
          console.error("[chat] Stream error:", err);
          controller.error(err);
        }
      },
    });

    return new Response(transformedStream, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Transfer-Encoding": "chunked",
        "Cache-Control": "no-cache",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Chat request failed";
    console.error("[chat] Error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
