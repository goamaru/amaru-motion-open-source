"use client";

import { useMemo, type MouseEvent } from "react";
import { sanitizeEmailHtmlForDisplay } from "@/lib/email-html";

export interface EmailBodyProps {
  /** The raw message body — sender HTML or plain text. */
  body: string;
  /** Return `false` after handling a link inside Motion (calendar invites and email addresses). */
  onLinkClick?: (href: string) => boolean | void;
}

/** Sender HTML rendered inside Motion after a strict DOMPurify allowlist pass. */
export function EmailBody({ body, onLinkClick }: EmailBodyProps) {
  const html = useMemo(() => sanitizeEmailHtmlForDisplay(body), [body]);

  if (!html) return null;

  function handleClick(event: MouseEvent<HTMLDivElement>) {
    const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
    if (!anchor) return;
    if (onLinkClick?.(anchor.href) === false) event.preventDefault();
  }

  return (
    <div
      className="read-html"
      onClick={handleClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
