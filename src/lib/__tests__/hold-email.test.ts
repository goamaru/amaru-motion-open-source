import { describe, expect, it } from "vitest";
import {
  buildHoldEmailDraft,
  HoldEmailValidationError,
  normalizeBookingLink,
} from "@/lib/hold-email";

const slots = [
  {
    start: "2026-07-20T15:00:00.000Z",
    end: "2026-07-20T15:45:00.000Z",
  },
  {
    start: "2026-07-21T17:00:00.000Z",
    end: "2026-07-21T17:45:00.000Z",
  },
  {
    start: "2026-07-22T19:30:00.000Z",
    end: "2026-07-22T20:15:00.000Z",
  },
];

describe("hold email", () => {
  it("normalizes a calendar link without a protocol", () => {
    expect(normalizeBookingLink("cal.example.com/alex")).toBe(
      "https://cal.example.com/alex"
    );
  });

  it("writes an email with exactly three options and the required fallback", () => {
    const draft = buildHoldEmailDraft({
      prospectName: "Jane Smith",
      slots,
      durationMinutes: 45,
      bookingLink: "https://cal.example.com/alex",
      senderName: "Alex Morgan",
    });

    expect(draft).toContain("Hi Jane,");
    expect(draft).toContain("three 45-minute options");
    expect(draft).toContain("• Monday, July 20 from 11:00 AM to 11:45 AM ET");
    expect(draft).toContain("• Tuesday, July 21 from 1:00 PM to 1:45 PM ET");
    expect(draft).toContain("• Wednesday, July 22 from 3:30 PM to 4:15 PM ET");
    expect(draft).toContain(
      "If none of these work for you, you can select a time to meet using my calendar link below:\nhttps://cal.example.com/alex"
    );
    expect(draft).toMatch(/Best,\nAlex Morgan$/);
  });

  it("uses one-hour language for a 60-minute meeting", () => {
    const hourSlots = slots.map((slot) => ({
      start: slot.start,
      end: new Date(new Date(slot.start).getTime() + 60 * 60 * 1000).toISOString(),
    }));
    const draft = buildHoldEmailDraft({
      prospectName: "Jane",
      slots: hourSlots,
      durationMinutes: 60,
      bookingLink: "https://cal.example.com/alex",
      senderName: "Alex",
    });

    expect(draft).toContain("three one-hour options");
  });

  it("identifies an in-person offer without exposing travel protection", () => {
    const draft = buildHoldEmailDraft({
      prospectName: "Jane",
      slots,
      durationMinutes: 45,
      bookingLink: "https://cal.example.com/alex",
      senderName: "Alex",
      meetingMode: "in_person",
    });

    expect(draft).toContain("time for us to meet in person");
    expect(draft).not.toMatch(/travel|protected|buffer/i);
  });

  it("requires three slots and a valid calendar link", () => {
    expect(() =>
      buildHoldEmailDraft({
        prospectName: "Jane",
        slots: slots.slice(0, 2),
        durationMinutes: 30,
        bookingLink: "https://cal.example.com/alex",
        senderName: "Alex",
      })
    ).toThrow("Exactly three dates and times are required");

    expect(() => normalizeBookingLink("not a link")).toThrow(
      HoldEmailValidationError
    );
  });
});
