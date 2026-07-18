"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  FileText,
  Loader2,
  Paperclip,
  Send,
  Upload,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import type { Client, CreateClientInput } from "@/lib/types";
import {
  ENGAGEMENT_TYPES,
  getEngagementCopy,
  buildContractFilename,
  buildOnboardingEmailCopy,
  buildOnboardingEmailPlainText,
  type EngagementType,
} from "@/lib/engagement-copy";
import { BOOKING_LINK_KEY, findSettingValue, type SettingsByCategory } from "@/lib/settings-helpers";
import { useMotionProfile } from "@/lib/use-motion-profile";
import { DUR, EASE } from "@/lib/motion";

type ClientFilter = "all" | "prospect" | "onboarding" | "active";

const CLIENT_STATUS_LABEL: Record<Client["status"], string> = {
  prospect: "Prospect",
  onboarding: "Onboarding",
  active: "Active",
  inactive: "Inactive",
};

/* ─── Fetch-error + display helpers (mirrors holds-panel.tsx / settings
   -panel.tsx's local convention — every panel owns its own tiny "read the
   API's { error } body" helper rather than sharing one) ──────────────── */

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (
    payload &&
    typeof payload === "object" &&
    "error" in payload &&
    typeof (payload as { error?: unknown }).error === "string"
  ) {
    return (payload as { error: string }).error;
  }
  return fallback;
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => null);
  return extractErrorMessage(body, fallback);
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const hours = Math.floor(diff / 3_600_000);
  if (hours < 1) return "just now";
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
}

/** Textual progress summary for a Recent Clients row — replaces the old
 *  three-icon StepIndicator strip with one quiet line, matching how Holds'
 *  rows favour a text sub-line over icon clusters. */
function clientProgressNote(client: Client): string {
  if (client.status === "active") return "Active client";
  const parts: string[] = [];
  if (client.agreement_generated_at) parts.push("Agreement generated");
  if (client.onboarding_email_sent_at) parts.push("Email sent");
  if (parts.length === 0) return "Not yet contacted";
  return parts.join(" · ");
}

/* ─── Component ──────────────────────────────────────────────────────── */

export function OnboardingPanel() {
  const { reduced } = useMotionProfile();

  /* ── Generator form state — mirrors the design's state model exactly
     (README §"State Management": engType, clientName, clientEmail,
     clientCompany, engFee, engScope, invoiceLink, calLink) ── */
  const [engType, setEngType] = useState<EngagementType>("coaching");
  const [clientName, setClientName] = useState("");
  const [clientEmail, setClientEmail] = useState("");
  const [clientCompany, setClientCompany] = useState("");
  const [engFee, setEngFee] = useState("");
  const [engScope, setEngScope] = useState("");
  const [invoiceLink, setInvoiceLink] = useState("");
  const [calLink, setCalLink] = useState("");
  const calLinkTouchedRef = useRef(false);
  const bookingLinkDefaultRef = useRef<string | null>(null);

  const [bookingLinkError, setBookingLinkError] = useState<string | null>(null);

  // The one DB-backed client this form is currently generating for. Created
  // lazily on the first Download/Send; every later Download/Send for the
  // same in-progress form PATCHes the same record instead of creating a
  // duplicate.
  const [clientId, setClientId] = useState<string | null>(null);
  const [clientError, setClientError] = useState<string | null>(null);

  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  /* ── Real data: default the Calendar link from the live
     default_booking_link setting (GET /api/settings) — never clobbers a
     value the user already typed. ── */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/settings");
        if (!res.ok) {
          if (!cancelled) setBookingLinkError(await readErrorMessage(res, "Could not load your default booking link"));
          return;
        }
        const settings: SettingsByCategory = await res.json();
        const value = findSettingValue(settings, BOOKING_LINK_KEY);
        if (cancelled || !value || !value.trim()) return;
        bookingLinkDefaultRef.current = value.trim();
        if (!calLinkTouchedRef.current) setCalLink(value.trim());
      } catch (err) {
        if (!cancelled) {
          setBookingLinkError(err instanceof Error ? err.message : "Could not load your default booking link");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /* ── Recent clients — the previous build's real, DB-backed client list
     (create/status/delete). The source screen (07-onboarding.png) doesn't
     depict a list — it's a single-engagement generator — but this data has
     no other screen to live on in the 8-screen design, so it survives here
     rather than being silently dropped. ── */
  const [clients, setClients] = useState<Client[] | null>(null);
  const [clientsLoading, setClientsLoading] = useState(true);
  const [clientsError, setClientsError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ClientFilter>("all");
  const [actionError, setActionError] = useState<string | null>(null);

  const fetchClients = useCallback(async () => {
    try {
      const url = filter === "all" ? "/api/clients" : `/api/clients?status=${filter}`;
      const res = await fetch(url);
      if (!res.ok) {
        setClientsError(await readErrorMessage(res, "Failed to load clients"));
        return;
      }
      setClients(await res.json());
      setClientsError(null);
    } catch (err) {
      setClientsError(err instanceof Error ? err.message : "Failed to load clients");
    } finally {
      setClientsLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    fetchClients();
  }, [fetchClients]);

  /* ── Derived, fully-reactive copy (README: "Onboarding is fully reactive
     — every keystroke/selection re-renders the contract name + email
     copy") — cheap pure calls, recomputed each render like the rest of the
     app's inline copy helpers (see daily-briefing.tsx's buildSubline). ── */
  const emailFields = { clientName, engagementType: engType, invoiceLink, calendarLink: calLink };
  const emailCopy = buildOnboardingEmailCopy(emailFields);
  const plainTextEmail = buildOnboardingEmailPlainText(emailFields);
  const contractFilename = buildContractFilename(engType, clientName);

  /* ── Client record lifecycle ── */

  function buildClientPayload(): CreateClientInput | null {
    const name = clientName.trim();
    const email = clientEmail.trim();
    if (!name || !email) return null;
    const company = clientCompany.trim();
    return {
      name,
      email,
      notes: company ? `Company: ${company}` : undefined,
      invoice_link: invoiceLink.trim() || undefined,
      scheduling_link: calLink.trim() || undefined,
    };
  }

  // Creates the client on first use, then PATCHes the same record on every
  // later call — so a Download followed by a Send (or a second Download
  // after edits) always targets one consistent row, never a duplicate.
  async function ensureClient(): Promise<string | null> {
    const payload = buildClientPayload();
    if (!payload) {
      setClientError("Add the client's full name and email address first.");
      return null;
    }
    setClientError(null);
    try {
      if (clientId) {
        const res = await fetch(`/api/clients/${clientId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          setClientError(await readErrorMessage(res, "Could not save this client's details"));
          return null;
        }
        return clientId;
      }
      const res = await fetch("/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setClientError(await readErrorMessage(res, "Could not create this client"));
        return null;
      }
      const created: Client = await res.json();
      setClientId(created.id);
      void fetchClients();
      return created.id;
    } catch (err) {
      setClientError(err instanceof Error ? err.message : "Could not save this client");
      return null;
    }
  }

  function handleResetForm() {
    setClientId(null);
    setEngType("coaching");
    setClientName("");
    setClientEmail("");
    setClientCompany("");
    setEngFee("");
    setEngScope("");
    setInvoiceLink("");
    calLinkTouchedRef.current = false;
    setCalLink(bookingLinkDefaultRef.current ?? "");
    setClientError(null);
    setDownloadError(null);
    setSendError(null);
    setSent(false);
    setCopied(false);
    setCopyError(null);
  }

  /* ── Contract generation + download (real backend: POST
     /api/clients/:id/agreement, unchanged). Always requests the "coaching"
     template — the only one generic enough for arbitrary scope/fee text;
     recruiting/aifsg are narrower templates this screen's four engagement
     types don't map onto. The download's filename follows the engagement
     -type-driven doc name regardless of the server's own suggested name. ── */
  async function handleDownload() {
    setDownloadError(null);
    setDownloading(true);
    try {
      const id = await ensureClient();
      if (!id) return;
      const res = await fetch(`/api/clients/${id}/agreement`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          template: "coaching",
          scope_of_work: engScope.trim() || undefined,
          fees: engFee.trim() || undefined,
        }),
      });
      if (!res.ok) {
        setDownloadError(await readErrorMessage(res, "Could not generate the contract"));
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = contractFilename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      void fetchClients();
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : "Could not generate the contract");
    } finally {
      setDownloading(false);
    }
  }

  /* ── Onboarding email — real backend: POST
     /api/clients/:id/onboarding-email, unchanged. custom_body carries the
     exact live-previewed copy so what's sent always matches what's shown. ── */
  async function handleSendEmail() {
    setSendError(null);
    setSending(true);
    try {
      const id = await ensureClient();
      if (!id) return;
      const res = await fetch(`/api/clients/${id}/onboarding-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send", custom_body: plainTextEmail }),
      });
      if (!res.ok) {
        setSendError(await readErrorMessage(res, "Could not send this email"));
        return;
      }
      setSent(true);
      window.setTimeout(() => setSent(false), 2500);
      void fetchClients();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not send this email");
    } finally {
      setSending(false);
    }
  }

  async function handleCopyEmail() {
    try {
      if (!navigator.clipboard) {
        throw new Error("Clipboard access isn't available here — copy the email manually.");
      }
      await navigator.clipboard.writeText(plainTextEmail);
      setCopyError(null);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      setCopyError(err instanceof Error ? err.message : "Could not copy the email");
    }
  }

  /* ── Recent clients actions (preserved from the previous build) ── */

  async function handleMarkActive(id: string) {
    setActionError(null);
    try {
      const res = await fetch(`/api/clients/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "active" }),
      });
      if (!res.ok) {
        setActionError(await readErrorMessage(res, "Could not update this client"));
        return;
      }
      await fetchClients();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not update this client");
    }
  }

  async function handleDeleteClient(id: string) {
    setActionError(null);
    try {
      const res = await fetch(`/api/clients/${id}`, { method: "DELETE" });
      if (!res.ok) {
        setActionError(await readErrorMessage(res, "Could not remove this client"));
        return;
      }
      if (id === clientId) setClientId(null);
      await fetchClients();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not remove this client");
    }
  }

  const clientsPhase: "skeleton" | "error" | "content" = clientsLoading
    ? "skeleton"
    : clientsError
      ? "error"
      : "content";

  return (
    <div className="onb-scroll scroll">
      <motion.div
        className="onb-page"
        initial={{ opacity: 0, y: reduced ? 0 : 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: reduced ? DUR.fast : DUR.base, ease: EASE.ember }}
      >
        <div className="onb-shell">
          {/* ── Form ── */}
          <div className="onb-form">
            <div className="onb-kicker">NEW ENGAGEMENT</div>
            <h1 className="onb-title">Onboard a client</h1>
            <p className="onb-desc">
              Choose the engagement, add their details, and Amaru drafts the agreement and the onboarding email.
            </p>

            {clientId && (
              <div className="onb-active-note">
                Editing <strong>{clientName || "this client"}</strong>&apos;s engagement.{" "}
                <button type="button" className="onb-reset-link" onClick={handleResetForm}>
                  Start a new one
                </button>
              </div>
            )}

            {clientError && (
              <div className="onb-error" role="alert">
                <AlertCircle />
                <span>{clientError}</span>
              </div>
            )}

            <div className="onb-section-kicker onb-section-kicker--first">ENGAGEMENT TYPE</div>
            <div className="onb-pills" role="tablist" aria-label="Engagement type">
              {ENGAGEMENT_TYPES.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={engType === t}
                  className={cn("onb-pill", engType === t && "is-active")}
                  onClick={() => setEngType(t)}
                >
                  {getEngagementCopy(t).pillLabel}
                </button>
              ))}
            </div>

            <div className="onb-section-row">
              <div className="onb-section-kicker">CLIENT</div>
              <button
                type="button"
                className="onb-ghost-btn"
                disabled
                title="vCard import isn't wired up yet"
              >
                <Upload />
                Upload vCard
              </button>
            </div>
            <div className="onb-fields">
              <input
                type="text"
                className="onb-input"
                placeholder="Full name"
                aria-label="Full name"
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
              />
              <input
                type="email"
                className="onb-input"
                placeholder="Email address"
                aria-label="Email address"
                value={clientEmail}
                onChange={(e) => setClientEmail(e.target.value)}
              />
              <input
                type="text"
                className="onb-input"
                placeholder="Company (optional)"
                aria-label="Company (optional)"
                value={clientCompany}
                onChange={(e) => setClientCompany(e.target.value)}
              />
            </div>

            <div className="onb-section-row">
              <div className="onb-section-kicker">SCOPE OF WORK</div>
              <button
                type="button"
                className="onb-ghost-btn"
                disabled
                title="File import isn't wired up yet"
              >
                <Upload />
                Upload
              </button>
            </div>
            <textarea
              className="onb-textarea"
              placeholder="Describe the scope of work…"
              aria-label="Scope of work"
              rows={4}
              value={engScope}
              onChange={(e) => setEngScope(e.target.value)}
            />

            <div className="onb-section-kicker">FEE</div>
            <input
              type="text"
              className="onb-input"
              placeholder="$2,400 / month · 6 months"
              aria-label="Fee"
              value={engFee}
              onChange={(e) => setEngFee(e.target.value)}
            />

            <label className="onb-field-label" htmlFor="onb-invoice-link">
              Invoice link
            </label>
            <input
              id="onb-invoice-link"
              type="text"
              className="onb-input onb-input--mono"
              placeholder="https://…"
              value={invoiceLink}
              onChange={(e) => setInvoiceLink(e.target.value)}
            />

            <label className="onb-field-label" htmlFor="onb-cal-link">
              Calendar link
            </label>
            <input
              id="onb-cal-link"
              type="text"
              className="onb-input onb-input--mono"
              placeholder="https://…"
              value={calLink}
              onChange={(e) => {
                calLinkTouchedRef.current = true;
                setCalLink(e.target.value);
              }}
            />
            {bookingLinkError && (
              <p className="onb-field-hint is-error">{bookingLinkError} — enter it manually.</p>
            )}
          </div>

          {/* ── Generated output ── */}
          <div className="onb-output">
            <div className="onb-kicker">GENERATED</div>

            <div className="onb-card onb-contract-card">
              <div className="onb-contract-row">
                <span className="onb-contract-icon" aria-hidden="true">
                  <FileText />
                </span>
                <div className="onb-contract-text">
                  <div className="onb-contract-title">{contractFilename}</div>
                  <div className="onb-contract-sub">Word document · generated from the scope above</div>
                </div>
                <button type="button" className="onb-download-btn" onClick={handleDownload} disabled={downloading}>
                  {downloading ? <Loader2 className="animate-spin" /> : <Download />}
                  Download
                </button>
              </div>
              {downloadError && (
                <div className="onb-error" role="alert">
                  <AlertCircle />
                  <span>{downloadError}</span>
                </div>
              )}
            </div>

            <div className="onb-kicker onb-kicker--email">ONBOARDING EMAIL</div>
            <div className="onb-card onb-email-card">
              <div className="onb-email-row">
                <span className="onb-email-label">To</span>
                <span className="onb-email-value">
                  {clientName.trim() || "—"}
                  {clientEmail.trim() && <span className="onb-email-addr">&lt;{clientEmail.trim()}&gt;</span>}
                </span>
              </div>
              <div className="onb-email-row">
                <span className="onb-email-label">Subject</span>
                <span className="onb-email-value is-subject">{emailCopy.subject}</span>
              </div>

              <div className="onb-email-body">
                <p>{emailCopy.greeting}</p>
                <p>{emailCopy.intro}</p>
                <p>{emailCopy.leadIn}</p>
                <div className="onb-email-steps">
                  {emailCopy.steps.map((step) => (
                    <div key={step.n} className="onb-email-step">
                      <span className="onb-step-num" aria-hidden="true">
                        {step.n}
                      </span>
                      <p className="onb-step-body">
                        <span className="onb-step-title">{step.title}</span> {step.body}{" "}
                        {step.linkHref ? (
                          <a href={step.linkHref} className="onb-email-link" target="_blank" rel="noreferrer">
                            {step.linkLabel}
                          </a>
                        ) : step.n !== 1 ? (
                          <span className="onb-email-link-empty">not set yet</span>
                        ) : null}
                      </p>
                    </div>
                  ))}
                </div>
                <p>{emailCopy.closing}</p>
                <p>{emailCopy.signoff}</p>
              </div>

              <div className="onb-email-footer">
                <button type="button" className="onb-send-btn" onClick={handleSendEmail} disabled={sending}>
                  {sending ? <Loader2 className="animate-spin" /> : <Send />}
                  {sent ? "Sent" : "Send email"}
                </button>
                <button type="button" className={cn("onb-copy-btn", copied && "is-copied")} onClick={handleCopyEmail}>
                  <Copy />
                  {copied ? "Copied" : "Copy"}
                </button>
                <span className="onb-attachment-chip" title={contractFilename}>
                  <Paperclip />
                  {contractFilename}
                </span>
              </div>
              {sendError && (
                <div className="onb-error" role="alert">
                  <AlertCircle />
                  <span>{sendError}</span>
                </div>
              )}
              {copyError && (
                <div className="onb-error" role="alert">
                  <AlertCircle />
                  <span>{copyError}</span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ── Recent clients ── */}
        <div className="onb-recent">
          <div className="onb-kicker">RECENT CLIENTS</div>
          <AnimatePresence mode="wait">
            <motion.div
              key={clientsPhase}
              initial={{ opacity: 0, y: reduced ? 0 : 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduced ? DUR.fast : DUR.base, ease: EASE.ember }}
            >
              {clientsPhase === "skeleton" && (
                <div aria-busy="true" aria-label="Loading clients">
                  <Skeleton className="onb-skel-row" />
                  <Skeleton className="onb-skel-row" />
                </div>
              )}

              {clientsPhase === "error" && (
                <div className="onb-error" role="alert">
                  <AlertCircle />
                  <span>{clientsError}</span>
                </div>
              )}

              {clientsPhase === "content" && (
                <>
                  <div className="onb-recent-toolbar">
                    <div className="onb-recent-filters" role="tablist" aria-label="Filter clients">
                      {(["all", "prospect", "onboarding", "active"] as const).map((f) => (
                        <button
                          key={f}
                          type="button"
                          role="tab"
                          aria-selected={filter === f}
                          className={cn("onb-recent-filter", filter === f && "is-active")}
                          onClick={() => setFilter(f)}
                        >
                          {f.charAt(0).toUpperCase() + f.slice(1)}
                        </button>
                      ))}
                    </div>
                    <span className="onb-recent-count">{clients?.length ?? 0} total</span>
                  </div>

                  {actionError && (
                    <div className="onb-error" role="alert">
                      <AlertCircle />
                      <span>{actionError}</span>
                    </div>
                  )}

                  {!clients || clients.length === 0 ? (
                    <p className="onb-recent-empty">No clients yet. Onboard one above to start tracking it here.</p>
                  ) : (
                    <div className="onb-recent-list">
                      {clients.map((c) => (
                        <div key={c.id} className="onb-recent-row">
                          <div className="onb-recent-body">
                            <div className="onb-recent-name">{c.name}</div>
                            <div className="onb-recent-meta">
                              {c.email} · {clientProgressNote(c)} · Added {timeAgo(c.created_at)}
                            </div>
                          </div>
                          <div className="onb-recent-side">
                            <span className={cn("onb-recent-status", `is-${c.status}`)}>
                              {CLIENT_STATUS_LABEL[c.status]}
                            </span>
                            {c.status === "onboarding" && (
                              <button
                                type="button"
                                className="onb-recent-action is-active"
                                onClick={() => handleMarkActive(c.id)}
                                title="Mark active"
                                aria-label={`Mark ${c.name} active`}
                              >
                                <Check />
                              </button>
                            )}
                            <button
                              type="button"
                              className="onb-recent-action"
                              onClick={() => handleDeleteClient(c.id)}
                              title="Remove"
                              aria-label={`Remove ${c.name}`}
                            >
                              <X />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      </motion.div>
    </div>
  );
}
