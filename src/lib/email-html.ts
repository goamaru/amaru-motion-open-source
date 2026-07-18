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

/**
 * Sanitized sender HTML, for the places that genuinely want HTML.
 *
 * This is *not* the reading view any more: the Ledger design renders every email
 * as serif paragraphs on obsidian (see `emailBodyToParagraphs` in
 * email-body-to-paragraphs.ts), so the old white-background iframe is gone. The
 * remaining consumer is the print / Save-PDF document, where the sender's markup
 * is what you actually want on paper.
 */
export function sanitizeEmailHtmlForDisplay(html: string): string {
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
