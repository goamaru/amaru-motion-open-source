import { beforeEach, describe, expect, it, vi } from "vitest";

const { listEvents } = vi.hoisted(() => ({ listEvents: vi.fn() }));
vi.mock("@/lib/google-calendar", () => ({ listEvents }));

import {
  nextBusinessDays,
  openWindows,
  suggestCalendarHolds,
} from "@/lib/hold-suggestions";

beforeEach(() => {
  listEvents.mockReset();
  listEvents.mockResolvedValue([]);
});

describe("hold suggestions", () => {
  it("returns the next business days and skips weekends", () => {
    const days = nextBusinessDays(new Date(2026, 6, 17, 12), 3);
    expect(days.map((day) => day.toISOString().slice(0, 10))).toEqual([
      "2026-07-20",
      "2026-07-21",
      "2026-07-22",
    ]);
  });

  it("keeps a 15-minute buffer around meetings and merges overlaps", () => {
    const dayStart = new Date("2026-07-20T08:00:00-04:00");
    const dayEnd = new Date("2026-07-20T18:00:00-04:00");
    const windows = openWindows(
      dayStart,
      dayEnd,
      [
        {
          start: new Date("2026-07-20T10:00:00-04:00").getTime(),
          end: new Date("2026-07-20T11:00:00-04:00").getTime(),
        },
        {
          start: new Date("2026-07-20T10:45:00-04:00").getTime(),
          end: new Date("2026-07-20T12:00:00-04:00").getTime(),
        },
      ],
      30
    );

    expect(windows).toEqual([
      {
        start: "2026-07-20T12:00:00.000Z",
        end: "2026-07-20T13:45:00.000Z",
      },
      {
        start: "2026-07-20T16:15:00.000Z",
        end: "2026-07-20T22:00:00.000Z",
      },
    ]);
  });

  it("does not return gaps shorter than the requested duration", () => {
    const dayStart = new Date("2026-07-20T08:00:00-04:00");
    const dayEnd = new Date("2026-07-20T10:00:00-04:00");
    const windows = openWindows(
      dayStart,
      dayEnd,
      [
        {
          start: new Date("2026-07-20T08:45:00-04:00").getTime(),
          end: new Date("2026-07-20T09:15:00-04:00").getTime(),
        },
      ],
      60
    );
    expect(windows).toEqual([]);
  });

  it("offers only 30 minutes while requiring a three-hour in-person window", async () => {
    const slots = await suggestCalendarHolds({
      anchor: new Date(2026, 6, 17, 12),
      businessDays: 3,
      count: 3,
      durationMinutes: 30,
      distinctDaysOnly: true,
      meetingMode: "in_person",
    });

    expect(slots).toHaveLength(3);
    for (const slot of slots) {
      expect(Date.parse(slot.end) - Date.parse(slot.start)).toBe(30 * 60 * 1000);
      expect(Date.parse(slot.start) - Date.parse(slot.protectedStart ?? "")).toBe(
        60 * 60 * 1000
      );
      expect(Date.parse(slot.protectedEnd ?? "") - Date.parse(slot.protectedStart ?? "")).toBe(
        3 * 60 * 60 * 1000
      );
    }
  });
});
