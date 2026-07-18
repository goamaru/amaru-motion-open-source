import { beforeEach, describe, expect, it, vi } from "vitest";

const { createEvent, deleteEvent, listEvents, query } = vi.hoisted(() => ({
  createEvent: vi.fn(),
  deleteEvent: vi.fn(),
  listEvents: vi.fn(),
  query: vi.fn(),
}));

vi.mock("@/lib/google-calendar", () => ({ createEvent, deleteEvent, listEvents }));
vi.mock("@/lib/db", () => ({ query }));

import {
  calendarEventIdsForProposedTime,
  createCalendarHold,
  HoldConflictError,
  HoldValidationError,
} from "@/lib/hold-manager";

beforeEach(() => {
  createEvent.mockReset();
  deleteEvent.mockReset();
  listEvents.mockReset();
  query.mockReset();
  deleteEvent.mockResolvedValue(undefined);
  listEvents.mockResolvedValue([]);
});

describe("createCalendarHold", () => {
  it("rechecks each Zoom option's visible window before any writes", async () => {
    createEvent.mockResolvedValue({ id: "google-1" });
    query.mockResolvedValue([
      {
        id: "hold-1",
        prospect_name: "Jane",
        proposed_times: [],
        google_event_ids: ["google-1"],
        status: "pending",
      },
    ]);

    await createCalendarHold({
      prospect_name: "Jane",
      meeting_mode: "zoom",
      proposed_times: [
        { start: "2026-07-20T18:00:00Z", end: "2026-07-20T18:30:00Z" },
        { start: "2026-07-21T19:00:00Z", end: "2026-07-21T19:45:00Z" },
        { start: "2026-07-22T20:00:00Z", end: "2026-07-22T21:00:00Z" },
      ],
    });

    expect(listEvents.mock.calls).toEqual([
      [new Date("2026-07-20T18:00:00Z"), new Date("2026-07-20T18:30:00Z")],
      [new Date("2026-07-21T19:00:00Z"), new Date("2026-07-21T19:45:00Z")],
      [new Date("2026-07-22T20:00:00Z"), new Date("2026-07-22T21:00:00Z")],
    ]);
    expect(listEvents).toHaveBeenCalledTimes(3);
    expect(createEvent).toHaveBeenCalledTimes(3);
  });

  it("rejects a newly busy option without Calendar or ledger writes", async () => {
    listEvents
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: "new-meeting",
          status: "confirmed",
          transparency: "opaque",
        },
      ])
      .mockResolvedValueOnce([]);

    const creation = createCalendarHold({
      prospect_name: "Jane",
      proposed_times: [
        { start: "2026-07-20T18:00:00Z", end: "2026-07-20T18:30:00Z" },
        { start: "2026-07-21T18:00:00Z", end: "2026-07-21T18:30:00Z" },
        { start: "2026-07-22T18:00:00Z", end: "2026-07-22T18:30:00Z" },
      ],
    });

    await expect(creation).rejects.toMatchObject({
      name: "HoldConflictError",
      code: "HOLD_CONFLICT",
      conflicts: [
        expect.objectContaining({
          slotIndex: 1,
          protectedStart: "2026-07-21T18:00:00.000Z",
          protectedEnd: "2026-07-21T18:30:00.000Z",
        }),
      ],
    });
    await expect(creation).rejects.toBeInstanceOf(HoldConflictError);
    expect(listEvents).toHaveBeenCalledTimes(3);
    expect(createEvent).not.toHaveBeenCalled();
    expect(deleteEvent).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it("rechecks the full three-hour protected window for an in-person option", async () => {
    createEvent
      .mockResolvedValueOnce({ id: "travel-to" })
      .mockResolvedValueOnce({ id: "meeting" })
      .mockResolvedValueOnce({ id: "travel-from" });
    query.mockResolvedValue([
      {
        id: "hold-in-person",
        prospect_name: "Jane",
        proposed_times: [],
        google_event_ids: ["travel-to", "meeting", "travel-from"],
        status: "pending",
      },
    ]);

    await createCalendarHold({
      prospect_name: "Jane",
      meeting_mode: "in_person",
      proposed_times: [
        { start: "2026-07-20T18:00:00Z", end: "2026-07-20T18:45:00Z" },
      ],
    });

    expect(listEvents).toHaveBeenCalledWith(
      new Date("2026-07-20T17:00:00Z"),
      new Date("2026-07-20T20:00:00Z")
    );
    expect(createEvent).toHaveBeenCalledTimes(3);
  });

  it("creates tentative opaque Google events before saving the ledger row", async () => {
    createEvent.mockResolvedValue({ id: "google-1" });
    query.mockResolvedValue([
      {
        id: "hold-1",
        prospect_name: "Jane",
        proposed_times: [],
        google_event_ids: ["google-1"],
        status: "pending",
      },
    ]);

    const hold = await createCalendarHold({
      prospect_name: "Jane",
      proposed_times: [
        {
          start: "2026-07-20T14:00:00-04:00",
          end: "2026-07-20T14:30:00-04:00",
        },
      ],
    });

    expect(createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: "⏳ HOLD: Jane",
        status: "tentative",
        transparency: "opaque",
        start: { dateTime: "2026-07-20T18:00:00.000Z" },
        end: { dateTime: "2026-07-20T18:30:00.000Z" },
      })
    );
    expect(query).toHaveBeenCalledAfter(createEvent);
    expect(deleteEvent).not.toHaveBeenCalled();
    expect(hold.id).toBe("hold-1");
  });

  it("creates a linked three-event protection set for an in-person option", async () => {
    createEvent
      .mockResolvedValueOnce({ id: "travel-to" })
      .mockResolvedValueOnce({ id: "meeting" })
      .mockResolvedValueOnce({ id: "travel-from" });
    query.mockResolvedValue([
      {
        id: "hold-in-person",
        prospect_name: "Jane",
        proposed_times: [],
        google_event_ids: ["travel-to", "meeting", "travel-from"],
        status: "pending",
      },
    ]);

    await createCalendarHold({
      prospect_name: "Jane",
      meeting_mode: "in_person",
      proposed_times: [
        {
          start: "2026-07-20T14:00:00-04:00",
          end: "2026-07-20T14:30:00-04:00",
        },
      ],
    });

    expect(createEvent).toHaveBeenCalledTimes(3);
    expect(createEvent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        summary: "🚗 TRAVEL TO: Jane",
        start: { dateTime: "2026-07-20T17:00:00.000Z" },
        end: { dateTime: "2026-07-20T18:00:00.000Z" },
        transparency: "opaque",
      })
    );
    expect(createEvent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        summary: "⏳ IN PERSON HOLD: Jane",
        start: { dateTime: "2026-07-20T18:00:00.000Z" },
        end: { dateTime: "2026-07-20T19:00:00.000Z" },
      })
    );
    expect(createEvent).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        summary: "🚗 TRAVEL FROM: Jane",
        start: { dateTime: "2026-07-20T19:00:00.000Z" },
        end: { dateTime: "2026-07-20T20:00:00.000Z" },
      })
    );

    const insertValues = query.mock.calls.at(-1)?.[1] as unknown[];
    expect(insertValues[3]).toEqual(["travel-to", "meeting", "travel-from"]);
    const savedTimes = JSON.parse(insertValues[2] as string);
    expect(savedTimes[0]).toMatchObject({
      start: "2026-07-20T18:00:00.000Z",
      end: "2026-07-20T18:30:00.000Z",
      google_event_id: "meeting",
      calendar_event_ids: ["travel-to", "meeting", "travel-from"],
      meeting_mode: "in_person",
      protected_start: "2026-07-20T17:00:00.000Z",
      protected_end: "2026-07-20T20:00:00.000Z",
    });
  });

  it("reads grouped event IDs and falls back for legacy hold slots", () => {
    expect(
      calendarEventIdsForProposedTime({
        start: "2026-07-20T18:00:00Z",
        end: "2026-07-20T18:30:00Z",
        google_event_id: "meeting",
        calendar_event_ids: ["travel-to", "meeting", "travel-from"],
      })
    ).toEqual(["travel-to", "meeting", "travel-from"]);
    expect(
      calendarEventIdsForProposedTime({
        start: "2026-07-20T18:00:00Z",
        end: "2026-07-20T18:30:00Z",
        google_event_id: "legacy-event",
      })
    ).toEqual(["legacy-event"]);
  });

  it("rolls back earlier calendar events if a later event fails", async () => {
    createEvent
      .mockResolvedValueOnce({ id: "google-1" })
      .mockRejectedValueOnce(new Error("calendar rejected the event"));

    await expect(
      createCalendarHold({
        prospect_name: "Jane",
        proposed_times: [
          { start: "2026-07-20T18:00:00Z", end: "2026-07-20T18:30:00Z" },
          { start: "2026-07-21T18:00:00Z", end: "2026-07-21T18:30:00Z" },
        ],
      })
    ).rejects.toThrow("calendar rejected the event");

    expect(deleteEvent).toHaveBeenCalledWith("google-1");
    expect(query).not.toHaveBeenCalled();
  });

  it("rolls back calendar events if the ledger insert fails", async () => {
    createEvent.mockResolvedValue({ id: "google-1" });
    query.mockRejectedValue(new Error("database unavailable"));

    await expect(
      createCalendarHold({
        prospect_name: "Jane",
        proposed_times: [
          { start: "2026-07-20T18:00:00Z", end: "2026-07-20T18:30:00Z" },
        ],
      })
    ).rejects.toThrow("database unavailable");
    expect(deleteEvent).toHaveBeenCalledWith("google-1");
  });

  it("rejects invalid times before calling Google Calendar", async () => {
    await expect(
      createCalendarHold({
        prospect_name: "Jane",
        proposed_times: [
          { start: "2026-07-20T18:30:00Z", end: "2026-07-20T18:00:00Z" },
        ],
      })
    ).rejects.toBeInstanceOf(HoldValidationError);
    expect(createEvent).not.toHaveBeenCalled();
  });

  it("rejects unsupported in-person meeting lengths before writing events", async () => {
    await expect(
      createCalendarHold({
        prospect_name: "Jane",
        meeting_mode: "in_person",
        proposed_times: [
          { start: "2026-07-20T18:00:00Z", end: "2026-07-20T18:20:00Z" },
        ],
      })
    ).rejects.toBeInstanceOf(HoldValidationError);
    expect(createEvent).not.toHaveBeenCalled();
  });
});
