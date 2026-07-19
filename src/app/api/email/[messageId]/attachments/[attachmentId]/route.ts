import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getAttachment } from "@/lib/google-gmail";

/**
 * GET /api/email/[messageId]/attachments/[attachmentId]
 * Downloads an email attachment as a binary file.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ messageId: string; attachmentId: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { messageId, attachmentId } = await params;
    const buffer = await getAttachment(messageId, attachmentId);
    const url = new URL(req.url);
    const requestedMimeType = url.searchParams.get("mimeType")?.toLowerCase() ?? "";
    const safeInlineImageTypes = new Set([
      "image/gif",
      "image/jpeg",
      "image/png",
      "image/webp",
    ]);
    const inline = url.searchParams.get("inline") === "1";
    const contentType =
      inline && safeInlineImageTypes.has(requestedMimeType)
        ? requestedMimeType
        : "application/octet-stream";

    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(buffer.length),
        "Cache-Control": "private, max-age=3600",
        ...(inline ? { "Content-Disposition": "inline" } : {}),
        "X-Content-Type-Options": "nosniff",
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
