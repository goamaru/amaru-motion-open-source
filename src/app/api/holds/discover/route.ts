import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { completeAssistantText } from "@/lib/assistant-provider";
import { query, queryOne } from "@/lib/db";
import { createEvent, deleteEvent } from "@/lib/google-calendar";
import { listRecentSentMessages } from "@/lib/google-gmail";
import {
  buildHoldExtractionPrompt,
  looksLikeHoldCandidate,
  parseFirstRecipient,
  parseHoldExtraction,
} from "@/lib/hold-discovery";
import { getSetting, setSetting } from "@/lib/settings";
import type { Hold, ProposedTime } from "@/lib/types";

const LAST_SCAN_KEY = "hold_discovery_last_scanned_at";
const DEFAULT_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

async function ensureDiscoveryColumns(): Promise<void> {
  await query(`
    ALTER TABLE holds
      ADD COLUMN IF NOT EXISTS source_message_id TEXT,
      ADD COLUMN IF NOT EXISTS source_thread_id TEXT,
      ADD COLUMN IF NOT EXISTS source_subject TEXT
  `);
  await query(`
    CREATE UNIQUE INDEX IF NOT EXISTS holds_source_message_id_unique
      ON holds (source_message_id)
      WHERE source_message_id IS NOT NULL
  `);
}

function validScanStart(value: string, fallback: Date): Date {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

export async function POST() {
  const authError = await requireAuth();
  if (authError) return authError;

  const scanStartedAt = new Date();
  const fallback = new Date(scanStartedAt.getTime() - DEFAULT_LOOKBACK_MS);

  try {
    await ensureDiscoveryColumns();
    const lastScannedValue = await getSetting(LAST_SCAN_KEY, fallback.toISOString());
    const lastScannedAt = validScanStart(lastScannedValue, fallback);
    const messages = await listRecentSentMessages(lastScannedAt, 30);
    let candidates = 0;
    let created = 0;
    let slotsCreated = 0;

    for (const message of messages) {
      const existing = await queryOne<{ id: string }>(
        `SELECT id FROM holds WHERE source_message_id = $1`,
        [message.id]
      );
      if (existing || !looksLikeHoldCandidate(message.subject, message.body)) continue;
      candidates += 1;

      const sentAt = message.date || scanStartedAt.toISOString();
      const response = await completeAssistantText([
        {
          role: "system",
          content: "You are a precise scheduling extraction service. Output valid JSON only.",
        },
        {
          role: "user",
          content: buildHoldExtractionPrompt({
            subject: message.subject,
            body: message.body,
            sentAt,
            now: scanStartedAt,
            timeZone: "America/New_York",
          }),
        },
      ]);
      const extraction = parseHoldExtraction(response, scanStartedAt);
      if (extraction.slots.length === 0) continue;

      const recipient = parseFirstRecipient(message.to);
      const eventIds: string[] = [];
      const proposedTimes: ProposedTime[] = [];

      try {
        for (const slot of extraction.slots) {
          const event = await createEvent({
            summary: `HOLD: ${recipient.name}`,
            description: [
              `Automatically found in sent email: ${message.subject || "(No subject)"}`,
              recipient.email ? `Recipient: ${recipient.email}` : "",
              extraction.note,
              `Source: https://mail.google.com/mail/u/0/#sent/${message.threadId}`,
            ].filter(Boolean).join("\n"),
            start: { dateTime: slot.start },
            end: { dateTime: slot.end },
            colorId: "5",
            status: "tentative",
            transparency: "opaque",
          });
          if (!event.id) throw new Error("Google Calendar did not return an event ID");
          eventIds.push(event.id);
          proposedTimes.push({ ...slot, google_event_id: event.id });
        }

        const expiresAt = proposedTimes
          .map((slot) => Date.parse(slot.start))
          .filter(Number.isFinite)
          .sort((a, b) => a - b)[0];

        const inserted = await query<Hold>(
          `INSERT INTO holds (
             prospect_name, prospect_email, proposed_times, google_event_ids,
             outreach_channel, message_draft, expires_at,
             source_message_id, source_thread_id, source_subject
           ) VALUES ($1, $2, $3, $4, 'email', $5, $6, $7, $8, $9)
           ON CONFLICT (source_message_id) WHERE source_message_id IS NOT NULL DO NOTHING
           RETURNING *`,
          [
            recipient.name,
            recipient.email || null,
            JSON.stringify(proposedTimes),
            eventIds,
            extraction.note || `Found in sent email: ${message.subject}`,
            expiresAt ? new Date(expiresAt).toISOString() : null,
            message.id,
            message.threadId,
            message.subject || null,
          ]
        );
        if (inserted.length === 0) {
          await Promise.allSettled(eventIds.map((id) => deleteEvent(id)));
          continue;
        }
        created += 1;
        slotsCreated += proposedTimes.length;
      } catch (error) {
        await Promise.allSettled(eventIds.map((id) => deleteEvent(id)));
        throw error;
      }
    }

    await setSetting(LAST_SCAN_KEY, scanStartedAt.toISOString());
    return NextResponse.json({
      scanned: messages.length,
      candidates,
      created,
      slotsCreated,
      scannedAt: scanStartedAt.toISOString(),
    });
  } catch (error) {
    console.error("[holds/discover] scan failed:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "AI hold discovery failed" },
      { status: 503 }
    );
  }
}
