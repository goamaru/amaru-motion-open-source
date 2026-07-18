import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { streamAssistantText } from "@/lib/assistant-provider";
import type { FullMessage } from "@/lib/google-gmail";

interface DraftContext {
  thread?: FullMessage[];
  replyingTo?: FullMessage;
  mode?: "reply" | "forward" | "new";
}

/**
 * Build the system prompt, optionally enriched with email thread context.
 */
function buildSystemPrompt(context?: DraftContext): string {
  const base =
    "You are a professional email assistant for the signed-in user. " +
    "Write only the email body — no subject line, no headers, no sign-off. " +
    "Be professional, warm, and concise (2-4 sentences). " +
    "Stop writing after the last sentence of the body. Do NOT include any closing, sign-off, or signature.";

  if (!context || context.mode === "new") {
    return base;
  }

  const parts: string[] = [base];

  if (context.mode === "forward") {
    parts.push(
      "\n\nYou are writing a forwarding note. Keep it brief — just a sentence or two explaining why you're forwarding this."
    );
  } else if (context.mode === "reply") {
    parts.push(
      "\n\nYou are writing a reply. Be responsive to the specific points raised in the email below."
    );
  }

  if (context.replyingTo) {
    const msg = context.replyingTo;
    parts.push(
      `\n\n## Email being ${context.mode === "forward" ? "forwarded" : "replied to"}:`
    );
    parts.push(`From: ${msg.from}`);
    parts.push(`Subject: ${msg.subject}`);
    parts.push(`Date: ${msg.date}`);
    if (msg.body) {
      // Truncate long bodies to avoid filling the context window
      const truncated =
        msg.body.length > 500
          ? msg.body.slice(0, 500) + "\n[... truncated ...]"
          : msg.body;
      parts.push(`\n${truncated}`);
    }
  }

  // Include the last 2 prior thread messages (excluding the one being replied to) for context
  if (context.thread && context.thread.length > 1) {
    const replyingToId = context.replyingTo?.id;
    const priorMessages = context.thread
      .filter((m) => m.id !== replyingToId)
      .slice(-2);

    if (priorMessages.length > 0) {
      parts.push("\n\n## Earlier thread messages:");
      for (const msg of priorMessages) {
        const bodyPreview =
          msg.body.length > 300
            ? msg.body.slice(0, 300) + "\n[... truncated ...]"
            : msg.body;
        parts.push(`\nFrom: ${msg.from} — ${msg.date}\n${bodyPreview}`);
      }
    }
  }

  return parts.join("");
}

/**
 * POST /api/draft
 * Lightweight AI drafting endpoint. Streams from the MLX server.
 * Does NOT save to chat_messages so drafts don't pollute chat history.
 *
 * Required body params:
 *   message: string      — user instruction (e.g. "decline politely")
 *
 * Optional body params:
 *   context: {
 *     thread?: FullMessage[]       — full thread messages for context
 *     replyingTo?: FullMessage     — the specific message being replied to / forwarded
 *     mode?: "reply" | "forward" | "new"
 *   }
 */
export async function POST(req: Request) {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const body = await req.json();
    const prompt = body.message?.trim();

    if (!prompt) {
      return NextResponse.json(
        { error: "Message is required" },
        { status: 400 }
      );
    }

    const context: DraftContext | undefined = body.context;

    const messages: Array<{
      role: "system" | "user" | "assistant";
      content: string;
    }> = [
      {
        role: "system",
        content: buildSystemPrompt(context),
      },
      { role: "user", content: prompt },
    ];

    const stream = await streamAssistantText(messages);

    const transformedStream = new ReadableStream({
      async start(controller) {
        const reader = stream.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            controller.enqueue(new TextEncoder().encode(value));
          }
          controller.close();
        } catch (err) {
          console.error("[draft] Stream error:", err);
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
      error instanceof Error ? error.message : "Draft request failed";
    console.error("[draft] Error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
