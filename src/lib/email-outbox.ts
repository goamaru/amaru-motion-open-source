import { query, queryOne } from "./db";
import {
  deserializeEmailAttachments,
  serializeEmailAttachments,
  toSerializedAttachmentMetadata,
  type EmailAttachment,
} from "./email-attachments";
import { normalizeAddressHeader } from "./email-addresses";
import { ensureHtmlEmailBody } from "./email-format";
import { sendEmail, type EmailMode } from "./google-gmail";
import { rememberEmailRecipients } from "./email-contacts";
import type { EmailOutboxItem, EmailOutboxStatus } from "./types";
export type { EmailOutboxItem, EmailOutboxStatus } from "./types";

const DEFAULT_SEND_DELAY_SECONDS = 60;
const MAX_PROCESS_BATCH = 10;
const MAX_RETRY_ATTEMPTS = 8;
const RETRY_BACKOFF_BASE_MS = 60_000;
const RETRY_BACKOFF_CAP_MS = 4 * 60 * 60 * 1_000;

function computeBackoffMs(attempts: number): number {
  const exp = Math.min(attempts, 20);
  const delay = RETRY_BACKOFF_BASE_MS * 2 ** exp;
  return Math.min(delay, RETRY_BACKOFF_CAP_MS);
}

let migrated = false;

async function ensureTable(): Promise<void> {
  if (migrated) return;

  await query(`
    CREATE TABLE IF NOT EXISTS email_outbox (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      to_address TEXT NOT NULL,
      cc TEXT,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      thread_id TEXT,
      in_reply_to TEXT,
      references_header TEXT,
      mode TEXT NOT NULL DEFAULT 'new'
        CHECK (mode IN ('new', 'reply', 'reply-all', 'forward')),
      status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'sending', 'sent', 'cancelled', 'failed')),
      send_at TIMESTAMPTZ NOT NULL,
      attempts INT NOT NULL DEFAULT 0,
      last_error TEXT,
      gmail_message_id TEXT,
      gmail_thread_id TEXT,
      sent_at TIMESTAMPTZ,
      cancelled_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await query(`
    ALTER TABLE email_outbox
    ADD COLUMN IF NOT EXISTS html_body TEXT
  `);

  await query(`
    ALTER TABLE email_outbox
    ADD COLUMN IF NOT EXISTS attachments_json JSONB
  `);

  await query(`
    ALTER TABLE email_outbox
    ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_email_outbox_status_send_at
      ON email_outbox(status, send_at)
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_email_outbox_status_next_retry
      ON email_outbox(status, next_retry_at)
      WHERE status = 'queued'
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_email_outbox_created_at
      ON email_outbox(created_at DESC)
  `);

  migrated = true;
}

interface EmailOutboxRow {
  id: string;
  to_address: string;
  cc: string | null;
  subject: string;
  body: string;
  html_body: string | null;
  attachments_json: unknown;
  thread_id: string | null;
  in_reply_to: string | null;
  references_header: string | null;
  mode: EmailMode;
  status: EmailOutboxStatus;
  send_at: string;
  attempts: number;
  last_error: string | null;
  next_retry_at: string | null;
  gmail_message_id: string | null;
  gmail_thread_id: string | null;
  sent_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface QueueEmailInput {
  to: string;
  subject: string;
  body: string;
  htmlBody?: string;
  attachments?: EmailAttachment[];
  cc?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  mode?: EmailMode;
  delaySeconds?: number;
}

function toItem(row: EmailOutboxRow): EmailOutboxItem {
  return {
    id: row.id,
    to: row.to_address,
    cc: row.cc,
    subject: row.subject,
    attachments: toSerializedAttachmentMetadata(row.attachments_json),
    status: row.status,
    sendAt: row.send_at,
    attempts: row.attempts,
    lastError: row.last_error,
    nextRetryAt: row.next_retry_at,
    sentAt: row.sent_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "Failed to send email";
}

async function finalizeSent(
  id: string,
  gmailMessageId: string,
  gmailThreadId: string
): Promise<EmailOutboxItem> {
  const row = await queryOne<EmailOutboxRow>(
    `UPDATE email_outbox
     SET status = 'sent',
         gmail_message_id = $2,
         gmail_thread_id = $3,
         sent_at = NOW(),
         updated_at = NOW(),
         last_error = NULL
     WHERE id = $1
     RETURNING *`,
    [id, gmailMessageId, gmailThreadId]
  );

  if (!row) {
    throw new Error("Scheduled email disappeared while finalizing send");
  }

  return toItem(row);
}

async function finalizeFailure(id: string, error: unknown): Promise<EmailOutboxItem> {
  const message = getErrorMessage(error);

  const current = await queryOne<{ attempts: number }>(
    `SELECT attempts FROM email_outbox WHERE id = $1`,
    [id]
  );
  if (!current) {
    throw new Error("Scheduled email disappeared while recording failure");
  }

  const shouldRetry = current.attempts < MAX_RETRY_ATTEMPTS;

  if (shouldRetry) {
    const backoffMs = computeBackoffMs(current.attempts);
    const row = await queryOne<EmailOutboxRow>(
      `UPDATE email_outbox
       SET status = 'queued',
           last_error = $2,
           next_retry_at = NOW() + ($3 * INTERVAL '1 millisecond'),
           send_at = NOW() + ($3 * INTERVAL '1 millisecond'),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [id, message, backoffMs]
    );
    if (!row) {
      throw new Error("Scheduled email disappeared while scheduling retry");
    }
    return toItem(row);
  }

  const row = await queryOne<EmailOutboxRow>(
    `UPDATE email_outbox
     SET status = 'failed',
         last_error = $2,
         next_retry_at = NULL,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [id, message]
  );
  if (!row) {
    throw new Error("Scheduled email disappeared while recording failure");
  }
  return toItem(row);
}

async function deliverRow(row: EmailOutboxRow): Promise<EmailOutboxItem> {
  try {
    const result = await sendEmail({
      to: row.to_address,
      subject: row.subject,
      body: row.body,
      htmlBody: row.html_body ?? undefined,
      attachments: deserializeEmailAttachments(row.attachments_json),
      cc: row.cc ?? undefined,
      threadId: row.thread_id ?? undefined,
      inReplyTo: row.in_reply_to ?? undefined,
      references: row.references_header ?? undefined,
      mode: row.mode,
    });

    try {
      await rememberEmailRecipients([row.to_address, row.cc]);
    } catch (contactError) {
      console.error("[email-outbox] Failed to save recipients:", contactError);
    }

    return finalizeSent(row.id, result.id, result.threadId);
  } catch (error) {
    return finalizeFailure(row.id, error);
  }
}

export async function queueEmail(input: QueueEmailInput): Promise<EmailOutboxItem> {
  await ensureTable();

  const normalizedTo = normalizeAddressHeader(input.to);
  const normalizedCc = input.cc ? normalizeAddressHeader(input.cc) : "";

  const delaySeconds = Math.max(
    0,
    Math.floor(input.delaySeconds ?? DEFAULT_SEND_DELAY_SECONDS)
  );
  const serializedAttachments = serializeEmailAttachments(input.attachments);

  const row = await queryOne<EmailOutboxRow>(
    `INSERT INTO email_outbox (
       to_address,
       cc,
       subject,
       body,
       html_body,
       attachments_json,
       thread_id,
       in_reply_to,
       references_header,
       mode,
       send_at
     )
     VALUES (
       $1,
       $2,
       $3,
       $4,
       $5,
       $6::jsonb,
       $7,
       $8,
       $9,
       $10,
       NOW() + ($11 * INTERVAL '1 second')
     )
     RETURNING *`,
    [
      normalizedTo,
      normalizedCc || null,
      input.subject.trim(),
      input.body.trim(),
      ensureHtmlEmailBody(input.htmlBody?.trim() || input.body) || null,
      serializedAttachments ? JSON.stringify(serializedAttachments) : null,
      input.threadId?.trim() || null,
      input.inReplyTo?.trim() || null,
      input.references?.trim() || null,
      input.mode ?? "new",
      delaySeconds,
    ]
  );

  if (!row) {
    throw new Error("Failed to queue email");
  }

  return toItem(row);
}

export async function listEmailOutboxItems(): Promise<EmailOutboxItem[]> {
  await ensureTable();

  const rows = await query<EmailOutboxRow>(
    `SELECT *
     FROM email_outbox
     WHERE status IN ('queued', 'sending', 'failed')
     ORDER BY
       CASE status
         WHEN 'failed' THEN 2
         WHEN 'sending' THEN 1
         ELSE 0
       END,
       send_at ASC,
       created_at ASC
     LIMIT 25`
  );

  return rows.map(toItem);
}

export async function cancelEmailOutboxItem(id: string): Promise<EmailOutboxItem | null> {
  await ensureTable();

  const row = await queryOne<EmailOutboxRow>(
    `UPDATE email_outbox
     SET status = 'cancelled',
         cancelled_at = NOW(),
         updated_at = NOW()
     WHERE id = $1
       AND status IN ('queued', 'failed')
     RETURNING *`,
    [id]
  );

  return row ? toItem(row) : null;
}

async function claimOutboxItem(id: string): Promise<EmailOutboxRow | null> {
  return queryOne<EmailOutboxRow>(
    `UPDATE email_outbox
     SET status = 'sending',
         attempts = attempts + 1,
         updated_at = NOW(),
         send_at = NOW(),
         next_retry_at = NULL,
         last_error = NULL
     WHERE id = $1
       AND status IN ('queued', 'failed')
     RETURNING *`,
    [id]
  );
}

export async function sendEmailOutboxItemNow(id: string): Promise<EmailOutboxItem | null> {
  await ensureTable();
  const row = await claimOutboxItem(id);
  if (!row) return null;
  return deliverRow(row);
}

export async function retryEmailOutboxItem(id: string): Promise<EmailOutboxItem | null> {
  await ensureTable();

  const row = await queryOne<EmailOutboxRow>(
    `UPDATE email_outbox
     SET status = 'queued',
         next_retry_at = NULL,
         send_at = NOW(),
         last_error = NULL,
         updated_at = NOW()
     WHERE id = $1
       AND status IN ('queued', 'failed')
     RETURNING *`,
    [id]
  );

  return row ? toItem(row) : null;
}

async function claimDueOutboxItems(limit: number): Promise<EmailOutboxRow[]> {
  return query<EmailOutboxRow>(
    `WITH due AS (
       SELECT id
       FROM email_outbox
       WHERE status = 'queued'
         AND send_at <= NOW()
         AND (next_retry_at IS NULL OR next_retry_at <= NOW())
       ORDER BY send_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE email_outbox
     SET status = 'sending',
         attempts = attempts + 1,
         updated_at = NOW(),
         last_error = NULL,
         next_retry_at = NULL
     WHERE id IN (SELECT id FROM due)
     RETURNING *`,
    [limit]
  );
}

export async function processDueEmailOutboxItems(limit = MAX_PROCESS_BATCH): Promise<{
  processed: number;
  items: EmailOutboxItem[];
}> {
  await ensureTable();

  const rows = await claimDueOutboxItems(Math.max(1, Math.min(limit, MAX_PROCESS_BATCH)));
  const items: EmailOutboxItem[] = [];

  for (const row of rows) {
    items.push(await deliverRow(row));
  }

  return {
    processed: items.length,
    items,
  };
}
