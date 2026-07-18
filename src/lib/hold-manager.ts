import { query } from "@/lib/db";
import { createEvent, deleteEvent, listEvents } from "@/lib/google-calendar";
import type {
  CreateHoldInput,
  Hold,
  MeetingMode,
  ProposedTime,
} from "@/lib/types";
import type { calendar_v3 } from "googleapis";

export class HoldValidationError extends Error {}

export interface HoldConflict {
  slotIndex: number;
  visibleStart: string;
  visibleEnd: string;
  protectedStart: string;
  protectedEnd: string;
}

export class HoldConflictError extends Error {
  readonly code = "HOLD_CONFLICT";

  constructor(readonly conflicts: HoldConflict[]) {
    super(
      "Calendar availability changed for one or more options. No holds were created. Find three current options and try again."
    );
    this.name = "HoldConflictError";
  }
}

function validateProposedTimes(proposedTimes: ProposedTime[]): ProposedTime[] {
  if (proposedTimes.length === 0) {
    throw new HoldValidationError("At least one proposed time is required");
  }

  return proposedTimes.map((slot) => {
    const start = new Date(slot.start);
    const end = new Date(slot.end);
    if (
      Number.isNaN(start.getTime()) ||
      Number.isNaN(end.getTime()) ||
      end.getTime() <= start.getTime()
    ) {
      throw new HoldValidationError("Every hold slot needs a valid start and end time");
    }
    return { start: start.toISOString(), end: end.toISOString() };
  });
}

export function calendarEventIdsForProposedTime(slot: ProposedTime): string[] {
  if (slot.calendar_event_ids?.length) return slot.calendar_event_ids;
  return slot.google_event_id ? [slot.google_event_id] : [];
}

function inPersonWindow(slot: ProposedTime): {
  travelStart: string;
  meetingStart: string;
  visibleEnd: string;
  protectedMeetingEnd: string;
  travelEnd: string;
} {
  const meetingStartMs = Date.parse(slot.start);
  const visibleEndMs = Date.parse(slot.end);
  const visibleMinutes = (visibleEndMs - meetingStartMs) / (60 * 1000);
  if (![30, 45, 60].includes(visibleMinutes)) {
    throw new HoldValidationError(
      "In-person holds must offer a 30, 45, or 60 minute meeting"
    );
  }

  return {
    travelStart: new Date(meetingStartMs - 60 * 60 * 1000).toISOString(),
    meetingStart: new Date(meetingStartMs).toISOString(),
    visibleEnd: new Date(visibleEndMs).toISOString(),
    protectedMeetingEnd: new Date(meetingStartMs + 60 * 60 * 1000).toISOString(),
    travelEnd: new Date(meetingStartMs + 2 * 60 * 60 * 1000).toISOString(),
  };
}

function availabilityWindow(
  slot: ProposedTime,
  meetingMode: MeetingMode,
  slotIndex: number
): HoldConflict {
  if (meetingMode === "in_person") {
    const window = inPersonWindow(slot);
    return {
      slotIndex,
      visibleStart: window.meetingStart,
      visibleEnd: window.visibleEnd,
      protectedStart: window.travelStart,
      protectedEnd: window.travelEnd,
    };
  }

  return {
    slotIndex,
    visibleStart: slot.start,
    visibleEnd: slot.end,
    protectedStart: slot.start,
    protectedEnd: slot.end,
  };
}

async function revalidateAvailability(windows: HoldConflict[]): Promise<void> {
  const conflicts = (
    await Promise.all(
      windows.map(async (window) => {
        const events = await listEvents(
          new Date(window.protectedStart),
          new Date(window.protectedEnd)
        );
        const becameBusy = events.some(
          (event) =>
            event.status !== "cancelled" && event.transparency !== "transparent"
        );
        return becameBusy ? window : null;
      })
    )
  ).filter((conflict): conflict is HoldConflict => conflict !== null);

  if (conflicts.length > 0) {
    throw new HoldConflictError(conflicts);
  }
}

/**
 * Create the Google Calendar events and the matching Holds ledger row as one
 * logical operation. Calendar events are rolled back if any event or the DB
 * insert fails, so the UI cannot report a hold that was never reserved.
 */
export async function createCalendarHold(input: CreateHoldInput): Promise<Hold> {
  const prospectName = input.prospect_name?.trim();
  if (!prospectName) {
    throw new HoldValidationError("prospect_name is required");
  }

  const proposedTimes = validateProposedTimes(input.proposed_times ?? []);
  const meetingMode: MeetingMode = input.meeting_mode ?? "zoom";
  if (meetingMode !== "zoom" && meetingMode !== "in_person") {
    throw new HoldValidationError("meeting_mode must be zoom or in_person");
  }
  const availabilityWindows = proposedTimes.map((slot, slotIndex) =>
    availabilityWindow(slot, meetingMode, slotIndex)
  );
  const eventIds: string[] = [];
  const proposedTimesWithEvents: ProposedTime[] = [];

  const prospectDetails = [
    `Calendar hold for prospect: ${prospectName}`,
    input.prospect_email?.trim()
      ? `Email: ${input.prospect_email.trim()}`
      : "",
    input.message_draft?.trim()
      ? `Outreach: ${input.message_draft.trim().slice(0, 200)}`
      : "",
  ].filter(Boolean);

  // Prepared options can become stale between /api/holds/prepare and this
  // write path. Check every visible/protected window together before the first
  // insert so one newly-busy option cannot leave partial Calendar or ledger
  // state. In-person checks deliberately cover travel + the protected meeting
  // hour + return travel, while Zoom checks only the recipient-facing slot.
  await revalidateAvailability(availabilityWindows);

  try {
    async function createTrackedEvent(event: calendar_v3.Schema$Event): Promise<string> {
      const created = await createEvent(event);
      if (!created.id) {
        throw new Error("Google Calendar did not return an event ID");
      }
      eventIds.push(created.id);
      return created.id;
    }

    for (const slot of proposedTimes) {
      if (meetingMode === "in_person") {
        const window = inPersonWindow(slot);
        const description = [
          ...prospectDetails,
          `In-person option shown to recipient: ${window.meetingStart} to ${window.visibleEnd}`,
          "Calendar protection: 1 hour travel before, 1 hour meeting window, 1 hour travel after",
        ].join("\n");
        const slotEventIds: string[] = [];

        slotEventIds.push(
          await createTrackedEvent({
            summary: `🚗 TRAVEL TO: ${prospectName}`,
            description,
            start: { dateTime: window.travelStart },
            end: { dateTime: window.meetingStart },
            colorId: "6",
            status: "tentative",
            transparency: "opaque",
          })
        );
        const meetingEventId = await createTrackedEvent({
          summary: `⏳ IN PERSON HOLD: ${prospectName}`,
          description,
          start: { dateTime: window.meetingStart },
          end: { dateTime: window.protectedMeetingEnd },
          colorId: "5",
          status: "tentative",
          transparency: "opaque",
        });
        slotEventIds.push(meetingEventId);
        slotEventIds.push(
          await createTrackedEvent({
            summary: `🚗 TRAVEL FROM: ${prospectName}`,
            description,
            start: { dateTime: window.protectedMeetingEnd },
            end: { dateTime: window.travelEnd },
            colorId: "6",
            status: "tentative",
            transparency: "opaque",
          })
        );

        proposedTimesWithEvents.push({
          ...slot,
          google_event_id: meetingEventId,
          calendar_event_ids: slotEventIds,
          meeting_mode: meetingMode,
          protected_start: window.travelStart,
          protected_end: window.travelEnd,
        });
      } else {
        const eventId = await createTrackedEvent({
          summary: `⏳ HOLD: ${prospectName}`,
          description: prospectDetails.join("\n"),
          start: { dateTime: slot.start },
          end: { dateTime: slot.end },
          colorId: "5",
          status: "tentative",
          // A hold reserves the slot. "tentative" is an event status, not a
          // valid Google Calendar transparency value.
          transparency: "opaque",
        });
        proposedTimesWithEvents.push({
          ...slot,
          google_event_id: eventId,
          calendar_event_ids: [eventId],
          meeting_mode: meetingMode,
          protected_start: slot.start,
          protected_end: slot.end,
        });
      }
    }

    const expiresAt =
      input.expires_at ??
      new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
    const [hold] = await query<Hold>(
      `INSERT INTO holds (
         prospect_name, prospect_email, proposed_times, google_event_ids,
         outreach_channel, message_draft, expires_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        prospectName,
        input.prospect_email?.trim() || null,
        JSON.stringify(proposedTimesWithEvents),
        eventIds,
        input.outreach_channel || null,
        input.message_draft?.trim() || null,
        expiresAt,
      ]
    );

    if (!hold) throw new Error("Hold could not be saved");
    return hold;
  } catch (error) {
    await Promise.allSettled(eventIds.map((eventId) => deleteEvent(eventId)));
    throw error;
  }
}
