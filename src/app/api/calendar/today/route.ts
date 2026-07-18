import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { mapGoogleCalendarEvent } from "@/lib/calendar-events";
import { listEvents } from "@/lib/google-calendar";
import { needsGoogleReconnect } from "@/lib/google-reauth";
import { googleReauthResponse } from "@/lib/google-reauth-response";
import type { CalendarEvent } from "@/lib/types";

export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);

    const rawEvents = await listEvents(startOfDay, endOfDay);

    const events: CalendarEvent[] = rawEvents
      .filter((e) => e.status !== "cancelled")
      .map((e) => mapGoogleCalendarEvent(e));

    return NextResponse.json(events);
  } catch (error) {
    if (needsGoogleReconnect(error)) return googleReauthResponse();
    const message =
      error instanceof Error ? error.message : "Failed to fetch calendar";
    console.error("[calendar/today] Error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
