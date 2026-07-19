"use client";

import { useState } from "react";
import type React from "react";
import {
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  Inbox,
  ListPlus,
  PanelLeftClose,
  PenSquare,
  RefreshCw,
  Search,
  Send,
  Square,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { FirefliesActionDialog } from "@/components/workbench/fireflies-action-dialog";

/* ─── Row / sub-shape types ─────────────────────────────
   Kept string-only (no GmailFolder/GmailTab imports) so this
   component stays fully decoupled from email-inbox.tsx's types. */

export interface EmailListPaneRow {
  id: string;
  name: string;
  time: string;
  subject: string;
  snippet: string;
  unread: boolean;
  starred?: boolean;
  /** Custom Gmail label names already resolved for display (max ~2, per getRowLabelBadges). */
  labelBadges: string[];
  /** Present only when the message is a due snooze; doubles as the "Snoozed" pill + revisit line. */
  snoozeRevisitLabel?: string;
  /** taskCreationState[msg.id]: "pending" | "done" | an error string | undefined. */
  taskState?: string;
}

export interface EmailListPaneSuggestion {
  kind: "folder" | "label" | "operator";
  label: string;
}

export interface EmailListPaneOutboxItem {
  id: string;
  subject: string;
  to: string;
  attachmentsCount: number;
  statusText: string;
  isFailed: boolean;
  isSending: boolean;
}

export interface EmailListPaneProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  folderLabel: string;
  unreadCount: number;
  messages: EmailListPaneRow[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  selectionEnabled: boolean;
  selectedIds: string[];
  allVisibleSelected: boolean;
  onToggleSelected: (id: string) => void;
  onToggleSelectAll: () => void;
  onClearSelection: () => void;
  onBulkTrash: () => void;
  bulkActionLoading: boolean;
  onRowHover: (id: string) => void;
  registerRowRef: (id: string, node: HTMLDivElement | null) => void;
  registerScrollContainer: (node: HTMLDivElement | null) => void;

  searchInput: string;
  onSearchChange: (v: string) => void;
  onSearchKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onSearchSubmit: (e: React.FormEvent) => void;
  onSearchFocus: () => void;
  onSearchBlur: () => void;
  searchActive: boolean;
  onClearSearch: () => void;
  searchFocused: boolean;
  searchSuggestions: EmailListPaneSuggestion[];
  highlightedSuggestionIdx: number;
  onSuggestionSelect: (index: number) => void;
  onSuggestionHover: (index: number) => void;

  onCompose: () => void;
  /** Drives the quiet spinner beside "Inbox ▾". The refresh *action* itself now
   * lives in the folder dropdown (see FolderMenu's `onRefresh`), per the source,
   * which shows only compose on the right. */
  refreshing: boolean;
  folderMenu: React.ReactNode;
  folderMenuOpen: boolean;
  onToggleFolderMenu: () => void;
  registerFolderTrigger: (node: HTMLButtonElement | null) => void;

  onCreateTask: (id: string) => void;

  loading: boolean;
  error: string | null;
  requiresGoogleReconnect: boolean;
  reconnectingGoogle: boolean;
  onReconnectGoogle: () => void;
  emptyStateMessage: string;

  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  registerLoadMoreSentinel: (node: HTMLDivElement | null) => void;

  undoState: { label: string } | null;
  undoLoading: boolean;
  onUndo: () => void;
  onDismissUndo: () => void;

  outboxItems: EmailListPaneOutboxItem[];
  outboxActionLoading: string | null;
  onOutboxAction: (id: string, action: "retry" | "send_now" | "cancel") => void;
}

export function EmailListPane(props: EmailListPaneProps) {
  const [hoveredRowId, setHoveredRowId] = useState<string | null>(null);

  if (props.collapsed) {
    return (
      <div className="mail-list" style={{ width: 52, alignItems: "center", paddingTop: 16 }}>
        <button
          type="button"
          className="rt-ico"
          title="Show list"
          aria-label="Show message list"
          onClick={props.onToggleCollapse}
        >
          <PanelLeftClose size={16} />
        </button>
      </div>
    );
  }

  return (
    <div className="mail-list">
      {/* Source order: collapse control on the left, then "Inbox ▾ {count}", and a
          single ember pencil circle on the right. Refresh moved into the folder
          dropdown (which already owns Show/Categories/Labels); Fireflies stays as
          a quiet ghost icon beside compose. */}
      <div className="email-head" style={{ position: "relative" }}>
        <div className="email-head-left">
          <button
            type="button"
            className="rt-ico"
            title="Hide list"
            aria-label="Hide message list"
            onClick={props.onToggleCollapse}
          >
            <PanelLeftClose size={16} />
          </button>
          <button
            ref={(node) => props.registerFolderTrigger(node)}
            type="button"
            className="folder-trigger"
            onClick={props.onToggleFolderMenu}
            aria-haspopup="menu"
            aria-expanded={props.folderMenuOpen}
          >
            {props.folderLabel}
            <ChevronDown />
            {props.unreadCount > 0 && <span className="ct">{props.unreadCount}</span>}
          </button>
          {props.refreshing && (
            <RefreshCw size={13} className="animate-spin" style={{ color: "var(--t4)", flexShrink: 0 }} aria-hidden />
          )}
        </div>
        <div className="email-tools">
          <FirefliesActionDialog trigger="icon" />
          <button
            type="button"
            className="compose-circle"
            title="Compose"
            aria-label="Compose"
            onClick={props.onCompose}
          >
            <PenSquare size={15} />
          </button>
        </div>
        {props.folderMenu}
      </div>

      {props.undoState && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            margin: "0 var(--pad) 10px",
            padding: "8px 12px",
            borderRadius: "var(--rad-sm)",
            border: "0.5px solid var(--wb-accent-20)",
            background: "var(--wb-accent-12)",
            fontSize: 12,
            color: "var(--t2)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <CheckCircle2 size={14} style={{ color: "var(--wb-accent)", flexShrink: 0 }} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {props.undoState.label}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            <button type="button" className="act-btn" onClick={props.onUndo} disabled={props.undoLoading}>
              {props.undoLoading ? "Undoing…" : "Undo"}
            </button>
            <button
              type="button"
              aria-label="Dismiss undo"
              onClick={props.onDismissUndo}
              style={{ background: "transparent", border: 0, color: "var(--t3)", cursor: "pointer", padding: 4, display: "flex" }}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      <form
        onSubmit={props.onSearchSubmit}
        className="email-search"
        style={{ margin: "0 var(--pad) 10px", width: "auto", position: "relative" }}
      >
        <Search />
        <input
          type="text"
          value={props.searchInput}
          onChange={(e) => props.onSearchChange(e.target.value)}
          onFocus={props.onSearchFocus}
          onBlur={props.onSearchBlur}
          onKeyDown={props.onSearchKeyDown}
          placeholder="Search mail"
        />
        {props.searchActive && (
          <button
            type="button"
            onClick={props.onClearSearch}
            aria-label="Clear search"
            style={{ background: "transparent", border: 0, color: "var(--t4)", cursor: "pointer", display: "flex" }}
          >
            <X size={13} />
          </button>
        )}
        {props.searchFocused && props.searchSuggestions.length > 0 && (
          <div
            className="folder-menu"
            style={{ position: "absolute", top: "calc(100% + 6px)", left: 0, right: 0, width: "auto" }}
          >
            {props.searchSuggestions.map((s, i) => (
              <button
                key={`${s.kind}-${s.label}-${i}`}
                type="button"
                className={`folder-menu-item${i === props.highlightedSuggestionIdx ? " active" : ""}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  props.onSuggestionSelect(i);
                }}
                onMouseEnter={() => props.onSuggestionHover(i)}
                style={{ background: "transparent", border: 0, width: "100%", textAlign: "left" }}
              >
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: 9,
                    textTransform: "uppercase",
                    letterSpacing: "0.08em",
                    color: "var(--t4)",
                    background: "var(--fill-2)",
                    borderRadius: 4,
                    padding: "2px 6px",
                    flexShrink: 0,
                  }}
                >
                  {s.kind === "operator" ? "filter" : s.kind}
                </span>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.label}</span>
                {i === props.highlightedSuggestionIdx && (
                  <span
                    style={{
                      marginLeft: "auto",
                      fontSize: 9,
                      color: "var(--t4)",
                      border: "0.5px solid var(--line-strong)",
                      borderRadius: 4,
                      padding: "2px 6px",
                      flexShrink: 0,
                    }}
                  >
                    Tab
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </form>

      {props.selectionEnabled && props.messages.length > 0 && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            margin: "0 var(--pad) 10px",
            minHeight: 30,
          }}
        >
          <button
            type="button"
            className="act-btn"
            aria-label={props.allVisibleSelected ? "Deselect all visible emails" : "Select all visible emails"}
            title={props.allVisibleSelected ? "Deselect all visible emails" : "Select all visible emails"}
            onClick={props.onToggleSelectAll}
            disabled={props.bulkActionLoading}
          >
            {props.allVisibleSelected ? <CheckSquare size={13} /> : <Square size={13} />}
            {props.selectedIds.length > 0 ? `${props.selectedIds.length} selected` : "Select all"}
          </button>
          {props.selectedIds.length > 0 && (
            <>
              <button
                type="button"
                className="act-btn"
                onClick={props.onBulkTrash}
                disabled={props.bulkActionLoading}
                aria-label={`Move ${props.selectedIds.length} selected email${props.selectedIds.length === 1 ? "" : "s"} to Trash`}
                title="Move selected conversations to Trash"
                style={{ color: "var(--red)" }}
              >
                {props.bulkActionLoading ? (
                  <RefreshCw size={13} className="animate-spin" />
                ) : (
                  <Trash2 size={13} />
                )}
                {props.bulkActionLoading ? "Moving…" : "Trash"}
              </button>
              <button
                type="button"
                className="rt-ico"
                onClick={props.onClearSelection}
                disabled={props.bulkActionLoading}
                aria-label="Clear email selection"
                title="Clear selection"
                style={{ width: 28, height: 28 }}
              >
                <X size={13} />
              </button>
            </>
          )}
        </div>
      )}

      {props.outboxItems.length > 0 && (
        <div
          style={{
            margin: "0 var(--pad) 10px",
            padding: "10px 12px",
            borderRadius: "var(--rad-sm)",
            border: "0.5px solid var(--line)",
            background: "var(--fill-1)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
            <Send size={13} style={{ color: "var(--wb-accent)" }} />
            <span
              style={{
                fontSize: 11,
                fontWeight: 600,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
                color: "var(--t2)",
              }}
            >
              Outbox
            </span>
            <span
              style={{
                fontSize: 10,
                color: "var(--wb-accent)",
                background: "var(--wb-accent-12)",
                borderRadius: "var(--rad-pill)",
                padding: "1px 7px",
              }}
            >
              {props.outboxItems.length}
            </span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {props.outboxItems.slice(0, 3).map((item) => (
              <div
                key={item.id}
                style={{
                  borderRadius: "var(--rad-sm)",
                  border: `0.5px solid ${item.isFailed ? "var(--red)" : "var(--line)"}`,
                  padding: "9px 11px",
                  fontSize: 12,
                }}
              >
                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <p
                      style={{
                        margin: 0,
                        fontSize: 12,
                        color: "var(--t1)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {item.subject || "(No subject)"}
                    </p>
                    <p
                      style={{
                        margin: "2px 0 0",
                        fontSize: 11,
                        color: "var(--t4)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      To: {item.to}
                    </p>
                    {item.attachmentsCount > 0 && (
                      <p style={{ margin: "2px 0 0", fontSize: 11, color: "var(--t4)" }}>
                        {item.attachmentsCount} attachment{item.attachmentsCount === 1 ? "" : "s"}
                      </p>
                    )}
                    <p style={{ margin: "4px 0 0", fontSize: 11, color: item.isFailed ? "var(--red)" : "var(--t3)" }}>
                      {item.statusText}
                    </p>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 6, flexShrink: 0 }}>
                    {item.isFailed && (
                      <button
                        type="button"
                        className="act-btn"
                        onClick={() => props.onOutboxAction(item.id, "retry")}
                        disabled={props.outboxActionLoading === `retry:${item.id}`}
                      >
                        {props.outboxActionLoading === `retry:${item.id}` ? "Working…" : "Retry now"}
                      </button>
                    )}
                    {!item.isSending && !item.isFailed && (
                      <button
                        type="button"
                        className="act-btn"
                        onClick={() => props.onOutboxAction(item.id, "send_now")}
                        disabled={props.outboxActionLoading === `send_now:${item.id}`}
                      >
                        {props.outboxActionLoading === `send_now:${item.id}` ? "Working…" : "Send now"}
                      </button>
                    )}
                    {!item.isSending && (
                      <button
                        type="button"
                        className="act-btn"
                        onClick={() => props.onOutboxAction(item.id, "cancel")}
                        disabled={props.outboxActionLoading === `cancel:${item.id}`}
                      >
                        {props.outboxActionLoading === `cancel:${item.id}` ? "Working…" : "Cancel"}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
            {props.outboxItems.length > 3 && (
              <p style={{ margin: 0, fontSize: 11, color: "var(--t4)" }}>
                {props.outboxItems.length - 3} more scheduled email{props.outboxItems.length - 3 === 1 ? "" : "s"} in
                the outbox.
              </p>
            )}
          </div>
        </div>
      )}

      <div
        className="mail-items scroll"
        ref={(node) => props.registerScrollContainer(node)}
        data-email-scroll-root="true"
      >
        {props.loading ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "11px 12px" }}>
                <span
                  className="animate-pulse"
                  style={{ marginTop: 6, width: 7, height: 7, borderRadius: "50%", background: "var(--fill-3)", flexShrink: 0 }}
                />
                <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span className="animate-pulse" style={{ height: 12, width: 110, borderRadius: 4, background: "var(--fill-3)" }} />
                    <span className="animate-pulse" style={{ height: 10, width: 46, borderRadius: 4, background: "var(--fill-3)" }} />
                  </div>
                  <span className="animate-pulse" style={{ height: 10, width: 180, borderRadius: 4, background: "var(--fill-2)" }} />
                  <span className="animate-pulse" style={{ height: 9, width: 220, borderRadius: 4, background: "var(--fill-2)" }} />
                </div>
              </div>
            ))}
          </div>
        ) : props.error ? (
          <div style={{ padding: "18px var(--pad)" }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                borderRadius: "var(--rad-sm)",
                border: "0.5px solid var(--red)",
                background: "color-mix(in srgb, var(--red) 10%, transparent)",
                padding: "10px 14px",
                fontSize: 13,
                color: "var(--red)",
              }}
            >
              {props.error}
            </div>
            {props.requiresGoogleReconnect ? (
              <div style={{ marginTop: 10, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
                <p style={{ margin: 0, fontSize: 11, color: "var(--t4)" }}>
                  Your current Google grant is missing Gmail write access.
                </p>
                <button
                  type="button"
                  className="act-btn ai"
                  onClick={props.onReconnectGoogle}
                  disabled={props.reconnectingGoogle}
                >
                  {props.reconnectingGoogle ? "Reconnecting…" : "Reconnect Google"}
                </button>
              </div>
            ) : (
              <p style={{ marginTop: 8, fontSize: 11, color: "var(--t4)" }}>
                Make sure you&apos;re signed in with Google to access Gmail.
              </p>
            )}
          </div>
        ) : props.messages.length === 0 ? (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              padding: "40px 0",
              textAlign: "center",
            }}
          >
            <Inbox style={{ marginBottom: 8, width: 28, height: 28, color: "var(--t4)" }} />
            <p style={{ margin: 0, fontSize: 12, color: "var(--t4)" }}>{props.emptyStateMessage}</p>
          </div>
        ) : (
          <>
            {props.messages.map((m) => {
              const isOpen = props.selectedId === m.id;
              const isBulkSelected = props.selectedIds.includes(m.id);
              const isPending = m.taskState === "pending";
              const isDone = m.taskState === "done";
              const isTaskError = m.taskState !== undefined && !isPending && !isDone;
              const isRowActive = isPending || isDone || isTaskError || hoveredRowId === m.id;

              return (
                <div
                  key={m.id}
                  ref={(node) => props.registerRowRef(m.id, node)}
                  role="button"
                  tabIndex={0}
                  className={`mail-item${isOpen ? " sel" : ""}${m.unread ? " unread" : ""}`}
                  aria-label={`${isBulkSelected ? "Selected. " : ""}${m.subject}`}
                  onClick={() => props.onSelect(m.id)}
                  onMouseEnter={() => {
                    props.onRowHover(m.id);
                    setHoveredRowId(m.id);
                  }}
                  onMouseLeave={() => setHoveredRowId((current) => (current === m.id ? null : current))}
                  onFocus={() => {
                    props.onRowHover(m.id);
                    setHoveredRowId(m.id);
                  }}
                  onTouchStart={() => props.onRowHover(m.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      props.onSelect(m.id);
                    }
                  }}
                >
                  {props.selectionEnabled && (
                    <button
                      type="button"
                      aria-label={`${isBulkSelected ? "Deselect" : "Select"} email: ${m.subject}`}
                      aria-pressed={isBulkSelected}
                      title={`${isBulkSelected ? "Deselect" : "Select"} this email`}
                      onClick={(event) => {
                        event.stopPropagation();
                        props.onToggleSelected(m.id);
                      }}
                      disabled={props.bulkActionLoading}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        width: 22,
                        height: 22,
                        marginTop: -1,
                        flexShrink: 0,
                        border: 0,
                        borderRadius: "var(--rad-sm)",
                        background: isBulkSelected ? "var(--wb-accent-12)" : "transparent",
                        color: isBulkSelected ? "var(--wb-accent)" : "var(--t4)",
                        cursor: props.bulkActionLoading ? "default" : "pointer",
                      }}
                    >
                      {isBulkSelected ? <CheckSquare size={14} /> : <Square size={14} />}
                    </button>
                  )}
                  <span className={`mail-dot${m.unread ? "" : " read"}`} />
                  <div className="mail-main">
                    <div className="mail-row1">
                      <span className="mail-sender">{m.name}</span>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0, alignSelf: "center" }}>
                        {m.snoozeRevisitLabel && (
                          <span
                            style={{
                              fontFamily: "var(--font-mono)",
                              fontSize: 9,
                              textTransform: "uppercase",
                              letterSpacing: "0.08em",
                              color: "var(--wb-accent)",
                              background: "var(--wb-accent-12)",
                              border: "0.5px solid var(--wb-accent-20)",
                              borderRadius: "var(--rad-pill)",
                              padding: "2px 7px",
                              whiteSpace: "nowrap",
                            }}
                          >
                            Snoozed
                          </span>
                        )}
                        <button
                          type="button"
                          aria-label={isDone ? "Task created" : isPending ? "Creating task" : "Create task from email"}
                          title={isTaskError ? m.taskState : isDone ? "Task created" : "Create task from this email"}
                          onClick={(event) => {
                            event.stopPropagation();
                            props.onCreateTask(m.id);
                          }}
                          disabled={isPending}
                          style={{
                            display: "inline-flex",
                            border: 0,
                            borderRadius: "var(--rad-sm)",
                            padding: 4,
                            cursor: isPending ? "default" : "pointer",
                            transition: "opacity .15s",
                            opacity: isRowActive ? 1 : 0,
                            background: isDone
                              ? "color-mix(in srgb, var(--green) 15%, transparent)"
                              : isTaskError
                                ? "color-mix(in srgb, var(--red) 15%, transparent)"
                                : "transparent",
                            color: isDone ? "var(--green)" : isTaskError ? "var(--red)" : "var(--t3)",
                          }}
                        >
                          {isDone ? (
                            <CheckSquare size={13} />
                          ) : (
                            <ListPlus size={13} className={isPending ? "animate-pulse" : undefined} />
                          )}
                        </button>
                        <span className="mail-time">{m.time}</span>
                      </div>
                    </div>
                    <div className="mail-subj">{m.subject}</div>
                    {m.labelBadges.length > 0 && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 2 }}>
                        {m.labelBadges.map((badge) => (
                          <span
                            key={badge}
                            title={badge}
                            style={{
                              maxWidth: 140,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              borderRadius: "var(--rad-pill)",
                              border: "0.5px solid var(--line-strong)",
                              background: "var(--fill-2)",
                              padding: "1px 7px",
                              fontFamily: "var(--font-mono)",
                              fontSize: 9,
                              letterSpacing: "0.06em",
                              textTransform: "uppercase",
                              color: "var(--t3)",
                            }}
                          >
                            {badge}
                          </span>
                        ))}
                      </div>
                    )}
                    {m.snoozeRevisitLabel && (
                      <div
                        style={{
                          marginTop: 2,
                          fontFamily: "var(--font-mono)",
                          fontSize: 10,
                          letterSpacing: "0.06em",
                          textTransform: "uppercase",
                          color: "var(--wb-accent)",
                        }}
                      >
                        Revisit {m.snoozeRevisitLabel}
                      </div>
                    )}
                    <div className="mail-snip">{m.snippet}</div>
                  </div>
                  {m.starred && (
                    <span className="mail-star">
                      <Star size={12} />
                    </span>
                  )}
                </div>
              );
            })}
            {props.hasMore && (
              <div ref={(node) => props.registerLoadMoreSentinel(node)} aria-hidden style={{ height: 1, width: "100%" }} />
            )}
            {props.hasMore && (
              <div style={{ display: "flex", justifyContent: "center", borderTop: "0.5px solid var(--line)", padding: "12px 0" }}>
                <button type="button" className="act-btn" onClick={props.onLoadMore} disabled={props.loadingMore}>
                  {props.loadingMore ? (
                    <>
                      <RefreshCw size={12} className="animate-spin" /> Loading…
                    </>
                  ) : (
                    "Load older emails"
                  )}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
