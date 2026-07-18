import {
  parseEmailAttachmentsFromFormData,
  type EmailAttachment,
} from "./email-attachments";
import type { EmailMode } from "./google-gmail";

export interface ParsedEmailRequest {
  to: string;
  subject: string;
  body: string;
  htmlBody?: string;
  cc?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  mode?: EmailMode;
  delaySeconds?: number;
  attachments: EmailAttachment[];
}

function trimOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function parseDelaySeconds(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value !== "string" || !value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export async function parseEmailRequest(req: Request): Promise<ParsedEmailRequest> {
  const contentType = req.headers.get("content-type") ?? "";

  if (contentType.includes("multipart/form-data")) {
    const formData = await req.formData();

    return {
      to: trimOptionalString(formData.get("to")) ?? "",
      subject: trimOptionalString(formData.get("subject")) ?? "",
      body: trimOptionalString(formData.get("body")) ?? "",
      htmlBody: trimOptionalString(formData.get("htmlBody")),
      cc: trimOptionalString(formData.get("cc")),
      threadId: trimOptionalString(formData.get("threadId")),
      inReplyTo: trimOptionalString(formData.get("inReplyTo")),
      references: trimOptionalString(formData.get("references")),
      mode: trimOptionalString(formData.get("mode")) as EmailMode | undefined,
      delaySeconds: parseDelaySeconds(formData.get("delaySeconds")),
      attachments: await parseEmailAttachmentsFromFormData(formData),
    };
  }

  const parsed = await req.json();
  return {
    to: trimOptionalString(parsed.to) ?? "",
    subject: trimOptionalString(parsed.subject) ?? "",
    body: trimOptionalString(parsed.body) ?? "",
    htmlBody: trimOptionalString(parsed.htmlBody),
    cc: trimOptionalString(parsed.cc),
    threadId: trimOptionalString(parsed.threadId),
    inReplyTo: trimOptionalString(parsed.inReplyTo),
    references: trimOptionalString(parsed.references),
    mode: trimOptionalString(parsed.mode) as EmailMode | undefined,
    delaySeconds: parseDelaySeconds(parsed.delaySeconds),
    attachments: [],
  };
}
