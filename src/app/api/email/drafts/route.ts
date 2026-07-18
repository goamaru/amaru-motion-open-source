import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { normalizeAddressHeader } from "@/lib/email-addresses";
import {
  listDrafts,
  createDraft,
  type EmailMode,
} from "@/lib/google-gmail";
import { parseEmailRequest } from "@/lib/email-request";

/**
 * GET /api/email/drafts — List all drafts.
 */
export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const drafts = await listDrafts(25);
    return NextResponse.json(drafts);
  } catch (error) {
    console.error("Failed to list drafts:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to list drafts" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/email/drafts — Create a new draft.
 * Body: { to, subject, body?, htmlBody?, cc?, threadId?, inReplyTo?, references?, mode? }
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const {
      to,
      subject,
      body,
      htmlBody,
      cc,
      threadId,
      inReplyTo,
      references,
      mode,
      attachments,
    } = await parseEmailRequest(req);

    const normalizedTo = normalizeAddressHeader(to);
    const normalizedCc = cc ? normalizeAddressHeader(cc) : "";

    if (!normalizedTo || !subject) {
      return NextResponse.json(
        { error: "to and subject are required" },
        { status: 400 }
      );
    }

    const plainBody = typeof body === "string" ? body : "";
    const richBody = typeof htmlBody === "string" ? htmlBody : undefined;

    const result = await createDraft({
      to: normalizedTo,
      subject,
      body: plainBody,
      htmlBody: richBody,
      attachments,
      cc: normalizedCc || undefined,
      threadId,
      inReplyTo,
      references,
      mode: mode as EmailMode | undefined,
    });

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    console.error("Failed to create draft:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to create draft" },
      { status: 500 }
    );
  }
}
