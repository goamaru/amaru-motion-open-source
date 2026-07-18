import { listEvents } from "./google-calendar";
import { listInboxMessages } from "./google-gmail";
import { query } from "./db";
import { getEffectivePriority, sortTasksByUrgency } from "./task-priority";
import type { Task } from "./types";
import { createTtlCache, getCachedValue } from "./runtime-cache";

const BRIEFING_TTL_MS = 15_000;
const briefingCache = createTtlCache<BriefingData>();

export interface BriefingData {
  greeting: string;
  date: string;
  calendar: {
    total: number;
    events: Array<{
      time: string;
      title: string;
      isHold?: boolean;
    }>;
  };
  emails: {
    unread: number;
    items: Array<{
      from: string;
      subject: string;
      snippet: string;
    }>;
  };
  tasks: {
    total: number;
    unscheduledCount: number;
    items: Array<{
      title: string;
      priority: number;
      deadline: string | null;
      estimatedMinutes: number | null;
    }>;
  };
  holds: {
    pending: number;
    items: Array<{
      prospectName: string;
      expiresAt: string | null;
      status: string;
    }>;
  };
}

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

async function buildBriefingDataFresh(): Promise<BriefingData> {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);

  const briefing: BriefingData = {
    greeting: getGreeting(),
    date: now.toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
    }),
    calendar: { total: 0, events: [] },
    emails: { unread: 0, items: [] },
    tasks: { total: 0, unscheduledCount: 0, items: [] },
    holds: { pending: 0, items: [] },
  };

  try {
    const rawEvents = await listEvents(startOfDay, endOfDay);
    const events = rawEvents.filter((event) => event.status !== "cancelled");
    briefing.calendar.total = events.length;
    briefing.calendar.events = events.map((event) => {
      const start = event.start?.dateTime
        ? new Date(event.start.dateTime).toLocaleTimeString("en-US", {
            hour: "numeric",
            minute: "2-digit",
          })
        : "All day";

      const title = event.summary ?? "(No title)";
      return {
        time: start,
        title,
        isHold: title.toLowerCase().includes("hold"),
      };
    });
  } catch (error) {
    console.warn("[briefing] Calendar error:", error);
  }

  try {
    const messages = await listInboxMessages(10, "primary");
    const unread = messages.filter((message) => !message.isRead);
    briefing.emails.unread = unread.length;
    briefing.emails.items = unread.slice(0, 5).map((message) => {
      const match = message.from.match(/^"?([^"<]+)"?\s*</);
      const from = match ? match[1].trim() : message.from.split("@")[0];
      return {
        from,
        subject: message.subject,
        snippet: message.snippet,
      };
    });
  } catch (error) {
    console.warn("[briefing] Email error:", error);
  }

  try {
    const tasks = await query<Task>(
      `SELECT title, priority, deadline, estimated_minutes, scheduled_start, status, created_at
       FROM tasks
       WHERE status IN ('pending', 'scheduled', 'in_progress', 'waiting')
       ORDER BY priority ASC, deadline ASC NULLS LAST
       LIMIT 40`
    );
    const prioritizedTasks = sortTasksByUrgency(tasks);

    briefing.tasks.total = prioritizedTasks.length;
    briefing.tasks.unscheduledCount = prioritizedTasks.filter(
      (task) => !task.scheduled_start
    ).length;
    briefing.tasks.items = prioritizedTasks.map((task) => ({
      title: task.title,
      priority: getEffectivePriority(task),
      deadline: task.deadline,
      estimatedMinutes: task.estimated_minutes ?? null,
    }));
  } catch (error) {
    console.warn("[briefing] Tasks error:", error);
  }

  try {
    const holds = await query<{
      prospect_name: string;
      expires_at: string | null;
      status: string;
    }>(
      `SELECT prospect_name, expires_at, status
       FROM holds
       WHERE status = 'pending'
       ORDER BY expires_at ASC NULLS LAST`
    );

    briefing.holds.pending = holds.length;
    briefing.holds.items = holds.map((hold) => ({
      prospectName: hold.prospect_name,
      expiresAt: hold.expires_at,
      status: hold.status,
    }));
  } catch {
    // The holds table may not exist in every environment.
  }

  return briefing;
}

export async function buildBriefingData(): Promise<BriefingData> {
  return getCachedValue(briefingCache, BRIEFING_TTL_MS, buildBriefingDataFresh);
}
