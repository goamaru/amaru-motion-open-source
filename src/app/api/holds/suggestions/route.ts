import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { suggestCalendarHolds } from "@/lib/hold-suggestions";
import type { MeetingMode } from "@/lib/types";

function boundedNumber(
  value: string | null,
  fallback: number,
  min: number,
  max: number
): number {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? Math.min(Math.max(Math.round(parsed), min), max)
    : fallback;
}

export async function GET(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  const durationMinutes = boundedNumber(
    req.nextUrl.searchParams.get("duration"),
    30,
    15,
    480
  );
  const count = boundedNumber(req.nextUrl.searchParams.get("count"), 3, 1, 10);
  const businessDays = boundedNumber(
    req.nextUrl.searchParams.get("days"),
    3,
    1,
    10
  );
  const meetingMode: MeetingMode =
    req.nextUrl.searchParams.get("mode") === "in_person" ? "in_person" : "zoom";

  try {
    const slots = await suggestCalendarHolds({
      durationMinutes,
      count,
      businessDays,
      meetingMode,
    });
    return NextResponse.json({
      slots,
      durationMinutes,
      businessDays,
      timeZone: "America/New_York",
      meetingMode,
      protectedMinutes: meetingMode === "in_person" ? 180 : durationMinutes,
    });
  } catch (error) {
    console.error("[holds/suggestions] failed:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Could not find calendar availability",
      },
      { status: 503 }
    );
  }
}
