import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { query, getDatabaseErrorMessage, isDatabaseUnavailableError } from "@/lib/db";
import { deleteEvent } from "@/lib/google-calendar";
import { calendarEventIdsForProposedTime } from "@/lib/hold-manager";
import type { Hold } from "@/lib/types";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * GET /api/holds/:id — Get a single hold.
 */
export async function GET(req: NextRequest, ctx: RouteContext) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await ctx.params;
    const hold = await query<Hold>(`SELECT * FROM holds WHERE id = $1`, [id]);

    if (!hold.length) {
      return NextResponse.json({ error: "Hold not found" }, { status: 404 });
    }

    return NextResponse.json(hold[0]);
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}

/**
 * PATCH /api/holds/:id — Update hold status (confirm, expire, decline).
 * Body: { status: "confirmed" | "expired" | "declined", confirmed_time?: string }
 *
 * On confirm: keeps the confirmed slot's calendar event, deletes the others.
 * On expire/decline: deletes all calendar hold events.
 */
export async function PATCH(req: NextRequest, ctx: RouteContext) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await ctx.params;
    const body = await req.json();
    const { status, confirmed_time } = body;

    const validStatuses = ["confirmed", "expired", "declined"];
    if (!validStatuses.includes(status)) {
      return NextResponse.json(
        { error: `status must be one of: ${validStatuses.join(", ")}` },
        { status: 400 }
      );
    }

    // Get the existing hold
    const [existing] = await query<Hold>(`SELECT * FROM holds WHERE id = $1`, [id]);
    if (!existing) {
      return NextResponse.json({ error: "Hold not found" }, { status: 404 });
    }
    if (existing.status !== "pending") {
      return NextResponse.json(
        { error: `Cannot transition from '${existing.status}' to '${status}'` },
        { status: 409 }
      );
    }

    let remainingProposedTimes = existing.proposed_times;
    let remainingEventIds = existing.google_event_ids;

    // Handle calendar event cleanup
    if (status === "confirmed") {
      const confirmedTimestamp = Date.parse(confirmed_time ?? "");
      const confirmedSlot = existing.proposed_times.find(
        (slot) => Date.parse(slot.start) === confirmedTimestamp
      );
      if (!Number.isFinite(confirmedTimestamp) || !confirmedSlot) {
        return NextResponse.json(
          { error: "confirmed_time must match one of the proposed times" },
          { status: 400 }
        );
      }

      // Keep the chosen option's whole event set. For an in-person option,
      // that is travel before + meeting protection + travel after.
      remainingProposedTimes = [confirmedSlot];
      remainingEventIds = calendarEventIdsForProposedTime(confirmedSlot);
      const keepIds = new Set(remainingEventIds);
      for (const eventId of existing.google_event_ids) {
        if (keepIds.has(eventId)) continue;
        try {
          await deleteEvent(eventId);
        } catch (e) {
          console.warn(`[holds] Failed to delete calendar event ${eventId}:`, e);
        }
      }
    } else {
      // Expire or decline: delete all hold events
      for (const eventId of existing.google_event_ids) {
        try {
          await deleteEvent(eventId);
        } catch (e) {
          console.warn(`[holds] Failed to delete calendar event ${eventId}:`, e);
        }
      }
    }

    const [updated] = await query<Hold>(
      `UPDATE holds
       SET status = $1, confirmed_time = $2, proposed_times = $4,
           google_event_ids = $5, updated_at = NOW()
       WHERE id = $3
       RETURNING *`,
      [
        status,
        confirmed_time || null,
        id,
        JSON.stringify(remainingProposedTimes),
        remainingEventIds,
      ]
    );

    return NextResponse.json(updated);
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    console.error("[holds] PATCH error:", error);
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}

/**
 * DELETE /api/holds/:id — Delete a hold and its calendar events.
 */
export async function DELETE(req: NextRequest, ctx: RouteContext) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await ctx.params;

    const [hold] = await query<Hold>(`SELECT * FROM holds WHERE id = $1`, [id]);
    if (!hold) {
      return NextResponse.json({ error: "Hold not found" }, { status: 404 });
    }

    // Clean up calendar events
    for (const eventId of hold.google_event_ids) {
      try {
        await deleteEvent(eventId);
      } catch (e) {
        console.warn(`[holds] Failed to delete calendar event ${eventId}:`, e);
      }
    }

    await query(`DELETE FROM holds WHERE id = $1`, [id]);

    return NextResponse.json({ deleted: true });
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    console.error("[holds] DELETE error:", error);
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}
