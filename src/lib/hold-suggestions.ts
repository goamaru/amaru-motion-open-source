import { listEvents } from "@/lib/google-calendar";
import type { calendar_v3 } from "googleapis";
import type { MeetingMode } from "@/lib/types";

export interface HoldSuggestion {
  start: string;
  end: string;
  protectedStart?: string;
  protectedEnd?: string;
}

export interface BusyInterval {
  start: number;
  end: number;
}

export function nextBusinessDays(anchor: Date, count: number): Date[] {
  const days: Date[] = [];
  const cursor = new Date(
    anchor.getFullYear(),
    anchor.getMonth(),
    anchor.getDate()
  );

  while (days.length < count) {
    cursor.setDate(cursor.getDate() + 1);
    if (cursor.getDay() === 0 || cursor.getDay() === 6) continue;
    days.push(new Date(cursor));
  }

  return days;
}

export function openWindows(
  dayStart: Date,
  dayEnd: Date,
  intervals: BusyInterval[],
  minDurationMinutes: number,
  bufferMinutes = 15
): HoldSuggestion[] {
  const minDurationMs = minDurationMinutes * 60 * 1000;
  const bufferMs = bufferMinutes * 60 * 1000;
  const startMs = dayStart.getTime();
  const endMs = dayEnd.getTime();
  const busy = intervals
    .map((interval) => ({
      start: Math.max(startMs, interval.start - bufferMs),
      end: Math.min(endMs, interval.end + bufferMs),
    }))
    .filter((interval) => interval.end > startMs && interval.start < endMs)
    .sort((a, b) => a.start - b.start);

  const merged: BusyInterval[] = [];
  for (const interval of busy) {
    const previous = merged.at(-1);
    if (previous && interval.start <= previous.end) {
      previous.end = Math.max(previous.end, interval.end);
    } else {
      merged.push({ ...interval });
    }
  }

  const windows: HoldSuggestion[] = [];
  let cursor = startMs;
  for (const interval of merged) {
    if (interval.start - cursor >= minDurationMs) {
      windows.push({
        start: new Date(cursor).toISOString(),
        end: new Date(interval.start).toISOString(),
      });
    }
    cursor = Math.max(cursor, interval.end);
  }
  if (endMs - cursor >= minDurationMs) {
    windows.push({
      start: new Date(cursor).toISOString(),
      end: new Date(endMs).toISOString(),
    });
  }

  return windows;
}

function eventIntervals(
  events: calendar_v3.Schema$Event[],
  dayStart: Date,
  dayEnd: Date
): BusyInterval[] {
  return events.flatMap((event) => {
    if (event.status === "cancelled" || event.transparency === "transparent") {
      return [];
    }
    if (event.start?.date && event.end?.date) {
      return [{ start: dayStart.getTime(), end: dayEnd.getTime() }];
    }
    const start = Date.parse(event.start?.dateTime ?? "");
    const end = Date.parse(event.end?.dateTime ?? "");
    return Number.isFinite(start) && Number.isFinite(end) ? [{ start, end }] : [];
  });
}

export async function suggestCalendarHolds(options: {
  anchor?: Date;
  businessDays?: number;
  count?: number;
  durationMinutes?: number;
  distinctDaysOnly?: boolean;
  meetingMode?: MeetingMode;
} = {}): Promise<HoldSuggestion[]> {
  const anchor = options.anchor ?? new Date();
  const businessDays = Math.min(Math.max(options.businessDays ?? 3, 1), 10);
  const count = Math.min(Math.max(options.count ?? 3, 1), 10);
  const durationMinutes = Math.min(
    Math.max(options.durationMinutes ?? 30, 15),
    8 * 60
  );
  const distinctDaysOnly = options.distinctDaysOnly ?? false;
  const meetingMode = options.meetingMode ?? "zoom";
  const minuteMs = 60 * 1000;
  const durationMs = durationMinutes * minuteMs;
  const protectedDurationMinutes = meetingMode === "in_person" ? 180 : durationMinutes;
  const protectedDurationMs = protectedDurationMinutes * minuteMs;
  const dates = nextBusinessDays(anchor, businessDays);

  const dailyCandidates = await Promise.all(
    dates.map(async (date) => {
      const dayStart = new Date(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
        8,
        0,
        0
      );
      const dayEnd = new Date(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
        18,
        0,
        0
      );
      const events = await listEvents(dayStart, dayEnd);
      return openWindows(
        dayStart,
        dayEnd,
        eventIntervals(events, dayStart, dayEnd),
        protectedDurationMinutes
      ).map((window) => ({
        start: new Date(
          new Date(window.start).getTime() +
            (meetingMode === "in_person" ? 60 * minuteMs : 0)
        ).toISOString(),
        end: new Date(
          new Date(window.start).getTime() +
            (meetingMode === "in_person" ? 60 * minuteMs : 0) +
            durationMs
        ).toISOString(),
        ...(meetingMode === "in_person"
          ? {
              protectedStart: window.start,
              protectedEnd: new Date(
                new Date(window.start).getTime() + protectedDurationMs
              ).toISOString(),
            }
          : {}),
      }));
    })
  );

  // Spread suggestions across days first, then use additional windows if the
  // caller asks for more than one option per day.
  const suggestions: HoldSuggestion[] = [];
  for (const candidates of dailyCandidates) {
    if (candidates[0]) suggestions.push(candidates[0]);
    if (suggestions.length === count) return suggestions;
  }
  if (distinctDaysOnly) return suggestions;

  for (const candidates of dailyCandidates) {
    for (const candidate of candidates.slice(1)) {
      suggestions.push(candidate);
      if (suggestions.length === count) return suggestions;
    }
  }

  return suggestions;
}
