import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getAttachment } from "@/lib/google-gmail";

/**
 * GET /api/email/[messageId]/attachments/[attachmentId]
 * Downloads an email attachment as a binary file.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ messageId: string; attachmentId: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { messageId, attachmentId } = await params;
    const buffer = await getAttachment(messageId, attachmentId);

    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(buffer.length),
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (error) {
    console.error("Failed to fetch attachment:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to fetch attachment" },
      { status: 500 }
    );
  }
}
