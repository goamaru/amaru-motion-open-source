import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { query, getDatabaseErrorMessage, isDatabaseUnavailableError } from "@/lib/db";
import {
  createCalendarHold,
  HoldConflictError,
  HoldValidationError,
} from "@/lib/hold-manager";
import type { Hold, CreateHoldInput } from "@/lib/types";

/**
 * GET /api/holds — List holds, optionally filtered by status.
 * Query params: ?status=pending (default: all)
 */
export async function GET(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const status = req.nextUrl.searchParams.get("status");

    const holds = status
      ? await query<Hold>(
          `SELECT * FROM holds WHERE status = $1 ORDER BY created_at DESC`,
          [status]
        )
      : await query<Hold>(
          `SELECT * FROM holds ORDER BY created_at DESC`
        );

    return NextResponse.json(holds);
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    console.error("[holds] GET error:", error);
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}

/**
 * POST /api/holds — Create a new hold with Google Calendar events.
 * Body: CreateHoldInput
 * Creates "⏳ HOLD: [Prospect Name]" events on Google Calendar for each proposed time.
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const body: CreateHoldInput = await req.json();
    const hold = await createCalendarHold(body);
    return NextResponse.json(hold, { status: 201 });
  } catch (error) {
    if (error instanceof HoldConflictError) {
      return NextResponse.json(
        {
          error: error.message,
          code: error.code,
          action: "REFRESH_OPTIONS",
          conflicts: error.conflicts,
        },
        { status: 409 }
      );
    }
    if (error instanceof HoldValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    console.error("[holds] POST error:", error);
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}
