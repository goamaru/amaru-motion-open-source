import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getRawMessage } from "@/lib/google-gmail";

/**
 * GET /api/email/[messageId]/original — Get the raw MIME source for a message.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ messageId: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { messageId } = await params;
    const raw = await getRawMessage(messageId);
    return NextResponse.json({ raw });
  } catch (error) {
    console.error("Failed to fetch original message:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to fetch original message",
      },
      { status: 500 }
    );
  }
}
