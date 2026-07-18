import { runTimeblock, type TimeblockResult } from "@/lib/timeblock";
import { createEvent, listEvents } from "@/lib/google-calendar";
import { query } from "@/lib/db";
import { createCalendarHold } from "@/lib/hold-manager";
import { suggestCalendarHolds } from "@/lib/hold-suggestions";
import { getEffectivePriority, sortTasksByUrgency } from "@/lib/task-priority";
import {
  PRIORITY_LABELS,
  type CreateHoldInput,
  type ProposedTime,
  type Task,
} from "@/lib/types";
import { v4 as uuidv4 } from "uuid";
import { formatDateLabel } from "@/lib/date-utils";
import { getSetting } from "@/lib/settings";
import { BOOKING_LINK_KEY } from "@/lib/settings-helpers";

// ─── Tool definitions (OpenAI function-calling format) ──────

export const TOOL_DEFINITIONS = [
  {
    type: "function" as const,
    function: {
      name: "schedule_tasks",
      description:
        "Schedule all pending tasks into open Google Calendar slots for today. " +
        "Finds open time between existing meetings (8 AM - 6 PM, 15 min buffer), " +
        "assigns tasks by priority, and creates calendar events. " +
        "Call with commit=false to preview, commit=true to actually create events.",
      parameters: {
        type: "object",
        properties: {
          commit: {
            type: "boolean",
            description:
              "If true, create the calendar events and update task statuses. If false, just return a preview of what would be scheduled.",
          },
        },
        required: ["commit"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "create_task",
      description:
        "Create a new task in the task list. Use when the user asks to add, create, or track a new task.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Task title" },
          priority: {
            type: "number",
            description: "Priority level: 1=Urgent, 2=High, 3=Medium, 4=Low",
          },
          estimated_minutes: {
            type: "number",
            description: "Estimated duration in minutes",
          },
          deadline: {
            type: "string",
            description: "Deadline date in YYYY-MM-DD format",
          },
        },
        required: ["title"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "create_calendar_event",
      description:
        "Create a new event on Google Calendar. Use when the user asks to block time, create a meeting, or add an event.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Event title/summary" },
          start_time: {
            type: "string",
            description: "Start time in ISO 8601 format (e.g. 2026-03-24T09:00:00)",
          },
          end_time: {
            type: "string",
            description: "End time in ISO 8601 format",
          },
          description: { type: "string", description: "Optional event description" },
        },
        required: ["title", "start_time", "end_time"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "suggest_hold_times",
      description:
        "Find exact available Google Calendar slots on different upcoming business days for a prospective hold. " +
        "Use a 30, 45, or 60 minute duration and specify Zoom or in person. In-person options require a fully open " +
        "three-hour window but return only the recipient-visible meeting time. Returns ISO-8601 start/end pairs for create_hold.",
      parameters: {
        type: "object",
        properties: {
          duration_minutes: {
            type: "number",
            enum: [30, 45, 60],
            description: "Length of each hold: 30, 45, or 60 minutes. Default: 30.",
          },
          count: {
            type: "number",
            description: "Number of suggestions. Default: 3.",
          },
          business_days: {
            type: "number",
            description: "How many upcoming business days to search. Default: 10.",
          },
          meeting_mode: {
            type: "string",
            enum: ["zoom", "in_person"],
            description: "Meeting mode. Default: zoom.",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "create_hold",
      description:
        "Create one tracked calendar hold for a prospect. Writes tentative, busy Google Calendar events " +
        "for every proposed time and adds the matching row to the Holds ledger. Use this instead of " +
        "create_calendar_event when the user asks for holds.",
      parameters: {
        type: "object",
        properties: {
          prospect_name: { type: "string", description: "Prospect or hold label" },
          prospect_email: { type: "string", description: "Optional prospect email" },
          meeting_mode: {
            type: "string",
            enum: ["zoom", "in_person"],
            description:
              "For in_person, creates travel before, a protected meeting hour, and travel after for every option.",
          },
          proposed_times: {
            type: "array",
            description: "One or more exact hold slots",
            items: {
              type: "object",
              properties: {
                start: { type: "string", description: "ISO-8601 start time" },
                end: { type: "string", description: "ISO-8601 end time" },
              },
              required: ["start", "end"],
            },
          },
          outreach_channel: {
            type: "string",
            enum: ["email", "linkedin"],
          },
          message_draft: { type: "string", description: "Optional outreach context" },
          expires_at: { type: "string", description: "Optional ISO-8601 expiry" },
        },
        required: ["prospect_name", "proposed_times"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "update_task_status",
      description:
        "Update the status of an existing task. Use when the user says they finished a task, want to start a task, or want to re-open a task.",
      parameters: {
        type: "object",
        properties: {
          task_title: {
            type: "string",
            description: "The title (or partial title) of the task to update. Will fuzzy-match against existing tasks.",
          },
          status: {
            type: "string",
            enum: ["pending", "in_progress", "done"],
            description: "New status for the task",
          },
        },
        required: ["task_title", "status"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "draft_email_reply",
      description:
        "Draft an email reply in the user's voice. Returns the draft text for review. " +
        "Use when the user asks to draft, write, or compose a reply to an email.",
      parameters: {
        type: "object",
        properties: {
          original_from: {
            type: "string",
            description: "Who sent the original email (name or email)",
          },
          original_subject: {
            type: "string",
            description: "Subject of the email being replied to",
          },
          original_snippet: {
            type: "string",
            description: "Brief summary or snippet of the original email content",
          },
          intent: {
            type: "string",
            description: "What the user wants to communicate (e.g., 'accept the meeting', 'decline politely', 'follow up on proposal')",
          },
          tone: {
            type: "string",
            enum: ["casual", "professional", "formal"],
            description: "Tone of the reply. Default: professional",
          },
        },
        required: ["original_from", "intent"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_tasks",
      description:
        "List active tasks grouped by priority. Shows title, priority, deadline, status, and estimated time. " +
        "Use when the user asks 'what should I focus on', 'show my tasks', 'what's on my plate'.",
      parameters: {
        type: "object",
        properties: {
          include_done: {
            type: "boolean",
            description: "Include completed tasks. Default: false",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "find_free_slots",
      description:
        "Find open time slots on the calendar for a given date. Returns available windows between meetings. " +
        "Use when the user asks 'when am I free', 'find time for', 'what's my availability'.",
      parameters: {
        type: "object",
        properties: {
          date: {
            type: "string",
            description: "Date to check in YYYY-MM-DD format. Defaults to today.",
          },
          min_duration_minutes: {
            type: "number",
            description: "Minimum slot duration in minutes. Default: 30",
          },
        },
        required: [],
      },
    },
  },
];

// ─── Tool executors ─────────────────────────────────────────

export type ToolResult = {
  success: boolean;
  data?: unknown;
  error?: string;
};

async function executeScheduleTasks(args: {
  commit: boolean;
}): Promise<ToolResult> {
  try {
    const result: TimeblockResult = await runTimeblock({
      commit: args.commit,
    });
    return { success: true, data: result };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Scheduling failed",
    };
  }
}

async function executeCreateTask(args: {
  title: string;
  priority?: number;
  estimated_minutes?: number;
  deadline?: string;
}): Promise<ToolResult> {
  try {
    const id = uuidv4();
    const priority = args.priority ?? 3;
    const deadline = args.deadline
      ? new Date(args.deadline).toISOString()
      : null;

    await query(
      `INSERT INTO tasks (id, title, priority, estimated_minutes, deadline, status, source)
       VALUES ($1, $2, $3, $4, $5, 'pending', 'manual')`,
      [id, args.title, priority, args.estimated_minutes ?? null, deadline]
    );

    return {
      success: true,
      data: {
        id,
        title: args.title,
        priority,
        priority_label: PRIORITY_LABELS[priority] ?? PRIORITY_LABELS[4],
        estimated_minutes: args.estimated_minutes ?? null,
        deadline: args.deadline ?? null,
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to create task",
    };
  }
}

async function executeCreateCalendarEvent(args: {
  title: string;
  start_time: string;
  end_time: string;
  description?: string;
}): Promise<ToolResult> {
  try {
    const event = await createEvent({
      summary: args.title,
      description: args.description,
      start: { dateTime: new Date(args.start_time).toISOString() },
      end: { dateTime: new Date(args.end_time).toISOString() },
    });

    return {
      success: true,
      data: {
        id: event.id,
        title: args.title,
        start: args.start_time,
        end: args.end_time,
        htmlLink: event.htmlLink,
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to create event",
    };
  }
}

async function executeSuggestHoldTimes(args: {
  duration_minutes?: number;
  count?: number;
  business_days?: number;
  meeting_mode?: "zoom" | "in_person";
}): Promise<ToolResult> {
  try {
    const durationMinutes = args.duration_minutes ?? 30;
    if (![30, 45, 60].includes(durationMinutes)) {
      return {
        success: false,
        error: "Hold duration must be 30, 45, or 60 minutes",
      };
    }
    const slots = await suggestCalendarHolds({
      durationMinutes,
      count: args.count ?? 3,
      businessDays: args.business_days ?? 10,
      distinctDaysOnly: true,
      meetingMode: args.meeting_mode ?? "zoom",
    });
    const bookingLink = await getSetting(BOOKING_LINK_KEY);
    return {
      success: true,
      data: {
        slots,
        time_zone: "America/New_York",
        duration_minutes: durationMinutes,
        meeting_mode: args.meeting_mode ?? "zoom",
        protected_minutes: args.meeting_mode === "in_person" ? 180 : durationMinutes,
        booking_link: bookingLink || null,
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to suggest hold times",
    };
  }
}

async function executeCreateHold(args: CreateHoldInput): Promise<ToolResult> {
  try {
    const hold = await createCalendarHold(args);
    return {
      success: true,
      data: {
        id: hold.id,
        prospect_name: hold.prospect_name,
        proposed_times: hold.proposed_times,
        status: hold.status,
        google_event_ids: hold.google_event_ids,
        expires_at: hold.expires_at,
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to create hold",
    };
  }
}

async function executeUpdateTaskStatus(args: {
  task_title: string;
  status: string;
}): Promise<ToolResult> {
  try {
    // Fuzzy match: find task whose title contains the search string (case-insensitive)
    const matches = await query<Task>(
      `SELECT id, title, status FROM tasks
       WHERE LOWER(title) LIKE $1
         AND status != $2
       ORDER BY priority ASC, created_at DESC
       LIMIT 1`,
      [`%${args.task_title.toLowerCase()}%`, args.status]
    );

    if (matches.length === 0) {
      return {
        success: false,
        error: `No task found matching "${args.task_title}" (or it already has status "${args.status}")`,
      };
    }

    const task = matches[0];
    const updates: string[] = [`status = $1`];
    const params: unknown[] = [args.status];

    if (args.status === "done") {
      updates.push(`completed_at = NOW()`);
    } else {
      updates.push(`completed_at = NULL`);
    }

    params.push(task.id);

    await query(
      `UPDATE tasks SET ${updates.join(", ")} WHERE id = $${params.length}`,
      params
    );

    return {
      success: true,
      data: {
        id: task.id,
        title: task.title,
        previousStatus: task.status,
        newStatus: args.status,
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to update task",
    };
  }
}

async function executeDraftEmailReply(args: {
  original_from: string;
  original_subject?: string;
  original_snippet?: string;
  intent: string;
  tone?: string;
}): Promise<ToolResult> {
  // Return the context for the LLM to draft in the user's voice
  // The actual drafting happens in the LLM's response after this tool returns
  return {
    success: true,
    data: {
      instruction: "Draft an email reply in the user's voice based on the following context",
      from: args.original_from,
      subject: args.original_subject ?? "(no subject)",
      snippet: args.original_snippet ?? "(no content provided)",
      intent: args.intent,
      tone: args.tone ?? "professional",
      guidelines: [
        "Open with their first name (Hey [Name], or [Name],)",
        "Get to the point in the first sentence",
        "Short paragraphs (2-3 sentences max)",
        "End with clear next step or call to action",
        "Sign off with 'Best,' or 'Talk soon,'",
      ],
    },
  };
}

async function executeListTasks(args: {
  include_done?: boolean;
}): Promise<ToolResult> {
  try {
    const statusFilter = args.include_done
      ? ""
      : "WHERE status IN ('pending', 'scheduled', 'in_progress')";

    const tasks = await query<Task>(
      `SELECT title, priority, deadline, estimated_minutes, status, created_at
       FROM tasks
       ${statusFilter}
       ORDER BY priority ASC, deadline ASC NULLS LAST, created_at DESC
       LIMIT 50`
    );
    const prioritizedTasks = sortTasksByUrgency(tasks);

    const now = new Date();
    const grouped: Record<string, Array<{ title: string; deadline: string | null; estimated_minutes: number | null; status: string; overdue: boolean }>> = {
      [PRIORITY_LABELS[1]]: [],
      [PRIORITY_LABELS[2]]: [],
      [PRIORITY_LABELS[3]]: [],
      [PRIORITY_LABELS[4]]: [],
    };

    for (const t of prioritizedTasks) {
      const effectivePriority = getEffectivePriority(t);
      const key = PRIORITY_LABELS[effectivePriority] ?? PRIORITY_LABELS[4];
      const isOverdue = t.deadline
        ? new Date(t.deadline + "T23:59:59") < now && t.status !== "done"
        : false;

      grouped[key].push({
        title: t.title,
        deadline: t.deadline
          ? formatDateLabel(t.deadline, { month: "short", day: "numeric" })
          : null,
        estimated_minutes: t.estimated_minutes,
        status: t.status,
        overdue: isOverdue,
      });
    }

    // Remove empty groups
    for (const key of Object.keys(grouped)) {
      if (grouped[key].length === 0) delete grouped[key];
    }

    const overdueCount = prioritizedTasks.filter(
      (t) => t.deadline && new Date(t.deadline + "T23:59:59") < now && t.status !== "done"
    ).length;

    return {
      success: true,
      data: {
        total: prioritizedTasks.length,
        overdue: overdueCount,
        groups: grouped,
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to list tasks",
    };
  }
}

async function executeFindFreeSlots(args: {
  date?: string;
  min_duration_minutes?: number;
}): Promise<ToolResult> {
  try {
    const targetDate = args.date ? new Date(args.date) : new Date();
    const startOfDay = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 8, 0, 0);
    const endOfDay = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 18, 0, 0);
    const minDuration = (args.min_duration_minutes ?? 30) * 60 * 1000;

    const events = await listEvents(startOfDay, endOfDay);
    const busySlots = events
      .filter((e) => e.status !== "cancelled" && e.start?.dateTime && e.end?.dateTime)
      .map((e) => ({
        start: new Date(e.start!.dateTime!).getTime(),
        end: new Date(e.end!.dateTime!).getTime(),
        title: e.summary ?? "(no title)",
      }))
      .sort((a, b) => a.start - b.start);

    const freeSlots: Array<{ start: string; end: string; duration_minutes: number }> = [];
    let cursor = startOfDay.getTime();

    for (const busy of busySlots) {
      // Add 15-minute buffer after previous meeting
      const gapStart = cursor;
      const gapEnd = busy.start - 15 * 60 * 1000; // 15 min buffer before next meeting

      if (gapEnd - gapStart >= minDuration) {
        freeSlots.push({
          start: new Date(gapStart).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }),
          end: new Date(gapEnd).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }),
          duration_minutes: Math.round((gapEnd - gapStart) / (60 * 1000)),
        });
      }

      cursor = busy.end + 15 * 60 * 1000; // 15 min buffer after meeting
    }

    // Check remaining time until end of day
    if (endOfDay.getTime() - cursor >= minDuration) {
      freeSlots.push({
        start: new Date(cursor).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }),
        end: endOfDay.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }),
        duration_minutes: Math.round((endOfDay.getTime() - cursor) / (60 * 1000)),
      });
    }

    return {
      success: true,
      data: {
        date: targetDate.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }),
        meetings_today: busySlots.length,
        free_slots: freeSlots,
        total_free_minutes: freeSlots.reduce((sum, s) => sum + s.duration_minutes, 0),
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to find free slots",
    };
  }
}

// ─── Tool router ────────────────────────────────────────────

export async function executeTool(
  name: string,
  args: Record<string, unknown>
): Promise<ToolResult> {
  console.log(`[ai-tools] Executing tool: ${name}`, args);

  switch (name) {
    case "schedule_tasks":
      return executeScheduleTasks(args as { commit: boolean });
    case "create_task":
      return executeCreateTask(
        args as {
          title: string;
          priority?: number;
          estimated_minutes?: number;
          deadline?: string;
        }
      );
    case "create_calendar_event":
      return executeCreateCalendarEvent(
        args as {
          title: string;
          start_time: string;
          end_time: string;
          description?: string;
        }
      );
    case "suggest_hold_times":
      return executeSuggestHoldTimes(
        args as {
          duration_minutes?: number;
          count?: number;
          business_days?: number;
          meeting_mode?: "zoom" | "in_person";
        }
      );
    case "create_hold":
      return executeCreateHold(
        args as {
          prospect_name: string;
          prospect_email?: string;
          proposed_times: ProposedTime[];
          meeting_mode?: "zoom" | "in_person";
          outreach_channel?: "email" | "linkedin";
          message_draft?: string;
          expires_at?: string;
        }
      );
    case "update_task_status":
      return executeUpdateTaskStatus(
        args as { task_title: string; status: string }
      );
    case "draft_email_reply":
      return executeDraftEmailReply(
        args as {
          original_from: string;
          original_subject?: string;
          original_snippet?: string;
          intent: string;
          tone?: string;
        }
      );
    case "list_tasks":
      return executeListTasks(args as { include_done?: boolean });
    case "find_free_slots":
      return executeFindFreeSlots(
        args as { date?: string; min_duration_minutes?: number }
      );
    default:
      return { success: false, error: `Unknown tool: ${name}` };
  }
}
