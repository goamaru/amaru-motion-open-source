"use client";

import DOMPurify from "dompurify";
import { plainTextToHtml } from "./email-format";

const EMAIL_EVENT_ATTRIBUTES = [
  "onerror",
  "onload",
  "onclick",
  "onmouseover",
  "onfocus",
  "onblur",
  "onmouseenter",
  "onmouseleave",
  "onmousedown",
  "onmouseup",
  "onpointerdown",
  "onpointerup",
  "onwheel",
] as const;

const EMAIL_PRESENTATION_ATTRIBUTES = [
  "background",
  "bgcolor",
  "color",
  "text",
  "class",
  "id",
  "style",
] as const;

const DISPLAY_ALLOWED_TAGS = [
  "a",
  "article",
  "b",
  "blockquote",
  "br",
  "code",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "img",
  "li",
  "ol",
  "p",
  "pre",
  "section",
  "span",
  "strong",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
] as const;

const COMPOSER_ALLOWED_TAGS = [
  "a",
  "b",
  "blockquote",
  "br",
  "div",
  "em",
  "i",
  "li",
  "ol",
  "p",
  "span",
  "strong",
  "u",
  "ul",
] as const;

const DISPLAY_ALLOWED_ATTR = [
  "align",
  "alt",
  "background",
  "bgcolor",
  "border",
  "cellpadding",
  "cellspacing",
  "charset",
  "class",
  "colspan",
  "color",
  "content",
  "dir",
  "face",
  "height",
  "href",
  "id",
  "lang",
  "media",
  "name",
  "rel",
  "role",
  "rowspan",
  "src",
  "style",
  "target",
  "title",
  "type",
  "valign",
  "width",
] as const;

const DISPLAY_LAYOUT_ATTRIBUTES = [
  "align",
  "border",
  "cellpadding",
  "cellspacing",
  "height",
  "width",
] as const;

export interface EmailDisplayAttachment {
  attachmentId: string;
  mimeType: string;
  contentId?: string;
}

export interface EmailDisplayOptions {
  messageId: string;
  attachments: EmailDisplayAttachment[];
}

function stripCommonEmailAttributes(element: HTMLElement | HTMLBodyElement): void {
  EMAIL_PRESENTATION_ATTRIBUTES.forEach((attribute) => {
    element.removeAttribute(attribute);
  });

  DISPLAY_LAYOUT_ATTRIBUTES.forEach((attribute) => {
    element.removeAttribute(attribute);
  });
}

function normalizeLinks(doc: Document, openInNewTab: boolean): void {
  doc.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((anchor) => {
    anchor.setAttribute("rel", "noopener noreferrer nofollow");
    if (openInNewTab) {
      anchor.setAttribute("target", "_blank");
    } else {
      anchor.removeAttribute("target");
    }
  });
}

function normalizeEmailDisplaySource(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return /<\/?[a-z][\s\S]*>/i.test(trimmed) ? value : plainTextToHtml(value);
}

function normalizeCid(value: string): string {
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    // Malformed percent escapes should leave an image unresolved, not crash the email pane.
  }
  decoded = decoded.trim();
  return decoded.replace(/^<+/, "").replace(/>+$/, "");
}

function resolveInlineImages(doc: Document, options: EmailDisplayOptions | undefined): void {
  if (!options) return;

  const attachmentsByCid = new Map(
    options.attachments.flatMap((attachment) => {
      const contentId = attachment.contentId?.trim();
      return contentId ? [[normalizeCid(contentId).toLowerCase(), attachment] as const] : [];
    })
  );

  doc.querySelectorAll<HTMLImageElement>('img[src^="cid:" i]').forEach((image) => {
    const source = image.getAttribute("src") ?? "";
    const attachment = attachmentsByCid.get(normalizeCid(source.slice(4)).toLowerCase());
    if (!attachment) return;

    image.setAttribute(
      "src",
      `/api/email/${encodeURIComponent(options.messageId)}/attachments/${encodeURIComponent(attachment.attachmentId)}?inline=1&mimeType=${encodeURIComponent(attachment.mimeType)}`
    );
  });
}

/** Sanitized sender HTML for the in-app reading view and print / Save-PDF output. */
export function sanitizeEmailHtmlForDisplay(
  html: string,
  options?: EmailDisplayOptions
): string {
  if (typeof window === "undefined") return "";

  const sanitized = DOMPurify.sanitize(normalizeEmailDisplaySource(html), {
    ALLOWED_TAGS: [...DISPLAY_ALLOWED_TAGS],
    ALLOWED_ATTR: [...DISPLAY_ALLOWED_ATTR],
    FORBID_ATTR: [...EMAIL_EVENT_ATTRIBUTES],
    ALLOW_DATA_ATTR: false,
  });

  const parsed = new window.DOMParser().parseFromString(sanitized, "text/html");

  parsed.body.querySelectorAll<HTMLElement>("*").forEach((element) => {
    stripCommonEmailAttributes(element);
  });

  stripCommonEmailAttributes(parsed.body);
  resolveInlineImages(parsed, options);
  normalizeLinks(parsed, true);
  return parsed.body.innerHTML;
}

export function sanitizeEmailHtmlForComposer(html: string): string {
  if (typeof window === "undefined") return "";

  const sanitized = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [...COMPOSER_ALLOWED_TAGS],
    ALLOWED_ATTR: ["href"],
    ALLOW_DATA_ATTR: false,
    FORBID_ATTR: [...EMAIL_EVENT_ATTRIBUTES],
  });

  const parsed = new window.DOMParser().parseFromString(sanitized, "text/html");

  parsed.body.querySelectorAll<HTMLElement>("*").forEach((element) => {
    stripCommonEmailAttributes(element);
    element.removeAttribute("style");
  });

  stripCommonEmailAttributes(parsed.body);
  parsed.body.removeAttribute("style");
  normalizeLinks(parsed, false);

  return parsed.body.innerHTML.trim();
}
