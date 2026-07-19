"use client";

import { useMemo, type MouseEvent } from "react";
import {
  sanitizeEmailHtmlForDisplay,
  type EmailDisplayAttachment,
} from "@/lib/email-html";

export interface EmailBodyProps {
  /** The raw message body — sender HTML or plain text. */
  body: string;
  messageId: string;
  attachments: EmailDisplayAttachment[];
  /** Return `false` after handling a link inside Motion (calendar invites and email addresses). */
  onLinkClick?: (href: string) => boolean | void;
}

/** Sender HTML rendered inside Motion after a strict DOMPurify allowlist pass. */
export function EmailBody({ body, messageId, attachments, onLinkClick }: EmailBodyProps) {
  const html = useMemo(
    () => sanitizeEmailHtmlForDisplay(body, { messageId, attachments }),
    [attachments, body, messageId]
  );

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
