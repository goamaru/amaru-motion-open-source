"use client";

import { useState } from "react";
import {
  AlertCircle,
  Briefcase,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Mail,
  Phone,
  UserPlus,
} from "lucide-react";
import { getInitials, deriveCompanyFromEmail } from "@/lib/email-inbox-helpers";

// hubspot-sidebar.tsx fetches a full ContactProfile (contact + up to 3 deals +
// recent activity) from /api/integrations/hubspot/contact. This popover is
// presentational only: the parent (Task 8) owns that fetch/state and passes
// down a single summarized deal (stage/amount/lifecycle/lastActivity) to
// match the source design's 2x2 grid, plus the log-to-HubSpot state that the
// parent already tracks via handleLogToHubSpot.
//
// Revision (more-expand): product decision is "source look + keep access" —
// the grid/avatar/actions above stay pixel-identical to the source design as
// the permanent default. The richer data the sidebar also shows (every deal,
// the recent-activity feed, and a few extra contact fields) is now
// reachable via an optional, default-collapsed "Show more" toggle instead of
// being dropped. `HubSpotPopoverDeal`/`HubSpotPopoverActivity` intentionally
// mirror hubspot-sidebar.tsx's own local `HubSpotDeal`/`HubSpotActivity`
// field names 1:1 (id/name/stage/amount/closeDate/hubspotUrl and
// id/type/subject/body/timestamp) so Task 8 can pass `profile.deals` /
// `profile.recentActivity` straight through with no remapping. Like the
// sidebar, these are local structural copies rather than importing from
// `@/lib/hubspot` (a server-side module with real API calls/secrets) — see
// task-6-report.md's "Revision: more-expand" section for the discrepancy
// note (the server type also has a `pipeline` field, unused by any UI).
export interface HubSpotPopoverDeal {
  id: string;
  name: string;
  stage: string;
  amount: number | null;
  closeDate: string | null;
  hubspotUrl: string;
}

export interface HubSpotPopoverActivity {
  id: string;
  type: "email" | "note" | "call" | "meeting" | "task";
  subject: string;
  body: string;
  timestamp: string;
}

export interface HubSpotPopoverProps {
  open: boolean;
  senderName: string;
  senderEmail: string;
  /** `profile.found` from the parent's fetch — `false` means the sender isn't a HubSpot
   * contact yet (renders the "Add to HubSpot" CTA instead of the empty grid); `undefined`
   * (no profile fetched, or the fetch failed — see `error`) keeps the grid as-is. */
  found?: boolean;
  deal?: { stage?: string; amount?: string; lifecycle?: string; lastActivity?: string };
  /** Full deals list (sidebar's `profile.deals`) — optional; powers the "Show more" expand only. */
  deals?: HubSpotPopoverDeal[];
  /** Recent-activity feed (sidebar's `profile.recentActivity`) — optional; "Show more" expand only. */
  recentActivity?: HubSpotPopoverActivity[];
  /** Extra contact fields the sidebar fetches beyond the grid above — optional; "Show more" expand only. */
  contact?: { jobTitle?: string; phone?: string; createDate?: string };
  logging: boolean;
  logResult: string | null;
  /** Set when the parent's profile fetch (or create-contact call) failed — a non-OK response
   * or thrown/network error, never swallowed. Rendered instead of the grid/CTA so a fetch
   * failure never looks like "connected, no data". */
  error?: string | null;
  creatingContact?: boolean;
  onLog: () => void;
  onOpenInHubSpot: () => void;
  onCreateContact?: () => void;
  onClose: () => void;
}

const ACTIVITY_ICONS = {
  email: Mail,
  note: Briefcase,
  call: Phone,
  meeting: Calendar,
  task: CheckCircle2,
} as const;

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
}

// For past, "how long ago" timestamps (activity feed only — mirrors
// hubspot-sidebar.tsx's formatRelativeDate exactly).
function formatRelativeDate(dateStr: string): string {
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

// For absolute reference dates that may be in the future (deal close date)
// or are just a fixed point in time (contact create date) — relative "Xd
// ago" phrasing would misread for these, so format as a plain calendar date.
function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function HubSpotPopover(props: HubSpotPopoverProps) {
  const [expanded, setExpanded] = useState(false);

  if (!props.open) return null;
  const company = deriveCompanyFromEmail(props.senderEmail);
  const d = props.deal ?? {};
  const deals = props.deals ?? [];
  const recentActivity = props.recentActivity ?? [];
  const contact = props.contact ?? {};
  const hasMore =
    deals.length > 0 ||
    recentActivity.length > 0 ||
    Boolean(contact.jobTitle || contact.phone || contact.createDate);

  return (
    <>
      <div style={{ position: "fixed", inset: 0, zIndex: 59 }} onClick={props.onClose} aria-hidden />
      <div className="email-pop" role="dialog" aria-label="HubSpot">
        <div className="email-pop-head">
          <span className="hs-accent">HubSpot</span>
          <span className="hs-status"><span className="dot" /> Connected</span>
        </div>

        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <span className="read-av" aria-hidden>{getInitials(props.senderName || props.senderEmail)}</span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontFamily: "var(--font-serif)", fontSize: 14, color: "var(--t1)" }}>{props.senderName}</div>
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--t4)" }}>
              {company ? `${company} · ` : ""}{props.senderEmail}
            </div>
          </div>
        </div>

        {props.error ? (
          // Fetch (or create-contact) failed — must look different from both the
          // normal grid and the "not a contact" CTA below, not silently blend in.
          <div className="hs-error" role="alert">
            <AlertCircle size={13} aria-hidden />
            <span>{props.error}</span>
          </div>
        ) : props.found === false ? (
          // Fetch succeeded; sender just isn't a HubSpot contact yet.
          <div className="hs-add">
            <p className="hs-add-copy">
              <strong>{props.senderEmail}</strong> isn&apos;t in HubSpot yet.
            </p>
            <button
              type="button"
              className="act-btn ai"
              onClick={props.onCreateContact}
              disabled={props.creatingContact}
            >
              {props.creatingContact ? <Loader2 className="animate-spin" size={13} /> : <UserPlus size={13} />}
              {props.creatingContact ? "Adding…" : "Add to HubSpot"}
            </button>
          </div>
        ) : (
          <div className="hs-grid">
            <div className="hs-cell"><div className="k">Deal stage</div><div className="v">{d.stage ?? "—"}</div></div>
            <div className="hs-cell"><div className="k">Amount</div><div className="v">{d.amount ?? "—"}</div></div>
            <div className="hs-cell"><div className="k">Lifecycle</div><div className="v">{d.lifecycle ?? "—"}</div></div>
            <div className="hs-cell"><div className="k">Last activity</div><div className="v">{d.lastActivity ?? "—"}</div></div>
          </div>
        )}

        {hasMore && (
          <>
            <button
              type="button"
              className="hs-more"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
              {expanded ? "Show less" : "Show more"}
            </button>

            {expanded && (
              <div className="hs-more-content">
                {(contact.jobTitle || contact.phone || contact.createDate) && (
                  <div className="hs-more-section">
                    <div className="hs-more-label">Contact</div>
                    <div className="hs-grid">
                      {contact.jobTitle && (
                        <div className="hs-cell"><div className="k">Job title</div><div className="v">{contact.jobTitle}</div></div>
                      )}
                      {contact.phone && (
                        <div className="hs-cell"><div className="k">Phone</div><div className="v">{contact.phone}</div></div>
                      )}
                      {contact.createDate && (
                        <div className="hs-cell"><div className="k">Created</div><div className="v">{formatDate(contact.createDate)}</div></div>
                      )}
                    </div>
                  </div>
                )}

                {deals.length > 0 && (
                  <div className="hs-more-section">
                    <div className="hs-more-label">Deals ({deals.length})</div>
                    {deals.map((deal) => (
                      <a
                        key={deal.id}
                        href={deal.hubspotUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hs-deal-row"
                      >
                        <div style={{ minWidth: 0 }}>
                          <div className="nm">{deal.name}</div>
                          <div className="meta">
                            {deal.stage}
                            {deal.closeDate ? ` · closes ${formatDate(deal.closeDate)}` : ""}
                          </div>
                        </div>
                        {deal.amount !== null && <span className="amt">{formatCurrency(deal.amount)}</span>}
                      </a>
                    ))}
                  </div>
                )}

                {recentActivity.length > 0 && (
                  <div className="hs-more-section">
                    <div className="hs-more-label">Recent activity</div>
                    {recentActivity.map((activity) => {
                      const Icon = ACTIVITY_ICONS[activity.type] ?? Mail;
                      return (
                        <div key={activity.id} className="hs-activity-row">
                          <Icon size={12} aria-hidden />
                          <div style={{ minWidth: 0 }}>
                            <div className="txt">{activity.subject}</div>
                            <div className="ts">{formatRelativeDate(activity.timestamp)}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {props.logResult && <div style={{ fontSize: 11, color: "var(--t3)", marginBottom: 8 }}>{props.logResult}</div>}

        <div style={{ display: "flex", gap: 8 }}>
          <button className="act-btn ai" style={{ flex: 1, justifyContent: "center" }} disabled={props.logging} onClick={props.onLog}>
            {props.logging ? <Loader2 className="animate-spin" size={13} /> : <Building2 size={13} />} Log email to HubSpot
          </button>
          <button className="act-btn" onClick={props.onOpenInHubSpot}><ExternalLink size={13} /> Open</button>
        </div>
      </div>
    </>
  );
}
