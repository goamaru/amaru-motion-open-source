import { NextRequest, NextResponse } from "next/server";
import { ensureHtmlEmailBody } from "@/lib/email-format";
import { requireAuth } from "@/lib/auth-guard";
import {
  getLatestThreadSummary,
  type InboxMessage,
  listInboxMessages,
  listMessagesByFolder,
  listMessagesByLabel,
  sendEmail,
  type GmailCategory,
  type GmailFolder,
  type EmailMode,
} from "@/lib/google-gmail";
import { listActiveEmailSnoozes, listDueEmailSnoozes } from "@/lib/email-snoozes";
import { normalizeAddressHeader } from "@/lib/email-addresses";
import { rememberEmailRecipients } from "@/lib/email-contacts";
import { parseEmailRequest } from "@/lib/email-request";

const VALID_CATEGORIES = new Set<GmailCategory>([
  "primary",
  "social",
  "promotions",
  "updates",
]);

const VALID_FOLDERS = new Set<GmailFolder>([
  "inbox",
  "starred",
  "sent",
  "drafts",
  "trash",
  "important",
  "all",
]);

const VALID_MODES = new Set<EmailMode>([
  "new",
  "reply",
  "reply-all",
  "forward",
]);

/**
 * GET /api/email — List recent inbox messages.
 * Query params: limit (number), category (primary|social|promotions|updates)
 */
export async function GET(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;
  const startedAt = Date.now();
  try {
    const limitParam = Number(
      req.nextUrl.searchParams.get("limit") ?? "20"
    );
    const maxResults = Number.isFinite(limitParam)
      ? Math.min(Math.max(limitParam, 1), 100)
      : 20;
    const categoryParam = req.nextUrl.searchParams.get(
      "category"
    ) as GmailCategory | null;
    const category =
      categoryParam && VALID_CATEGORIES.has(categoryParam)
        ? categoryParam
        : undefined;

    const folderParam = req.nextUrl.searchParams.get("folder") as GmailFolder | null;
    const folder = folderParam && VALID_FOLDERS.has(folderParam) ? folderParam : null;
    const labelId = req.nextUrl.searchParams.get("labelId")?.trim() || null;

    const search = req.nextUrl.searchParams.get("q") ?? undefined;
    const pageToken = req.nextUrl.searchParams.get("pageToken") ?? undefined;

    // Use folder-based query if a folder is specified, otherwise use legacy inbox query
    const result = labelId
      ? await listMessagesByLabel(labelId, maxResults, search, pageToken)
      : folder
        ? await listMessagesByFolder(folder, maxResults, search, category, pageToken)
        : await listInboxMessages(maxResults, category);

    // Wrap legacy listInboxMessages response to match paginated shape
    const paginated = Array.isArray(result) ? { messages: result } : result;
    let messages = paginated.messages;
    let nextSnoozeDueAt: string | null = null;

    if (folder === "inbox" && !labelId) {
      const activeSnoozes = await listActiveEmailSnoozes();
      if (activeSnoozes.length > 0) {
        const activeThreadIds = new Set(activeSnoozes.map((snooze) => snooze.threadId));
        messages = messages.filter((message) => !activeThreadIds.has(message.threadId));
        nextSnoozeDueAt = activeSnoozes.reduce<string | null>((earliest, snooze) => {
          if (!earliest) return snooze.snoozeUntil;
          return snooze.snoozeUntil < earliest ? snooze.snoozeUntil : earliest;
        }, null);
      }

      if (!pageToken && !search?.trim()) {
        const dueSnoozes = await listDueEmailSnoozes();
        if (dueSnoozes.length > 0) {
          const dueMessages = (
            await Promise.all(
              dueSnoozes.map(async (snooze) => {
                try {
                  const latest = await getLatestThreadSummary(snooze.threadId);
                  return latest
                    ? ({
                        ...latest,
                        snoozeState: "due",
                        snoozedUntil: snooze.snoozeUntil,
                      } satisfies InboxMessage)
                    : null;
                } catch (error) {
                  console.error("[api/email] Failed to load due snoozed thread:", error);
                  return null;
                }
              })
            )
          ).flatMap((message) => (message ? [message] : []));

          if (dueMessages.length > 0) {
            const seenThreadIds = new Set<string>();
            messages = [...dueMessages, ...messages].filter((message) => {
              if (seenThreadIds.has(message.threadId)) return false;
              seenThreadIds.add(message.threadId);
              return true;
            });
          }
        }
      }
    }

    console.info("[api/email] GET", {
      folder: folder ?? "legacy-inbox",
      category: category ?? null,
      labelId,
      q: search?.trim() || null,
      pageToken: pageToken ?? null,
      count: messages.length,
      nextPageToken: paginated.nextPageToken ?? null,
      durationMs: Date.now() - startedAt,
    });
    return NextResponse.json({
      ...paginated,
      messages,
      nextSnoozeDueAt,
    });
  } catch (error) {
    console.error("Failed to fetch inbox:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to fetch inbox" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/email — Send an email (new, reply, reply-all, or forward).
 *
 * Required body params:
 *   to: string         — recipient address(es)
 *   subject: string    — email subject
 *   body?: string      — plain-text email body
 *   htmlBody?: string  — rich HTML email body
 *
 * Optional body params (for reply/forward):
 *   cc: string         — CC address(es)
 *   threadId: string   — Gmail thread ID (keeps message in the thread)
 *   inReplyTo: string  — Message-ID of the message being replied to
 *   references: string — Space-separated Message-IDs for the References header
 *   mode: "new" | "reply" | "reply-all" | "forward"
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

    if (!normalizedTo) {
      return NextResponse.json(
        { error: "Recipient (to) is required" },
        { status: 400 }
      );
    }
    if (!subject || !subject.trim()) {
      return NextResponse.json(
        { error: "Subject is required" },
        { status: 400 }
      );
    }
    const plainBody = typeof body === "string" ? body.trim() : "";
    const richBody = typeof htmlBody === "string" ? htmlBody.trim() : "";

    if (!plainBody && !richBody) {
      return NextResponse.json(
        { error: "Email body is required" },
        { status: 400 }
      );
    }
    if (mode !== undefined && !VALID_MODES.has(mode)) {
      return NextResponse.json(
        { error: `Invalid mode. Must be one of: ${[...VALID_MODES].join(", ")}` },
        { status: 400 }
      );
    }

    const result = await sendEmail({
      to: normalizedTo,
      subject: subject.trim(),
      body: plainBody,
      htmlBody: ensureHtmlEmailBody(richBody || plainBody) || undefined,
      attachments,
      cc: normalizedCc || undefined,
      threadId,
      inReplyTo,
      references,
      mode: (mode as EmailMode) ?? "new",
    });

    try {
      await rememberEmailRecipients([
        normalizedTo,
        normalizedCc,
      ]);
    } catch (contactError) {
      console.error("[api/email] Failed to save recipients:", contactError);
    }

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    console.error("Failed to send email:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to send email" },
      { status: 500 }
    );
  }
}
