import { pool, query } from "./db";
import { extractEmail, parseAddressHeader } from "./email-addresses";
import { listMessagesByFolder } from "./google-gmail";

let migrated = false;

export interface EmailContactSuggestion {
  email: string;
  displayName: string | null;
  source: "recent" | "client" | "mailbox";
  useCount: number;
  lastUsedAt: string | null;
}

interface EmailContactRow {
  email: string;
  display_name: string | null;
  use_count: number;
  last_used_at: string | null;
}

interface EmailContactCandidateRow extends EmailContactRow {
  normalized_email: string;
  source: "recent" | "client";
  rank: number;
  source_priority: number;
}

interface RankedSuggestion extends EmailContactSuggestion {
  matchRank: number;
  sourcePriority: number;
}

async function ensureTable(): Promise<void> {
  if (migrated) return;

  await query(`
    CREATE TABLE IF NOT EXISTS email_contacts (
      email TEXT PRIMARY KEY,
      display_name TEXT,
      use_count INT NOT NULL DEFAULT 0,
      last_used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_email_contacts_last_used
      ON email_contacts(last_used_at DESC NULLS LAST)
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_email_contacts_use_count
      ON email_contacts(use_count DESC)
  `);

  migrated = true;
}

export async function rememberEmailRecipients(headers: Array<string | null | undefined>): Promise<void> {
  await ensureTable();

  const deduped = new Map<string, { email: string; displayName: string | null }>();

  for (const header of headers) {
    if (!header?.trim()) continue;

    for (const parsed of parseAddressHeader(header)) {
      const normalizedEmail = parsed.email.trim().toLowerCase();
      if (!normalizedEmail) continue;

      const existing = deduped.get(normalizedEmail);
      if (!existing || (!existing.displayName && parsed.displayName)) {
        deduped.set(normalizedEmail, {
          email: parsed.email.trim(),
          displayName: parsed.displayName?.trim() || null,
        });
      }
    }
  }

  for (const entry of deduped.values()) {
    await query(
      `INSERT INTO email_contacts (
         email,
         display_name,
         use_count,
         last_used_at
       )
       VALUES ($1, $2, 1, NOW())
       ON CONFLICT (email)
       DO UPDATE SET
         display_name = COALESCE(NULLIF(EXCLUDED.display_name, ''), email_contacts.display_name),
         use_count = email_contacts.use_count + 1,
         last_used_at = NOW(),
         updated_at = NOW()`,
      [entry.email, entry.displayName]
    );
  }
}

export async function searchEmailContacts(search: string, limit = 8): Promise<EmailContactSuggestion[]> {
  await ensureTable();

  const queryText = search.trim().toLowerCase();
  if (!queryText) return [];

  const prefixPattern = `${queryText}%`;
  const containsPattern = `%${queryText}%`;
  const rowLimit = Math.max(limit * 3, 12);

  const rows = await query<EmailContactCandidateRow>(
    `WITH candidates AS (
       SELECT
         lower(email) AS normalized_email,
         email,
         display_name,
         use_count,
         last_used_at,
         'recent'::text AS source,
         0 AS source_priority,
         CASE
           WHEN lower(coalesce(display_name, '')) = $1 THEN 0
           WHEN lower(email) = $1 THEN 1
           WHEN lower(coalesce(display_name, '')) LIKE $2 THEN 2
           WHEN lower(email) LIKE $2 THEN 3
           ELSE 4
         END AS rank
       FROM email_contacts
       WHERE lower(email) LIKE $3 OR lower(coalesce(display_name, '')) LIKE $3

       UNION ALL

       SELECT
         lower(email) AS normalized_email,
         email,
         name AS display_name,
         0 AS use_count,
         updated_at AS last_used_at,
         'client'::text AS source,
         1 AS source_priority,
         CASE
           WHEN lower(coalesce(name, '')) = $1 THEN 0
           WHEN lower(email) = $1 THEN 1
           WHEN lower(coalesce(name, '')) LIKE $2 THEN 2
           WHEN lower(email) LIKE $2 THEN 3
           ELSE 4
         END AS rank
       FROM clients
       WHERE lower(email) LIKE $3 OR lower(coalesce(name, '')) LIKE $3
     ),
     deduped AS (
       SELECT DISTINCT ON (normalized_email)
         normalized_email,
         email,
         display_name,
         use_count,
         last_used_at,
         source,
         rank,
         source_priority
       FROM candidates
       ORDER BY
         normalized_email,
         rank ASC,
         source_priority ASC,
         use_count DESC,
         last_used_at DESC NULLS LAST
     )
     SELECT
       normalized_email,
       email,
       display_name,
       use_count,
       last_used_at,
       source,
       rank,
       source_priority
     FROM deduped
     ORDER BY
       rank ASC,
       source_priority ASC,
       use_count DESC,
       last_used_at DESC NULLS LAST,
       display_name NULLS LAST,
       email ASC
     LIMIT $4`,
    [queryText, prefixPattern, containsPattern, rowLimit]
  );

  const localSuggestions = rows.map((row) => ({
    email: row.email,
    displayName: row.display_name,
    source: row.source,
    useCount: row.use_count,
    lastUsedAt: row.last_used_at,
  }));

  const mailboxSuggestions =
    localSuggestions.length >= limit || queryText.length < 2
      ? []
      : await searchMailboxContacts(queryText, rowLimit);

  const merged = new Map<string, RankedSuggestion>();

  for (const suggestion of [...localSuggestions, ...mailboxSuggestions]) {
    const normalizedEmail = suggestion.email.trim().toLowerCase();
    if (!normalizedEmail) continue;

    const ranked = rankSuggestion(suggestion, queryText);
    const existing = merged.get(normalizedEmail);
    if (!existing || compareRankedSuggestions(ranked, existing) < 0) {
      merged.set(normalizedEmail, ranked);
    }
  }

  return Array.from(merged.values())
    .sort(compareRankedSuggestions)
    .slice(0, limit)
    .map((suggestion) => ({
      email: suggestion.email,
      displayName: suggestion.displayName,
      source: suggestion.source,
      useCount: suggestion.useCount,
      lastUsedAt: suggestion.lastUsedAt,
    }));
}

function rankSuggestion(
  suggestion: EmailContactSuggestion,
  queryText: string
): RankedSuggestion {
  const normalizedEmail = suggestion.email.trim().toLowerCase();
  const normalizedName = suggestion.displayName?.trim().toLowerCase() ?? "";

  let matchRank = 5;
  if (normalizedName === queryText) {
    matchRank = 0;
  } else if (normalizedEmail === queryText) {
    matchRank = 1;
  } else if (normalizedName.startsWith(queryText)) {
    matchRank = 2;
  } else if (normalizedEmail.startsWith(queryText)) {
    matchRank = 3;
  } else if (normalizedName.includes(queryText)) {
    matchRank = 4;
  }

  const sourcePriority =
    suggestion.source === "recent" ? 0 : suggestion.source === "mailbox" ? 1 : 2;

  return {
    ...suggestion,
    matchRank,
    sourcePriority,
  };
}

function compareRankedSuggestions(a: RankedSuggestion, b: RankedSuggestion): number {
  if (a.matchRank !== b.matchRank) return a.matchRank - b.matchRank;
  if (a.sourcePriority !== b.sourcePriority) return a.sourcePriority - b.sourcePriority;
  if (a.useCount !== b.useCount) return b.useCount - a.useCount;

  const aLastUsedAt = a.lastUsedAt ? Date.parse(a.lastUsedAt) : 0;
  const bLastUsedAt = b.lastUsedAt ? Date.parse(b.lastUsedAt) : 0;
  if (aLastUsedAt !== bLastUsedAt) return bLastUsedAt - aLastUsedAt;

  const aName = a.displayName ?? "";
  const bName = b.displayName ?? "";
  if (aName !== bName) return aName.localeCompare(bName);

  return a.email.localeCompare(b.email);
}

function normalizeHeaderDate(value: string): string | null {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function formatMailboxSearchToken(value: string): string {
  return /\s/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

async function searchMailboxContacts(
  queryText: string,
  limit: number
): Promise<EmailContactSuggestion[]> {
  const queryToken = formatMailboxSearchToken(queryText);
  const queryVariants = Array.from(
    new Set([
      queryText,
      `{from:${queryToken} to:${queryToken} cc:${queryToken} bcc:${queryToken}}`,
    ])
  );

  const candidates = new Map<
    string,
    {
      email: string;
      displayName: string | null;
      useCount: number;
      lastUsedAt: string | null;
    }
  >();
  const seenMessageContacts = new Set<string>();

  for (const variant of queryVariants) {
    let messages;
    try {
      const result = await listMessagesByFolder("all", Math.max(limit, 12), variant);
      messages = result.messages;
    } catch (error) {
      console.error("[email-contacts] mailbox search error:", error);
      continue;
    }

    for (const message of messages) {
      const messageDate = normalizeHeaderDate(message.date);
      for (const header of [message.from, message.to]) {
        for (const parsed of parseAddressHeader(header)) {
          const normalizedEmail = parsed.email.trim().toLowerCase();
          const normalizedName = parsed.displayName?.trim().toLowerCase() ?? "";
          if (
            !normalizedEmail ||
            (!normalizedEmail.includes(queryText) && !normalizedName.includes(queryText))
          ) {
            continue;
          }

          const dedupeKey = `${message.id}:${normalizedEmail}`;
          if (seenMessageContacts.has(dedupeKey)) {
            continue;
          }
          seenMessageContacts.add(dedupeKey);

          const existing = candidates.get(normalizedEmail);
          if (!existing) {
            candidates.set(normalizedEmail, {
              email: parsed.email.trim(),
              displayName: parsed.displayName?.trim() || null,
              useCount: 1,
              lastUsedAt: messageDate,
            });
            continue;
          }

          existing.useCount += 1;
          if (!existing.displayName && parsed.displayName?.trim()) {
            existing.displayName = parsed.displayName.trim();
          }
          if (
            messageDate &&
            (!existing.lastUsedAt || Date.parse(messageDate) > Date.parse(existing.lastUsedAt))
          ) {
            existing.lastUsedAt = messageDate;
          }
        }
      }
    }
  }

  return Array.from(candidates.values()).map((candidate) => ({
    email: candidate.email,
    displayName: candidate.displayName,
    source: "mailbox",
    useCount: candidate.useCount,
    lastUsedAt: candidate.lastUsedAt,
  }));
}

function cleanStoredEmail(value: string): string {
  return extractEmail(value).trim().toLowerCase();
}

function cleanStoredDisplayName(value: string | null | undefined): string | null {
  const trimmed = value?.trim().replace(/\s+/g, " ") ?? "";
  return trimmed || null;
}

export async function updateEmailContact(
  previousEmail: string,
  nextEmail: string,
  displayName?: string | null
): Promise<EmailContactSuggestion | null> {
  await ensureTable();

  const previous = cleanStoredEmail(previousEmail);
  const next = cleanStoredEmail(nextEmail);
  const nextDisplayName = cleanStoredDisplayName(displayName);

  if (!previous || !next) {
    throw new Error("Email is required");
  }

  if (previous === next) {
    const rows = await query<EmailContactRow>(
      `UPDATE email_contacts
       SET display_name = $2,
           updated_at = NOW()
       WHERE lower(email) = $1
       RETURNING email, display_name, use_count, last_used_at`,
      [previous, nextDisplayName]
    );

    const row = rows[0];
    return row
      ? {
          email: row.email,
          displayName: row.display_name,
          source: "recent",
          useCount: row.use_count,
          lastUsedAt: row.last_used_at,
        }
      : null;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const existingRows = await client.query<EmailContactRow>(
      `SELECT email, display_name, use_count, last_used_at
       FROM email_contacts
       WHERE lower(email) = $1
       FOR UPDATE`,
      [previous]
    );

    const existing = existingRows.rows[0];
    if (!existing) {
      await client.query("ROLLBACK");
      return null;
    }

    const targetRows = await client.query<EmailContactRow>(
      `SELECT email, display_name, use_count, last_used_at
       FROM email_contacts
       WHERE lower(email) = $1
       FOR UPDATE`,
      [next]
    );

    const target = targetRows.rows[0];

    if (target) {
      const mergedDisplayName = nextDisplayName ?? target.display_name ?? existing.display_name ?? null;
      const mergedUseCount = Math.max(target.use_count, 0) + Math.max(existing.use_count, 0);
      const mergedLastUsedAt =
        target.last_used_at && existing.last_used_at
          ? target.last_used_at >= existing.last_used_at
            ? target.last_used_at
            : existing.last_used_at
          : target.last_used_at ?? existing.last_used_at;

      await client.query(
        `UPDATE email_contacts
         SET display_name = $2,
             use_count = $3,
             last_used_at = $4,
             updated_at = NOW()
         WHERE lower(email) = $1`,
        [next, mergedDisplayName, mergedUseCount, mergedLastUsedAt]
      );

      await client.query(`DELETE FROM email_contacts WHERE lower(email) = $1`, [previous]);
    } else {
      await client.query(
        `UPDATE email_contacts
         SET email = $2,
             display_name = $3,
             updated_at = NOW()
         WHERE lower(email) = $1`,
        [previous, next, nextDisplayName]
      );
    }

    const updatedRows = await client.query<EmailContactRow>(
      `SELECT email, display_name, use_count, last_used_at
       FROM email_contacts
       WHERE lower(email) = $1`,
      [next]
    );

    await client.query("COMMIT");

    const updated = updatedRows.rows[0];
    return updated
      ? {
          email: updated.email,
          displayName: updated.display_name,
          source: "recent",
          useCount: updated.use_count,
          lastUsedAt: updated.last_used_at,
        }
      : null;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteEmailContact(email: string): Promise<boolean> {
  await ensureTable();

  const normalized = cleanStoredEmail(email);
  if (!normalized) return false;

  const rows = await query<{ email: string }>(
    `DELETE FROM email_contacts
     WHERE lower(email) = $1
     RETURNING email`,
    [normalized]
  );

  return rows.length > 0;
}
