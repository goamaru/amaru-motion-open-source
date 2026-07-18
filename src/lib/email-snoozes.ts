import { query, queryOne } from "./db";

interface EmailSnoozeRow {
  thread_id: string;
  message_id: string;
  subject: string;
  snooze_until: string;
  created_at: string;
  updated_at: string;
}

export interface EmailSnooze {
  threadId: string;
  messageId: string;
  subject: string;
  snoozeUntil: string;
  createdAt: string;
  updatedAt: string;
}

let migrated = false;

function toItem(row: EmailSnoozeRow): EmailSnooze {
  return {
    threadId: row.thread_id,
    messageId: row.message_id,
    subject: row.subject,
    snoozeUntil: row.snooze_until,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function ensureTable(): Promise<void> {
  if (migrated) return;

  await query(`
    CREATE TABLE IF NOT EXISTS email_snoozes (
      thread_id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      subject TEXT NOT NULL,
      snooze_until TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_email_snoozes_until
      ON email_snoozes(snooze_until)
  `);

  migrated = true;
}

export async function getEmailSnooze(threadId: string): Promise<EmailSnooze | null> {
  await ensureTable();
  const row = await queryOne<EmailSnoozeRow>(
    `SELECT *
     FROM email_snoozes
     WHERE thread_id = $1`,
    [threadId]
  );

  return row ? toItem(row) : null;
}

export async function listActiveEmailSnoozes(nowIso = new Date().toISOString()): Promise<EmailSnooze[]> {
  await ensureTable();
  const rows = await query<EmailSnoozeRow>(
    `SELECT *
     FROM email_snoozes
     WHERE snooze_until > $1
     ORDER BY snooze_until ASC`,
    [nowIso]
  );

  return rows.map(toItem);
}

export async function listDueEmailSnoozes(nowIso = new Date().toISOString()): Promise<EmailSnooze[]> {
  await ensureTable();
  const rows = await query<EmailSnoozeRow>(
    `SELECT *
     FROM email_snoozes
     WHERE snooze_until <= $1
     ORDER BY snooze_until ASC`,
    [nowIso]
  );

  return rows.map(toItem);
}

export async function upsertEmailSnooze(input: {
  threadId: string;
  messageId: string;
  subject: string;
  snoozeUntil: string;
}): Promise<EmailSnooze> {
  await ensureTable();

  const row = await queryOne<EmailSnoozeRow>(
    `INSERT INTO email_snoozes (
       thread_id,
       message_id,
       subject,
       snooze_until
     )
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (thread_id)
     DO UPDATE SET
       message_id = EXCLUDED.message_id,
       subject = EXCLUDED.subject,
       snooze_until = EXCLUDED.snooze_until,
       updated_at = NOW()
     RETURNING *`,
    [input.threadId, input.messageId, input.subject, input.snoozeUntil]
  );

  if (!row) {
    throw new Error("Failed to snooze email thread.");
  }

  return toItem(row);
}

export async function removeEmailSnooze(threadId: string): Promise<void> {
  await ensureTable();
  await query(
    `DELETE FROM email_snoozes
     WHERE thread_id = $1`,
    [threadId]
  );
}
