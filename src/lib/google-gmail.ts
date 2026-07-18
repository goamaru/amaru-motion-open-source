import { google, gmail_v1 } from "googleapis";
import { query } from "./db";
import { htmlToPlainText } from "./email-format";
import { type EmailAttachment } from "./email-attachments";
import { getSetting } from "./settings";
import {
  createTtlCache,
  getCachedValue,
  type TtlCacheEntry,
} from "./runtime-cache";

interface AccountTokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
}

const GMAIL_LIST_TTL_MS = 10_000;
const GMAIL_FULL_MESSAGE_TTL_MS = 15_000;
const GMAIL_THREAD_TTL_MS = 15_000;
const GMAIL_LABELS_TTL_MS = 60_000;
const GMAIL_TOKENS_TTL_MS = 60_000;
const GMAIL_CACHE_MAX_ENTRIES = 500;

const listCache = new Map<string, TtlCacheEntry<PaginatedMessages>>();
const fullMessageCache = new Map<string, TtlCacheEntry<FullMessage>>();
const threadSummaryCache = new Map<string, TtlCacheEntry<InboxMessage[]>>();
const threadFullCache = new Map<string, TtlCacheEntry<FullMessage[]>>();
const labelsCache = createTtlCache<Array<{ id: string; name: string; type: string }>>();
let tokensCacheValue: AccountTokens | null = null;
let tokensCacheExpiresAt = 0;
let tokensCacheInFlight: Promise<AccountTokens | null> | undefined;
let tokensCacheGeneration = 0;

function getMapCacheEntry<T>(
  cache: Map<string, TtlCacheEntry<T>>,
  key: string
): TtlCacheEntry<T> {
  let entry = cache.get(key);
  if (!entry) {
    entry = createTtlCache<T>();
    cache.set(key, entry);

    while (cache.size > GMAIL_CACHE_MAX_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  }
  return entry;
}

function resetCacheEntry<T>(entry: TtlCacheEntry<T>): void {
  entry.value = undefined;
  entry.hasValue = false;
  entry.expiresAt = 0;
  entry.inFlight = undefined;
}

function invalidateGmailCaches(): void {
  listCache.clear();
  fullMessageCache.clear();
  threadSummaryCache.clear();
  threadFullCache.clear();
  resetCacheEntry(labelsCache);
}

export function invalidateGmailTokenCache(): void {
  tokensCacheGeneration += 1;
  tokensCacheValue = null;
  tokensCacheExpiresAt = 0;
  tokensCacheInFlight = undefined;
}

function logGmailTiming(
  operation: string,
  startedAt: number,
  detail?: Record<string, unknown>
): void {
  const durationMs = Date.now() - startedAt;
  if (detail && Object.keys(detail).length > 0) {
    console.info(`[gmail] ${operation} ${durationMs}ms`, detail);
    return;
  }
  console.info(`[gmail] ${operation} ${durationMs}ms`);
}

function buildListCacheKey(
  scope: string,
  params: {
    maxResults: number;
    category?: GmailCategory;
    folder?: GmailFolder;
    labelId?: string;
    searchQuery?: string;
    pageToken?: string;
  }
): string {
  return JSON.stringify({
    scope,
    maxResults: params.maxResults,
    category: params.category ?? null,
    folder: params.folder ?? null,
    labelId: params.labelId ?? null,
    searchQuery: params.searchQuery?.trim() || null,
    pageToken: params.pageToken ?? null,
  });
}

async function getThreadSummariesCached(
  gmail: gmail_v1.Gmail,
  threadId: string
): Promise<InboxMessage[]> {
  const cacheEntry = getMapCacheEntry(threadSummaryCache, threadId);

  return getCachedValue(cacheEntry, GMAIL_THREAD_TTL_MS, async () => {
    const startedAt = Date.now();
    const thread = await gmail.users.threads.get({
      userId: "me",
      id: threadId,
      format: "metadata",
      metadataHeaders: ["From", "To", "Subject", "Date"],
    });

    const messages = thread.data.messages ?? [];

    messages.sort((a, b) => {
      const aDate = Number(a.internalDate ?? 0);
      const bDate = Number(b.internalDate ?? 0);
      return aDate - bDate;
    });

    const summaries = messages.map(buildInboxMessage);
    logGmailTiming("threads.get(metadata)", startedAt, {
      threadId,
      count: summaries.length,
    });
    return summaries;
  });
}

async function listThreadsWithLatestMessages(
  gmail: gmail_v1.Gmail,
  request: {
    cacheKey: string;
    maxResults: number;
    labelIds?: string[];
    q?: string;
    pageToken?: string;
  }
): Promise<PaginatedMessages> {
  const cacheEntry = getMapCacheEntry(listCache, request.cacheKey);

  return getCachedValue(cacheEntry, GMAIL_LIST_TTL_MS, async () => {
    const startedAt = Date.now();
    const listRes = await gmail.users.threads.list({
      userId: "me",
      maxResults: request.maxResults,
      ...(request.labelIds && request.labelIds.length > 0
        ? { labelIds: request.labelIds }
        : {}),
      ...(request.q ? { q: request.q } : {}),
      ...(request.pageToken ? { pageToken: request.pageToken } : {}),
    });

    const threadIds = listRes.data.threads ?? [];
    if (threadIds.length === 0) {
      logGmailTiming("threads.list", startedAt, {
        count: 0,
        q: request.q ?? null,
        labelIds: request.labelIds?.join(",") ?? null,
      });
      return { messages: [], nextPageToken: undefined };
    }

    const messages = (
      await Promise.all(
        threadIds.map(async (ref) => {
          if (!ref.id) return null;
          const summaries = await getThreadSummariesCached(gmail, ref.id);
          return summaries[summaries.length - 1] ?? null;
        })
      )
    ).filter((message): message is InboxMessage => message !== null);

    logGmailTiming("threads.list", startedAt, {
      count: messages.length,
      q: request.q ?? null,
      labelIds: request.labelIds?.join(",") ?? null,
      pageToken: request.pageToken ?? null,
    });

    return {
      messages,
      nextPageToken: listRes.data.nextPageToken ?? undefined,
    };
  });
}

async function listMessagesWithMetadata(
  gmail: gmail_v1.Gmail,
  request: {
    cacheKey: string;
    maxResults: number;
    labelIds?: string[];
    q?: string;
    pageToken?: string;
  }
): Promise<PaginatedMessages> {
  return listThreadsWithLatestMessages(gmail, request);
}

async function getTokens(): Promise<AccountTokens | null> {
  const now = Date.now();
  if (tokensCacheValue && tokensCacheExpiresAt > now) {
    return tokensCacheValue;
  }

  if (tokensCacheInFlight) {
    return tokensCacheInFlight;
  }

  const requestGeneration = tokensCacheGeneration;
  const inFlight = query<AccountTokens>(
    `SELECT access_token, refresh_token, expires_at
     FROM accounts
     WHERE provider = 'google'
     LIMIT 1`
  )
    .then((rows) => {
      const nextValue = rows[0] ?? null;
      if (requestGeneration !== tokensCacheGeneration) {
        return nextValue;
      }

      if (!nextValue) {
        tokensCacheValue = null;
        tokensCacheExpiresAt = 0;
        return null;
      }

      tokensCacheValue = nextValue;
      tokensCacheExpiresAt = Date.now() + GMAIL_TOKENS_TTL_MS;
      return nextValue;
    })
    .finally(() => {
      if (tokensCacheInFlight === inFlight) {
        tokensCacheInFlight = undefined;
      }
    });

  tokensCacheInFlight = inFlight;
  return inFlight;
}

async function updateTokens(
  accessToken: string,
  expiresAt: number
): Promise<void> {
  await query(
    `UPDATE accounts
     SET access_token = $1, expires_at = $2
     WHERE provider = 'google'`,
    [accessToken, expiresAt]
  );
  invalidateGmailTokenCache();
}

/**
 * Get an authenticated Gmail client.
 * Handles token refresh automatically (mirrors google-calendar.ts).
 */
export async function getGmailClient(): Promise<gmail_v1.Gmail> {
  const tokens = await getTokens();
  if (!tokens) {
    throw new Error("No Google account linked. Please sign in first.");
  }

  const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET
  );

  oauth2Client.setCredentials({
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    expiry_date: tokens.expires_at * 1000,
  });

  oauth2Client.on("tokens", async (newTokens) => {
    if (newTokens.access_token && newTokens.expiry_date) {
      await updateTokens(
        newTokens.access_token,
        Math.floor(newTokens.expiry_date / 1000)
      );
    }
  });

  return google.gmail({ version: "v1", auth: oauth2Client });
}

async function getSenderIdentity(gmail: gmail_v1.Gmail): Promise<{
  displayName: string;
  emailAddress: string;
}> {
  const [fromName, profile, users] = await Promise.all([
    getSetting("email_from_name", "Your Name"),
    gmail.users.getProfile({ userId: "me" }),
    query<{ email: string | null }>(`SELECT email FROM users WHERE email IS NOT NULL LIMIT 1`),
  ]);

  const emailAddress = profile.data.emailAddress ?? users[0]?.email ?? "";
  if (!emailAddress) {
    throw new Error("Could not determine the Gmail sender address for this account.");
  }

  return {
    displayName: fromName.trim() || "Your Name",
    emailAddress,
  };
}

/* ─── Types ──────────────────────────────────────────── */

export interface InboxMessage {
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

export interface FullMessage extends InboxMessage {
  body: string;
  attachments: Array<{ attachmentId: string; filename: string; mimeType: string; size: number }>;
  /** Raw Message-ID header value, used for threading (In-Reply-To / References). */
  messageId?: string;
  /** Raw CC header value. */
  cc?: string;
}

export interface PaginatedMessages {
  messages: InboxMessage[];
  nextPageToken?: string;
}

export interface GmailLabel {
  id: string;
  name: string;
  type: string;
}

export type EmailMode = "new" | "reply" | "reply-all" | "forward";

export interface SendEmailOptions {
  to: string;
  subject: string;
  body: string;
  htmlBody?: string;
  attachments?: EmailAttachment[];
  cc?: string;
  /** Gmail thread ID — required for reply/reply-all/forward to stay in the same thread. */
  threadId?: string;
  /** Message-ID of the message being replied to (becomes In-Reply-To header). */
  inReplyTo?: string;
  /** Space-separated Message-IDs for the References header (full ancestry chain). */
  references?: string;
  mode?: EmailMode;
}

/* ─── Helpers ────────────────────────────────────────── */

function getHeader(
  headers: gmail_v1.Schema$MessagePartHeader[] | undefined,
  name: string
): string {
  return headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
}

function buildInboxMessage(msg: gmail_v1.Schema$Message): InboxMessage {
  const headers = msg.payload?.headers;
  const labelIds = msg.labelIds ?? [];

  return {
    id: msg.id!,
    threadId: msg.threadId!,
    from: getHeader(headers, "From"),
    to: getHeader(headers, "To"),
    subject: getHeader(headers, "Subject"),
    snippet: msg.snippet ?? "",
    date: getHeader(headers, "Date"),
    isRead: !labelIds.includes("UNREAD"),
    isStarred: labelIds.includes("STARRED"),
    labels: labelIds,
  };
}

function decodeBase64Url(data: string): string {
  const base64 = data.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(base64, "base64").toString("utf-8");
}

function extractBody(payload: gmail_v1.Schema$MessagePart | undefined): string {
  if (!payload) return "";

  // Simple text/plain or text/html body
  if (payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }

  // Multipart: walk parts looking for text/html first, then text/plain
  if (payload.parts) {
    const htmlPart = payload.parts.find((p) => p.mimeType === "text/html");
    if (htmlPart?.body?.data) return decodeBase64Url(htmlPart.body.data);

    const textPart = payload.parts.find((p) => p.mimeType === "text/plain");
    if (textPart?.body?.data) return decodeBase64Url(textPart.body.data);

    // Nested multipart (e.g., multipart/alternative inside multipart/mixed)
    for (const part of payload.parts) {
      if (part.parts) {
        const nested = extractBody(part);
        if (nested) return nested;
      }
    }
  }

  return "";
}

function extractAttachments(
  payload: gmail_v1.Schema$MessagePart | undefined
): FullMessage["attachments"] {
  if (!payload?.parts) return [];
  return payload.parts
    .filter((p) => p.filename && p.filename.length > 0 && p.body?.attachmentId)
    .map((p) => ({
      attachmentId: p.body!.attachmentId!,
      filename: p.filename!,
      mimeType: p.mimeType ?? "application/octet-stream",
      size: p.body?.size ?? 0,
    }));
}

/* ─── API functions ──────────────────────────────────── */

/** Gmail category label mapping */
export type GmailCategory = "primary" | "social" | "promotions" | "updates";

const CATEGORY_LABELS: Record<GmailCategory, string> = {
  primary: "CATEGORY_PERSONAL",
  social: "CATEGORY_SOCIAL",
  promotions: "CATEGORY_PROMOTIONS",
  updates: "CATEGORY_UPDATES",
};

/**
 * List recent inbox thread rows, optionally filtered by Gmail category tab.
 * Each row uses the latest message in the matching thread so reply activity
 * surfaces the conversation like Gmail.
 */
export async function listInboxMessages(
  maxResults = 20,
  category?: GmailCategory
): Promise<InboxMessage[]> {
  const gmail = await getGmailClient();

  const labelIds = ["INBOX"];
  if (category) {
    labelIds.push(CATEGORY_LABELS[category]);
  }

  const result = await listMessagesWithMetadata(gmail, {
    cacheKey: buildListCacheKey("inbox", { maxResults, category }),
    maxResults,
    labelIds,
  });

  return result.messages;
}

/**
 * Strip \r and \n from a header value to prevent MIME header injection.
 */
function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]/g, "");
}

function encodeHeaderParameter(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function escapeHeaderDisplayName(value: string): string {
  return sanitizeHeader(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function formatAddressHeader(name: string, email: string): string {
  return `"${escapeHeaderDisplayName(name)}" <${sanitizeHeader(email)}>`;
}

/**
 * Build a FullMessage object from a raw Gmail message resource.
 */
function buildFullMessage(msg: gmail_v1.Schema$Message): FullMessage {
  const headers = msg.payload?.headers;
  const labelIds = msg.labelIds ?? [];

  return {
    id: msg.id!,
    threadId: msg.threadId!,
    from: getHeader(headers, "From"),
    to: getHeader(headers, "To"),
    cc: getHeader(headers, "Cc") || undefined,
    subject: getHeader(headers, "Subject"),
    snippet: msg.snippet ?? "",
    date: getHeader(headers, "Date"),
    isRead: !labelIds.includes("UNREAD"),
    isStarred: labelIds.includes("STARRED"),
    labels: labelIds,
    body: extractBody(msg.payload),
    attachments: extractAttachments(msg.payload),
    messageId: getHeader(headers, "Message-ID") || undefined,
  };
}

/**
 * Get the full content of a single message.
 */
export async function getMessage(messageId: string): Promise<FullMessage> {
  const gmail = await getGmailClient();
  const cacheEntry = getMapCacheEntry(fullMessageCache, messageId);

  return getCachedValue(cacheEntry, GMAIL_FULL_MESSAGE_TTL_MS, async () => {
    const startedAt = Date.now();
    const msg = await gmail.users.messages.get({
      userId: "me",
      id: messageId,
      format: "full",
    });
    const fullMessage = buildFullMessage(msg.data);
    logGmailTiming("messages.get(full)", startedAt, { messageId });
    return fullMessage;
  });
}

/** Recent individual sent messages for background hold discovery.
 * Unlike the Sent screen's thread rows, this never substitutes a later inbox
 * reply for the message Motion itself sent. */
export async function listRecentSentMessages(
  after: Date,
  maxResults = 30
): Promise<FullMessage[]> {
  const gmail = await getGmailClient();
  const listed = await gmail.users.messages.list({
    userId: "me",
    labelIds: ["SENT"],
    q: `after:${Math.floor(after.getTime() / 1000)}`,
    maxResults,
  });

  const messages = await Promise.all(
    (listed.data.messages ?? []).map(async ({ id }) => {
      if (!id) return null;
      const result = await gmail.users.messages.get({
        userId: "me",
        id,
        format: "full",
      });
      return buildFullMessage(result.data);
    })
  );

  return messages.filter((message): message is FullMessage => message !== null);
}

/**
 * Get the original raw MIME source for a single message.
 */
export async function getRawMessage(messageId: string): Promise<string> {
  const gmail = await getGmailClient();
  const startedAt = Date.now();
  const msg = await gmail.users.messages.get({
    userId: "me",
    id: messageId,
    format: "raw",
  });

  const raw = msg.data.raw;
  if (!raw) {
    throw new Error("Raw email source is not available for this message.");
  }

  logGmailTiming("messages.get(raw)", startedAt, { messageId });
  return Buffer.from(raw, "base64url").toString("utf-8");
}

/**
 * Download an attachment's raw data as a Buffer.
 */
export async function getAttachment(
  messageId: string,
  attachmentId: string
): Promise<Buffer> {
  const gmail = await getGmailClient();
  const res = await gmail.users.messages.attachments.get({
    userId: "me",
    messageId,
    id: attachmentId,
  });
  const data = res.data.data;
  if (!data) throw new Error("Attachment data is empty");
  // Gmail returns base64url-encoded data
  return Buffer.from(data, "base64url");
}

/**
 * Get all messages in a thread, sorted oldest-first.
 */
export async function getThread(threadId: string): Promise<FullMessage[]> {
  const gmail = await getGmailClient();
  const cacheEntry = getMapCacheEntry(threadFullCache, threadId);

  return getCachedValue(cacheEntry, GMAIL_THREAD_TTL_MS, async () => {
    const startedAt = Date.now();
    const thread = await gmail.users.threads.get({
      userId: "me",
      id: threadId,
      format: "full",
    });

    const messages = thread.data.messages ?? [];

    messages.sort((a, b) => {
      const aDate = Number(a.internalDate ?? 0);
      const bDate = Number(b.internalDate ?? 0);
      return aDate - bDate;
    });

    const fullMessages = messages.map(buildFullMessage);
    logGmailTiming("threads.get(full)", startedAt, {
      threadId,
      count: fullMessages.length,
    });
    return fullMessages;
  });
}

/**
 * Get thread messages as lightweight metadata for sidebar rendering.
 */
export async function getThreadSummaries(threadId: string): Promise<InboxMessage[]> {
  const gmail = await getGmailClient();
  return getThreadSummariesCached(gmail, threadId);
}

/**
 * Get the latest message summary in a thread.
 */
export async function getLatestThreadSummary(threadId: string): Promise<InboxMessage | null> {
  const summaries = await getThreadSummaries(threadId);
  return summaries[summaries.length - 1] ?? null;
}

/**
 * Send an email via Gmail.
 * Supports new, reply, reply-all, and forward modes with proper MIME threading headers.
 */
export async function sendEmail({
  to,
  subject,
  body,
  htmlBody,
  attachments,
  cc,
  threadId,
  inReplyTo,
  references,
  mode = "new",
}: SendEmailOptions): Promise<{ id: string; threadId: string }> {
  const gmail = await getGmailClient();
  const sender = await getSenderIdentity(gmail);

  const rawMessage = buildRawMime({
    from: formatAddressHeader(sender.displayName, sender.emailAddress),
    to,
    subject,
    body,
    htmlBody,
    attachments,
    cc,
    inReplyTo,
    references,
    mode,
  });
  const encoded = encodeBase64Url(rawMessage);

  const requestBody: gmail_v1.Schema$Message = { raw: encoded };
  if (threadId) requestBody.threadId = threadId;

  const res = await gmail.users.messages.send({
    userId: "me",
    requestBody,
  });
  invalidateGmailCaches();

  return {
    id: res.data.id!,
    threadId: res.data.threadId!,
  };
}

/**
 * Move a message to a label/folder (add label, optionally remove INBOX).
 */
export async function moveToLabel(
  messageId: string,
  addLabelIds: string[],
  removeLabelIds: string[] = []
): Promise<void> {
  const gmail = await getGmailClient();
  await gmail.users.messages.modify({
    userId: "me",
    id: messageId,
    requestBody: { addLabelIds, removeLabelIds },
  });
  invalidateGmailCaches();
}

/**
 * Move a thread to a label/folder (add label, optionally remove INBOX).
 */
export async function moveThreadToLabel(
  threadId: string,
  addLabelIds: string[],
  removeLabelIds: string[] = []
): Promise<void> {
  const gmail = await getGmailClient();
  await gmail.users.threads.modify({
    userId: "me",
    id: threadId,
    requestBody: { addLabelIds, removeLabelIds },
  });
  invalidateGmailCaches();
}

/**
 * List all user labels (for label picker UI).
 */
export async function listLabels(): Promise<
  Array<{ id: string; name: string; type: string; color?: string }>
> {
  const gmail = await getGmailClient();
  return getCachedValue(labelsCache, GMAIL_LABELS_TTL_MS, async () => {
    const startedAt = Date.now();
    const res = await gmail.users.labels.list({ userId: "me" });
    const labels = (res.data.labels ?? []).map((l) => ({
      id: l.id!,
      name: l.name!,
      type: l.type ?? "user",
      // Gmail only returns a color when the user has actually set one on the
      // label; pass it through so the UI can honour their own colour choices.
      ...(l.color?.backgroundColor ? { color: l.color.backgroundColor } : {}),
    }));
    logGmailTiming("labels.list", startedAt, { count: labels.length });
    return labels;
  });
}

/* ─── Drafts ───────────────────────────────────────────── */

export interface DraftSummary {
  draftId: string;
  messageId: string;
  threadId: string;
  to: string;
  subject: string;
  snippet: string;
  date: string;
}

/**
 * Build a raw MIME message string. Shared between sendEmail and draft operations.
 */
function buildRawMime({
  from,
  to,
  subject,
  body,
  htmlBody,
  attachments,
  cc,
  inReplyTo,
  references,
  mode = "new",
}: {
  from: string;
  to: string;
  subject: string;
  body: string;
  htmlBody?: string;
  attachments?: EmailAttachment[];
  cc?: string;
  inReplyTo?: string;
  references?: string;
  mode?: EmailMode;
}): string {
  const safeFrom = sanitizeHeader(from);
  const safeToHeader = sanitizeHeader(to);
  const safeSubject = sanitizeHeader(subject);
  const safeCc = cc ? sanitizeHeader(cc) : undefined;

  const headerLines: string[] = [
    `From: ${safeFrom}`,
    `To: ${safeToHeader}`,
    `Subject: ${safeSubject}`,
  ];

  if (safeCc) headerLines.push(`Cc: ${safeCc}`);
  if (inReplyTo) headerLines.push(`In-Reply-To: ${sanitizeHeader(inReplyTo)}`);
  if (references) headerLines.push(`References: ${sanitizeHeader(references)}`);
  if (mode === "forward") headerLines.push(`X-Forwarded-To: ${safeToHeader}`);

  headerLines.push("MIME-Version: 1.0");

  const plainBody = body.trim() || htmlToPlainText(htmlBody ?? "");
  const normalizedAttachments = attachments ?? [];

  if (!htmlBody?.trim() && normalizedAttachments.length === 0) {
    headerLines.push('Content-Type: text/plain; charset="UTF-8"');
    headerLines.push("Content-Transfer-Encoding: 8bit");
    return [...headerLines, "", plainBody].join("\r\n");
  }

  const alternativeBoundary = `amaru-motion-alt-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const alternativeBody = [
    `--${alternativeBoundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    plainBody,
  ];

  if (htmlBody?.trim()) {
    alternativeBody.push(
      "",
      `--${alternativeBoundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      "Content-Transfer-Encoding: 8bit",
      "",
      htmlBody.trim()
    );
  }

  alternativeBody.push("", `--${alternativeBoundary}--`);

  if (normalizedAttachments.length === 0) {
    headerLines.push(
      `Content-Type: multipart/alternative; boundary="${alternativeBoundary}"`
    );
    return [...headerLines, "", ...alternativeBody].join("\r\n");
  }

  const mixedBoundary = `amaru-motion-mixed-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  headerLines.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);

  const parts = [
    ...headerLines,
    "",
    `--${mixedBoundary}`,
    `Content-Type: multipart/alternative; boundary="${alternativeBoundary}"`,
    "",
    ...alternativeBody,
  ];

  for (const attachment of normalizedAttachments) {
    const safeFilename = attachment.filename
      .replace(/[\r\n]/g, " ")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .trim() || "attachment";
    const encodedFilename = encodeHeaderParameter(safeFilename);
    const safeMimeType =
      attachment.mimeType.replace(/[\r\n]/g, "").trim() || "application/octet-stream";

    parts.push(
      "",
      `--${mixedBoundary}`,
      `Content-Type: ${safeMimeType}; name="${safeFilename}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${safeFilename}"; filename*=UTF-8''${encodedFilename}`,
      "",
      wrapBase64(attachment.content.toString("base64"))
    );
  }

  parts.push("", `--${mixedBoundary}--`);
  return parts.join("\r\n");
}

function encodeBase64Url(raw: string): string {
  return Buffer.from(raw)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * Create a draft email.
 */
export async function createDraft(options: {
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
}): Promise<{ draftId: string; messageId: string }> {
  const gmail = await getGmailClient();
  const sender = await getSenderIdentity(gmail);
  const rawMessage = buildRawMime({
    from: formatAddressHeader(sender.displayName, sender.emailAddress),
    ...options,
  });
  const encoded = encodeBase64Url(rawMessage);

  const requestBody: gmail_v1.Schema$Message = { raw: encoded };
  if (options.threadId) requestBody.threadId = options.threadId;

  const res = await gmail.users.drafts.create({
    userId: "me",
    requestBody: { message: requestBody },
  });
  invalidateGmailCaches();

  return {
    draftId: res.data.id!,
    messageId: res.data.message?.id ?? "",
  };
}

/**
 * Update an existing draft.
 */
export async function updateDraft(
  draftId: string,
  options: {
    to: string;
    subject: string;
    body: string;
    htmlBody?: string;
    attachments?: EmailAttachment[];
    cc?: string;
    threadId?: string;
  }
): Promise<{ draftId: string }> {
  const gmail = await getGmailClient();
  const sender = await getSenderIdentity(gmail);
  const rawMessage = buildRawMime({
    from: formatAddressHeader(sender.displayName, sender.emailAddress),
    ...options,
  });
  const encoded = encodeBase64Url(rawMessage);

  const requestBody: gmail_v1.Schema$Message = { raw: encoded };
  if (options.threadId) requestBody.threadId = options.threadId;

  const res = await gmail.users.drafts.update({
    userId: "me",
    id: draftId,
    requestBody: { message: requestBody },
  });
  invalidateGmailCaches();

  return { draftId: res.data.id! };
}

/**
 * Send a draft.
 */
export async function sendDraft(draftId: string): Promise<{ id: string; threadId: string }> {
  const gmail = await getGmailClient();

  const res = await gmail.users.drafts.send({
    userId: "me",
    requestBody: { id: draftId },
  });
  invalidateGmailCaches();

  return {
    id: res.data.id!,
    threadId: res.data.threadId!,
  };
}

/**
 * Delete a draft permanently.
 */
export async function deleteDraft(draftId: string): Promise<void> {
  const gmail = await getGmailClient();
  await gmail.users.drafts.delete({ userId: "me", id: draftId });
  invalidateGmailCaches();
}

/**
 * List drafts with metadata.
 */
export async function listDrafts(maxResults = 25): Promise<DraftSummary[]> {
  const gmail = await getGmailClient();

  const listRes = await gmail.users.drafts.list({
    userId: "me",
    maxResults,
  });

  const drafts = listRes.data.drafts ?? [];
  if (drafts.length === 0) return [];

  const results = await Promise.all(
    drafts.map(async (draft) => {
      const full = await gmail.users.drafts.get({
        userId: "me",
        id: draft.id!,
        format: "metadata",
      });

      const headers = full.data.message?.payload?.headers;

      return {
        draftId: draft.id!,
        messageId: full.data.message?.id ?? "",
        threadId: full.data.message?.threadId ?? "",
        to: getHeader(headers, "To"),
        subject: getHeader(headers, "Subject"),
        snippet: full.data.message?.snippet ?? "",
        date: getHeader(headers, "Date"),
      };
    })
  );

  return results;
}

/**
 * Get a draft's full content for editing.
 */
export async function getDraft(draftId: string): Promise<{
  draftId: string;
  to: string;
  cc: string;
  subject: string;
  body: string;
  threadId: string;
  attachments: Array<{ attachmentId: string; filename: string; mimeType: string; size: number }>;
}> {
  const gmail = await getGmailClient();

  const res = await gmail.users.drafts.get({
    userId: "me",
    id: draftId,
    format: "full",
  });

  const headers = res.data.message?.payload?.headers;

  return {
    draftId: res.data.id!,
    to: getHeader(headers, "To"),
    cc: getHeader(headers, "Cc") || "",
    subject: getHeader(headers, "Subject"),
    body: extractBody(res.data.message?.payload),
    threadId: res.data.message?.threadId ?? "",
    attachments: extractAttachments(res.data.message?.payload),
  };
}

function wrapBase64(value: string): string {
  return value.match(/.{1,76}/g)?.join("\r\n") ?? "";
}

/* ─── Gmail actions ─────────────────────────────────── */

export type GmailFolder = "inbox" | "starred" | "sent" | "drafts" | "trash" | "important" | "all";

const FOLDER_QUERY: Record<GmailFolder, { labelIds?: string[]; q?: string }> = {
  inbox: { labelIds: ["INBOX"] },
  starred: { labelIds: ["STARRED"] },
  sent: { labelIds: ["SENT"] },
  drafts: { labelIds: ["DRAFT"] },
  trash: { labelIds: ["TRASH"] },
  important: { labelIds: ["IMPORTANT"] },
  all: {},
};

/**
 * List thread rows by folder/label using the latest message in each thread.
 * Supports optional search query and category filter.
 */
export async function listMessagesByFolder(
  folder: GmailFolder,
  maxResults = 25,
  searchQuery?: string,
  category?: GmailCategory,
  pageToken?: string
): Promise<PaginatedMessages> {
  const gmail = await getGmailClient();

  const config = FOLDER_QUERY[folder];
  const labelIds = [...(config.labelIds ?? [])];

  if (category && folder === "inbox") {
    labelIds.push(CATEGORY_LABELS[category]);
  }

  // Combine folder query with user search
  const queryParts: string[] = [];
  if (config.q) queryParts.push(config.q);
  if (searchQuery?.trim()) queryParts.push(searchQuery.trim());
  const q = queryParts.length > 0 ? queryParts.join(" ") : undefined;

  return listMessagesWithMetadata(gmail, {
    cacheKey: buildListCacheKey("folder", {
      folder,
      maxResults,
      category,
      searchQuery,
      pageToken,
    }),
    maxResults,
    ...(labelIds.length > 0 ? { labelIds } : {}),
    ...(q ? { q } : {}),
    ...(pageToken ? { pageToken } : {}),
  });
}

/**
 * List thread rows for a specific Gmail label ID using the latest message in each thread.
 */
export async function listMessagesByLabel(
  labelId: string,
  maxResults = 25,
  searchQuery?: string,
  pageToken?: string
): Promise<PaginatedMessages> {
  const gmail = await getGmailClient();

  return listMessagesWithMetadata(gmail, {
    cacheKey: buildListCacheKey("label", {
      labelId,
      maxResults,
      searchQuery,
      pageToken,
    }),
    maxResults,
    labelIds: [labelId],
    ...(searchQuery?.trim() ? { q: searchQuery.trim() } : {}),
    ...(pageToken ? { pageToken } : {}),
  });
}

/**
 * Star or unstar a message.
 */
export async function toggleStar(messageId: string, starred: boolean): Promise<void> {
  const gmail = await getGmailClient();
  await gmail.users.messages.modify({
    userId: "me",
    id: messageId,
    requestBody: starred
      ? { addLabelIds: ["STARRED"] }
      : { removeLabelIds: ["STARRED"] },
  });
  invalidateGmailCaches();
}

/**
 * Star or unstar an entire thread.
 */
export async function toggleThreadStar(
  threadId: string,
  starred: boolean
): Promise<void> {
  const gmail = await getGmailClient();
  await gmail.users.threads.modify({
    userId: "me",
    id: threadId,
    requestBody: starred
      ? { addLabelIds: ["STARRED"] }
      : { removeLabelIds: ["STARRED"] },
  });
  invalidateGmailCaches();
}

/**
 * Archive a message (remove INBOX label).
 */
export async function archiveMessage(messageId: string): Promise<void> {
  const gmail = await getGmailClient();
  await gmail.users.messages.modify({
    userId: "me",
    id: messageId,
    requestBody: { removeLabelIds: ["INBOX"] },
  });
  invalidateGmailCaches();
}

/**
 * Archive an entire thread (remove INBOX label).
 */
export async function archiveThread(threadId: string): Promise<void> {
  const gmail = await getGmailClient();
  await gmail.users.threads.modify({
    userId: "me",
    id: threadId,
    requestBody: { removeLabelIds: ["INBOX"] },
  });
  invalidateGmailCaches();
}

/**
 * Trash a message.
 */
export async function trashMessage(messageId: string): Promise<void> {
  const gmail = await getGmailClient();
  await gmail.users.messages.trash({ userId: "me", id: messageId });
  invalidateGmailCaches();
}

/**
 * Trash an entire thread.
 */
export async function trashThread(threadId: string): Promise<void> {
  const gmail = await getGmailClient();
  await gmail.users.threads.trash({ userId: "me", id: threadId });
  invalidateGmailCaches();
}

/**
 * Restore a trashed message.
 */
export async function untrashMessage(messageId: string): Promise<void> {
  const gmail = await getGmailClient();
  await gmail.users.messages.untrash({ userId: "me", id: messageId });
  invalidateGmailCaches();
}

/**
 * Restore a trashed thread.
 */
export async function untrashThread(threadId: string): Promise<void> {
  const gmail = await getGmailClient();
  await gmail.users.threads.untrash({ userId: "me", id: threadId });
  invalidateGmailCaches();
}

/**
 * Mark message as read or unread.
 */
export async function setReadStatus(messageId: string, read: boolean): Promise<void> {
  const gmail = await getGmailClient();
  await gmail.users.messages.modify({
    userId: "me",
    id: messageId,
    requestBody: read
      ? { removeLabelIds: ["UNREAD"] }
      : { addLabelIds: ["UNREAD"] },
  });
  invalidateGmailCaches();
}

/**
 * Mark an entire thread as read or unread.
 */
export async function setThreadReadStatus(
  threadId: string,
  read: boolean
): Promise<void> {
  const gmail = await getGmailClient();
  await gmail.users.threads.modify({
    userId: "me",
    id: threadId,
    requestBody: read
      ? { removeLabelIds: ["UNREAD"] }
      : { addLabelIds: ["UNREAD"] },
  });
  invalidateGmailCaches();
}

/**
 * Search messages using Gmail query syntax.
 */
export async function searchMessages(
  query: string,
  maxResults = 25
): Promise<InboxMessage[]> {
  const result = await listMessagesByFolder("all", maxResults, query);
  return result.messages;
}
