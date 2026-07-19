"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmailBody } from "@/components/email/email-body";
import { EmailRichTextEditor } from "@/components/email-rich-text-editor";
import { RecipientInput } from "@/components/recipient-input";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Download,
  FileEdit,
  FileText,
  Inbox,
  Mail,
  Paperclip,
  Printer,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { labelDotColor } from "@/lib/email-inbox-helpers";
import { htmlToPlainText, parseMailtoLink, plainTextToHtml } from "@/lib/email-format";
import { sanitizeEmailHtmlForDisplay } from "@/lib/email-html";
import { MAX_BULK_EMAIL_TARGETS } from "@/lib/email-bulk-actions";
import { DEFAULT_SIGNATURE, loadSignature, saveSignature } from "@/lib/email-signature";
import { cn } from "@/lib/utils";
import { FolderMenu } from "@/components/email/folder-menu";
import { EmailListPane } from "@/components/email/email-list-pane";
import { ReadingPane, type ReadingPaneMessage } from "@/components/email/reading-pane";
import { TasksPopover } from "@/components/email/tasks-popover";
import { HubSpotPopover } from "@/components/email/hubspot-popover";
import type { EmailOutboxItem as ScheduledEmail } from "@/lib/types";
import type { HubSpotContactProfile } from "@/lib/hubspot";

/* ─── Types ──────────────────────────────────────────── */

interface InboxMessage {
  id: string;
  threadId: string;
  from: string;
  to: string;
  subject: string;
  snippet: string;
  date: string;
  isRead: boolean;
  isStarred?: boolean;
  labels?: string[];
  snoozeState?: "active" | "due";
  snoozedUntil?: string;
}

interface FullMessage extends InboxMessage {
  body: string;
  messageId?: string; // raw Message-ID header (for inReplyTo / references)
  cc?: string;
  attachments: Array<{
    attachmentId: string;
    filename: string;
    mimeType: string;
    size: number;
    contentId?: string;
  }>;
}

interface GmailLabel {
  id: string;
  name: string;
  type: string;
  /** Set only when the user has chosen a colour for the label in Gmail. */
  color?: string;
}

type GmailTab = "all" | "primary" | "social" | "promotions" | "updates";
type GmailFolder = "inbox" | "starred" | "sent" | "drafts" | "trash" | "important" | "all";
type ComposeMode = "idle" | "reply" | "reply-all" | "forward" | "compose";
type AiDraftMode = "new" | "reply" | "forward";
type CalendarInviteResponseStatus = "accepted" | "tentative" | "declined";
type MoveDestinationType = "system" | "label";
type EmailActionScope = "message" | "thread";
type EmailActionName =
  | "star"
  | "unstar"
  | "archive"
  | "trash"
  | "untrash"
  | "read"
  | "unread"
  | "move";

interface MoveDestination {
  id: string;
  name: string;
  type: MoveDestinationType;
}

interface EmailActionTarget {
  messageId: string;
  threadId: string;
  subject: string;
  scope: EmailActionScope;
  isRead?: boolean;
  isStarred?: boolean;
}

interface UndoState {
  label: string;
  targets: EmailActionTarget[];
  action: EmailActionName;
  bulk?: boolean;
  addLabelIds?: string[];
  removeLabelIds?: string[];
}

function getDefaultAiDraftPrompt(mode: AiDraftMode): string {
  switch (mode) {
    case "forward":
      return "Write a brief forwarding note explaining why this is being shared.";
    case "new":
      return "Draft a professional email. Keep it clear, direct, and concise.";
    case "reply":
    default:
      return "Draft a professional reply. Match the tone of the original.";
  }
}

interface CalendarInviteAction {
  calendarId?: string;
  eventId: string;
  responseStatus: CalendarInviteResponseStatus;
}

interface SnoozeOption {
  id: string;
  label: string;
  until: Date;
  description: string;
}

const GMAIL_FOLDERS: { value: GmailFolder; label: string; icon: typeof Inbox }[] = [
  { value: "inbox", label: "Inbox", icon: Inbox },
  { value: "all", label: "All Mail", icon: Mail },
  { value: "starred", label: "Starred", icon: Star },
  { value: "sent", label: "Sent", icon: Send },
  { value: "drafts", label: "Drafts", icon: FileEdit },
  { value: "important", label: "Important", icon: ShieldAlert },
  { value: "trash", label: "Trash", icon: Trash2 },
];
const GMAIL_CATEGORY_LABELS: Record<GmailTab, string> = {
  all: "Inbox",
  primary: "Primary",
  social: "Social",
  promotions: "Promotions",
  updates: "Updates",
};

const SEND_DELAY_SECONDS = 60;
const OUTBOX_POLL_MS = 1_000;
const INBOX_AUTO_REFRESH_MS = 60_000;
const SYSTEM_MOVE_DESTINATIONS: MoveDestination[] = [
  { id: "INBOX", name: "Inbox", type: "system" },
  { id: "STARRED", name: "Starred", type: "system" },
  { id: "IMPORTANT", name: "Important", type: "system" },
];
const UNDO_VISIBILITY_MS = 12_000;
const MAX_CLIENT_ATTACHMENT_BYTES = 18 * 1024 * 1024;
const SYSTEM_LABEL_NAMES: Record<string, string> = {
  INBOX: "Inbox",
  STARRED: "Starred",
  IMPORTANT: "Important",
  SENT: "Sent",
  DRAFT: "Drafts",
  TRASH: "Trash",
};
const HIDDEN_LABEL_IDS = new Set([
  "UNREAD",
  "CATEGORY_PERSONAL",
  "CATEGORY_SOCIAL",
  "CATEGORY_PROMOTIONS",
  "CATEGORY_UPDATES",
]);

const ROW_LABEL_BADGE_LIMIT = 2;

function isCustomLabelId(labelId: string): boolean {
  if (HIDDEN_LABEL_IDS.has(labelId)) return false;
  if (labelId in SYSTEM_LABEL_NAMES) return false;
  return true;
}

function getRowLabelBadges(
  labelIds: string[] | undefined,
  labelNameById: Map<string, string>
): string[] {
  if (!labelIds?.length) return [];
  const out: string[] = [];
  for (const id of labelIds) {
    if (!isCustomLabelId(id)) continue;
    const name = labelNameById.get(id);
    if (!name) continue;
    out.push(name);
    if (out.length >= ROW_LABEL_BADGE_LIMIT) break;
  }
  return out;
}
const SEARCH_OPERATORS: Array<{ label: string; insert: string }> = [
  { label: "from:", insert: "from:" },
  { label: "to:", insert: "to:" },
  { label: "subject:", insert: "subject:" },
  { label: "has:attachment", insert: "has:attachment " },
  { label: "is:unread", insert: "is:unread " },
  { label: "is:starred", insert: "is:starred " },
  { label: "newer_than:7d", insert: "newer_than:7d " },
];
const INBOX_MESSAGE_PREFETCH_COUNT = 16;
const INBOX_THREAD_PREFETCH_COUNT = 8;
const THREAD_HISTORY_PREVIEW_COUNT = 4;

/* ─── Inline Composer Draft Autosave ────────────────── */

const INLINE_DRAFT_STORAGE_PREFIX = "amaru-motion-email-inline-draft:";
const INLINE_DRAFT_SAVE_DEBOUNCE_MS = 500;

interface InlineDraftSnapshot {
  to: string;
  cc: string;
  subject: string;
  body: string;
  updatedAt: number;
}

function loadInlineDraft(key: string): InlineDraftSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(INLINE_DRAFT_STORAGE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<InlineDraftSnapshot> | null;
    if (!parsed || typeof parsed.body !== "string") return null;
    return {
      to: typeof parsed.to === "string" ? parsed.to : "",
      cc: typeof parsed.cc === "string" ? parsed.cc : "",
      subject: typeof parsed.subject === "string" ? parsed.subject : "",
      body: parsed.body,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

function saveInlineDraft(
  key: string,
  snapshot: Omit<InlineDraftSnapshot, "updatedAt">
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      INLINE_DRAFT_STORAGE_PREFIX + key,
      JSON.stringify({ ...snapshot, updatedAt: Date.now() })
    );
  } catch {
    // localStorage unavailable or quota exceeded — non-fatal
  }
}

function clearInlineDraft(key: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(INLINE_DRAFT_STORAGE_PREFIX + key);
  } catch {
    // localStorage unavailable — non-fatal
  }
}

/* ─── Signature ──────────────────────────────────────── */
// SIGNATURE_STORAGE_KEY / DEFAULT_SIGNATURE / loadSignature / saveSignature
// now live in @/lib/email-signature (shared with the Settings screen's
// Signature row) — imported above.

/** Append signature below body using RFC 3676 delimiter. */
function withSignature(body: string, signature: string): string {
  if (!signature.trim()) return body;
  return `${body}\n\n-- \n${signature}`;
}

function initialComposerBody(signature: string): string {
  if (!signature.trim()) return "";
  return `<p><br/></p><p><br/></p><p><br/></p>${plainTextToHtml(`-- \n${signature}`)}`;
}

function buildReplyQuoteText(message: FullMessage): string {
  const sourceText = (message.body ? htmlToPlainText(message.body) : message.snippet)
    .replace(/\r/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!sourceText) return "";

  return sourceText
    .split("\n")
    .map((line) => `> ${line.trimEnd()}`)
    .join("\n")
    .trim();
}

function buildReplyComposerBody(message: FullMessage, signature: string): string {
  const quoteText = buildReplyQuoteText(message);
  const quoteHeader = message.date.trim()
    ? `On ${message.date}, ${message.from} wrote:`
    : `${message.from} wrote:`;

  return [
    "<p><br/></p><p><br/></p><p><br/></p>",
    signature.trim() ? plainTextToHtml(`-- \n${signature}`) : "",
    quoteText ? `<p><br/></p>${plainTextToHtml(`${quoteHeader}\n${quoteText}`)}` : "",
  ].join("");
}

/* ─── Helpers ────────────────────────────────────────── */

function formatSender(from: string): string {
  const match = from.match(/^"?([^"<]+)"?\s*</);
  if (match) return match[1].trim();
  return from.split("@")[0];
}

function extractEmail(from: string): string {
  const match = from.match(/<([^>]+)>/);
  if (match) return match[1];
  return from;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeDownloadFilename(value: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return normalized || "email";
}

function toDateTimeLocalValue(date: Date): string {
  const offsetMs = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
}

function parseDateTimeLocalValue(value: string): Date | null {
  if (!value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatSnoozeTimestamp(value: Date | string): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) {
    return typeof value === "string" ? value : "";
  }

  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function buildQuickSnoozeOptions(now = new Date()): SnoozeOption[] {
  const laterToday = new Date(now);
  laterToday.setHours(18, 0, 0, 0);
  if (laterToday <= now) {
    laterToday.setDate(laterToday.getDate() + 1);
    laterToday.setHours(8, 0, 0, 0);
  }

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 0, 0, 0);

  const weekend = new Date(now);
  const weekendOffset = (() => {
    const day = weekend.getDay();
    const delta = (6 - day + 7) % 7;
    return delta === 0 && weekend.getHours() >= 9 ? 7 : delta;
  })();
  weekend.setDate(weekend.getDate() + weekendOffset);
  weekend.setHours(9, 0, 0, 0);

  const nextWeek = new Date(now);
  let daysUntilMonday = (8 - nextWeek.getDay()) % 7;
  if (daysUntilMonday === 0) daysUntilMonday = 7;
  nextWeek.setDate(nextWeek.getDate() + daysUntilMonday);
  nextWeek.setHours(8, 0, 0, 0);

  return [
    {
      id: "later-today",
      label:
        laterToday.toDateString() === now.toDateString()
          ? "Later today"
          : "Tomorrow morning",
      until: laterToday,
      description: formatSnoozeTimestamp(laterToday),
    },
    {
      id: "tomorrow",
      label: "Tomorrow",
      until: tomorrow,
      description: formatSnoozeTimestamp(tomorrow),
    },
    {
      id: "weekend",
      label: "This weekend",
      until: weekend,
      description: formatSnoozeTimestamp(weekend),
    },
    {
      id: "next-week",
      label: "Next week",
      until: nextWeek,
      description: formatSnoozeTimestamp(nextWeek),
    },
  ];
}

function buildPrintableEmailDocument(message: FullMessage, bodyHtml: string): string {
  const ccRow = message.cc
    ? `<div class="meta-row"><strong>Cc</strong><span>${escapeHtml(message.cc)}</span></div>`
    : "";
  const attachments = message.attachments.length
    ? `
      <section class="attachments">
        <h2>Attachments</h2>
        <ul>
          ${message.attachments
            .map(
              (attachment) =>
                `<li>${escapeHtml(attachment.filename)} <span>${escapeHtml(formatAttachmentSize(attachment.size))}</span></li>`
            )
            .join("")}
        </ul>
      </section>
    `
    : "";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(message.subject || "(No subject)")}</title>
    <style>
      body {
        margin: 0;
        padding: 32px;
        color: #111827;
        font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background: #ffffff;
      }
      main {
        max-width: 820px;
        margin: 0 auto;
      }
      h1 {
        margin: 0 0 24px;
        font-size: 28px;
        line-height: 1.2;
      }
      .meta {
        margin-bottom: 24px;
        padding: 16px 18px;
        border: 1px solid #e5e7eb;
        border-radius: 16px;
        background: #f9fafb;
      }
      .meta-row {
        display: grid;
        grid-template-columns: 72px 1fr;
        gap: 12px;
        font-size: 14px;
        line-height: 1.5;
      }
      .meta-row + .meta-row {
        margin-top: 8px;
      }
      .meta-row strong {
        color: #4b5563;
      }
      .body {
        font-size: 15px;
        line-height: 1.65;
      }
      .body img {
        max-width: 100%;
        height: auto;
      }
      .body table {
        max-width: 100%;
      }
      .attachments {
        margin-top: 28px;
        padding-top: 20px;
        border-top: 1px solid #e5e7eb;
      }
      .attachments h2 {
        margin: 0 0 12px;
        font-size: 16px;
      }
      .attachments ul {
        margin: 0;
        padding-left: 20px;
      }
      .attachments li + li {
        margin-top: 6px;
      }
      .attachments span {
        color: #6b7280;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapeHtml(message.subject || "(No subject)")}</h1>
      <section class="meta">
        <div class="meta-row"><strong>From</strong><span>${escapeHtml(message.from)}</span></div>
        <div class="meta-row"><strong>To</strong><span>${escapeHtml(message.to || "—")}</span></div>
        ${ccRow}
        <div class="meta-row"><strong>Date</strong><span>${escapeHtml(message.date)}</span></div>
      </section>
      <section class="body">${bodyHtml || "<p>No content</p>"}</section>
      ${attachments}
    </main>
  </body>
</html>`;
}

function splitAddressHeader(value: string): string[] {
  if (!value.trim()) return [];

  const addresses: string[] = [];
  let current = "";
  let inQuotes = false;
  let angleDepth = 0;

  for (let i = 0; i < value.length; i += 1) {
    const character = value[i];
    const previous = value[i - 1];

    if (character === '"' && previous !== "\\") {
      inQuotes = !inQuotes;
    } else if (character === "<" && !inQuotes) {
      angleDepth += 1;
    } else if (character === ">" && !inQuotes && angleDepth > 0) {
      angleDepth -= 1;
    }

    if (character === "," && !inQuotes && angleDepth === 0) {
      const address = current.trim();
      if (address) addresses.push(address);
      current = "";
      continue;
    }

    current += character;
  }

  const finalAddress = current.trim();
  if (finalAddress) addresses.push(finalAddress);

  return addresses;
}

function dedupeAddressHeader(values: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];

  for (const value of values) {
    const normalizedEmail = extractEmail(value).trim().toLowerCase();
    if (!normalizedEmail || seen.has(normalizedEmail)) continue;
    seen.add(normalizedEmail);
    unique.push(value.trim());
  }

  return unique;
}

function buildReplyAllRecipients(message: FullMessage): { to: string; cc: string } {
  const fromAddresses = splitAddressHeader(message.from);
  const toAddresses = splitAddressHeader(message.to);
  const ccAddresses = splitAddressHeader(message.cc ?? "");

  const to = dedupeAddressHeader([...fromAddresses, ...toAddresses]).join(", ");
  const cc = dedupeAddressHeader(
    ccAddresses.filter((address) => {
      const normalized = extractEmail(address).trim().toLowerCase();
      return !fromAddresses.some(
        (fromAddress) =>
          extractEmail(fromAddress).trim().toLowerCase() === normalized
      );
    })
  ).join(", ");

  return { to, cc };
}

function formatDate(dateStr: string): string {
  try {
    const d = new Date(dateStr);
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    if (isToday) {
      return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    }
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  } catch {
    return dateStr;
  }
}

/* ─── HubSpot popover summary formatting ──────────────────
   hubspot-sidebar.tsx (now superseded by HubSpotPopover, Task 8) kept local
   copies of these same three formatters rather than exporting them; these
   mirror that logic exactly, used only to build the popover's pre-formatted
   `deal` summary (stage/amount/lifecycle/lastActivity strings — see
   HubSpotPopoverProps). */
function formatHubSpotCurrency(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
}

function formatHubSpotLifecycleStage(stage: string): string {
  const map: Record<string, string> = {
    subscriber: "Subscriber",
    lead: "Lead",
    marketingqualifiedlead: "MQL",
    salesqualifiedlead: "SQL",
    opportunity: "Opportunity",
    customer: "Customer",
    evangelist: "Evangelist",
    other: "Other",
  };
  return map[stage?.toLowerCase()] ?? stage;
}

function formatHubSpotRelativeDate(dateStr: string): string {
  const d = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function normalizeSearchText(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function tokenizeSearchText(value: string): string[] {
  const normalized = normalizeSearchText(value);
  return normalized ? normalized.split(/\s+/) : [];
}

function getSearchMatchScore(candidate: string, query: string): number | null {
  const normalizedCandidate = normalizeSearchText(candidate);
  const normalizedQuery = normalizeSearchText(query);

  if (!normalizedCandidate || !normalizedQuery) return null;
  if (normalizedCandidate === normalizedQuery) return 0;

  const substringIndex = normalizedCandidate.indexOf(normalizedQuery);
  if (substringIndex !== -1) {
    return 10 + substringIndex;
  }

  const candidateTokens = tokenizeSearchText(candidate);
  const queryTokens = tokenizeSearchText(query);
  if (!candidateTokens.length || !queryTokens.length) return null;

  let searchStart = 0;
  let distance = 0;

  for (const token of queryTokens) {
    let matchedIndex = -1;
    for (let i = searchStart; i < candidateTokens.length; i += 1) {
      if (candidateTokens[i].startsWith(token)) {
        matchedIndex = i;
        break;
      }
    }

    if (matchedIndex === -1) {
      return null;
    }

    distance += matchedIndex - searchStart;
    searchStart = matchedIndex + 1;
  }

  return 100 + distance;
}

function formatSendDelayStatus(item: ScheduledEmail, nowMs: number): string {
  if (item.status === "failed") {
    const attemptNote =
      item.attempts > 1 ? ` (${item.attempts} attempts)` : "";
    return item.lastError
      ? `Send failed${attemptNote}: ${item.lastError}`
      : `Send failed${attemptNote}`;
  }

  if (item.status === "sending") {
    return "Sending now...";
  }

  if (item.nextRetryAt) {
    const retryInMs = new Date(item.nextRetryAt).getTime() - nowMs;
    if (retryInMs > 0) {
      const attemptNote =
        item.attempts > 0 ? ` (attempt ${item.attempts} failed)` : "";
      return `Retrying in ${formatRetryCountdown(retryInMs)}${attemptNote}${
        item.lastError ? ` — ${item.lastError}` : ""
      }`;
    }
  }

  const diffMs = new Date(item.sendAt).getTime() - nowMs;
  if (diffMs <= 0) return "Sending now...";

  return `Sending in ${Math.ceil(diffMs / 1000)}s`;
}

function formatRetryCountdown(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.ceil(minutes / 60);
  return `${hours}h`;
}

function formatAttachmentSize(size: number): string {
  if (size >= 1024 * 1024) {
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.ceil(size / 1024)} KB`;
}

function attachmentKey(file: Pick<File, "name" | "size" | "lastModified">): string {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

function mergeAttachments(current: File[], next: File[]): File[] {
  const merged = [...current];
  const seen = new Set(current.map((file) => attachmentKey(file)));

  for (const file of next) {
    const key = attachmentKey(file);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(file);
  }

  return merged;
}

function buildEmailFormData(input: {
  to: string;
  subject: string;
  body: string;
  htmlBody?: string;
  cc?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  mode: "new" | "reply" | "reply-all" | "forward";
  delaySeconds?: number;
  attachments: File[];
}): FormData {
  const formData = new FormData();
  formData.set("to", input.to);
  formData.set("subject", input.subject);
  formData.set("body", input.body);
  if (input.htmlBody) formData.set("htmlBody", input.htmlBody);
  if (input.cc) formData.set("cc", input.cc);
  if (input.threadId) formData.set("threadId", input.threadId);
  if (input.inReplyTo) formData.set("inReplyTo", input.inReplyTo);
  if (input.references) formData.set("references", input.references);
  formData.set("mode", input.mode);
  if (typeof input.delaySeconds === "number") {
    formData.set("delaySeconds", String(input.delaySeconds));
  }

  input.attachments.forEach((file) => {
    formData.append("attachments", file, file.name);
  });

  return formData;
}

/** Strip HTML tags to get plain text for the forward body quote. */
function stripHtml(html: string): string {
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Build the References header for a reply: existing references + inReplyTo appended. */
function buildReferences(existingReferences: string | undefined, inReplyTo: string): string {
  if (!existingReferences) return inReplyTo;
  return `${existingReferences} ${inReplyTo}`.trim();
}

function decodeGoogleCalendarEid(
  eid: string
): { eventId: string; calendarId?: string } | null {
  try {
    const normalized = eid.replace(/-/g, "+").replace(/_/g, "/");
    const paddingLength = (4 - (normalized.length % 4)) % 4;
    const padded = `${normalized}${"=".repeat(paddingLength)}`;
    const decoded = window.atob(padded);
    const [eventId, calendarId] = decoded.split(" ");

    if (!eventId) return null;

    return {
      eventId,
      calendarId: calendarId?.trim() || undefined,
    };
  } catch {
    return null;
  }
}

function mapGoogleInviteResponseCode(
  rst: string | null
): CalendarInviteResponseStatus | null {
  switch (rst) {
    case "1":
      return "accepted";
    case "2":
      return "tentative";
    case "3":
      return "declined";
    default:
      return null;
  }
}

function parseGoogleCalendarInviteAction(
  href: string
): CalendarInviteAction | null {
  try {
    const url = new URL(href, window.location.origin);
    const hostname = url.hostname.toLowerCase();
    const isGoogleCalendarHost =
      hostname === "calendar.google.com" ||
      hostname === "www.google.com" ||
      hostname === "google.com";

    if (!isGoogleCalendarHost) return null;
    if (url.searchParams.get("action")?.toUpperCase() !== "RESPOND") {
      return null;
    }

    const responseStatus = mapGoogleInviteResponseCode(url.searchParams.get("rst"));
    const eid = url.searchParams.get("eid");
    if (!responseStatus || !eid) return null;

    const decoded = decodeGoogleCalendarEid(eid);
    if (!decoded) return null;

    return {
      calendarId: decoded.calendarId,
      eventId: decoded.eventId,
      responseStatus,
    };
  } catch {
    return null;
  }
}

function extractCalendarInviteActions(html: string): CalendarInviteAction[] {
  if (typeof window === "undefined" || !html) return [];

  const doc = new window.DOMParser().parseFromString(html, "text/html");
  const actionsByStatus = new Map<
    CalendarInviteResponseStatus,
    CalendarInviteAction
  >();

  doc.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((anchor) => {
    const action = parseGoogleCalendarInviteAction(anchor.href);
    if (action && !actionsByStatus.has(action.responseStatus)) {
      actionsByStatus.set(action.responseStatus, action);
    }
  });

  return ["accepted", "tentative", "declined"]
    .map((status) => actionsByStatus.get(status as CalendarInviteResponseStatus))
    .filter((action): action is CalendarInviteAction => Boolean(action));
}

function inviteResponseLabel(status: CalendarInviteResponseStatus): string {
  switch (status) {
    case "accepted":
      return "Yes";
    case "tentative":
      return "Maybe";
    case "declined":
      return "No";
  }
}

function inviteResponsePastTense(status: CalendarInviteResponseStatus): string {
  switch (status) {
    case "accepted":
      return "accepted";
    case "tentative":
      return "marked tentative";
    case "declined":
      return "declined";
  }
}

/* ─── Component ──────────────────────────────────────── */

export function EmailInbox() {
  // Signed-in address, for the reading pane's "to me" vs. "to <name>" line
  // (ReadingPane's formatToLine needs this boolean; the component itself has
  // no other notion of "who am I" today).
  const { data: session } = useSession();
  const myEmail = session?.user?.email ?? "";

  const [messages, setMessages] = useState<InboxMessage[]>([]);
  const [labels, setLabels] = useState<GmailLabel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [requiresGoogleReconnect, setRequiresGoogleReconnect] = useState(false);
  const [reconnectingGoogle, setReconnectingGoogle] = useState(false);
  // Gmail's main Inbox is its Primary category; keep the merged All view as an
  // explicit choice instead of flattening Updates/Promotions into the default.
  const [activeTab, setActiveTab] = useState<GmailTab>("primary");
  const [activeFolder, setActiveFolder] = useState<GmailFolder>("inbox");
  const [activeLabelId, setActiveLabelId] = useState<string | null>(null);
  const [suppressedMessageIds, setSuppressedMessageIds] = useState<string[]>([]);
  const [suppressedThreadIds, setSuppressedThreadIds] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [listFilter, setListFilter] = useState<"all" | "unread" | "flagged">("all");
  const [searchFocused, setSearchFocused] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);
  const [nextPageToken, setNextPageToken] = useState<string | undefined>();
  const [nextSnoozeDueAt, setNextSnoozeDueAt] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [moveDialogMessage, setMoveDialogMessage] = useState<{
    messageId: string;
    threadId: string;
    subject: string;
    scope: EmailActionScope;
  } | null>(null);
  const [moveDialogQuery, setMoveDialogQuery] = useState("");
  const [moveDialogHighlightedIdx, setMoveDialogHighlightedIdx] = useState(0);
  const [moveDialogSelectedId, setMoveDialogSelectedId] = useState<string | null>(null);
  const [outboxItems, setOutboxItems] = useState<ScheduledEmail[]>([]);
  const [outboxActionLoading, setOutboxActionLoading] = useState<string | null>(null);
  const [outboxNow, setOutboxNow] = useState(() => Date.now());
  const [taskCreationState, setTaskCreationState] = useState<
    Record<string, "pending" | "done" | string>
  >({});
  const [undoState, setUndoState] = useState<UndoState | null>(null);
  const [undoLoading, setUndoLoading] = useState(false);
  const [selectedEmailIds, setSelectedEmailIds] = useState<string[]>([]);
  const [bulkActionLoading, setBulkActionLoading] = useState(false);

  // Expanded message
  const [expandedThreadId, setExpandedThreadId] = useState<string | null>(null);
  const [expandedRowMessageId, setExpandedRowMessageId] = useState<string | null>(null);
  const [expandedMessageId, setExpandedMessageId] = useState<string | null>(null);
  const [expandedMsg, setExpandedMsg] = useState<FullMessage | null>(null);
  const [loadingBody, setLoadingBody] = useState(false);

  // Thread view
  const [threadMessages, setThreadMessages] = useState<InboxMessage[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [threadHistoryExpanded, setThreadHistoryExpanded] = useState(false);
  const [showAllThreadHistory, setShowAllThreadHistory] = useState(false);

  // Reply / Compose state
  const [mode, setMode] = useState<ComposeMode>("idle");
  const [replyTo, setReplyTo] = useState("");
  const [replyCc, setReplyCc] = useState("");
  const [replySubject, setReplySubject] = useState("");
  const [replyBody, setReplyBody] = useState("");
  const [composerAttachments, setComposerAttachments] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<{ ok: boolean; message: string } | null>(null);

  // Pinned quick-reply card (kept separate from the composer's `replyBody`: this
  // one is the plain text the user types, not the composed HTML + signature +
  // quote that eventually goes out).
  const [quickReplyDraft, setQuickReplyDraft] = useState("");
  const [quickReplySending, setQuickReplySending] = useState(false);
  const [quickReplyResult, setQuickReplyResult] = useState<{ ok: boolean; message: string } | null>(
    null
  );
  const [hubspotConfigured, setHubspotConfigured] = useState(false);
  const [hubspotLogging, setHubspotLogging] = useState(false);
  const [hubspotResult, setHubspotResult] = useState<string | null>(null);
  // Owns the fetch hubspot-sidebar.tsx used to do internally — HubSpotPopover
  // (Task 8) is presentational, so the reading pane's parent fetches the
  // contact profile itself and hands the popover pre-shaped props.
  const [hubspotProfile, setHubspotProfile] = useState<HubSpotContactProfile | null>(null);
  // Nothing fails silently: a non-OK response or thrown/network error from the
  // profile fetch (or the create-contact POST below) lands here so the popover
  // can render a visibly-different "fetch failed" state instead of quietly
  // looking like "connected, no data".
  const [hubspotProfileError, setHubspotProfileError] = useState<string | null>(null);
  const [hubspotCreatingContact, setHubspotCreatingContact] = useState(false);
  const [lastSentEmail, setLastSentEmail] = useState<{ to: string; subject: string; body: string } | null>(null);
  const [snoozeLoading, setSnoozeLoading] = useState(false);
  const [customSnoozeOpen, setCustomSnoozeOpen] = useState(false);
  const [customSnoozeValue, setCustomSnoozeValue] = useState(() =>
    toDateTimeLocalValue(buildQuickSnoozeOptions(new Date())[0].until)
  );
  const [originalDialogOpen, setOriginalDialogOpen] = useState(false);
  const [originalMessageId, setOriginalMessageId] = useState<string | null>(null);
  const [originalMessageSubject, setOriginalMessageSubject] = useState("");
  const [originalMessageRaw, setOriginalMessageRaw] = useState("");
  const [originalLoading, setOriginalLoading] = useState(false);
  const [originalError, setOriginalError] = useState<string | null>(null);
  const [inviteResponseLoading, setInviteResponseLoading] = useState<CalendarInviteResponseStatus | null>(null);
  const [inviteResponseResult, setInviteResponseResult] = useState<{ ok: boolean; message: string } | null>(null);
  // EmailListPane (Task 7 restyle): collapse of the message-list pane itself, and
  // open/close of the "Inbox ▾" FolderMenu dropdown, which is now the only surface
  // for folders/labels/categories/list-filter (old header bar + folder <nav> removed).
  const [emailListCollapsed, setEmailListCollapsed] = useState(false);
  const [folderMenuOpen, setFolderMenuOpen] = useState(false);

  // Threading metadata for send
  const [sendThreadId, setSendThreadId] = useState<string | undefined>(undefined);
  const [sendInReplyTo, setSendInReplyTo] = useState<string | undefined>(undefined);
  const [sendReferences, setSendReferences] = useState<string | undefined>(undefined);
  const [sendMode, setSendMode] = useState<"new" | "reply" | "reply-all" | "forward">("new");

  // AI draft
  const [aiDrafting, setAiDrafting] = useState(false);
  const [aiDraftError, setAiDraftError] = useState<string | null>(null);
  const [aiPromptOpen, setAiPromptOpen] = useState(false);
  const [aiPromptMode, setAiPromptMode] = useState<AiDraftMode>("reply");
  const [aiPromptValue, setAiPromptValue] = useState(() => getDefaultAiDraftPrompt("reply"));

  // Signature
  const [signature, setSignature] = useState<string>(DEFAULT_SIGNATURE);
  const [editingSignature, setEditingSignature] = useState(false);
  const [signatureDraft, setSignatureDraft] = useState("");

  // Keep refs current for async handlers
  const expandedMsgRef = useRef<FullMessage | null>(null);
  const messageCacheRef = useRef(new Map<string, FullMessage>());
  const threadSummaryCacheRef = useRef(new Map<string, InboxMessage[]>());
  const pendingMessageRequestsRef = useRef(new Map<string, Promise<FullMessage>>());
  const pendingThreadSummaryRequestsRef = useRef(
    new Map<string, Promise<InboxMessage[]>>()
  );
  const threadContextCacheRef = useRef(new Map<string, FullMessage[]>());
  const suppressedMessageIdsRef = useRef(new Set<string>());
  const suppressedThreadIdsRef = useRef(new Set<string>());
  const messageListRef = useRef<HTMLDivElement | null>(null);
  const messageRowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const folderTriggerRef = useRef<HTMLButtonElement | null>(null);
  const lastFiredPageTokenRef = useRef<string | null>(null);
  const expandedBodyRef = useRef<HTMLDivElement | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  const composerAttachmentsRef = useRef<File[]>([]);
  const threadRequestIdRef = useRef(0);
  const selectedMessageRequestIdRef = useRef(0);
  const outboxProcessInFlightRef = useRef(false);
  const emailCacheGenerationRef = useRef(0);

  const replyPlainBody = useMemo(() => htmlToPlainText(replyBody).trim(), [replyBody]);

  const draftKey = useMemo<string | null>(() => {
    if (mode === "idle") return null;
    if (sendThreadId) return `thread:${sendThreadId}:${sendMode}`;
    return `new:${sendMode}`;
  }, [mode, sendThreadId, sendMode]);

  const lastLoadedDraftKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!draftKey) {
      lastLoadedDraftKeyRef.current = null;
      return;
    }
    if (lastLoadedDraftKeyRef.current === draftKey) return;
    const saved = loadInlineDraft(draftKey);
    lastLoadedDraftKeyRef.current = draftKey;
    if (!saved) return;
    setReplyTo(saved.to);
    setReplyCc(saved.cc);
    setReplySubject(saved.subject);
    setReplyBody(saved.body);
  }, [draftKey]);

  useEffect(() => {
    if (!draftKey || lastLoadedDraftKeyRef.current !== draftKey) return;
    const id = window.setTimeout(() => {
      saveInlineDraft(draftKey, {
        to: replyTo,
        cc: replyCc,
        subject: replySubject,
        body: replyBody,
      });
    }, INLINE_DRAFT_SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [draftKey, replyTo, replyCc, replySubject, replyBody]);

  useEffect(() => {
    expandedMsgRef.current = expandedMsg;
    if (expandedMsg) {
      messageCacheRef.current.set(expandedMsg.id, expandedMsg);
    }
  }, [expandedMsg]);

  useEffect(() => {
    composerAttachmentsRef.current = composerAttachments;
  }, [composerAttachments]);

  const invalidateEmailCaches = useCallback(() => {
    emailCacheGenerationRef.current += 1;
    messageCacheRef.current.clear();
    threadSummaryCacheRef.current.clear();
    pendingMessageRequestsRef.current.clear();
    pendingThreadSummaryRequestsRef.current.clear();
    threadContextCacheRef.current.clear();
  }, []);

  useEffect(() => {
    suppressedMessageIdsRef.current = new Set(suppressedMessageIds);
  }, [suppressedMessageIds]);

  useEffect(() => {
    suppressedThreadIdsRef.current = new Set(suppressedThreadIds);
  }, [suppressedThreadIds]);

  const composerAttachmentBytes = useMemo(
    () => composerAttachments.reduce((sum, file) => sum + file.size, 0),
    [composerAttachments]
  );

  const scrollListToNode = useCallback((node: HTMLElement | null, behavior: ScrollBehavior = "smooth") => {
    const container = messageListRef.current;
    if (!container || !node) return;

    const containerRect = container.getBoundingClientRect();
    const nodeRect = node.getBoundingClientRect();
    const top = container.scrollTop + (nodeRect.top - containerRect.top) - 12;

    container.scrollTo({ top: Math.max(0, top), behavior });
  }, []);

  const fetchMessageDetail = useCallback(async (messageId: string): Promise<FullMessage> => {
    const cached = messageCacheRef.current.get(messageId);
    if (cached) return cached;

    const pending = pendingMessageRequestsRef.current.get(messageId);
    if (pending) return pending;
    const cacheGeneration = emailCacheGenerationRef.current;

    const request = fetch(`/api/email/${messageId}`)
      .then(async (res) => {
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          throw new Error(data?.error ?? "Failed to load email");
        }

        const data = (await res.json()) as FullMessage;
        if (cacheGeneration === emailCacheGenerationRef.current) {
          messageCacheRef.current.set(data.id, data);
        }
        return data;
      })
      .finally(() => {
        pendingMessageRequestsRef.current.delete(messageId);
      });

    pendingMessageRequestsRef.current.set(messageId, request);
    return request;
  }, []);

  const prefetchMessage = useCallback((messageId: string) => {
    void fetchMessageDetail(messageId).catch(() => {
      // Background warmup should stay silent.
    });
  }, [fetchMessageDetail]);

  const fetchThreadSummary = useCallback(async (threadId: string): Promise<InboxMessage[]> => {
    const cached = threadSummaryCacheRef.current.get(threadId);
    if (cached) return cached;

    const pending = pendingThreadSummaryRequestsRef.current.get(threadId);
    if (pending) return pending;
    const cacheGeneration = emailCacheGenerationRef.current;

    const request = fetch(`/api/email/thread/${threadId}?view=summary`)
      .then(async (res) => {
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          throw new Error(data?.error ?? "Failed to load thread");
        }

        const data = (await res.json()) as InboxMessage[];
        if (cacheGeneration === emailCacheGenerationRef.current) {
          threadSummaryCacheRef.current.set(threadId, data);
        }
        return data;
      })
      .finally(() => {
        pendingThreadSummaryRequestsRef.current.delete(threadId);
      });

    pendingThreadSummaryRequestsRef.current.set(threadId, request);
    return request;
  }, []);

  const prefetchThreadSummary = useCallback((threadId: string) => {
    void fetchThreadSummary(threadId).catch(() => {
      // Background warmup should stay silent.
    });
  }, [fetchThreadSummary]);

  const scrollMessageRowIntoView = useCallback((messageId: string, behavior: ScrollBehavior = "smooth") => {
    scrollListToNode(messageRowRefs.current[messageId] ?? null, behavior);
  }, [scrollListToNode]);

  const resetExpandedBodyScroll = useCallback(() => {
    if (typeof window === "undefined") return;

    window.requestAnimationFrame(() => {
      expandedBodyRef.current?.scrollTo({ top: 0, behavior: "auto" });
    });
  }, []);

  // Load signature from localStorage on mount
  useEffect(() => {
    setSignature(loadSignature());
  }, []);

  /* ─── Fetch inbox ──────────────────────────────────── */

  const fetchInbox = useCallback(async (
    folder: GmailFolder,
    category: GmailTab,
    search?: string,
    labelId?: string | null,
    pageToken?: string,
    options?: { silent?: boolean }
  ): Promise<InboxMessage[]> => {
    const silent = options?.silent ?? false;
    if (!pageToken) {
      invalidateEmailCaches();
      lastFiredPageTokenRef.current = null;
    }
    try {
      const params = new URLSearchParams({ limit: "50" });
      if (labelId) {
        params.set("labelId", labelId);
      } else {
        params.set("folder", folder);
        if (folder === "inbox" && category !== "all") params.set("category", category);
      }
      if (search?.trim()) params.set("q", search.trim());
      if (pageToken) params.set("pageToken", pageToken);
      const res = await fetch(`/api/email?${params.toString()}`);
      if (!res.ok) {
        const data = await res.json();
        if (!silent) {
          setRequiresGoogleReconnect(data.code === "GOOGLE_REAUTH_REQUIRED");
          setError(data.error ?? "Failed to load inbox");
        }
        return [];
      }
      const data = await res.json();
      // Handle both paginated { messages, nextPageToken } and legacy array responses
      const newMessages: InboxMessage[] = data.messages ?? data;
      const visibleMessages = newMessages.filter(
        (message) =>
          !suppressedMessageIdsRef.current.has(message.id) &&
          !suppressedThreadIdsRef.current.has(message.threadId)
      );
      const token: string | undefined = data.nextPageToken;

      if (pageToken) {
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          return [...prev, ...visibleMessages.filter((m) => !seen.has(m.id))];
        });
      } else {
        setMessages(visibleMessages);
      }
      setNextPageToken(token);
      const dueAt =
        typeof data.nextSnoozeDueAt === "string" ? data.nextSnoozeDueAt : null;
      if (!pageToken) {
        setNextSnoozeDueAt(dueAt);
      }
      if (!silent) {
        setError(null);
        setRequiresGoogleReconnect(false);
      }
      return newMessages;
    } catch (err) {
      if (!silent) {
        setRequiresGoogleReconnect(false);
        setError(err instanceof Error ? err.message : "Failed to load inbox");
      }
      return [];
    } finally {
      setLoading(false);
      setRefreshing(false);
      setLoadingMore(false);
    }
  }, [invalidateEmailCaches]);

  const fetchOutbox = useCallback(async () => {
    try {
      const res = await fetch("/api/email/outbox");
      if (!res.ok) return;

      const data = (await res.json()) as ScheduledEmail[];
      if (Array.isArray(data)) {
        setOutboxItems(data);
      }
    } catch {
      // Keep background sync quiet.
    }
  }, []);

  const refreshCurrentInbox = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = options?.silent ?? false;
      if (!silent) {
        setRefreshing(true);
        setLoading(true);
      }

      return fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId, undefined, {
        silent,
      });
    },
    [activeFolder, activeLabelId, activeTab, fetchInbox, searchQuery]
  );

  useEffect(() => {
    void refreshCurrentInbox();
  }, [refreshCurrentInbox]);

  useEffect(() => {
    if (loading || messages.length === 0) return;

    const timeoutId = window.setTimeout(() => {
      messages.slice(0, INBOX_MESSAGE_PREFETCH_COUNT).forEach((message, index) => {
        prefetchMessage(message.id);
        if (index < INBOX_THREAD_PREFETCH_COUNT) {
          prefetchThreadSummary(message.threadId);
        }
      });
    }, 120);

    return () => window.clearTimeout(timeoutId);
  }, [loading, messages, prefetchMessage, prefetchThreadSummary]);

  useEffect(() => {
    void fetchOutbox();
  }, [fetchOutbox]);

  function handleRefresh() {
    void refreshCurrentInbox();
  }

  useEffect(() => {
    fetch("/api/email/labels")
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data)) setLabels(data);
      })
      .catch(() => setLabels([]));
  }, []);

  // Check if HubSpot is configured
  useEffect(() => {
    fetch("/api/integrations/hubspot")
      .then((r) => r.json())
      .then((d) => setHubspotConfigured(d.configured === true))
      .catch(() => setHubspotConfigured(false));
  }, []);

  // HubSpot contact profile for the currently-open message's sender — this is
  // the fetch hubspot-sidebar.tsx used to own internally; HubSpotPopover
  // (Task 8) is presentational, so the parent fetches and hands it pre-shaped
  // props. Runs whenever the open message's sender changes, same trigger the
  // old always-visible sidebar used (not gated on the popover being open, so
  // data is already warm by the time someone clicks the HubSpot toolbar icon).
  useEffect(() => {
    if (!hubspotConfigured || !expandedMsg) {
      setHubspotProfile(null);
      setHubspotProfileError(null);
      return;
    }
    const cleanEmail = extractEmail(expandedMsg.from);
    if (!cleanEmail) {
      setHubspotProfile(null);
      setHubspotProfileError(null);
      return;
    }
    let cancelled = false;
    setHubspotProfile(null);
    setHubspotProfileError(null);
    fetch(`/api/integrations/hubspot/contact?email=${encodeURIComponent(cleanEmail)}`)
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          const message =
            (body && typeof body.error === "string" && body.error) ||
            `HubSpot contact lookup failed (${res.status})`;
          throw new Error(message);
        }
        return res.json() as Promise<HubSpotContactProfile>;
      })
      .then((data) => {
        if (cancelled) return;
        setHubspotProfile(data);
        setHubspotProfileError(null);
      })
      .catch((err: unknown) => {
        // Nothing fails silently: log it AND surface it, and distinguish this
        // from "no data / not a contact" (found === false is valid, non-error data).
        console.error("HubSpot contact profile fetch failed:", err);
        if (cancelled) return;
        setHubspotProfile(null);
        setHubspotProfileError(err instanceof Error ? err.message : "Failed to load HubSpot contact");
      });
    return () => {
      cancelled = true;
    };
    // Depend on the sender address, not the whole `expandedMsg` object — that
    // reference changes on every isRead/isStarred update (star, mark-read...)
    // to the same open message, which would otherwise refetch the profile
    // needlessly on every toolbar action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hubspotConfigured, expandedMsg?.from]);

  const hasActiveOutbox = useMemo(
    () => outboxItems.some((item) => item.status === "queued" || item.status === "sending"),
    [outboxItems]
  );

  useEffect(() => {
    if (!outboxItems.some((item) => item.status === "queued")) return;

    const intervalId = window.setInterval(() => {
      setOutboxNow(Date.now());
    }, 1000);

    return () => window.clearInterval(intervalId);
  }, [outboxItems]);

  useEffect(() => {
    if (!hasActiveOutbox) return;

    let cancelled = false;

    const syncOutbox = async () => {
      if (outboxProcessInFlightRef.current) return;
      outboxProcessInFlightRef.current = true;

      try {
        const res = await fetch("/api/email/outbox/process", { method: "POST" });
        const data = res.ok
          ? ((await res.json().catch(() => null)) as { processed?: number } | null)
          : null;
        if (!cancelled) {
          await fetchOutbox();
          if ((data?.processed ?? 0) > 0) {
            await refreshCurrentInbox({ silent: true });
          }
        }
      } catch {
        // Background sync only.
      } finally {
        outboxProcessInFlightRef.current = false;
      }
    };

    void syncOutbox();
    const intervalId = window.setInterval(() => {
      void syncOutbox();
    }, OUTBOX_POLL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [fetchOutbox, hasActiveOutbox, refreshCurrentInbox]);

  useEffect(() => {
    const refreshIfVisible = () => {
      if (typeof document === "undefined" || document.visibilityState !== "visible") {
        return;
      }
      if (loading || refreshing || loadingMore) return;
      void refreshCurrentInbox({ silent: true });
    };

    const handleWindowFocus = () => {
      refreshIfVisible();
    };

    const handleVisibilityChange = () => {
      refreshIfVisible();
    };

    const intervalId = window.setInterval(() => {
      refreshIfVisible();
    }, INBOX_AUTO_REFRESH_MS);

    window.addEventListener("focus", handleWindowFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", handleWindowFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [loading, loadingMore, refreshCurrentInbox, refreshing]);

  // Snooze due-poll: refresh precisely when the next snoozed thread becomes due.
  useEffect(() => {
    if (!nextSnoozeDueAt) return;
    const dueTs = Date.parse(nextSnoozeDueAt);
    if (!Number.isFinite(dueTs)) return;
    const delay = Math.max(dueTs - Date.now() + 500, 1_000);
    const capped = Math.min(delay, 30 * 60_000);
    const timerId = window.setTimeout(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      void refreshCurrentInbox({ silent: true });
    }, capped);
    return () => window.clearTimeout(timerId);
  }, [nextSnoozeDueAt, refreshCurrentInbox]);

  // Infinite-scroll: auto-load the next page when the sentinel scrolls into view.
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    if (!nextPageToken) return;
    const sentinel = loadMoreSentinelRef.current;
    const root = messageListRef.current;
    if (!sentinel || !root) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry?.isIntersecting) return;
        if (loading || loadingMore || refreshing) return;
        if (lastFiredPageTokenRef.current === nextPageToken) return;
        lastFiredPageTokenRef.current = nextPageToken;
        setLoadingMore(true);
        void fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId, nextPageToken);
      },
      { root, rootMargin: "200px 0px", threshold: 0 }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    activeFolder,
    activeLabelId,
    activeTab,
    emailListCollapsed,
    fetchInbox,
    loading,
    loadingMore,
    nextPageToken,
    refreshing,
    searchQuery,
  ]);

  async function handleLogToHubSpot() {
    if (!lastSentEmail || hubspotLogging) return;
    setHubspotLogging(true);
    setHubspotResult(null);
    try {
      const res = await fetch("/api/integrations/hubspot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: lastSentEmail.to,
          subject: lastSentEmail.subject,
          body: lastSentEmail.body,
        }),
      });
      if (res.ok) {
        setHubspotResult("Logged to HubSpot");
      } else {
        const data = await res.json();
        setHubspotResult(data.error ?? "Failed to log");
      }
    } catch {
      setHubspotResult("Failed to log");
    } finally {
      setHubspotLogging(false);
    }
  }

  // Recovered from the deleted hubspot-sidebar.tsx's handleCreateContact (git
  // show 3964bc6:src/components/hubspot-sidebar.tsx): same POST endpoint/body
  // shape, same name-split heuristic (now via the already-existing formatSender
  // helper instead of re-inlining its regex), then a refetch of the profile so
  // the popover flips from the "Add to HubSpot" CTA to the real contact data.
  async function handleCreateHubSpotContact() {
    if (!expandedMsg || hubspotCreatingContact) return;
    const cleanEmail = extractEmail(expandedMsg.from);
    if (!cleanEmail) return;
    // Guards against the user switching to a different message while the
    // create+refetch round-trip is in flight (would otherwise apply a stale
    // response to the now-open contact's profile).
    const isStale = () => extractEmail(expandedMsgRef.current?.from ?? "") !== cleanEmail;

    setHubspotCreatingContact(true);
    setHubspotProfileError(null);
    try {
      const fullName = formatSender(expandedMsg.from);
      const [firstName, ...lastParts] = fullName.split(" ").filter(Boolean);

      const res = await fetch("/api/integrations/hubspot/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: cleanEmail,
          firstName: firstName || undefined,
          lastName: lastParts.join(" ") || undefined,
        }),
      });
      const created = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          (created && typeof created.error === "string" && created.error) ||
            `Failed to create HubSpot contact (${res.status})`
        );
      }

      const profileRes = await fetch(
        `/api/integrations/hubspot/contact?email=${encodeURIComponent(cleanEmail)}`
      );
      const profileBody = await profileRes.json().catch(() => null);
      if (!profileRes.ok) {
        throw new Error(
          (profileBody && typeof profileBody.error === "string" && profileBody.error) ||
            `HubSpot contact lookup failed (${profileRes.status})`
        );
      }

      if (isStale()) return;
      setHubspotProfile(profileBody as HubSpotContactProfile);
      setHubspotProfileError(null);
    } catch (err) {
      console.error("HubSpot create contact failed:", err);
      if (!isStale()) {
        setHubspotProfileError(err instanceof Error ? err.message : "Failed to create HubSpot contact");
      }
    } finally {
      setHubspotCreatingContact(false);
    }
  }

  async function handleOutboxAction(
    id: string,
    action: "cancel" | "send_now" | "retry"
  ) {
    setOutboxActionLoading(`${action}:${id}`);
    try {
      const res = await fetch(`/api/email/outbox/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => null);

      if (!res.ok) {
        setError(data?.error ?? "Failed to update scheduled email");
        return;
      }

      setError(null);
      await fetchOutbox();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update scheduled email"
      );
    } finally {
      setOutboxActionLoading(null);
    }
  }

  async function handleCreateTaskFromMessage(msg: InboxMessage) {
    if (taskCreationState[msg.id] === "pending") return;

    setTaskCreationState((prev) => ({ ...prev, [msg.id]: "pending" }));
    try {
      const sender = formatSender(msg.from);
      const subject = msg.subject?.trim() || "(No subject)";
      const snippet = msg.snippet?.trim() ?? "";
      const description = [
        `From: ${sender}`,
        `Thread: ${msg.threadId}`,
        "",
        snippet,
      ]
        .filter((line, index, arr) =>
          index === arr.length - 1 ? line.length > 0 : true
        )
        .join("\n");

      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: subject,
          description,
          priority: 3,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? "Failed to create task");
      }

      setTaskCreationState((prev) => ({ ...prev, [msg.id]: "done" }));
      setTimeout(() => {
        setTaskCreationState((prev) => {
          if (prev[msg.id] !== "done") return prev;
          const { [msg.id]: _omit, ...rest } = prev;
          return rest;
        });
      }, 3500);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to create task";
      setTaskCreationState((prev) => ({ ...prev, [msg.id]: message }));
      setTimeout(() => {
        setTaskCreationState((prev) => {
          if (prev[msg.id] === "pending" || prev[msg.id] === "done") return prev;
          const { [msg.id]: _omit, ...rest } = prev;
          return rest;
        });
      }, 5000);
    }
  }

  function resetExpandedThread() {
    threadRequestIdRef.current += 1;
    selectedMessageRequestIdRef.current += 1;
    setExpandedThreadId(null);
    setExpandedRowMessageId(null);
    setExpandedMessageId(null);
    setExpandedMsg(null);
    setThreadMessages([]);
    setThreadHistoryExpanded(false);
    setShowAllThreadHistory(false);
    setLoadingBody(false);
    setLoadingThread(false);
    setInviteResponseLoading(null);
    setInviteResponseResult(null);
  }

  function handleFolderChange(folder: GmailFolder) {
    setActiveFolder(folder);
    setActiveLabelId(null);
    setSelectedEmailIds([]);
    resetExpandedThread();
    setMode("idle");
    setSearchQuery("");
    setSearchInput("");
    setNextPageToken(undefined);
  }

  function handleLabelChange(labelId: string) {
    setActiveLabelId(labelId);
    setSelectedEmailIds([]);
    resetExpandedThread();
    setMode("idle");
    setSearchQuery("");
    setSearchInput("");
    setNextPageToken(undefined);
  }

  function handleCategoryChange(category: GmailTab) {
    setActiveTab(category);
    setSelectedEmailIds([]);
    resetExpandedThread();
    setMode("idle");
    setNextPageToken(undefined);
  }

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    setSelectedEmailIds([]);
    setSearchQuery(searchInput);
    setSearchFocused(false);
  }

  function suppressTargetInCurrentView(target: EmailActionTarget) {
    if (target.scope === "thread") {
      setSuppressedThreadIds((current) =>
        current.includes(target.threadId) ? current : [...current, target.threadId]
      );
      return;
    }

    setSuppressedMessageIds((current) =>
      current.includes(target.messageId) ? current : [...current, target.messageId]
    );
  }

  function restoreTargetToCurrentView(target: EmailActionTarget) {
    if (target.scope === "thread") {
      setSuppressedThreadIds((current) =>
        current.filter((threadId) => threadId !== target.threadId)
      );
      return;
    }

    setSuppressedMessageIds((current) =>
      current.filter((messageId) => messageId !== target.messageId)
    );
  }

  /* ─── Search autocomplete ─────────────────────────── */
  type Suggestion = { type: "folder"; label: string; value: GmailFolder }
    | { type: "label"; label: string; id: string }
    | { type: "operator"; label: string; insert: string };

  const searchSuggestions = useMemo((): Suggestion[] => {
    const q = searchInput.trim();
    if (!q) return [];

    const folderMatches = GMAIL_FOLDERS
      .map((folder) => ({
        folder,
        score:
          getSearchMatchScore(folder.label, q) ??
          getSearchMatchScore(folder.value, q),
      }))
      .filter((entry): entry is { folder: (typeof GMAIL_FOLDERS)[number]; score: number } => entry.score !== null)
      .sort((a, b) => a.score - b.score || a.folder.label.localeCompare(b.folder.label))
      .map(({ folder }) => ({ type: "folder", label: folder.label, value: folder.value }) satisfies Suggestion);

    const labelMatches = labels
      .filter((label) => label.type === "user")
      .map((label) => ({
        label,
        score: getSearchMatchScore(label.name, q),
      }))
      .filter((entry): entry is { label: GmailLabel; score: number } => entry.score !== null)
      .sort((a, b) => a.score - b.score || a.label.name.localeCompare(b.label.name))
      .map(({ label }) => ({ type: "label", label: label.name, id: label.id }) satisfies Suggestion);

    const operatorMatches = SEARCH_OPERATORS
      .filter(
        (operator) =>
          getSearchMatchScore(operator.label, q) !== null &&
          !searchInput.includes(operator.insert.trim())
      )
      .map((operator) => ({ type: "operator", label: operator.label, insert: operator.insert }) satisfies Suggestion);

    return [...folderMatches, ...labelMatches, ...operatorMatches].slice(0, 8);
  }, [searchInput, labels]);

  function applySuggestion(suggestion: Suggestion) {
    if (suggestion.type === "folder") {
      handleFolderChange(suggestion.value);
      setSearchInput("");
      setSearchFocused(false);
    } else if (suggestion.type === "label") {
      handleLabelChange(suggestion.id);
      setSearchInput("");
      setSearchFocused(false);
    } else {
      // Insert operator into input
      setSearchInput(suggestion.insert);
      setSearchFocused(true);
    }
    setHighlightedIdx(-1);
  }

  function handleSearchKeyDown(e: React.KeyboardEvent) {
    if (!searchSuggestions.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIdx((prev) => (prev + 1) % searchSuggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIdx((prev) => (prev <= 0 ? searchSuggestions.length - 1 : prev - 1));
    } else if (e.key === "Tab" && highlightedIdx >= 0) {
      e.preventDefault();
      applySuggestion(searchSuggestions[highlightedIdx]);
    } else if (e.key === "Escape") {
      setSearchFocused(false);
      setHighlightedIdx(-1);
    }
  }

  function resolveLabelName(labelId: string): string {
    return (
      moveDestinations.find((destination) => destination.id === labelId)?.name ??
      labels.find((label) => label.id === labelId)?.name ??
      SYSTEM_LABEL_NAMES[labelId] ??
      labelId
    );
  }

  function buildActionTarget(
    message: Pick<InboxMessage, "id" | "threadId" | "subject" | "isRead" | "isStarred">,
    scope: EmailActionScope = "thread"
  ): EmailActionTarget {
    return {
      messageId: message.id,
      threadId: message.threadId,
      subject: message.subject || "(No subject)",
      scope,
      isRead: message.isRead,
      isStarred: message.isStarred,
    };
  }

  function openMoveDialog(target: EmailActionTarget) {
    setMoveDialogMessage({
      messageId: target.messageId,
      threadId: target.threadId,
      subject: target.subject.trim() || "(No subject)",
      scope: target.scope,
    });
    setMoveDialogQuery("");
    setMoveDialogHighlightedIdx(0);
    setMoveDialogSelectedId(null);
  }

  function closeMoveDialog() {
    setMoveDialogMessage(null);
    setMoveDialogQuery("");
    setMoveDialogHighlightedIdx(0);
    setMoveDialogSelectedId(null);
  }

  function removeMessageFromCurrentView(messageId: string) {
    setMessages((previous) => previous.filter((message) => message.id !== messageId));
    setThreadMessages((previous) => previous.filter((message) => message.id !== messageId));
    setExpandedMsg((previous) => (previous?.id === messageId ? null : previous));
    messageCacheRef.current.delete(messageId);

    for (const [threadId, messages] of threadContextCacheRef.current.entries()) {
      const nextMessages = messages.filter((message) => message.id !== messageId);
      if (nextMessages.length === messages.length) continue;

      if (nextMessages.length === 0) {
        threadContextCacheRef.current.delete(threadId);
      } else {
        threadContextCacheRef.current.set(threadId, nextMessages);
      }
    }
  }

  function removeThreadFromCurrentView(threadId: string) {
    setMessages((previous) => previous.filter((message) => message.threadId !== threadId));
    setThreadMessages((previous) => previous.filter((message) => message.threadId !== threadId));
    setExpandedMsg((previous) => (previous?.threadId === threadId ? null : previous));

    for (const [messageId, cachedMessage] of messageCacheRef.current.entries()) {
      if (cachedMessage.threadId === threadId) {
        messageCacheRef.current.delete(messageId);
      }
    }

    threadContextCacheRef.current.delete(threadId);
  }

  useEffect(() => {
    if (!undoState) return;

    const timeoutId = window.setTimeout(() => {
      setUndoState(null);
    }, UNDO_VISIBILITY_MS);

    return () => window.clearTimeout(timeoutId);
  }, [undoState]);

  async function handleUndoLastAction() {
    if (!undoState || undoLoading) return;

    setUndoLoading(true);
    try {
      if (undoState.bulk) {
        const res = await fetch("/api/email/actions/bulk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: undoState.action,
            targets: undoState.targets,
          }),
        });
        const data = await res.json().catch(() => null);

        if (!res.ok) {
          setRequiresGoogleReconnect(data?.code === "GOOGLE_REAUTH_REQUIRED");
          setError(data?.error ?? "Failed to undo email action");
          return;
        }

        const succeededThreadIds = new Set<string>(data?.succeededThreadIds ?? []);
        const restoredTargets = undoState.targets.filter((target) =>
          succeededThreadIds.has(target.threadId)
        );
        const failedTargets = undoState.targets.filter(
          (target) => !succeededThreadIds.has(target.threadId)
        );

        restoredTargets.forEach(restoreTargetToCurrentView);
        if (failedTargets.length > 0) {
          setUndoState({
            ...undoState,
            label: `${failedTargets.length} email${failedTargets.length === 1 ? "" : "s"} still need restoring`,
            targets: failedTargets,
          });
          setRequiresGoogleReconnect(data?.code === "GOOGLE_REAUTH_REQUIRED");
          setError(
            `${failedTargets.length} email${failedTargets.length === 1 ? "" : "s"} could not be restored. Try Undo again.`
          );
        } else {
          setUndoState(null);
          setRequiresGoogleReconnect(false);
          setError(null);
        }
      } else {
        const target = undoState.targets[0];
        if (!target) {
          setUndoState(null);
          return;
        }

        const res = await fetch("/api/email/actions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: undoState.action,
            messageId: target.messageId,
            threadId: target.threadId,
            targetType: target.scope,
            addLabelIds: undoState.addLabelIds,
            removeLabelIds: undoState.removeLabelIds,
          }),
        });

        if (!res.ok) {
          const data = await res.json().catch(() => null);
          setError(data?.error ?? "Failed to undo email action");
          return;
        }

        restoreTargetToCurrentView(target);
        setUndoState(null);
        setError(null);
      }

      await fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to undo email action");
    } finally {
      setUndoLoading(false);
    }
  }

  async function handleMessageAction(target: EmailActionTarget, action: string): Promise<boolean> {
    setActionLoading(target.messageId);
    try {
      // Handle "move:LABEL" format
      const isMove = action.startsWith("move:");
      const moveLabelId = isMove ? action.slice(5) : null;
      const payload = isMove
        ? {
            messageId: target.messageId,
            threadId: target.threadId,
            targetType: target.scope,
            action: "move",
            addLabelIds: moveLabelId ? [moveLabelId] : [],
            removeLabelIds: moveLabelId === "INBOX" ? [] : ["INBOX"],
          }
        : {
            messageId: target.messageId,
            threadId: target.threadId,
            targetType: target.scope,
            action,
          };

      const res = await fetch("/api/email/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setRequiresGoogleReconnect(data?.code === "GOOGLE_REAUTH_REQUIRED");
        setError(data?.error ?? "Failed to update email");
        return false;
      }

      setError(null);
      setRequiresGoogleReconnect(false);

      const nextReadState =
        action === "read" ? true : action === "unread" ? false : undefined;
      const nextStarredState =
        action === "star" ? true : action === "unstar" ? false : undefined;

      if (nextReadState !== undefined || nextStarredState !== undefined) {
        const matchesTarget = (message: Pick<InboxMessage, "id" | "threadId">) =>
          target.scope === "thread"
            ? message.threadId === target.threadId
            : message.id === target.messageId;

        setMessages((previous) =>
          previous.map((message) =>
            matchesTarget(message)
              ? {
                  ...message,
                  ...(nextReadState !== undefined ? { isRead: nextReadState } : {}),
                  ...(nextStarredState !== undefined
                    ? { isStarred: nextStarredState }
                    : {}),
                }
              : message
          )
        );

        setThreadMessages((previous) =>
          previous.map((message) =>
            matchesTarget(message)
              ? {
                  ...message,
                  ...(nextReadState !== undefined ? { isRead: nextReadState } : {}),
                  ...(nextStarredState !== undefined
                    ? { isStarred: nextStarredState }
                    : {}),
                }
              : message
          )
        );

        setExpandedMsg((previous) =>
          previous && matchesTarget(previous)
            ? {
                ...previous,
                ...(nextReadState !== undefined ? { isRead: nextReadState } : {}),
                ...(nextStarredState !== undefined
                  ? { isStarred: nextStarredState }
                  : {}),
              }
            : previous
        );
      }

      const shouldRemoveFromCurrentView =
        (action === "trash" && activeFolder !== "trash") ||
        (action === "archive" && activeFolder === "inbox" && !activeLabelId) ||
        (isMove && activeFolder === "inbox" && !activeLabelId && moveLabelId !== "INBOX");
      const expandedTargetInView =
        expandedMessageId === target.messageId || expandedThreadId === target.threadId;
      const nextLoadedMessage =
        shouldRemoveFromCurrentView && expandedTargetInView
          ? getAdjacentLoadedMessage(target)
          : null;

      if (action === "archive") {
        setUndoState({
          label: `Archived "${target.subject}"`,
          targets: [target],
          action: "move",
          addLabelIds: ["INBOX"],
          removeLabelIds: [],
        });
      } else if (action === "trash") {
        setUndoState({
          label: `Moved "${target.subject}" to Trash`,
          targets: [target],
          action: "untrash",
        });
      } else if (isMove && moveLabelId && moveLabelId !== "INBOX") {
        setUndoState({
          label: `Moved "${target.subject}" to ${resolveLabelName(moveLabelId)}`,
          targets: [target],
          action: "move",
          addLabelIds: ["INBOX"],
          removeLabelIds: [moveLabelId],
        });
      }

      if (shouldRemoveFromCurrentView) {
        suppressTargetInCurrentView(target);
        if (target.scope === "thread") {
          removeThreadFromCurrentView(target.threadId);
        } else {
          removeMessageFromCurrentView(target.messageId);
        }

        if (
          expandedTargetInView
        ) {
          if (nextLoadedMessage) {
            resetExpandedThread();
            void handleExpand(nextLoadedMessage);
          } else {
            setExpandedRowMessageId(null);
            setExpandedMessageId(null);
            setExpandedMsg(null);
            setThreadMessages([]);
            setThreadHistoryExpanded(false);
            setShowAllThreadHistory(false);
            setLoadingBody(true);
            setLoadingThread(false);
            setInviteResponseLoading(null);
            setInviteResponseResult(null);
            const refreshedMessages = await fetchInbox(
              activeFolder,
              activeTab,
              searchQuery,
              activeLabelId,
              undefined,
              { silent: true }
            );
            const fallbackMessage = refreshedMessages.find(
              (message) =>
                !suppressedMessageIdsRef.current.has(message.id) &&
                !suppressedThreadIdsRef.current.has(message.threadId)
            );
            if (fallbackMessage) {
              void handleExpand(fallbackMessage);
            } else {
              resetExpandedThread();
            }
          }
        } else {
          void fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId, undefined, {
            silent: true,
          });
        }
        return true;
      }

      // Refresh the list after actions that keep the message in view.
      await fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId);
      return true;
    } catch (err) {
      console.error("Email action failed:", err);
      setRequiresGoogleReconnect(false);
      setError(err instanceof Error ? err.message : "Failed to update email");
      return false;
    } finally {
      setActionLoading(null);
    }
  }

  async function handleReconnectGoogle() {
    if (typeof window === "undefined" || reconnectingGoogle) return;

    setReconnectingGoogle(true);

    try {
      const providersRes = await fetch("/api/auth/providers");
      const providers = providersRes.ok ? await providersRes.json() : null;
      const googleCallbackUrl = providers?.google?.callbackUrl as string | undefined;
      const authOrigin = googleCallbackUrl ? new URL(googleCallbackUrl).origin : null;
      const currentUrl = new URL(window.location.href);
      const returnTo = `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}` || "/";
      const reauthUrl = new URL("/login", authOrigin ?? currentUrl.origin);
      reauthUrl.searchParams.set("google_reauth", "1");
      reauthUrl.searchParams.set("returnTo", returnTo);

      window.location.assign(reauthUrl.toString());
    } catch (err) {
      setReconnectingGoogle(false);
      setError(err instanceof Error ? err.message : "Failed to reconnect Google");
    }
  }

  async function loadSelectedMessage(messageId: string, options?: { scrollToBody?: boolean }) {
    const { scrollToBody = false } = options ?? {};
    setExpandedMessageId(messageId);

    if (scrollToBody) {
      resetExpandedBodyScroll();
    }

    const cached = messageCacheRef.current.get(messageId);

    if (cached) {
      setExpandedMsg(cached);
      setLoadingBody(false);
      setError(null);
      return;
    }

    const requestId = ++selectedMessageRequestIdRef.current;
    setExpandedMsg((current) => (current?.id === messageId ? current : null));
    setLoadingBody(true);

    try {
      const data = await fetchMessageDetail(messageId);
      if (requestId !== selectedMessageRequestIdRef.current) return;

      setExpandedMsg(data);
      setError(null);
    } catch (err) {
      if (requestId !== selectedMessageRequestIdRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to load email");
    } finally {
      if (requestId === selectedMessageRequestIdRef.current) {
        setLoadingBody(false);
      }
    }
  }

  /* ─── Expand message + fetch thread ───────────────── */

  async function handleExpand(msg: InboxMessage) {
    if (expandedThreadId === msg.threadId && expandedRowMessageId === msg.id) {
      resetExpandedThread();
      setMode("idle");
      return;
    }

    if (msg.snoozeState === "due") {
      void clearDueSnooze(msg.threadId);
    }

    setExpandedThreadId(msg.threadId);
    setExpandedRowMessageId(msg.id);
    setExpandedMessageId(msg.id);
    setExpandedMsg(null);
    setThreadMessages([]);
    setThreadHistoryExpanded(false);
    setShowAllThreadHistory(false);
    setLoadingBody(true);
    setLoadingThread(true);
    setMode("idle");
    setReplyBody("");
    setSendResult(null);
    // The quick reply is addressed to *this* message — it must not follow the
    // user onto the next one.
    setQuickReplyDraft("");
    setQuickReplyResult(null);

    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => scrollMessageRowIntoView(msg.id));
    }
    resetExpandedBodyScroll();

    void loadSelectedMessage(msg.id);

    const threadRequestId = ++threadRequestIdRef.current;

    try {
      const data = await fetchThreadSummary(msg.threadId);
      if (threadRequestId !== threadRequestIdRef.current) return;

      setThreadMessages(data.length > 1 ? data : []);
      setError(null);
    } catch (err) {
      if (threadRequestId !== threadRequestIdRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to load thread");
    } finally {
      if (threadRequestId === threadRequestIdRef.current) {
        setLoadingThread(false);
      }
    }
  }

  function getMessageListIndex(
    target: Pick<EmailActionTarget, "messageId" | "threadId" | "scope">
  ): number {
    return messages.findIndex((message) =>
      target.scope === "thread" ? message.threadId === target.threadId : message.id === target.messageId
    );
  }

  function getAdjacentLoadedMessage(
    target: Pick<EmailActionTarget, "messageId" | "threadId" | "scope">
  ): InboxMessage | null {
    const currentIndex = getMessageListIndex(target);

    if (currentIndex === -1) return null;
    return messages[currentIndex + 1] ?? messages[currentIndex - 1] ?? null;
  }

  async function openNextMessage() {
    const currentIndex = expandedRowMessageId
      ? getMessageListIndex({
          messageId: expandedRowMessageId,
          threadId: expandedThreadId ?? "",
          scope: "thread",
        })
      : -1;
    if (currentIndex === -1) return;

    const nextLoadedMessage = messages[currentIndex + 1];
    if (nextLoadedMessage) {
      await handleExpand(nextLoadedMessage);
      return;
    }

    if (!nextPageToken || loadingMore) return;

    setLoadingMore(true);
    const loadedMessages = await fetchInbox(
      activeFolder,
      activeTab,
      searchQuery,
      activeLabelId,
      nextPageToken,
      { silent: true }
    );
    const firstOlderMessage = loadedMessages[0];
    if (firstOlderMessage) {
      await handleExpand(firstOlderMessage);
    }
  }

  async function openPreviousMessage() {
    const currentIndex = expandedRowMessageId
      ? getMessageListIndex({
          messageId: expandedRowMessageId,
          threadId: expandedThreadId ?? "",
          scope: "thread",
        })
      : -1;
    if (currentIndex <= 0) return;

    const previousLoadedMessage = messages[currentIndex - 1];
    if (!previousLoadedMessage) return;

    await handleExpand(previousLoadedMessage);
  }

  function handleThreadMessageSelect(threadMsg: InboxMessage) {
    setMode("idle");
    setSendResult(null);
    setInviteResponseResult(null);
    void loadSelectedMessage(threadMsg.id, { scrollToBody: true });
  }

  const handleCalendarInviteResponse = useCallback(async (action: CalendarInviteAction) => {
    if (inviteResponseLoading) return;

    setInviteResponseLoading(action.responseStatus);
    setInviteResponseResult(null);

    try {
      const res = await fetch(`/api/calendar/events/${encodeURIComponent(action.eventId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          responseStatus: action.responseStatus,
          calendarId: action.calendarId,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? "Failed to respond to invite");
      }

      setInviteResponseResult({
        ok: true,
        message: `Invite ${inviteResponsePastTense(action.responseStatus)} in Google Calendar.`,
      });
    } catch (err) {
      setInviteResponseResult({
        ok: false,
        message:
          err instanceof Error ? err.message : "Failed to respond to invite",
      });
    } finally {
      setInviteResponseLoading(null);
    }
  }, [inviteResponseLoading]);

  function handleExpandedBodyLinkClick(href: string) {
    const mailto = parseMailtoLink(href);
    if (mailto) {
      resetExpandedThread();
      setMode("compose");
      setReplyTo(mailto.to);
      setReplyCc(mailto.cc);
      setReplySubject(mailto.subject);
      setReplyBody(mailto.body ? plainTextToHtml(withSignature(mailto.body, signature)) : initialComposerBody(signature));
      setComposerAttachments([]);
      setSendResult(null);
      setAiDraftError(null);
      setSendThreadId(undefined);
      setSendInReplyTo(undefined);
      setSendReferences(undefined);
      setSendMode("new");
      return false;
    }

    const inviteAction = parseGoogleCalendarInviteAction(href);
    if (!inviteAction) return;

    void handleCalendarInviteResponse(inviteAction);
    return false;
  }

  /* ─── Reply / Compose ──────────────────────────────── */

  const openAttachmentPicker = useCallback(() => {
    attachmentInputRef.current?.click();
  }, []);

  const handleAttachmentSelection = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const selected = Array.from(event.target.files ?? []);
      event.target.value = "";
      if (selected.length === 0) return;

      const merged = mergeAttachments(composerAttachmentsRef.current, selected);
      const totalBytes = merged.reduce((sum, file) => sum + file.size, 0);

      if (totalBytes > MAX_CLIENT_ATTACHMENT_BYTES) {
        setSendResult({
          ok: false,
          message: "Attachments exceed the 18 MB limit.",
        });
        return;
      }

      setComposerAttachments(merged);
      setSendResult(null);
    },
    []
  );

  const removeComposerAttachment = useCallback((fileToRemove: File) => {
    setComposerAttachments((current) =>
      current.filter((file) => attachmentKey(file) !== attachmentKey(fileToRemove))
    );
  }, []);

  function resetCompose() {
    setMode("idle");
    setReplyTo("");
    setReplyCc("");
    setReplySubject("");
    setReplyBody("");
    setComposerAttachments([]);
    setSendResult(null);
    setAiDraftError(null);
    setAiPromptOpen(false);
    setSendThreadId(undefined);
    setSendInReplyTo(undefined);
    setSendReferences(undefined);
    setSendMode("new");
  }

  function startReply(msgOverride?: FullMessage) {
    const msg = msgOverride ?? expandedMsg;
    if (!msg) return;

    const inReplyTo = msg.messageId;
    const references = inReplyTo
      ? buildReferences(undefined, inReplyTo)
      : undefined;

    setMode("reply");
    setReplyTo(msg.from);
    setReplyCc("");
    setReplySubject(
      msg.subject.startsWith("Re:")
        ? msg.subject
        : `Re: ${msg.subject}`
    );
    setReplyBody(buildReplyComposerBody(msg, signature));
    setComposerAttachments([]);
    setSendResult(null);
    setAiDraftError(null);
    setSendThreadId(msg.threadId);
    setSendInReplyTo(inReplyTo);
    setSendReferences(references);
    setSendMode("reply");
  }

  function startReplyAll(msgOverride?: FullMessage) {
    const msg = msgOverride ?? expandedMsg;
    if (!msg) return;

    const inReplyTo = msg.messageId;
    const references = inReplyTo
      ? buildReferences(undefined, inReplyTo)
      : undefined;
    const recipients = buildReplyAllRecipients(msg);

    setMode("reply-all");
    setReplyTo(recipients.to);
    setReplyCc(recipients.cc);
    setReplySubject(
      msg.subject.startsWith("Re:")
        ? msg.subject
        : `Re: ${msg.subject}`
    );
    setReplyBody(buildReplyComposerBody(msg, signature));
    setComposerAttachments([]);
    setSendResult(null);
    setAiDraftError(null);
    setSendThreadId(msg.threadId);
    setSendInReplyTo(inReplyTo);
    setSendReferences(references);
    setSendMode("reply-all");
  }

  function startForward(msgOverride?: FullMessage) {
    const msg = msgOverride ?? expandedMsg;
    if (!msg) return;

    // Use the full body stripped of HTML; fall back to snippet if body is empty
    const plainBody = msg.body
      ? stripHtml(msg.body)
      : msg.snippet;

    const fwdQuote = `---------- Forwarded message ----------\nFrom: ${msg.from}\nDate: ${msg.date}\nSubject: ${msg.subject}\nTo: ${msg.to}\n\n${plainBody}`;
    const fwdBody = withSignature(`\n\n${fwdQuote}`, signature);

    setMode("forward");
    setReplyTo("");
    setReplyCc("");
    setReplySubject(
      msg.subject.startsWith("Fwd:")
        ? msg.subject
        : `Fwd: ${msg.subject}`
    );
    setReplyBody(plainTextToHtml(fwdBody));
    setComposerAttachments([]);
    setSendResult(null);
    setAiDraftError(null);
    setSendThreadId(msg.threadId);
    setSendInReplyTo(undefined);
    setSendReferences(undefined);
    setSendMode("forward");
  }

  function startCompose() {
    resetExpandedThread();
    setMode("compose");
    setReplyTo("");
    setReplyCc("");
    setReplySubject("");
    setReplyBody(initialComposerBody(signature));
    setComposerAttachments([]);
    setSendResult(null);
    setAiDraftError(null);
    setSendThreadId(undefined);
    setSendInReplyTo(undefined);
    setSendReferences(undefined);
    setSendMode("new");
  }

  /** The one and only path to the outbox. Both the full composer (`handleSend`)
   * and the pinned quick-reply card (`handleQuickReplySend`) go through here, so
   * the 60-second scheduled-send delay, the error handling and the outbox
   * refresh are shared rather than reimplemented — and a failure always comes
   * back as a value the caller must render, never a swallowed exception. */
  async function sendViaOutbox(input: {
    to: string;
    subject: string;
    body: string;
    htmlBody?: string;
    cc?: string;
    threadId?: string;
    inReplyTo?: string;
    references?: string;
    mode: "new" | "reply" | "reply-all" | "forward";
    attachments: File[];
  }): Promise<{ ok: true } | { ok: false; message: string }> {
    try {
      const res = await fetch("/api/email/outbox", {
        method: "POST",
        body: buildEmailFormData({ ...input, delaySeconds: SEND_DELAY_SECONDS }),
      });

      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        return { ok: false, message: data?.error ?? "Failed to schedule send" };
      }

      await fetchOutbox();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : "Failed to schedule send",
      };
    }
  }

  async function handleSend() {
    if (!replyTo.trim() || !replySubject.trim() || !replyPlainBody || sending) return;

    setSending(true);
    setSendResult(null);

    try {
      const result = await sendViaOutbox({
        to: replyTo.trim(),
        subject: replySubject.trim(),
        body: replyPlainBody,
        htmlBody: replyBody.trim() || undefined,
        cc: replyCc.trim() || undefined,
        threadId: sendThreadId,
        inReplyTo: sendInReplyTo,
        references: sendReferences,
        mode: sendMode,
        attachments: composerAttachments,
      });

      if (!result.ok) {
        setSendResult({ ok: false, message: result.message });
        return;
      }

      setLastSentEmail(null);
      setHubspotResult(null);
      if (draftKey) clearInlineDraft(draftKey);
      resetCompose();
    } finally {
      setSending(false);
    }
  }

  /* ─── Pinned quick reply (the source's reply card) ────
     Sends exactly what the full composer would send for a plain reply: the
     user's text on top, then the signature, then the quoted original
     (`buildReplyComposerBody`), threaded with the same In-Reply-To/References
     and scheduled through the same 60s outbox. The composer stays the home of
     attachments, cc, rich text and save-draft — the card's paperclip escalates
     into it (`openFullReplyFromQuickDraft`) rather than duplicating it. */

  async function handleQuickReplySend() {
    const msg = expandedMsg;
    const draft = quickReplyDraft.trim();
    if (!msg || !draft || quickReplySending) return;

    const inReplyTo = msg.messageId;
    const htmlBody = `${plainTextToHtml(draft)}${buildReplyComposerBody(msg, signature)}`;

    setQuickReplySending(true);
    setQuickReplyResult(null);

    try {
      const result = await sendViaOutbox({
        to: msg.from,
        subject: msg.subject.startsWith("Re:") ? msg.subject : `Re: ${msg.subject}`,
        body: htmlToPlainText(htmlBody).trim(),
        htmlBody,
        threadId: msg.threadId,
        inReplyTo,
        references: inReplyTo ? buildReferences(undefined, inReplyTo) : undefined,
        mode: "reply",
        attachments: [],
      });

      setQuickReplyResult(
        result.ok
          ? { ok: true, message: `Reply to ${formatSender(msg.from)} scheduled — sending in 60s.` }
          : { ok: false, message: result.message }
      );
      if (result.ok) setQuickReplyDraft("");
    } finally {
      setQuickReplySending(false);
    }
  }

  /** The quick card's paperclip: open the full composer in reply mode with
   * whatever is already typed carried across, so escalating for an attachment
   * (or cc, or rich text) never costs the user their words. */
  function openFullReplyFromQuickDraft() {
    const msg = expandedMsg;
    if (!msg) return;

    const draft = quickReplyDraft.trim();
    startReply(msg);
    if (draft) {
      setReplyBody(`${plainTextToHtml(draft)}${buildReplyComposerBody(msg, signature)}`);
    }
    setQuickReplyDraft("");
    setQuickReplyResult(null);
  }

  /* ─── Save as Draft ──────────────────────────────────── */

  async function handleSaveDraft() {
    if (!replyTo.trim() || !replySubject.trim() || sending) return;

    setSending(true);
    setSendResult(null);

    try {
      const res = await fetch("/api/email/drafts", {
        method: "POST",
        body: buildEmailFormData({
          to: replyTo.trim(),
          subject: replySubject.trim(),
          body: replyPlainBody,
          htmlBody: replyBody.trim() || undefined,
          cc: replyCc.trim() || undefined,
          threadId: sendThreadId,
          inReplyTo: sendInReplyTo,
          references: sendReferences,
          mode: sendMode,
          attachments: composerAttachments,
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        setSendResult({ ok: false, message: data.error ?? "Failed to save draft" });
        return;
      }

      setSendResult({ ok: true, message: "Draft saved" });
      if (draftKey) clearInlineDraft(draftKey);
      setTimeout(() => {
        resetCompose();
        handleRefresh();
      }, 1500);
    } catch (err) {
      setSendResult({
        ok: false,
        message: err instanceof Error ? err.message : "Failed to save draft",
      });
    } finally {
      setSending(false);
    }
  }

  /* ─── AI Draft ─────────────────────────────────────── */

  function openAiDraftDialog(draftMode: AiDraftMode) {
    if (aiDrafting) return;
    setAiDraftError(null);
    setAiPromptMode(draftMode);
    setAiPromptValue(getDefaultAiDraftPrompt(draftMode));
    setAiPromptOpen(true);
  }

  async function handleAiDraft(prompt: string, draftMode: AiDraftMode = "reply") {
    const instruction = prompt.trim();
    if (!instruction || aiDrafting) return;

    // Capture synchronously before any async gap or state mutation
    const msg = expandedMsg ?? expandedMsgRef.current;
    if (draftMode !== "new" && !msg) return;

    setAiDrafting(true);
    setAiDraftError(null);
    setAiPromptOpen(false);

    // Open the inline composer immediately so the user sees streaming output
    if (draftMode === "new") {
      if (mode !== "compose") {
        startCompose();
      }
    } else if (draftMode === "forward") {
      if (msg && mode !== "forward") {
        startForward(msg);
      }
    } else if (msg && mode !== "reply" && mode !== "reply-all" && mode !== "forward") {
      startReply(msg);
    }

    try {
      let threadContext: FullMessage[] | undefined;

      if (msg && threadMessages.length > 0) {
        const cachedThread = threadContextCacheRef.current.get(msg.threadId);
        if (cachedThread) {
          threadContext = cachedThread;
        } else {
          const threadRes = await fetch(`/api/email/thread/${msg.threadId}`);
          if (threadRes.ok) {
            const fullThread: FullMessage[] = await threadRes.json();
            threadContextCacheRef.current.set(msg.threadId, fullThread);
            threadContext = fullThread;
          }
        }
      }

      const res = await fetch("/api/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: instruction,
          context: {
            mode: draftMode,
            replyingTo: draftMode === "new" ? undefined : msg,
            thread: threadContext,
          },
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? `Draft failed (${res.status})`);
      }

      if (res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let accumulated = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          accumulated += decoder.decode(value, { stream: true });
          setReplyBody(plainTextToHtml(accumulated));
        }
        const remaining = decoder.decode();
        if (remaining) {
          accumulated += remaining;
        }
        // Append signature after streaming completes (AI does not write sign-off)
        setReplyBody(plainTextToHtml(withSignature(accumulated.trimEnd(), signature)));
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "AI draft failed";
      setAiDraftError(errMsg);
      console.error("[ai-draft]", errMsg);
    } finally {
      setAiDrafting(false);
    }
  }

  /* ─── Render ───────────────────────────────────────── */

  // Reading-pane ⋮ kebab + Tasks/HubSpot popovers (ReadingPane, Task 8) — mutually
  // exclusive so outside-click/Escape never has to pick between two open overlays.
  const [menuOpen, setMenuOpen] = useState(false);
  const [hubspotOpen, setHubspotOpen] = useState(false);
  const [tasksMenuOpen, setTasksMenuOpen] = useState(false);

  function openMoreMenu() {
    setMenuOpen((previous) => !previous);
    setHubspotOpen(false);
    setTasksMenuOpen(false);
  }
  function openHubspotPopover() {
    setHubspotOpen((previous) => !previous);
    setMenuOpen(false);
    setTasksMenuOpen(false);
  }
  function openTasksPopover() {
    setTasksMenuOpen((previous) => !previous);
    setMenuOpen(false);
    setHubspotOpen(false);
  }

  const unreadCount = messages.filter((m) => !m.isRead).length;
  const filteredMessages = useMemo(() => {
    if (listFilter === "unread") return messages.filter((m) => !m.isRead);
    if (listFilter === "flagged") return messages.filter((m) => m.isStarred);
    return messages;
  }, [messages, listFilter]);

  /* ─── Open the first message on load ─────────────────
     The source shows the reading room occupied — a message is open, and it is
     the hero of the screen. Landing on an empty void across ~74% of the page is
     the deviation, not the design.

     This routes through the very same `handleExpand` a row click does, so
     read/unread, snooze-clearing and thread loading all behave exactly as a
     normal open — it does not mark anything read that a click would not.

     Guarded to once per list context (folder / label / category / filter /
     search): if the user closes the message, `handleExpand`'s toggle leaves it
     closed instead of springing it back open on the next render. */
  const autoOpenedContextRef = useRef<string | null>(null);
  const handleExpandRef = useRef<((msg: InboxMessage) => void) | null>(null);
  const listContextKey = `${activeFolder}|${activeLabelId ?? ""}|${activeTab}|${listFilter}|${searchQuery}`;

  useEffect(() => {
    handleExpandRef.current = (msg) => {
      void handleExpand(msg);
    };
  });

  useEffect(() => {
    if (loading) return;
    if (autoOpenedContextRef.current === listContextKey) return;

    const first = filteredMessages[0];
    if (!first) return;

    autoOpenedContextRef.current = listContextKey;
    if (expandedRowMessageId) return; // the user already has something open
    handleExpandRef.current?.(first);
  }, [loading, listContextKey, filteredMessages, expandedRowMessageId]);

  const expandedRowMessage = useMemo(
    () =>
      expandedRowMessageId
        ? messages.find((message) => message.id === expandedRowMessageId) ?? null
        : null,
    [expandedRowMessageId, messages]
  );
  const selectedThreadSummary = useMemo(
    () =>
      expandedMessageId
        ? threadMessages.find((message) => message.id === expandedMessageId) ?? null
        : null,
    [expandedMessageId, threadMessages]
  );
  const detailMessage = expandedMsg ?? selectedThreadSummary ?? expandedRowMessage;
  const showExpandedDetail = Boolean(detailMessage) || Boolean(expandedThreadId);
  const isInlineMode =
    mode === "reply" || mode === "reply-all" || mode === "forward";
  const sanitizedExpandedBody = useMemo(
    () => (expandedMsg?.body ? sanitizeEmailHtmlForDisplay(expandedMsg.body) : ""),
    [expandedMsg?.body]
  );
  const calendarInviteActions = useMemo(
    () => (expandedMsg?.body ? extractCalendarInviteActions(expandedMsg.body) : []),
    [expandedMsg?.body]
  );
  const hasGoogleCalendarInviteLinks = useMemo(
    () =>
      calendarInviteActions.length > 0 ||
      /calendar\.google\.com|google\.com\/calendar/i.test(expandedMsg?.body ?? ""),
    [calendarInviteActions.length, expandedMsg?.body]
  );
  const userLabels = labels
    .filter((label) => label.type === "user")
    .sort((a, b) => a.name.localeCompare(b.name));
  const moveDestinations = useMemo(
    () => [
      ...SYSTEM_MOVE_DESTINATIONS,
      ...userLabels.map(
        (label) =>
          ({
            id: label.id,
            name: label.name,
            type: "label",
          }) satisfies MoveDestination
      ),
    ],
    [userLabels]
  );
  const filteredMoveDestinations = useMemo(() => {
    if (!moveDialogQuery.trim()) return moveDestinations;

    return moveDestinations
      .map((destination) => ({
        destination,
        score: getSearchMatchScore(destination.name, moveDialogQuery),
      }))
      .filter(
        (entry): entry is { destination: MoveDestination; score: number } =>
          entry.score !== null
      )
      .sort(
        (a, b) =>
          a.score - b.score ||
          a.destination.name.localeCompare(b.destination.name)
      )
      .map(({ destination }) => destination);
  }, [moveDestinations, moveDialogQuery]);

  function selectMoveDestinationAt(index: number) {
    const destination = filteredMoveDestinations[index];
    if (!destination) return;
    setMoveDialogHighlightedIdx(index);
    setMoveDialogSelectedId(destination.id);
  }

  useEffect(() => {
    setSuppressedMessageIds([]);
    setSuppressedThreadIds([]);
  }, [activeFolder, activeLabelId, activeTab, searchQuery]);

  useEffect(() => {
    if (!moveDialogMessage) return;
    if (!filteredMoveDestinations.length) {
      setMoveDialogSelectedId(null);
      return;
    }

    setMoveDialogSelectedId((previous) =>
      previous && filteredMoveDestinations.some((destination) => destination.id === previous)
        ? previous
        : filteredMoveDestinations[0]?.id ?? null
    );
  }, [filteredMoveDestinations, moveDialogMessage]);
  const labelNameById = useMemo(
    () =>
      new Map<string, string>([
        ...Object.entries(SYSTEM_LABEL_NAMES),
        ...labels.map((label) => [label.id, label.name] as const),
      ]),
    [labels]
  );
  const selectedMoveDestination = useMemo(
    () =>
      filteredMoveDestinations.find(
        (destination) => destination.id === moveDialogSelectedId
      ) ?? filteredMoveDestinations[0] ?? null,
    [filteredMoveDestinations, moveDialogSelectedId]
  );

  const folderLabel = activeLabelId
    ? labels.find((label) => label.id === activeLabelId)?.name ?? "Label"
    : activeFolder === "inbox"
      ? GMAIL_CATEGORY_LABELS[activeTab]
      : GMAIL_FOLDERS.find((f) => f.value === activeFolder)?.label ?? "Inbox";
  const expandedActionTarget = detailMessage
    ? buildActionTarget(
        {
          id: detailMessage.id,
          threadId: detailMessage.threadId,
          subject: detailMessage.subject,
          isRead: detailMessage.isRead,
          isStarred: detailMessage.isStarred,
        },
        "thread"
      )
    : null;
  const expandedActionBusy = expandedActionTarget
    ? actionLoading === expandedActionTarget.messageId
    : false;
  const inlineComposerLabel =
    mode === "forward" ? "Forward" : mode === "reply-all" ? "Reply All" : "Reply";
  const showInlineCcField =
    mode === "reply-all" || mode === "forward" || Boolean(replyCc.trim());
  const composePrimaryButtonClass =
    "h-10 rounded-full bg-[var(--wb-accent)] px-4 text-sm font-medium text-white shadow-none transition-colors hover:bg-[var(--wb-accent)]/85 disabled:opacity-40";
  const composeSecondaryButtonClass =
    "h-10 rounded-full border border-[rgba(255,255,255,0.12)] bg-[rgba(255,255,255,0.04)] px-4 text-sm font-medium text-[rgba(255,255,255,0.84)] transition-colors hover:bg-[rgba(255,255,255,0.08)] hover:text-white disabled:opacity-40";
  const composeSubtleButtonClass =
    "h-10 rounded-full px-3 text-sm font-medium text-[rgba(255,255,255,0.72)] transition-colors hover:bg-[rgba(255,255,255,0.06)] hover:text-white disabled:opacity-40";
  const quickSnoozeOptions = buildQuickSnoozeOptions(new Date());

  function clearSnoozeMetadata(threadId: string) {
    setMessages((previous) =>
      previous.map((message) =>
        message.threadId === threadId
          ? { ...message, snoozeState: undefined, snoozedUntil: undefined }
          : message
      )
    );
    setThreadMessages((previous) =>
      previous.map((message) =>
        message.threadId === threadId
          ? { ...message, snoozeState: undefined, snoozedUntil: undefined }
          : message
      )
    );
    setExpandedMsg((previous) =>
      previous?.threadId === threadId
        ? { ...previous, snoozeState: undefined, snoozedUntil: undefined }
        : previous
    );
  }

  async function clearDueSnooze(threadId: string) {
    clearSnoozeMetadata(threadId);
    try {
      await fetch(`/api/email/snooze?threadId=${encodeURIComponent(threadId)}`, {
        method: "DELETE",
      });
    } catch {
      // Keep due-snooze cleanup silent during thread open.
    }
  }

  async function handleSnoozeThread(until: Date) {
    const currentMessage = expandedMsg;
    if (!currentMessage || snoozeLoading) return;

    if (Number.isNaN(until.getTime()) || until.getTime() <= Date.now()) {
      setError("Pick a future time to snooze this email.");
      return;
    }

    setSnoozeLoading(true);
    const nextLoadedMessage =
      activeFolder === "inbox" &&
      !activeLabelId &&
      expandedThreadId === currentMessage.threadId
        ? getAdjacentLoadedMessage({
            messageId: currentMessage.id,
            threadId: currentMessage.threadId,
            scope: "thread",
          })
        : null;

    try {
      const res = await fetch("/api/email/snooze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          threadId: currentMessage.threadId,
          messageId: currentMessage.id,
          subject: currentMessage.subject || "(No subject)",
          snoozeUntil: until.toISOString(),
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? "Failed to snooze email");
      }

      setError(null);
      setCustomSnoozeOpen(false);
      clearSnoozeMetadata(currentMessage.threadId);
      invalidateEmailCaches();

      if (activeFolder === "inbox" && !activeLabelId) {
        setMessages((previous) =>
          previous.filter((message) => message.threadId !== currentMessage.threadId)
        );
        if (expandedThreadId === currentMessage.threadId) {
          resetExpandedThread();
          if (nextLoadedMessage) {
            void handleExpand(nextLoadedMessage);
          } else {
            setMode("idle");
          }
        }
      }

      await refreshCurrentInbox({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to snooze email");
    } finally {
      setSnoozeLoading(false);
    }
  }

  function openCustomSnoozeDialog() {
    setCustomSnoozeValue(toDateTimeLocalValue(buildQuickSnoozeOptions(new Date())[0].until));
    setCustomSnoozeOpen(true);
  }

  async function handleCustomSnoozeSubmit() {
    const parsed = parseDateTimeLocalValue(customSnoozeValue);
    if (!parsed || parsed.getTime() <= Date.now()) {
      setError("Pick a future time to snooze this email.");
      return;
    }

    await handleSnoozeThread(parsed);
  }

  async function openOriginalDialog(msgOverride?: FullMessage) {
    const msg = msgOverride ?? expandedMsg;
    if (!msg || originalLoading) return;

    setOriginalDialogOpen(true);
    setOriginalMessageSubject(msg.subject || "(No subject)");

    if (originalMessageId === msg.id && originalMessageRaw) {
      return;
    }

    setOriginalLoading(true);
    setOriginalError(null);
    setOriginalMessageId(msg.id);
    setOriginalMessageRaw("");

    try {
      const res = await fetch(`/api/email/${msg.id}/original`);
      const data = (await res.json().catch(() => null)) as
        | { raw?: string; error?: string }
        | null;
      if (!res.ok) {
        throw new Error(data?.error ?? "Failed to load original email");
      }

      setOriginalMessageRaw(data?.raw ?? "");
    } catch (err) {
      setOriginalError(err instanceof Error ? err.message : "Failed to load original email");
    } finally {
      setOriginalLoading(false);
    }
  }

  function downloadOriginalEmail() {
    if (!originalMessageRaw || typeof window === "undefined") return;

    const blob = new Blob([originalMessageRaw], {
      type: "message/rfc822;charset=utf-8",
    });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${sanitizeDownloadFilename(originalMessageSubject || "email")}.eml`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
  }

  function handlePrintEmail(msgOverride?: FullMessage) {
    const msg = msgOverride ?? expandedMsg;
    if (!msg || typeof window === "undefined") return;

    const printWindow = window.open("", "_blank", "width=960,height=720");
    if (!printWindow) {
      setError("Allow pop-ups in your browser to print or save this email as PDF.");
      return;
    }

    const bodyHtml =
      msg.id === expandedMsg?.id
        ? sanitizedExpandedBody
        : sanitizeEmailHtmlForDisplay(msg.body);

    printWindow.document.open();
    printWindow.document.write(buildPrintableEmailDocument(msg, bodyHtml));
    printWindow.document.close();
    printWindow.focus();
    printWindow.onafterprint = () => {
      printWindow.close();
    };
    window.setTimeout(() => {
      printWindow.print();
    }, 250);
  }

  function handleExpandedAction(action: string) {
    if (!expandedActionTarget) return;
    void handleMessageAction(expandedActionTarget, action);
  }

  function handleOpenExpandedMoveDialog() {
    if (!expandedActionTarget) return;
    openMoveDialog(expandedActionTarget);
  }
  const aiPromptTitle =
    aiPromptMode === "forward"
      ? "Prompt forwarding note"
      : aiPromptMode === "new"
        ? "Prompt email draft"
        : "Prompt reply draft";
  const aiPromptDescription =
    aiPromptMode === "forward"
      ? "Tell the AI what kind of forwarding note to write. It will draft the body only."
      : aiPromptMode === "new"
        ? "Tell the AI what this email should say. It will draft the body only."
        : "Tell the AI how you want this reply to sound. It will draft the body only.";
  const aiPromptPlaceholder =
    aiPromptMode === "forward"
      ? "Example: Forward this to the team and explain why it matters for tomorrow's meeting."
      : aiPromptMode === "new"
        ? "Example: Write a concise follow-up to Sarah confirming Thursday at 2 PM and asking for the deck."
        : "Example: Thank them, confirm next Tuesday works, and keep it warm but brief.";
  const expandedMessageIndex = expandedRowMessageId
    ? messages.findIndex((message) => message.id === expandedRowMessageId)
    : -1;
  const canOpenPreviousMessage = expandedMessageIndex > 0;
  const canOpenNextMessage =
    expandedMessageIndex !== -1 &&
    (expandedMessageIndex < messages.length - 1 || Boolean(nextPageToken));
  const canReplyAll = Boolean(
    expandedMsg &&
      (splitAddressHeader(expandedMsg.to).length > 1 ||
        splitAddressHeader(expandedMsg.cc ?? "").length > 0)
  );
  const threadHistoryMessages = useMemo(
    () =>
      [...threadMessages]
        .reverse()
        .filter((message) => message.id !== expandedMessageId),
    [expandedMessageId, threadMessages]
  );
  const visibleThreadHistoryMessages = showAllThreadHistory
    ? threadHistoryMessages
    : threadHistoryMessages.slice(0, THREAD_HISTORY_PREVIEW_COUNT);
  const hiddenThreadHistoryCount = Math.max(
    0,
    threadHistoryMessages.length - visibleThreadHistoryMessages.length
  );
  const detailSubject = detailMessage?.subject || (showExpandedDetail ? "Loading message..." : "(No subject)");
  const detailSenderName = detailMessage ? formatSender(detailMessage.from) : "Loading…";
  const detailRecipient = detailMessage?.to ? extractEmail(detailMessage.to) : "—";
  const detailFromAddress = detailMessage ? extractEmail(detailMessage.from) : "";
  /* "Reply to {FirstName}" on the pinned card. The design source carries an
     explicit `firstName` per sender; real mail does not, so derive it — and trim
     the trailing punctuation a company sender leaves behind ("Anthropic, PBC"
     would otherwise read "Reply to Anthropic,"). */
  const replyFirstName =
    detailSenderName.split(/\s+/)[0]?.replace(/[,;:.]+$/, "") || detailSenderName;
  /* ─── EmailListPane (Task 7) view-model adapter ───────
     EmailListPane is presentational; every handler below just adapts the pane's
     id-based callbacks to the real state/handlers that already own the logic. */

  function closeFolderMenu() {
    setFolderMenuOpen(false);
    folderTriggerRef.current?.focus();
  }

  function handleSelectRow(id: string) {
    const msg = messages.find((m) => m.id === id);
    if (msg) void handleExpand(msg);
  }

  function handleToggleSelectedEmail(id: string) {
    setSelectedEmailIds((current) =>
      current.includes(id)
        ? current.filter((selectedId) => selectedId !== id)
        : [...current, id]
    );
  }

  function handleToggleSelectAllVisible() {
    const visibleIds = filteredMessages.map((message) => message.id);
    const visibleIdSet = new Set(visibleIds);
    const allVisibleSelected =
      visibleIds.length > 0 && visibleIds.every((id) => selectedEmailIds.includes(id));

    if (allVisibleSelected) {
      setSelectedEmailIds((current) =>
        current.filter((id) => !visibleIdSet.has(id))
      );
      return;
    }

    const nextVisibleIds = visibleIds.slice(0, MAX_BULK_EMAIL_TARGETS);
    setSelectedEmailIds(nextVisibleIds);
    if (visibleIds.length > MAX_BULK_EMAIL_TARGETS) {
      setError(`Selected the first ${MAX_BULK_EMAIL_TARGETS} visible emails.`);
    }
  }

  async function handleBulkTrash() {
    if (bulkActionLoading || activeFolder === "trash") return;

    const selectedIdSet = new Set(selectedEmailIds);
    const targetsByThread = new Map<string, EmailActionTarget>();
    for (const message of filteredMessages) {
      if (!selectedIdSet.has(message.id) || targetsByThread.has(message.threadId)) continue;
      targetsByThread.set(message.threadId, buildActionTarget(message, "thread"));
    }
    const targets = [...targetsByThread.values()];

    if (targets.length === 0) return;
    if (targets.length > MAX_BULK_EMAIL_TARGETS) {
      setError(`Select no more than ${MAX_BULK_EMAIL_TARGETS} emails at a time.`);
      return;
    }

    setBulkActionLoading(true);
    try {
      const res = await fetch("/api/email/actions/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "trash", targets }),
      });
      const data = await res.json().catch(() => null);

      if (!res.ok) {
        setRequiresGoogleReconnect(data?.code === "GOOGLE_REAUTH_REQUIRED");
        setError(data?.error ?? "Failed to move selected emails to Trash");
        return;
      }

      const succeededThreadIds = new Set<string>(data?.succeededThreadIds ?? []);
      const succeededTargets = targets.filter((target) =>
        succeededThreadIds.has(target.threadId)
      );
      const failedTargets = targets.filter(
        (target) => !succeededThreadIds.has(target.threadId)
      );

      if (succeededTargets.length === 0) {
        setRequiresGoogleReconnect(data?.code === "GOOGLE_REAUTH_REQUIRED");
        setError("The selected emails could not be moved to Trash. Please try again.");
        return;
      }

      const fallbackMessage = filteredMessages.find(
        (message) => !succeededThreadIds.has(message.threadId)
      );

      succeededTargets.forEach((target) => {
        suppressTargetInCurrentView(target);
        removeThreadFromCurrentView(target.threadId);
      });

      const failedThreadIds = new Set(failedTargets.map((target) => target.threadId));
      setSelectedEmailIds(
        filteredMessages
          .filter((message) => failedThreadIds.has(message.threadId))
          .map((message) => message.id)
      );
      setUndoState({
        label: `Moved ${succeededTargets.length} email${succeededTargets.length === 1 ? "" : "s"} to Trash`,
        targets: succeededTargets,
        action: "untrash",
        bulk: true,
      });

      if (failedTargets.length > 0) {
        setRequiresGoogleReconnect(data?.code === "GOOGLE_REAUTH_REQUIRED");
        setError(
          `${failedTargets.length} email${failedTargets.length === 1 ? "" : "s"} could not be moved. They remain selected.`
        );
      } else {
        setRequiresGoogleReconnect(false);
        setError(null);
      }

      if (expandedThreadId && succeededThreadIds.has(expandedThreadId)) {
        resetExpandedThread();
        if (fallbackMessage) void handleExpand(fallbackMessage);
      }

      void fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId, undefined, {
        silent: true,
      });
    } catch (err) {
      setRequiresGoogleReconnect(false);
      setError(err instanceof Error ? err.message : "Failed to move selected emails to Trash");
    } finally {
      setBulkActionLoading(false);
    }
  }

  function handleRowHover(id: string) {
    const msg = messages.find((m) => m.id === id);
    if (!msg) return;
    prefetchMessage(msg.id);
    prefetchThreadSummary(msg.threadId);
  }

  function registerMessageRowRef(id: string, node: HTMLDivElement | null) {
    messageRowRefs.current[id] = node;
  }

  function handleCreateTaskForRow(id: string) {
    const msg = messages.find((m) => m.id === id);
    if (msg) void handleCreateTaskFromMessage(msg);
  }

  function handleSuggestionSelect(index: number) {
    const suggestion = searchSuggestions[index];
    if (suggestion) applySuggestion(suggestion);
  }

  function handleClearSearch() {
    setSelectedEmailIds([]);
    setSearchInput("");
    setSearchQuery("");
  }

  function handleLoadMoreMessages() {
    setLoadingMore(true);
    fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId, nextPageToken);
  }

  const emailListRows = useMemo(
    () =>
      filteredMessages.map((msg) => ({
        id: msg.id,
        name: formatSender(msg.from),
        time: formatDate(msg.date),
        subject: msg.subject || "(No subject)",
        snippet: msg.snippet,
        unread: !msg.isRead,
        starred: msg.isStarred,
        labelBadges: getRowLabelBadges(msg.labels, labelNameById),
        snoozeRevisitLabel:
          msg.snoozeState === "due" && msg.snoozedUntil
            ? formatSnoozeTimestamp(msg.snoozedUntil)
            : undefined,
        taskState: taskCreationState[msg.id],
      })),
    [filteredMessages, labelNameById, taskCreationState]
  );
  const visibleSelectedEmailIds = selectedEmailIds.filter((id) =>
    emailListRows.some((row) => row.id === id)
  );
  const allVisibleEmailsSelected =
    emailListRows.length > 0 &&
    emailListRows.every((row) => visibleSelectedEmailIds.includes(row.id));

  const emailListOutboxItems = useMemo(
    () =>
      outboxItems.map((item) => ({
        id: item.id,
        subject: item.subject,
        to: item.to,
        attachmentsCount: item.attachments.length,
        statusText: formatSendDelayStatus(item, outboxNow),
        isFailed: item.status === "failed",
        isSending: item.status === "sending",
      })),
    [outboxItems, outboxNow]
  );

  const emailListSearchSuggestions = useMemo(
    () => searchSuggestions.map((s) => ({ kind: s.type, label: s.label })),
    [searchSuggestions]
  );

  const emailListEmptyStateMessage =
    listFilter === "unread"
      ? "No unread messages"
      : listFilter === "flagged"
        ? "No flagged messages"
        : activeFolder === "inbox"
          ? activeTab === "all"
            ? "No messages in inbox"
            : `No messages in ${activeTab}`
          : `No messages in ${folderLabel}`;

  const emailListFolderMenu = (
    <FolderMenu
      open={folderMenuOpen}
      activeFolder={activeFolder}
      activeLabelId={activeLabelId}
      activeCategory={activeTab}
      counts={{ inbox: unreadCount }}
      labels={userLabels.map((label) => ({
        id: label.id,
        name: label.name,
        color: labelDotColor(label.id, label.color),
      }))}
      onSelectFolder={(folder) => handleFolderChange(folder as GmailFolder)}
      onSelectLabel={handleLabelChange}
      onSelectCategory={(category) => handleCategoryChange(category as GmailTab)}
      onClose={closeFolderMenu}
      activeListFilter={listFilter}
      onSelectListFilter={(filter) => {
        setSelectedEmailIds([]);
        setListFilter(filter);
      }}
      onRefresh={handleRefresh}
      refreshing={refreshing}
      onEditSignature={() => { setSignatureDraft(signature); setEditingSignature(true); }}
    />
  );

  /* ─── ReadingPane (Task 8) view-model adapter ─────────
     ReadingPane is presentational; the chrome (toolbar/subject/sender row/
     reply-pills/composer shell) is real Ledger markup inside the component
     itself, while the carried-over regions (thread history, calendar invite,
     HTML body, attachments, the inline composer) are built here exactly as
     the pre-extraction JSX did and handed down as slots — restyled to Ledger
     tokens where they held off-brand colors, not reimplemented. */

  const readingPaneMessage: ReadingPaneMessage | null = showExpandedDetail
    ? {
        id: detailMessage?.id ?? "",
        subject: detailSubject,
        senderName: detailSenderName,
        senderEmail: detailFromAddress,
        toMe: Boolean(myEmail) && detailRecipient.toLowerCase() === myEmail.toLowerCase(),
        toHeader: detailMessage?.to ?? "",
        time: detailMessage?.date ? formatDate(detailMessage.date) : "",
        starred: detailMessage?.isStarred,
        isRead: detailMessage?.isRead,
        ccLine: expandedMsg?.cc || undefined,
      }
    : null;

  const readingPaneNextLoading = loadingMore && expandedMessageIndex === messages.length - 1;
  const readingPaneMetaActionsDisabled = !expandedActionTarget || expandedActionBusy;
  const readingPaneContentActionsDisabled = !expandedMsg;

  const readingPaneThreadHistorySlot =
    loadingThread || threadHistoryMessages.length > 0 ? (
      <div style={{ borderBottom: "0.5px solid var(--line)", paddingBottom: 14, marginBottom: 14 }}>
        <button
          type="button"
          onClick={() => setThreadHistoryExpanded((previous) => !previous)}
          style={{
            display: "flex",
            width: "100%",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            borderRadius: "var(--rad-sm)",
            border: "0.5px solid var(--line-strong)",
            background: "var(--fill-1)",
            padding: "10px 12px",
            textAlign: "left",
            cursor: "pointer",
            transition: "all .2s",
          }}
        >
          <div style={{ minWidth: 0 }}>
            <p style={{ margin: 0, fontFamily: "var(--font-mono)", fontSize: 9, letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--t4)" }}>
              Conversation history
            </p>
            <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--t3)" }}>
              {loadingThread
                ? "Loading older messages..."
                : `${threadHistoryMessages.length} other message${threadHistoryMessages.length !== 1 ? "s" : ""}`}
            </p>
          </div>
          <div style={{ display: "flex", flexShrink: 0, alignItems: "center", gap: 8 }}>
            {!loadingThread && (
              <span
                style={{
                  borderRadius: "var(--rad-sm)",
                  border: "0.5px solid var(--line-strong)",
                  background: "var(--fill-2)",
                  padding: "1px 7px",
                  fontFamily: "var(--font-mono)",
                  fontSize: 9,
                  color: "var(--t4)",
                }}
              >
                {threadHistoryMessages.length}
              </span>
            )}
            {loadingThread ? (
              <RefreshCw className="animate-spin" size={14} style={{ color: "var(--t4)" }} />
            ) : (
              <ChevronDown
                size={14}
                style={{ color: "var(--t4)", transition: "transform .2s", transform: threadHistoryExpanded ? "rotate(180deg)" : undefined }}
              />
            )}
          </div>
        </button>

        {threadHistoryExpanded && (
          <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
            {loadingThread ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div className="animate-pulse" style={{ height: 48, borderRadius: "var(--rad-sm)", background: "var(--fill-2)" }} />
                <div className="animate-pulse" style={{ height: 48, borderRadius: "var(--rad-sm)", background: "var(--fill-2)" }} />
              </div>
            ) : (
              <>
                <div style={{ maxHeight: 240, display: "flex", flexDirection: "column", gap: 8, overflowY: "auto", paddingRight: 4 }}>
                  {visibleThreadHistoryMessages.map((threadMsg) => (
                    <button
                      key={threadMsg.id}
                      type="button"
                      onClick={() => handleThreadMessageSelect(threadMsg)}
                      style={{
                        width: "100%",
                        borderRadius: "var(--rad-sm)",
                        border: "0.5px solid var(--line-strong)",
                        background: "var(--fill-1)",
                        padding: "8px 11px",
                        textAlign: "left",
                        fontSize: 12,
                        cursor: "pointer",
                        transition: "all .2s",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500, color: "var(--t1)" }}>
                          {formatSender(threadMsg.from)}
                        </span>
                        <span style={{ flexShrink: 0, fontFamily: "var(--font-mono)", fontSize: 9, color: "var(--t4)" }}>
                          {formatDate(threadMsg.date)}
                        </span>
                      </div>
                      <p
                        style={{
                          margin: "3px 0 0",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          color: "var(--t3)",
                        }}
                      >
                        {threadMsg.snippet}
                      </p>
                    </button>
                  ))}
                </div>
                {threadHistoryMessages.length > THREAD_HISTORY_PREVIEW_COUNT && (
                  <button
                    type="button"
                    onClick={() => setShowAllThreadHistory((previous) => !previous)}
                    style={{
                      alignSelf: "flex-start",
                      border: 0,
                      background: "transparent",
                      fontFamily: "var(--font-mono)",
                      fontSize: 10,
                      letterSpacing: "0.08em",
                      color: "var(--t3)",
                      cursor: "pointer",
                      transition: "color .2s",
                    }}
                  >
                    {showAllThreadHistory
                      ? "Show fewer messages"
                      : `Show ${hiddenThreadHistoryCount} older message${hiddenThreadHistoryCount !== 1 ? "s" : ""}`}
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    ) : null;

  const readingPaneInviteSlot =
    calendarInviteActions.length > 0 ? (
      <div
        style={{
          marginBottom: 16,
          borderRadius: "var(--rad-sm)",
          border: "0.5px solid var(--line-strong)",
          background: "var(--fill-1)",
          padding: "10px 12px",
          fontSize: 11,
          color: "var(--t3)",
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <span style={{ marginRight: 4, color: "var(--t4)" }}>Respond here:</span>
          {calendarInviteActions.map((action) => (
            <button
              key={action.responseStatus}
              type="button"
              className="act-btn"
              disabled={inviteResponseLoading !== null}
              onClick={() => void handleCalendarInviteResponse(action)}
            >
              {inviteResponseLoading === action.responseStatus ? "Saving..." : inviteResponseLabel(action.responseStatus)}
            </button>
          ))}
        </div>
        {inviteResponseResult && (
          <div
            style={{
              marginTop: 8,
              display: "flex",
              alignItems: "center",
              gap: 8,
              color: inviteResponseResult.ok ? "var(--green)" : "var(--red)",
            }}
          >
            {inviteResponseResult.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
            {inviteResponseResult.message}
          </div>
        )}
      </div>
    ) : hasGoogleCalendarInviteLinks ? (
      <div
        style={{
          marginBottom: 16,
          borderRadius: "var(--rad-sm)",
          border: "0.5px solid var(--line-strong)",
          background: "var(--fill-1)",
          padding: "10px 12px",
          fontSize: 11,
          color: "var(--t3)",
        }}
      >
        This invite uses a Google Calendar link format Motion does not recognize yet.
      </div>
    ) : null;

  const readingPaneBodySlot = loadingBody ? (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="animate-pulse" style={{ height: 12, width: "100%", borderRadius: 4, background: "var(--fill-2)" }} />
      <div className="animate-pulse" style={{ height: 12, width: "85%", borderRadius: 4, background: "var(--fill-2)" }} />
      <div className="animate-pulse" style={{ height: 12, width: "70%", borderRadius: 4, background: "var(--fill-2)" }} />
      <div className="animate-pulse" style={{ height: 12, width: "90%", borderRadius: 4, background: "var(--fill-2)" }} />
    </div>
  ) : expandedMsg?.body && sanitizedExpandedBody ? (
    <EmailBody
      body={expandedMsg.body}
      messageId={expandedMsg.id}
      attachments={expandedMsg.attachments}
      onLinkClick={handleExpandedBodyLinkClick}
    />
  ) : expandedMsg?.body ? (
    /* The body loaded but carried no prose (an image-only or all-markup send).
       Say so and point at the escape hatch rather than rendering an empty void —
       a message that silently reads as blank is indistinguishable from a bug. */
    <div
      style={{
        borderRadius: "var(--rad-sm)",
        border: "0.5px solid var(--line-strong)",
        background: "var(--fill-1)",
        padding: "10px 12px",
        fontSize: 11,
        color: "var(--t3)",
      }}
    >
      This message has no readable text — it is images or markup only. Use ⋮ → View original to see
      the raw source.
    </div>
  ) : expandedMsg ? (
    <p style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--t4)" }}>
      No content
    </p>
  ) : (
    <div
      style={{
        borderRadius: "var(--rad-sm)",
        border: "0.5px solid var(--line-strong)",
        background: "var(--fill-1)",
        padding: "10px 12px",
        fontSize: 11,
        color: "var(--t3)",
      }}
    >
      Could not load the full email body yet.
    </div>
  );

  const readingPaneAttachmentsSlot =
    expandedMsg && expandedMsg.attachments.length > 0 ? (
      <div style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 8 }}>
        {expandedMsg.attachments.map((att, i) => (
          <div
            key={i}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 14,
              borderRadius: "var(--rad)",
              border: "0.5px solid var(--wb-accent-20)",
              background: "var(--fill-1)",
              padding: 14,
            }}
          >
            <div style={{ borderRadius: "var(--rad-sm)", background: "var(--wb-accent-12)", padding: 8 }}>
              <FileText size={18} style={{ color: "var(--wb-accent)" }} />
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <p
                style={{
                  margin: 0,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  fontFamily: "var(--font-sans)",
                  fontSize: 12,
                  fontWeight: 700,
                  color: "var(--t1)",
                }}
              >
                {att.filename}
              </p>
              <p style={{ margin: "3px 0 0", fontFamily: "var(--font-mono)", fontSize: 9, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--t4)" }}>
                {formatAttachmentSize(att.size)} • {att.mimeType.split("/").pop()?.toUpperCase()}
              </p>
            </div>
            <button
              type="button"
              className="act-btn ai"
              style={{ flexShrink: 0 }}
              onClick={async () => {
                try {
                  const res = await fetch(
                    `/api/email/${expandedMsg.id}/attachments/${encodeURIComponent(att.attachmentId)}`
                  );
                  if (!res.ok) throw new Error("Download failed");
                  const blob = await res.blob();
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = att.filename;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  URL.revokeObjectURL(url);
                } catch (err) {
                  console.error("Attachment download failed:", err);
                }
              }}
            >
              Download
            </button>
          </div>
        ))}
      </div>
    ) : null;

  const readingPaneComposerSlot = isInlineMode ? (
    <div className="composer">
      <div className="workbench-scroll" style={{ maxHeight: "min(30vh, 320px)", overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--t4)" }}>
            {inlineComposerLabel}
          </span>
          <button type="button" onClick={resetCompose} className="rt-ico" aria-label="Close composer">
            <X size={14} />
          </button>
        </div>

        {mode === "forward" || mode === "reply-all" ? (
          <RecipientInput
            value={replyTo}
            onChange={setReplyTo}
            placeholder="To: person@example.com"
            className="h-9 rounded-sm border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.05)] text-sm"
            autoFocus
          />
        ) : (
          <p style={{ margin: 0, fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: "0.05em", color: "var(--t3)" }}>To: {replyTo}</p>
        )}

        {showInlineCcField && (
          <RecipientInput
            value={replyCc}
            onChange={setReplyCc}
            placeholder="Cc"
            className="h-9 rounded-sm border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.05)] text-sm"
          />
        )}

        <EmailRichTextEditor
          value={replyBody}
          onChange={setReplyBody}
          placeholder={mode === "forward" ? "Add a note..." : "Write your reply..."}
          editorClassName="max-h-[min(20vh,220px)]"
          autoFocus={mode === "reply"}
        />

        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <button type="button" className="act-btn" onClick={openAttachmentPicker} disabled={sending}>
            <Paperclip size={14} /> Attach files
          </button>
          {composerAttachments.length > 0 && (
            <span style={{ fontSize: 11, color: "var(--t3)" }}>
              {composerAttachments.length} file{composerAttachments.length === 1 ? "" : "s"} • {formatAttachmentSize(composerAttachmentBytes)}
            </span>
          )}
        </div>
        {composerAttachments.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {composerAttachments.map((file) => (
              <div
                key={attachmentKey(file)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  borderRadius: "var(--rad-sm)",
                  border: "0.5px solid var(--line-strong)",
                  background: "var(--fill-1)",
                  padding: "7px 11px",
                  fontSize: 12,
                  color: "var(--t1)",
                }}
              >
                <Paperclip size={14} style={{ color: "var(--t4)" }} />
                <span style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{file.name}</span>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--t4)" }}>{formatAttachmentSize(file.size)}</span>
                <button
                  type="button"
                  onClick={() => removeComposerAttachment(file)}
                  aria-label={`Remove ${file.name}`}
                  style={{ display: "flex", border: 0, background: "transparent", color: "var(--t4)", cursor: "pointer", padding: 2 }}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}

        {sendResult && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              borderRadius: "var(--rad-sm)",
              border: `0.5px solid ${sendResult.ok ? "var(--green)" : "var(--red)"}`,
              background: sendResult.ok
                ? "color-mix(in srgb, var(--green) 12%, transparent)"
                : "color-mix(in srgb, var(--red) 12%, transparent)",
              padding: "8px 11px",
              fontSize: 12,
              color: sendResult.ok ? "var(--green)" : "var(--red)",
            }}
          >
            {sendResult.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
            {sendResult.message}
          </div>
        )}

        {aiDraftError && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              borderRadius: "var(--rad-sm)",
              border: "0.5px solid var(--red)",
              background: "color-mix(in srgb, var(--red) 12%, transparent)",
              padding: "8px 11px",
              fontSize: 12,
              color: "var(--red)",
            }}
          >
            <AlertCircle size={14} style={{ flexShrink: 0 }} />
            {aiDraftError}
          </div>
        )}
      </div>

      <div className="composer-bar" style={{ flexWrap: "wrap", gap: 12 }}>
        <div className="composer-left" style={{ flexWrap: "wrap" }}>
          <button
            type="button"
            className="send-btn"
            onClick={handleSend}
            disabled={!replyTo.trim() || !replySubject.trim() || !replyPlainBody || sending}
          >
            <Send size={14} /> {sending ? "Scheduling..." : "Send"}
          </button>
          <button
            type="button"
            className="act-btn"
            onClick={handleSaveDraft}
            disabled={!replyTo.trim() || !replySubject.trim() || sending}
          >
            <FileEdit size={14} /> Save draft
          </button>
          <button
            type="button"
            className="act-btn ai"
            onClick={() => openAiDraftDialog(mode === "forward" ? "forward" : "reply")}
            disabled={aiDrafting}
          >
            <Sparkles size={14} /> {aiDrafting ? "Writing..." : "AI draft"}
          </button>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button type="button" className="act-btn" onClick={resetCompose}>
            Discard
          </button>
          <button
            type="button"
            className="rt-ico"
            onClick={() => {
              void openNextMessage();
            }}
            disabled={!canOpenNextMessage || loadingMore}
            aria-label="Next message"
            title="Next message"
          >
            {loadingMore && expandedMessageIndex === messages.length - 1 ? (
              <RefreshCw size={14} className="animate-spin" />
            ) : (
              <ArrowRight size={14} />
            )}
          </button>
        </div>
      </div>
      <p style={{ margin: 0, fontFamily: "var(--font-mono)", fontSize: 9, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--t4)" }}>
        Emails stay in outbox 60s before sending. Cancel or send immediately from the list panel.
      </p>
    </div>
  ) : undefined;

  const readingPaneTasksPopover = (
    <TasksPopover
      open={tasksMenuOpen}
      messageId={expandedMsg?.id ?? null}
      createState={expandedMsg ? (taskCreationState[expandedMsg.id] ?? "idle") : "idle"}
      onCreateFromEmail={() => {
        if (expandedMsg) void handleCreateTaskFromMessage(expandedMsg);
      }}
      onClose={() => setTasksMenuOpen(false)}
    />
  );

  const hubspotContact = hubspotProfile?.contact ?? null;
  const hubspotFirstDeal = hubspotProfile?.deals?.[0] ?? null;
  const readingPaneHubspotDeal =
    hubspotContact || hubspotFirstDeal
      ? {
          stage: hubspotFirstDeal?.stage,
          amount: hubspotFirstDeal?.amount != null ? formatHubSpotCurrency(hubspotFirstDeal.amount) : undefined,
          lifecycle: hubspotContact?.lifecycleStage ? formatHubSpotLifecycleStage(hubspotContact.lifecycleStage) : undefined,
          lastActivity: hubspotContact?.lastContactedAt ? formatHubSpotRelativeDate(hubspotContact.lastContactedAt) : undefined,
        }
      : undefined;

  const readingPaneHubspotPopover = (
    <HubSpotPopover
      key={detailFromAddress}
      open={hubspotOpen}
      senderName={detailSenderName}
      senderEmail={detailFromAddress}
      found={hubspotProfile?.found}
      deal={readingPaneHubspotDeal}
      deals={hubspotProfile?.deals}
      recentActivity={hubspotProfile?.recentActivity}
      contact={
        hubspotContact
          ? {
              jobTitle: hubspotContact.jobTitle || undefined,
              phone: hubspotContact.phone || undefined,
              createDate: hubspotContact.createDate || undefined,
            }
          : undefined
      }
      logging={hubspotLogging}
      logResult={hubspotResult}
      error={hubspotProfileError}
      creatingContact={hubspotCreatingContact}
      onLog={() => {
        if (!expandedMsg) return;
        setLastSentEmail({
          to: extractEmail(expandedMsg.from),
          subject: expandedMsg.subject,
          body: expandedMsg.body?.substring(0, 500) ?? expandedMsg.snippet,
        });
        handleLogToHubSpot();
      }}
      onOpenInHubSpot={() => {
        const url = hubspotContact?.hubspotUrl;
        if (url && typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
      }}
      onCreateContact={handleCreateHubSpotContact}
      onClose={() => setHubspotOpen(false)}
    />
  );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)]">
      <Dialog
        open={moveDialogMessage !== null}
        onOpenChange={(open) => {
          if (!open) closeMoveDialog();
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Move Email</DialogTitle>
            <DialogDescription>
              Type a folder or label name to move this message. Partial matches like
              {" "}
              <span className="font-medium text-foreground">Ed Por</span>
              {" "}
              will match
              {" "}
              <span className="font-medium text-foreground">Amaru/Harvard Ed Portal</span>.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={moveDialogQuery}
                onChange={(event) => {
                  setMoveDialogQuery(event.target.value);
                  setMoveDialogHighlightedIdx(0);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    closeMoveDialog();
                    return;
                  }

                  if (!filteredMoveDestinations.length || !moveDialogMessage) return;

                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    selectMoveDestinationAt(
                      (moveDialogHighlightedIdx + 1) % filteredMoveDestinations.length
                    );
                    return;
                  }

                  if (event.key === "ArrowUp") {
                    event.preventDefault();
                    selectMoveDestinationAt(
                      moveDialogHighlightedIdx <= 0
                        ? filteredMoveDestinations.length - 1
                        : moveDialogHighlightedIdx - 1
                    );
                    return;
                  }

                  if (event.key === "Enter") {
                    event.preventDefault();
                    if (!moveDialogMessage || !selectedMoveDestination) return;

                    void (async () => {
                      const moved = await handleMessageAction(
                        {
                          messageId: moveDialogMessage.messageId,
                          threadId: moveDialogMessage.threadId,
                          subject: moveDialogMessage.subject,
                          scope: moveDialogMessage.scope,
                        },
                        `move:${selectedMoveDestination.id}`
                      );
                      if (moved) closeMoveDialog();
                    })();
                  }
                }}
                placeholder="Search folders and labels..."
                className="pl-9"
                autoFocus
              />
            </div>

            <div className="max-h-72 overflow-y-auto rounded-xl border border-border/60 bg-card/60">
              {filteredMoveDestinations.length > 0 ? (
                filteredMoveDestinations.slice(0, 12).map((destination, index) => (
                  <button
                    key={destination.id}
                    type="button"
                    className={cn(
                      "flex w-full items-center justify-between gap-3 border-b border-border/40 px-3 py-2.5 text-left text-sm transition-colors last:border-b-0",
                      moveDialogSelectedId === destination.id
                        ? "bg-primary/10 text-foreground"
                        : index === moveDialogHighlightedIdx
                          ? "bg-muted/60 text-foreground"
                          : "hover:bg-muted/60"
                    )}
                    onMouseEnter={() => {
                      setMoveDialogHighlightedIdx(index);
                    }}
                    onClick={() => {
                      selectMoveDestinationAt(index);
                    }}
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">{destination.name}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {destination.type === "system" ? "System folder" : "Gmail label"}
                      </p>
                    </div>
                    {moveDialogSelectedId === destination.id ? (
                      <span className="shrink-0 rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                        Selected
                      </span>
                    ) : index === 0 && moveDialogQuery.trim() ? (
                      <span className="shrink-0 rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                        Best match
                      </span>
                    ) : null}
                  </button>
                ))
              ) : (
                <div className="px-3 py-4 text-sm text-muted-foreground">
                  No folders matched
                  {moveDialogQuery.trim() ? ` "${moveDialogQuery.trim()}"` : ""}.
                </div>
              )}
            </div>

            {moveDialogMessage && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/50 pt-3">
                <p className="text-xs text-muted-foreground">
                  Moving:
                  {" "}
                  <span className="font-medium text-foreground">
                    {moveDialogMessage.subject}
                  </span>
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="rounded-full border border-border px-3 text-xs"
                    onClick={closeMoveDialog}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    className="rounded-full px-3 text-xs"
                    disabled={!selectedMoveDestination || actionLoading === moveDialogMessage.messageId}
                    onClick={() => {
                      if (!selectedMoveDestination) return;
                      void (async () => {
                        const moved = await handleMessageAction(
                          {
                            messageId: moveDialogMessage.messageId,
                            threadId: moveDialogMessage.threadId,
                            subject: moveDialogMessage.subject,
                            scope: moveDialogMessage.scope,
                          },
                          `move:${selectedMoveDestination.id}`
                        );
                        if (moved) closeMoveDialog();
                      })();
                    }}
                  >
                    {actionLoading === moveDialogMessage.messageId
                      ? "Moving..."
                      : `Move to ${selectedMoveDestination?.name ?? "selected folder"}`}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={customSnoozeOpen} onOpenChange={setCustomSnoozeOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Snooze Email</DialogTitle>
            <DialogDescription>
              Hide this conversation from Inbox until later. Motion stores snoozes locally
              because Gmail&apos;s API does not expose native snooze controls.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {/* Quick presets — previously the toolbar's snooze dropdown items
                (Clock icon), now that the reading pane's kebab collapsed
                straight to this dialog's "Snooze" action. Kept here rather
                than dropped: each still snoozes immediately via the same
                handleSnoozeThread the dropdown used to call. */}
            <div className="flex flex-wrap gap-2">
              {quickSnoozeOptions.map((option) => (
                <Button
                  key={option.id}
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="rounded-full border border-border px-3 text-xs"
                  disabled={snoozeLoading}
                  onClick={() => {
                    void handleSnoozeThread(option.until);
                  }}
                  title={option.description}
                >
                  {option.label}
                </Button>
              ))}
            </div>
            <Input
              type="datetime-local"
              value={customSnoozeValue}
              min={toDateTimeLocalValue(new Date())}
              onChange={(event) => setCustomSnoozeValue(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              It will return to the top of Inbox when the snooze expires.
            </p>
            <div className="flex items-center justify-end gap-2 border-t border-border/50 pt-3">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="rounded-full border border-border px-3 text-xs"
                onClick={() => setCustomSnoozeOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                className="rounded-full px-3 text-xs"
                disabled={snoozeLoading}
                onClick={() => {
                  void handleCustomSnoozeSubmit();
                }}
              >
                {snoozeLoading ? "Snoozing..." : "Snooze email"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={aiPromptOpen} onOpenChange={setAiPromptOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{aiPromptTitle}</DialogTitle>
            <DialogDescription>{aiPromptDescription}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Textarea
              value={aiPromptValue}
              onChange={(event) => setAiPromptValue(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault();
                  void handleAiDraft(aiPromptValue, aiPromptMode);
                }
              }}
              placeholder={aiPromptPlaceholder}
              className="min-h-32 rounded-xl border-border bg-secondary text-sm"
              autoFocus
            />
            <div className="flex items-center justify-between gap-3 border-t border-border/50 pt-3">
              <p className="text-xs text-muted-foreground">Tip: press Cmd/Ctrl + Enter to generate.</p>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="rounded-full border border-border px-3 text-xs"
                  onClick={() => setAiPromptOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="rounded-full px-3 text-xs"
                  disabled={!aiPromptValue.trim() || aiDrafting}
                  onClick={() => {
                    void handleAiDraft(aiPromptValue, aiPromptMode);
                  }}
                >
                  {aiDrafting ? "Drafting..." : "Generate draft"}
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={originalDialogOpen} onOpenChange={setOriginalDialogOpen}>
        <DialogContent className="max-w-5xl">
          <DialogHeader>
            <DialogTitle>Original email source</DialogTitle>
            <DialogDescription>
              Raw MIME for {originalMessageSubject || "the selected email"}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                Download the raw message or use Print / Save PDF from the browser dialog.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="rounded-full border border-border px-3 text-xs"
                  onClick={() => handlePrintEmail()}
                  disabled={!expandedMsg}
                >
                  <Printer className="h-3.5 w-3.5" />
                  Print / Save PDF
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="rounded-full border border-border px-3 text-xs"
                  onClick={downloadOriginalEmail}
                  disabled={!originalMessageRaw}
                >
                  <Download className="h-3.5 w-3.5" />
                  Download .eml
                </Button>
              </div>
            </div>

            <div className="max-h-[60vh] overflow-auto rounded-xl border border-border/60 bg-card/60">
              {originalLoading ? (
                <div className="space-y-2 p-4">
                  <Skeleton className="h-4 w-full rounded bg-[rgba(255,255,255,0.05)]" />
                  <Skeleton className="h-4 w-[94%] rounded bg-[rgba(255,255,255,0.05)]" />
                  <Skeleton className="h-4 w-[88%] rounded bg-[rgba(255,255,255,0.05)]" />
                  <Skeleton className="h-4 w-[82%] rounded bg-[rgba(255,255,255,0.05)]" />
                </div>
              ) : originalError ? (
                <div className="p-4 text-sm text-red-300">{originalError}</div>
              ) : (
                <pre className="overflow-x-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-6 text-[rgba(255,255,255,0.78)]">
                  {originalMessageRaw || "No raw source available."}
                </pre>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <div className="flex min-h-0 flex-1">
        {/* Main content: two-panel split */}
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <input
            ref={attachmentInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleAttachmentSelection}
          />

          {/* ═══ LEFT PANEL: Email List (EmailListPane, Task 7) ═══ */}
          <EmailListPane
            collapsed={emailListCollapsed}
            onToggleCollapse={() => {
              setEmailListCollapsed((prev) => !prev);
              setFolderMenuOpen(false);
            }}
            folderLabel={folderLabel}
            unreadCount={unreadCount}
            messages={emailListRows}
            selectedId={expandedRowMessageId}
            onSelect={handleSelectRow}
            selectionEnabled={activeFolder !== "trash"}
            selectedIds={visibleSelectedEmailIds}
            allVisibleSelected={allVisibleEmailsSelected}
            onToggleSelected={handleToggleSelectedEmail}
            onToggleSelectAll={handleToggleSelectAllVisible}
            onClearSelection={() => setSelectedEmailIds([])}
            onBulkTrash={handleBulkTrash}
            bulkActionLoading={bulkActionLoading}
            onRowHover={handleRowHover}
            registerRowRef={registerMessageRowRef}
            registerScrollContainer={(node) => {
              messageListRef.current = node;
            }}
            searchInput={searchInput}
            onSearchChange={(v) => {
              setSearchInput(v);
              setHighlightedIdx(0);
              setSearchFocused(true);
            }}
            onSearchKeyDown={handleSearchKeyDown}
            onSearchSubmit={handleSearch}
            onSearchFocus={() => setSearchFocused(true)}
            onSearchBlur={() => {
              setTimeout(() => setSearchFocused(false), 150);
            }}
            searchActive={Boolean(searchQuery)}
            onClearSearch={handleClearSearch}
            searchFocused={searchFocused}
            searchSuggestions={emailListSearchSuggestions}
            highlightedSuggestionIdx={highlightedIdx}
            onSuggestionSelect={handleSuggestionSelect}
            onSuggestionHover={setHighlightedIdx}
            onCompose={startCompose}
            refreshing={refreshing}
            folderMenu={emailListFolderMenu}
            folderMenuOpen={folderMenuOpen}
            onToggleFolderMenu={() => setFolderMenuOpen((prev) => !prev)}
            registerFolderTrigger={(node) => {
              folderTriggerRef.current = node;
            }}
            onCreateTask={handleCreateTaskForRow}
            loading={loading}
            error={error}
            requiresGoogleReconnect={requiresGoogleReconnect}
            reconnectingGoogle={reconnectingGoogle}
            onReconnectGoogle={handleReconnectGoogle}
            emptyStateMessage={emailListEmptyStateMessage}
            hasMore={Boolean(nextPageToken)}
            loadingMore={loadingMore}
            onLoadMore={handleLoadMoreMessages}
            registerLoadMoreSentinel={(node) => {
              loadMoreSentinelRef.current = node;
            }}
            undoState={undoState}
            undoLoading={undoLoading}
            onUndo={handleUndoLastAction}
            onDismissUndo={() => setUndoState(null)}
            outboxItems={emailListOutboxItems}
            outboxActionLoading={outboxActionLoading}
            onOutboxAction={handleOutboxAction}
          />
          {/* ═══ END LEFT PANEL ═══ */}

          {/* ═══ RIGHT PANEL: Email Detail ═══ */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {/* Signature editor overlay */}
            {editingSignature && (
              <div className="border-b border-[rgba(255,255,255,0.05)] p-6">
                <div className="mb-3 flex items-center justify-between">
                  <span className="font-[Sora,sans-serif] text-sm font-semibold text-white">Email Signature</span>
                  <button
                    type="button"
                    onClick={() => setEditingSignature(false)}
                    className="rounded-full p-1 text-[rgba(255,255,255,0.40)] hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <Textarea
                  value={signatureDraft}
                  onChange={(e) => setSignatureDraft(e.target.value)}
                  placeholder="Your name, title, company..."
                  className="mb-3 min-h-[100px] rounded-sm border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.05)] px-4 py-3 font-mono text-sm leading-6"
                  autoFocus
                />
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    className="rounded-sm bg-[var(--wb-accent)] font-mono text-[10px] tracking-widest uppercase hover:bg-[var(--wb-accent)]/85"
                    onClick={() => {
                      saveSignature(signatureDraft);
                      setSignature(signatureDraft);
                      setEditingSignature(false);
                    }}
                  >
                    Save
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="rounded-sm border border-[rgba(255,255,255,0.10)] font-mono text-[10px] tracking-widest uppercase"
                    onClick={() => setSignatureDraft(DEFAULT_SIGNATURE)}
                  >
                    Reset
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="rounded-sm border border-[rgba(255,255,255,0.10)] font-mono text-[10px] tracking-widest uppercase"
                    onClick={() => setEditingSignature(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {/* Compose new email (standalone) */}
            {mode === "compose" && !expandedThreadId ? (
              <div className="flex flex-1 flex-col p-6">
                <div className="mb-4 flex items-center justify-between">
                  <span className="font-[Sora,sans-serif] text-lg font-bold text-white">New Message</span>
                  <button
                    type="button"
                    onClick={resetCompose}
                    className="rounded-full p-1 text-[rgba(255,255,255,0.40)] hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="space-y-3">
                  <RecipientInput
                    value={replyTo}
                    onChange={setReplyTo}
                    placeholder="To: person@example.com"
                    className="h-9 rounded-sm border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.05)] text-sm"
                    autoFocus
                  />
                  <RecipientInput
                    value={replyCc}
                    onChange={setReplyCc}
                    placeholder="Cc (optional)"
                    className="h-9 rounded-sm border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.05)] text-sm"
                  />
                  <Input
                    value={replySubject}
                    onChange={(e) => setReplySubject(e.target.value)}
                    placeholder="Subject"
                    className="h-9 rounded-sm border-[rgba(255,255,255,0.10)] bg-[rgba(255,255,255,0.05)] text-sm"
                  />
                  <EmailRichTextEditor
                    value={replyBody}
                    onChange={setReplyBody}
                    placeholder="Write your message..."
                  />
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        className="rounded-sm border border-[rgba(255,255,255,0.10)]"
                        onClick={openAttachmentPicker}
                        disabled={sending}
                      >
                        <Paperclip className="h-3.5 w-3.5" />
                        Attach files
                      </Button>
                      {composerAttachments.length > 0 && (
                        <span className="text-[11px] text-[rgba(255,255,255,0.45)]">
                          {composerAttachments.length} file{composerAttachments.length === 1 ? "" : "s"} • {formatAttachmentSize(composerAttachmentBytes)}
                        </span>
                      )}
                    </div>
                    {composerAttachments.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {composerAttachments.map((file) => (
                          <div
                            key={attachmentKey(file)}
                            className="flex items-center gap-2 rounded-sm border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] px-3 py-2 text-xs text-white"
                          >
                            <Paperclip className="h-3.5 w-3.5 text-[rgba(255,255,255,0.40)]" />
                            <span className="max-w-[220px] truncate">{file.name}</span>
                            <span className="font-mono text-[10px] text-[rgba(255,255,255,0.40)]">
                              {formatAttachmentSize(file.size)}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeComposerAttachment(file)}
                              className="rounded-full p-0.5 text-[rgba(255,255,255,0.40)] transition-colors hover:text-white"
                              aria-label={`Remove ${file.name}`}
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  {sendResult && (
                    <div
                      className="flex items-center gap-2 rounded-sm px-3 py-2 text-xs"
                      style={{
                        border: `0.5px solid ${sendResult.ok ? "var(--green)" : "var(--red)"}`,
                        background: sendResult.ok
                          ? "color-mix(in srgb, var(--green) 12%, transparent)"
                          : "color-mix(in srgb, var(--red) 12%, transparent)",
                        color: sendResult.ok ? "var(--green)" : "var(--red)",
                      }}
                    >
                      {sendResult.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertCircle className="h-3.5 w-3.5" />}
                      {sendResult.message}
                    </div>
                  )}
                  {sendResult?.ok && hubspotConfigured && lastSentEmail && (
                    <Button
                      type="button"
                      variant="ghost"
                      className="rounded-sm border border-[rgba(255,255,255,0.10)] font-mono text-[10px] tracking-widest uppercase"
                      onClick={handleLogToHubSpot}
                    >
                      Log to HubSpot
                    </Button>
                  )}
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      className={composePrimaryButtonClass}
                      onClick={handleSend}
                      disabled={!replyTo.trim() || !replySubject.trim() || !replyPlainBody || sending}
                    >
                      <Send className="h-3.5 w-3.5" />
                      {sending ? "Scheduling..." : "Send"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className={composeSecondaryButtonClass}
                      onClick={handleSaveDraft}
                      disabled={!replyTo.trim() || !replySubject.trim() || sending}
                    >
                      <FileEdit className="h-3.5 w-3.5" />
                      Save draft
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className={composeSecondaryButtonClass}
                      onClick={() => openAiDraftDialog("new")}
                      disabled={aiDrafting}
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {aiDrafting ? "Writing..." : "AI draft"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className={composeSubtleButtonClass}
                      onClick={resetCompose}
                    >
                      Discard
                    </Button>
                  </div>
                  <p className="font-mono text-[9px] tracking-widest text-[rgba(255,255,255,0.30)] uppercase">
                    Emails stay in outbox 60s before sending. Cancel or send immediately from the list panel.
                  </p>
                </div>
              </div>

            ) : (
              <ReadingPane
                message={readingPaneMessage}
                hubspotConfigured={hubspotConfigured}
                onDelete={() => handleExpandedAction("trash")}
                onToggleTasks={openTasksPopover}
                onToggleHubSpot={openHubspotPopover}
                onPrev={() => {
                  void openPreviousMessage();
                }}
                onNext={() => {
                  void openNextMessage();
                }}
                canPrev={canOpenPreviousMessage}
                canNext={canOpenNextMessage}
                nextLoading={readingPaneNextLoading}
                onToggleStar={() => handleExpandedAction(detailMessage?.isStarred ? "unstar" : "star")}
                onMarkReadUnread={() => handleExpandedAction(detailMessage?.isRead ? "unread" : "read")}
                metaActionsDisabled={readingPaneMetaActionsDisabled}
                onReply={openFullReplyFromQuickDraft}
                onReplyAll={() => startReplyAll()}
                canReplyAll={canReplyAll}
                onForward={() => startForward()}
                onAiDraft={() => openAiDraftDialog("reply")}
                aiDrafting={aiDrafting}
                replyFirstName={replyFirstName}
                replyDraft={quickReplyDraft}
                onReplyDraftChange={(value) => {
                  setQuickReplyDraft(value);
                  if (quickReplyResult) setQuickReplyResult(null);
                }}
                onReplySend={() => {
                  void handleQuickReplySend();
                }}
                replySending={quickReplySending}
                replyResult={quickReplyResult}
                onSnooze={openCustomSnoozeDialog}
                onMove={handleOpenExpandedMoveDialog}
                onPrint={() => handlePrintEmail()}
                onViewOriginal={() => {
                  void openOriginalDialog();
                }}
                contentActionsDisabled={readingPaneContentActionsDisabled}
                moreOpen={menuOpen}
                onToggleMore={openMoreMenu}
                onCloseMore={() => setMenuOpen(false)}
                isComposing={isInlineMode}
                composerSlot={readingPaneComposerSlot}
                bodyScrollRef={expandedBodyRef}
                threadHistorySlot={readingPaneThreadHistorySlot}
                inviteSlot={readingPaneInviteSlot}
                bodySlot={readingPaneBodySlot}
                attachmentsSlot={readingPaneAttachmentsSlot}
                tasksPopover={readingPaneTasksPopover}
                hubspotPopover={readingPaneHubspotPopover}
              />
            )}
          </div>
          {/* ═══ END RIGHT PANEL ═══ */}

        </div>
      </div>
    </div>
  );
}
