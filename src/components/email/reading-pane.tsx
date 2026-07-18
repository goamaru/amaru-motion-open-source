"use client";

import { useEffect, useRef } from "react";
import type React from "react";
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  FolderInput,
  Forward,
  Mail,
  MailOpen,
  MoreVertical,
  Paperclip,
  Printer,
  RefreshCw,
  ReplyAll,
  Sparkles,
  Star,
  Trash2,
} from "lucide-react";
import { getInitials, formatToLine } from "@/lib/email-inbox-helpers";

export interface ReadingPaneMessage {
  id: string;
  subject: string;
  senderName: string;
  senderEmail: string;
  toMe: boolean;
  toHeader: string;
  time: string;
  starred?: boolean;
  /** Drives the kebab's "Mark as read" / "Mark as unread" label. */
  isRead?: boolean;
  /** Rendered as a second, muted line under "to me · time" when present. */
  ccLine?: string;
}

export interface ReadingPaneProps {
  message: ReadingPaneMessage | null;

  hubspotConfigured: boolean;

  onDelete: () => void;
  onToggleTasks: () => void;
  onToggleHubSpot: () => void;

  onPrev: () => void;
  onNext: () => void;
  canPrev: boolean;
  canNext: boolean;
  /** Spinner on the "Older" control while the next page is still loading in. */
  nextLoading?: boolean;

  onToggleStar: () => void;
  onMarkReadUnread: () => void;
  /** Gates archive/delete/star/mark-read/move — mirrors the original's
   * `!expandedActionTarget || expandedActionBusy`. */
  metaActionsDisabled: boolean;

  /** Opens the *full* composer in reply mode, carrying whatever is already typed
   * in the pinned card. This is the pinned card's paperclip: attachments, cc,
   * rich text and save-draft all live in the full composer, so the quick reply
   * escalates into it rather than duplicating it. */
  onReply: () => void;
  onReplyAll: () => void;
  canReplyAll: boolean;
  onForward: () => void;
  onAiDraft: () => void;
  aiDrafting?: boolean;

  /* ─── Pinned reply card ─────────────────────────────────
   * The source's persistent "Reply to {FirstName}" card. Its Send drives the
   * same outbox path as the full composer (signature, threading, 60s scheduled
   * send all preserved) — see `handleQuickReplySend` in email-inbox.tsx. */
  replyFirstName: string;
  replyDraft: string;
  onReplyDraftChange: (value: string) => void;
  onReplySend: () => void;
  replySending: boolean;
  /** Outcome of the last quick-reply send. Never null-and-forgotten: a failed
   * send renders in the card. */
  replyResult: { ok: boolean; message: string } | null;
  onSnooze: () => void;
  onMove: () => void;
  onPrint: () => void;
  onViewOriginal: () => void;
  /** Gates reply/forward/AI-draft/snooze/print/view-original — mirrors the
   * original's `!expandedMsg` (these all need the full loaded message, not
   * just the lighter row/thread-summary snapshot `metaActionsDisabled` uses). */
  contentActionsDisabled: boolean;

  moreOpen: boolean;
  onToggleMore: () => void;
  /** Closes the kebab without toggling — used by item clicks, outside click, Escape. */
  onCloseMore: () => void;

  /** True while a reply/reply-all/forward composer is mounted inline — the full
   * composer then takes the pinned slot *instead of* the quick reply card (the
   * two are mutually exclusive, matching the original's `isInlineMode` swap). */
  isComposing: boolean;
  composerSlot?: React.ReactNode;

  /** Ref to the `.read-body` scroll container itself. The parent uses this to
   * reset scroll-to-top on message navigate (`expandedBodyRef` /
   * `resetExpandedBodyScroll` in email-inbox.tsx). */
  bodyScrollRef?: React.Ref<HTMLDivElement>;

  /** Carried-over blocks (built by the parent, not reimplemented here) that
   * plug into the `.read-body` scroll region, in this order. */
  threadHistorySlot?: React.ReactNode;
  inviteSlot?: React.ReactNode;
  bodySlot: React.ReactNode;
  attachmentsSlot?: React.ReactNode;

  tasksPopover: React.ReactNode;
  hubspotPopover: React.ReactNode;
}

/** One kebab row: click-to-activate + Enter/Space-to-activate, mirroring
 * FolderMenu's `MenuItem`/`activateOnKey` convention. `disabled` mirrors the
 * original's per-button `disabled` props (a plain `<div role="menuitem">`
 * has no native disabled state, so this fakes both the visual and the
 * behavioral half — the underlying handlers already no-op safely on their
 * own, but a kebab row that looks clickable and silently does nothing is a
 * worse experience than one that's visibly inert). */
function KebabItem({
  onSelect,
  disabled,
  children,
}: {
  onSelect: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      role="menuitem"
      aria-disabled={disabled}
      tabIndex={disabled ? -1 : 0}
      className="kebab-item"
      style={disabled ? { opacity: 0.4, cursor: "default", pointerEvents: "none" } : undefined}
      onClick={disabled ? undefined : onSelect}
      onKeyDown={(event) => {
        if (disabled) return;
        if (event.key === "Enter") {
          onSelect();
        } else if (event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
    >
      {children}
    </div>
  );
}

export function ReadingPane(props: ReadingPaneProps) {
  const m = props.message;
  const kebabRef = useRef<HTMLDivElement>(null);
  // Destructured to a plain local (matching the `viewportRef` convention in
  // ui/scroll-area.tsx) rather than read as `props.bodyScrollRef` inline —
  // the react-hooks/refs rule flags member-expression reads of ref-shaped
  // props at the JSX `ref=` site.
  const { bodyScrollRef } = props;

  // Focus management + Escape-to-close for the kebab, consistent with
  // FolderMenu/TasksPopover: move focus to the first item on open, close on
  // Escape from anywhere inside it.
  useEffect(() => {
    if (!props.moreOpen) return;
    const container = kebabRef.current;
    if (!container) return;
    const firstItem = container.querySelector<HTMLElement>(
      '[role="menuitem"]:not([aria-disabled="true"]):not([disabled])'
    );
    (firstItem ?? container).focus();
  }, [props.moreOpen]);

  if (!m) {
    return (
      <div className="mail-read">
        <div className="read-empty">
          <div>
            <div className="ico">
              <FileText size={20} />
            </div>
            Select a message to read
          </div>
        </div>
      </div>
    );
  }

  function closeMoreAnd(action: () => void) {
    return () => {
      action();
      props.onCloseMore();
    };
  }

  return (
    <div className="mail-read">
      <div className="read-toolbar" style={{ position: "relative" }}>
        <div className="rt-grp">
          <button
            type="button"
            className="rt-ico"
            title="Move to folder"
            aria-label="Move to folder"
            onClick={props.onMove}
            disabled={props.metaActionsDisabled}
          >
            <FolderInput size={16} />
          </button>
          <button
            type="button"
            className="rt-ico"
            title="Delete"
            aria-label="Delete"
            onClick={props.onDelete}
            disabled={props.metaActionsDisabled}
          >
            <Trash2 size={16} />
          </button>
          <button
            type="button"
            className="rt-ico"
            title="Tasks"
            aria-label="Tasks"
            aria-haspopup="dialog"
            onClick={props.onToggleTasks}
            style={{ color: "var(--wb-accent)" }}
          >
            <CheckCircle2 size={16} />
          </button>
          {props.hubspotConfigured && (
            <button
              type="button"
              className="rt-ico"
              title="HubSpot"
              aria-label="HubSpot"
              aria-haspopup="dialog"
              onClick={props.onToggleHubSpot}
              style={{ color: "var(--orange)" }}
            >
              <Building2 size={16} />
            </button>
          )}
          <button
            type="button"
            className="rt-ico"
            title="More"
            aria-label="More actions"
            aria-haspopup="menu"
            aria-expanded={props.moreOpen}
            onClick={props.onToggleMore}
          >
            <MoreVertical size={16} />
          </button>
        </div>

        <div className="rt-sep" />

        <div className="rt-grp">
          <button
            type="button"
            className="rt-ico"
            title="Newer"
            aria-label="Newer message"
            onClick={props.onPrev}
            disabled={!props.canPrev}
          >
            <ChevronLeft size={16} />
          </button>
          <button
            type="button"
            className="rt-ico"
            title="Older"
            aria-label="Older message"
            onClick={props.onNext}
            disabled={!props.canNext}
          >
            {props.nextLoading ? <RefreshCw size={16} className="animate-spin" /> : <ChevronRight size={16} />}
          </button>
        </div>

        {props.moreOpen && (
          <>
            <div style={{ position: "fixed", inset: 0, zIndex: 59 }} onClick={props.onCloseMore} aria-hidden />
            <div
              className="kebab-menu"
              role="menu"
              ref={kebabRef}
              tabIndex={-1}
              onKeyDown={(event) => {
                if (event.key === "Escape") props.onCloseMore();
              }}
            >
              {props.canReplyAll && (
                <KebabItem onSelect={closeMoreAnd(props.onReplyAll)} disabled={props.contentActionsDisabled}>
                  <ReplyAll size={15} /> Reply all
                </KebabItem>
              )}
              <KebabItem onSelect={closeMoreAnd(props.onForward)} disabled={props.contentActionsDisabled}>
                <Forward size={15} /> Forward
              </KebabItem>
              <KebabItem onSelect={closeMoreAnd(props.onMarkReadUnread)} disabled={props.metaActionsDisabled}>
                {m.isRead ? <Mail size={15} /> : <MailOpen size={15} />}
                {m.isRead ? "Mark as unread" : "Mark as read"}
              </KebabItem>
              <div className="kebab-sep" />
              <KebabItem onSelect={closeMoreAnd(props.onSnooze)} disabled={props.contentActionsDisabled}>
                <Clock size={15} /> Snooze
              </KebabItem>
              <div className="kebab-sep" />
              <KebabItem onSelect={closeMoreAnd(props.onViewOriginal)} disabled={props.contentActionsDisabled}>
                <FileText size={15} /> View original
              </KebabItem>
              <KebabItem onSelect={closeMoreAnd(props.onPrint)} disabled={props.contentActionsDisabled}>
                <Printer size={15} /> Print
              </KebabItem>
            </div>
          </>
        )}

        {props.tasksPopover}
        {props.hubspotPopover}
      </div>

      <div className="read-subject2">
        <span className="sj">{m.subject}</span>
      </div>

      <div className="read-from-row">
        <div className="rf-left">
          <span className="read-av" aria-hidden>
            {getInitials(m.senderName || m.senderEmail)}
          </span>
          <div className="rf-meta">
            <div className="nm">
              {m.senderName} <span className="addr">{m.senderEmail}</span>
            </div>
            <div className="to">
              {formatToLine(m.toMe, m.toHeader)} · {m.time}
            </div>
            {m.ccLine && <div className="to">CC {m.ccLine}</div>}
          </div>
        </div>
        <div className="rf-right">
          <button
            type="button"
            className={`rt-ico${m.starred ? " starred" : ""}`}
            title={m.starred ? "Unstar" : "Star"}
            aria-label={m.starred ? "Unstar" : "Star"}
            onClick={props.onToggleStar}
            disabled={props.metaActionsDisabled}
          >
            <Star size={16} fill={m.starred ? "currentColor" : "none"} />
          </button>
        </div>
      </div>

      <div className="read-body" ref={bodyScrollRef}>
        {props.threadHistorySlot}
        {props.inviteSlot}
        {props.bodySlot}
        {props.attachmentsSlot}
      </div>

      {/* Pinned below the scroll region, never inside it — the source shows the
          reply card always in reach, even at the top of a long message. The full
          composer (reply-all / forward / attachments / cc / rich text) takes the
          same slot when it opens, so the two are never on screen at once. */}
      {props.isComposing ? (
        props.composerSlot
      ) : (
        <div className="read-reply">
          <div className="read-reply-label">
            Reply to <span>{props.replyFirstName}</span>
          </div>

          <div className="read-reply-card">
            <textarea
              className="read-reply-input"
              placeholder="Write a reply…"
              aria-label={`Reply to ${props.replyFirstName}`}
              value={props.replyDraft}
              onChange={(event) => props.onReplyDraftChange(event.target.value)}
              disabled={props.contentActionsDisabled || props.replySending}
              rows={2}
            />

            <div className="read-reply-actions">
              <div className="read-reply-ghosts">
                <button
                  type="button"
                  className="read-reply-ghost"
                  title="Attach files — opens the full composer"
                  aria-label="Attach files — opens the full composer"
                  onClick={props.onReply}
                  disabled={props.contentActionsDisabled}
                >
                  <Paperclip size={16} />
                </button>
                <button
                  type="button"
                  className="read-reply-ghost ai"
                  onClick={props.onAiDraft}
                  disabled={props.contentActionsDisabled || props.aiDrafting}
                >
                  <Sparkles size={15} /> {props.aiDrafting ? "Drafting…" : "AI draft"}
                </button>
              </div>

              <button
                type="button"
                className="read-reply-send"
                onClick={props.onReplySend}
                disabled={
                  props.contentActionsDisabled || props.replySending || !props.replyDraft.trim()
                }
              >
                {props.replySending ? "Sending…" : "Send"}
                <ArrowRight size={15} />
              </button>
            </div>
          </div>

          {/* Send outcomes surface here rather than vanishing — a quick reply that
              failed must say so (repo rule: nothing fails silently). */}
          {props.replyResult && (
            <div className={`read-reply-result${props.replyResult.ok ? " ok" : " err"}`} role="status">
              {props.replyResult.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
              {props.replyResult.message}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
