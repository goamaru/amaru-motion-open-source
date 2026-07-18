import { htmlToPlainText } from "./email-format";
import type { ProposedTime } from "./types";

const SCHEDULING_LANGUAGE =
  /\b(available|availability|calendar|call|hold|meet|meeting|reserve|schedule|slot|time works|works for you)\b/i;
const DATE_OR_TIME_LANGUAGE =
  /\b(today|tomorrow|next week|(?:mon|tues?|wednes|thurs?|fri|satur|sun)day|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}|\d{1,2}[\/-]\d{1,2}(?:[\/-]\d{2,4})?|\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/i;

export interface HoldExtraction {
  slots: ProposedTime[];
  note: string;
}

export interface ParsedRecipient {
  name: string;
  email: string;
}

export function extractNewestAuthoredText(body: string): string {
  const plain = htmlToPlainText(body);
  const quotedStart = plain.search(
    /\n(?:On .+ wrote:|[- ]*Forwarded message[- ]*|From:\s.+\nSent:|_{5,})/i
  );
  return (quotedStart >= 0 ? plain.slice(0, quotedStart) : plain).trim();
}

export function looksLikeHoldCandidate(subject: string, body: string): boolean {
  const text = `${subject}\n${extractNewestAuthoredText(body)}`;
  return SCHEDULING_LANGUAGE.test(text) && DATE_OR_TIME_LANGUAGE.test(text);
}

export function parseFirstRecipient(toHeader: string): ParsedRecipient {
  const first = toHeader.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)[0]?.trim() ?? "";
  const angleMatch = first.match(/^"?([^"<]*)"?\s*<([^>]+)>/);
  const email = (angleMatch?.[2] ?? first.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] ?? "").trim();
  const displayName = angleMatch?.[1]?.trim();
  const localName = email.split("@")[0]?.replace(/[._-]+/g, " ").trim();

  return {
    email,
    name: displayName || localName || "Prospect",
  };
}

function extractJsonObject(value: string): string | null {
  const fenced = value.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim();
  const source = fenced || value.trim();
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");
  return start >= 0 && end > start ? source.slice(start, end + 1) : null;
}

export function parseHoldExtraction(
  value: string,
  now = new Date()
): HoldExtraction {
  const json = extractJsonObject(value);
  if (!json) return { slots: [], note: "" };

  try {
    const parsed = JSON.parse(json) as {
      slots?: Array<{ start?: unknown; end?: unknown }>;
      note?: unknown;
    };
    const nowMs = now.getTime();
    const latestAllowed = nowMs + 180 * 24 * 60 * 60 * 1000;
    const seen = new Set<string>();
    const slots: ProposedTime[] = [];

    for (const slot of parsed.slots ?? []) {
      if (typeof slot.start !== "string" || typeof slot.end !== "string") continue;
      const startMs = Date.parse(slot.start);
      const endMs = Date.parse(slot.end);
      const durationMs = endMs - startMs;
      if (
        !Number.isFinite(startMs) ||
        !Number.isFinite(endMs) ||
        startMs <= nowMs ||
        startMs > latestAllowed ||
        durationMs < 15 * 60 * 1000 ||
        durationMs > 8 * 60 * 60 * 1000
      ) {
        continue;
      }
      const key = `${startMs}:${endMs}`;
      if (seen.has(key)) continue;
      seen.add(key);
      slots.push({ start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() });
    }

    return {
      slots: slots.slice(0, 6),
      note: typeof parsed.note === "string" ? parsed.note.trim().slice(0, 240) : "",
    };
  } catch {
    return { slots: [], note: "" };
  }
}

export function buildHoldExtractionPrompt(input: {
  subject: string;
  body: string;
  sentAt: string;
  now: Date;
  timeZone: string;
}): string {
  return `You detect calendar holds in SENT email. A hold is a future date and time that the sender explicitly offered, promised to reserve, or said they placed on hold.\n\nRules:\n- Inspect only the sender's newest authored text. Ignore quoted history and signatures.\n- Do not invent availability or infer a time from a vague request to schedule.\n- Return no slots unless both a future date and a start time are explicit.\n- If an end time is absent, use a 30-minute duration.\n- Resolve relative dates from the sent timestamp, in ${input.timeZone}.\n- Return strict JSON only: {"slots":[{"start":"ISO-8601 with offset","end":"ISO-8601 with offset"}],"note":"short reason"}.\n\nCurrent time: ${input.now.toISOString()}\nSent: ${input.sentAt}\nSubject: ${input.subject}\nNewest authored text:\n${extractNewestAuthoredText(input.body).slice(0, 12_000)}`;
}
