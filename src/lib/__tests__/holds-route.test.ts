import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class HoldConflictError extends Error {
    readonly code = "HOLD_CONFLICT";

    constructor(
      readonly conflicts: Array<{
        slotIndex: number;
        visibleStart: string;
        visibleEnd: string;
        protectedStart: string;
        protectedEnd: string;
      }>
    ) {
      super(
        "Calendar availability changed for one or more options. No holds were created. Find three current options and try again."
      );
      this.name = "HoldConflictError";
    }
  }

  class HoldValidationError extends Error {}

  return {
    createCalendarHold: vi.fn(),
    HoldConflictError,
    HoldValidationError,
    requireAuth: vi.fn(),
  };
});

vi.mock("@/lib/hold-manager", () => ({
  createCalendarHold: mocks.createCalendarHold,
  HoldConflictError: mocks.HoldConflictError,
  HoldValidationError: mocks.HoldValidationError,
}));
vi.mock("@/lib/auth-guard", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/db", () => ({
  query: vi.fn(),
  getDatabaseErrorMessage: (error: unknown) =>
    error instanceof Error ? error.message : "Database error",
  isDatabaseUnavailableError: () => false,
}));

import { NextRequest } from "next/server";
import { POST } from "@/app/api/holds/route";

beforeEach(() => {
  mocks.createCalendarHold.mockReset();
  mocks.requireAuth.mockReset();
  mocks.requireAuth.mockResolvedValue(null);
});

describe("POST /api/holds", () => {
  it("returns an actionable 409 when prepared availability became stale", async () => {
    mocks.createCalendarHold.mockRejectedValue(
      new mocks.HoldConflictError([
        {
          slotIndex: 1,
          visibleStart: "2026-07-21T18:00:00.000Z",
          visibleEnd: "2026-07-21T18:30:00.000Z",
          protectedStart: "2026-07-21T18:00:00.000Z",
          protectedEnd: "2026-07-21T18:30:00.000Z",
        },
      ])
    );

    const response = await POST(
      new NextRequest("http://localhost/api/holds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prospect_name: "Jane",
          proposed_times: [
            {
              start: "2026-07-21T18:00:00.000Z",
              end: "2026-07-21T18:30:00.000Z",
            },
          ],
        }),
      })
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "HOLD_CONFLICT",
      action: "REFRESH_OPTIONS",
      conflicts: [
        {
          slotIndex: 1,
          protectedStart: "2026-07-21T18:00:00.000Z",
          protectedEnd: "2026-07-21T18:30:00.000Z",
        },
      ],
    });
  });
});
