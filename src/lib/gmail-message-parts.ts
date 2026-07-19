export interface GmailMessagePartHeaderLike {
  name?: string | null;
  value?: string | null;
}

export interface GmailMessagePartLike {
  body?: {
    attachmentId?: string | null;
    size?: number | null;
  } | null;
  filename?: string | null;
  headers?: GmailMessagePartHeaderLike[] | null;
  mimeType?: string | null;
  parts?: GmailMessagePartLike[] | null;
}

export interface GmailMessageAttachment {
  attachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
  /** Normalized Content-ID without the surrounding angle brackets. */
  contentId?: string;
}

function getPartHeader(
  headers: GmailMessagePartHeaderLike[] | null | undefined,
  name: string
): string {
  return headers?.find((header) => header.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
}

export function normalizeContentId(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return trimmed.replace(/^<+/, "").replace(/>+$/, "");
}

function inlineFilename(index: number, mimeType: string): string {
  const extensionByMimeType: Record<string, string> = {
    "image/gif": "gif",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
  };
  const extension = extensionByMimeType[mimeType.toLowerCase()] ?? "bin";
  return `inline-image-${index + 1}.${extension}`;
}

/**
 * Flatten Gmail's nested multipart tree while preserving Content-ID metadata.
 * Inline images are ordinary attachment parts whose HTML references use
 * `cid:<Content-ID>`; without this header the browser cannot join the two.
 */
export function extractMessageAttachments(
  payload: GmailMessagePartLike | null | undefined
): GmailMessageAttachment[] {
  const attachments: GmailMessageAttachment[] = [];

  function visit(part: GmailMessagePartLike): void {
    const attachmentId = part.body?.attachmentId?.trim();
    const contentId = normalizeContentId(getPartHeader(part.headers, "Content-ID"));
    const mimeType = part.mimeType?.trim() || "application/octet-stream";
    const filename = part.filename?.trim() || "";

    if (attachmentId && (filename || contentId)) {
      attachments.push({
        attachmentId,
        filename: filename || inlineFilename(attachments.length, mimeType),
        mimeType,
        size: part.body?.size ?? 0,
        ...(contentId ? { contentId } : {}),
      });
    }

    part.parts?.forEach(visit);
  }

  payload?.parts?.forEach(visit);
  return attachments;
}
