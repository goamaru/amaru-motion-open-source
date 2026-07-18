import { createMcpHandler, withMcpAuth } from "mcp-handler";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { z } from "zod";
import { executeTool, TOOL_DEFINITIONS } from "@/lib/ai-tools";
import { getBridgeSecret } from "@/lib/assistant-backend";
import { secretsMatch } from "@/lib/bridge-auth";

export const runtime = "nodejs";

// Tool input shapes mirror TOOL_DEFINITIONS' JSON schemas.
// Descriptions are pulled from TOOL_DEFINITIONS so there is a single source of truth.
const TOOL_INPUT_SCHEMAS: Record<string, Record<string, z.ZodType>> = {
  schedule_tasks: {
    commit: z.boolean().describe("true = create events + update tasks; false = preview only"),
  },
  create_task: {
    title: z.string().describe("Task title"),
    priority: z.number().optional().describe("1=urgent, 2=high, 3=medium, 4=low"),
    estimated_minutes: z.number().optional().describe("Estimated duration in minutes"),
    deadline: z.string().optional().describe("Deadline date YYYY-MM-DD"),
  },
  create_calendar_event: {
    title: z.string().describe("Event title/summary"),
    start_time: z.string().describe("Start time, ISO 8601"),
    end_time: z.string().describe("End time, ISO 8601"),
    description: z.string().optional().describe("Optional description"),
  },
  suggest_hold_times: {
    duration_minutes: z.number().optional().describe("Hold duration in minutes (default 30)"),
    count: z.number().optional().describe("Number of suggestions (default 3)"),
    business_days: z.number().optional().describe("Upcoming business days to search (default 10)"),
    meeting_mode: z.enum(["zoom", "in_person"]).optional(),
  },
  create_hold: {
    prospect_name: z.string().describe("Prospect or hold label"),
    prospect_email: z.string().optional(),
    meeting_mode: z.enum(["zoom", "in_person"]).optional(),
    proposed_times: z
      .array(z.object({ start: z.string(), end: z.string() }))
      .describe("Exact ISO-8601 hold slots"),
    outreach_channel: z.enum(["email", "linkedin"]).optional(),
    message_draft: z.string().optional(),
    expires_at: z.string().optional(),
  },
  update_task_status: {
    task_title: z.string().describe("Title (or partial) of the task; fuzzy-matched"),
    status: z.enum(["pending", "in_progress", "done"]).describe("New status"),
  },
  draft_email_reply: {
    original_from: z.string().describe("Who sent the original email"),
    original_subject: z.string().optional(),
    original_snippet: z.string().optional(),
    intent: z.string().describe("What the user wants to communicate"),
    tone: z.enum(["casual", "professional", "formal"]).optional(),
  },
  list_tasks: {
    include_done: z.boolean().optional().describe("Include completed tasks (default false)"),
  },
  find_free_slots: {
    date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
    min_duration_minutes: z.number().optional().describe("Minimum slot minutes (default 30)"),
  },
};

function descriptionFor(name: string): string {
  return TOOL_DEFINITIONS.find((t) => t.function.name === name)?.function.description ?? name;
}

const handler = createMcpHandler(
  (server) => {
    for (const [name, inputSchema] of Object.entries(TOOL_INPUT_SCHEMAS)) {
      server.registerTool(
        name,
        { title: name, description: descriptionFor(name), inputSchema },
        async (args: Record<string, unknown>) => {
          const result = await executeTool(name, args);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
            isError: !result.success,
          };
        }
      );
    }
  },
  { serverInfo: { name: "motion", version: "1.0.0" }, capabilities: { tools: {} } },
  { basePath: "/api/bridge" }
);

const verifyToken = async (_req: Request, bearerToken?: string): Promise<AuthInfo | undefined> => {
  if (!bearerToken) return undefined;
  let secret: string;
  try {
    secret = await getBridgeSecret();
  } catch {
    return undefined;
  }
  if (!secretsMatch(bearerToken, secret)) return undefined;
  return { token: bearerToken, scopes: ["motion:tools"], clientId: "motion-claude-cli" };
};

const authHandler = withMcpAuth(handler, verifyToken, { required: true });

export { authHandler as GET, authHandler as POST };
