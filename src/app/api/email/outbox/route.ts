import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { listEmailOutboxItems, queueEmail } from "@/lib/email-outbox";
import { normalizeAddressHeader } from "@/lib/email-addresses";
import type { EmailMode } from "@/lib/google-gmail";
import { parseEmailRequest } from "@/lib/email-request";

export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const items = await listEmailOutboxItems();
    return NextResponse.json(items);
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to load scheduled emails",
      },
      { status: 500 }
    );
  }
}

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
      delaySeconds,
      attachments,
    } = await parseEmailRequest(req);

    const normalizedTo = normalizeAddressHeader(to);
    const normalizedCc = cc ? normalizeAddressHeader(cc) : "";

    if (!normalizedTo) {
      return NextResponse.json({ error: "Recipient (to) is required" }, { status: 400 });
    }
    if (!subject?.trim()) {
      return NextResponse.json({ error: "Subject is required" }, { status: 400 });
    }
    const plainBody = typeof body === "string" ? body.trim() : "";
    const richBody = typeof htmlBody === "string" ? htmlBody.trim() : "";

    if (!plainBody && !richBody) {
      return NextResponse.json({ error: "Email body is required" }, { status: 400 });
    }

    const item = await queueEmail({
      to: normalizedTo,
      subject,
      body: plainBody,
      htmlBody: richBody || undefined,
      attachments,
      cc: normalizedCc || undefined,
      threadId,
      inReplyTo,
      references,
      mode: mode as EmailMode | undefined,
      delaySeconds,
    });

    return NextResponse.json(item, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to queue email",
      },
      { status: 500 }
    );
  }
}
