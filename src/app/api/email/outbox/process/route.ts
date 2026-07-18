import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { processDueEmailOutboxItems } from "@/lib/email-outbox";

export async function POST() {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const result = await processDueEmailOutboxItems();
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to process scheduled emails",
      },
      { status: 500 }
    );
  }
}
