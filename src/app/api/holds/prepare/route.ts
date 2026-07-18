import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  buildHoldEmailDraft,
  HoldEmailValidationError,
  normalizeBookingLink,
} from "@/lib/hold-email";
import { suggestCalendarHolds } from "@/lib/hold-suggestions";
import { getSetting } from "@/lib/settings";
import { BOOKING_LINK_KEY, EMAIL_FROM_NAME_KEY } from "@/lib/settings-helpers";
import type { MeetingMode } from "@/lib/types";

const ALLOWED_DURATIONS = new Set([30, 45, 60]);
const BUSINESS_DAYS_TO_SEARCH = 10;
const REQUIRED_OPTIONS = 3;
const TIME_ZONE = "America/New_York";

interface PrepareHoldBody {
  prospect_name?: unknown;
  duration_minutes?: unknown;
  booking_link?: unknown;
  meeting_mode?: unknown;
}

export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const body = (await req.json()) as PrepareHoldBody;
    const prospectName =
      typeof body.prospect_name === "string" ? body.prospect_name.trim() : "";
    const durationMinutes = Number(body.duration_minutes);
    const submittedBookingLink =
      typeof body.booking_link === "string" ? body.booking_link : "";
    const meetingMode: MeetingMode =
      body.meeting_mode === "in_person" ? "in_person" : "zoom";

    if (
      body.meeting_mode !== undefined &&
      body.meeting_mode !== "zoom" &&
      body.meeting_mode !== "in_person"
    ) {
      throw new HoldEmailValidationError("Choose Zoom or In person");
    }

    if (!prospectName) {
      throw new HoldEmailValidationError("Enter the person's name");
    }
    if (!ALLOWED_DURATIONS.has(durationMinutes)) {
      throw new HoldEmailValidationError("Choose a 30, 45, or 60 minute meeting");
    }

    const bookingLink = normalizeBookingLink(
      submittedBookingLink || (await getSetting(BOOKING_LINK_KEY))
    );
    const slots = await suggestCalendarHolds({
      durationMinutes,
      count: REQUIRED_OPTIONS,
      businessDays: BUSINESS_DAYS_TO_SEARCH,
      distinctDaysOnly: true,
      meetingMode,
    });

    if (slots.length !== REQUIRED_OPTIONS) {
      return NextResponse.json(
        {
          error: `Only ${slots.length} open date${slots.length === 1 ? " was" : "s were"} found in the next ${BUSINESS_DAYS_TO_SEARCH} business days. No holds were created.`,
        },
        { status: 409 }
      );
    }

    const senderName = await getSetting(EMAIL_FROM_NAME_KEY, "Your Name");
    const emailDraft = buildHoldEmailDraft({
      prospectName,
      slots,
      durationMinutes,
      bookingLink,
      senderName,
      timeZone: TIME_ZONE,
      meetingMode,
    });

    return NextResponse.json({
      slots,
      emailDraft,
      bookingLink,
      durationMinutes,
      businessDays: BUSINESS_DAYS_TO_SEARCH,
      timeZone: TIME_ZONE,
      meetingMode,
      protectedMinutes: meetingMode === "in_person" ? 180 : durationMinutes,
    });
  } catch (error) {
    if (error instanceof HoldEmailValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[holds/prepare] failed:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Could not find three calendar options",
      },
      { status: 503 }
    );
  }
}
