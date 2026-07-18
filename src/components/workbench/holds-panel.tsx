"use client";

import { useCallback, useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  Check,
  Copy,
  Loader2,
  Lock,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import type {
  CreateHoldInput,
  Hold,
  MeetingMode,
  ProposedTime,
} from "@/lib/types";
import { holdExpiryLabel, isHoldExpiringSoon } from "@/lib/holds-helpers";
import { Stagger, StaggerItem } from "@/components/motion/stagger";
import { useMotionProfile } from "@/lib/use-motion-profile";
import { DUR, EASE } from "@/lib/motion";
import {
  BOOKING_LINK_KEY,
  findSettingValue,
  type SettingsByCategory,
} from "@/lib/settings-helpers";

type FilterValue = "all" | "pending" | "confirmed";
type MeetingDuration = 30 | 45 | 60;
interface HoldDiscoveryResult {
  scanned: number;
  candidates: number;
  created: number;
  slotsCreated: number;
}
interface HoldPreparationResult {
  slots: ProposedTime[];
  emailDraft: string;
  bookingLink: string;
  durationMinutes: number;
  businessDays: number;
  timeZone: string;
  meetingMode: MeetingMode;
  protectedMinutes: number;
}

const MEETING_DURATIONS: Array<{ value: MeetingDuration; label: string }> = [
  { value: 30, label: "30 minutes" },
  { value: 45, label: "45 minutes" },
  { value: 60, label: "1 hour" },
];

const STATUS_LABEL: Record<Hold["status"], string> = {
  pending: "Pending",
  confirmed: "Confirmed",
  expired: "Expired",
  declined: "Declined",
};

/* ─── Display helpers (local — nothing here needs its own test file; the
   expiry math that actually has a boundary to get wrong lives in
   @/lib/holds-helpers) ──────────────────────────────────────────────── */

function formatSlotDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function splitClockTime(iso: string): { time: string; meridiem: string } {
  const [time, meridiem] = new Date(iso)
    .toLocaleTimeString("en-US", {
      timeZone: "America/New_York",
      hour: "numeric",
      minute: "2-digit",
    })
    .split(" ");
  return { time: time ?? "", meridiem: meridiem ?? "" };
}

// "10:30–11:30 AM" when both ends share a meridiem, else "11:30 AM–12:30 PM".
function formatSlotTimeRange(startIso: string, endIso: string): string {
  const start = splitClockTime(startIso);
  const end = splitClockTime(endIso);
  if (!end.time) return start.time;
  if (start.meridiem === end.meridiem) return `${start.time}–${end.time} ${end.meridiem}`.trim();
  return `${start.time} ${start.meridiem}–${end.time} ${end.meridiem}`.trim();
}

// The design's sample rows pair a purpose label with a name ("Discovery
// slot — Sarah K.", "Retainer proposal — Meridian") — our data model only
// carries the prospect's name, so that's what renders as the row title.
// The sub-line shows the first proposed time (what "confirm" would act on)
// plus however many more slots exist, then the outreach note if there is one.
function buildHoldSub(hold: Hold): string {
  const [firstSlot, ...restSlots] = hold.proposed_times;
  const parts: string[] = [];

  if (firstSlot) {
    if (firstSlot.meeting_mode === "in_person") parts.push("In person");
    parts.push(formatSlotDate(firstSlot.start));
    parts.push(formatSlotTimeRange(firstSlot.start, firstSlot.end));
    if (restSlots.length > 0) {
      parts.push(`+${restSlots.length} more time${restSlots.length === 1 ? "" : "s"}`);
    }
  }

  const note = hold.message_draft?.trim();
  if (note) {
    parts.push(note.length > 80 ? `${note.slice(0, 80)}…` : note);
  } else if (hold.outreach_channel) {
    parts.push(`via ${hold.outreach_channel}`);
  }

  return parts.join(" · ");
}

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

/* ─── Component ──────────────────────────────────────────────────────── */

export function HoldsPanel() {
  const [holds, setHolds] = useState<Hold[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterValue>("all");
  const { reduced } = useMotionProfile();

  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [formName, setFormName] = useState("");
  const [formEmail, setFormEmail] = useState("");
  const [meetingMode, setMeetingMode] = useState<MeetingMode>("zoom");
  const [durationMinutes, setDurationMinutes] = useState<MeetingDuration>(30);
  const [bookingLink, setBookingLink] = useState("");
  const [formMessage, setFormMessage] = useState("");
  const [formSlots, setFormSlots] = useState<ProposedTime[]>([]);
  const [creating, setCreating] = useState(false);
  const [suggestingTimes, setSuggestingTimes] = useState(false);
  const [holdsCreated, setHoldsCreated] = useState(false);
  const [copiedEmail, setCopiedEmail] = useState(false);

  const fetchHolds = useCallback(async () => {
    try {
      const res = await fetch("/api/holds");
      if (!res.ok) {
        setError(await readErrorMessage(res, "Failed to load holds"));
        return;
      }
      setHolds(await res.json());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load holds");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchHolds();
  }, [fetchHolds]);

  useEffect(() => {
    let active = true;
    async function loadBookingLink() {
      try {
        const res = await fetch("/api/settings");
        if (!res.ok) return;
        const settings = (await res.json()) as SettingsByCategory;
        const savedLink = findSettingValue(settings, BOOKING_LINK_KEY)?.trim();
        if (active && savedLink) {
          setBookingLink((current) => current || savedLink);
        }
      } catch {
        // The preparation endpoint still reads the setting server-side. A
        // settings load failure should not make the rest of Holds unusable.
      }
    }
    void loadBookingLink();
    return () => {
      active = false;
    };
  }, []);

  function clearPreparedResult() {
    setFormSlots([]);
    setFormMessage("");
    setHoldsCreated(false);
    setCopiedEmail(false);
  }

  function resetCreateForm() {
    setShowCreate(false);
    setFormName("");
    setFormEmail("");
    setMeetingMode("zoom");
    setDurationMinutes(30);
    setFormMessage("");
    setFormSlots([]);
    setHoldsCreated(false);
    setCopiedEmail(false);
    setActionError(null);
  }

  async function handlePrepareHold() {
    if (suggestingTimes) return;
    setSuggestingTimes(true);
    setActionError(null);
    setScanNote(null);
    try {
      const res = await fetch("/api/holds/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prospect_name: formName.trim(),
          duration_minutes: durationMinutes,
          booking_link: bookingLink.trim(),
          meeting_mode: meetingMode,
        }),
      });
      if (!res.ok) {
        setActionError(
          await readErrorMessage(res, "Could not find three calendar options")
        );
        return;
      }
      const result = (await res.json()) as HoldPreparationResult;
      setFormSlots(result.slots);
      setFormMessage(result.emailDraft);
      setBookingLink(result.bookingLink);
      setHoldsCreated(false);
      setCopiedEmail(false);
      setScanNote(
        result.meetingMode === "in_person"
          ? `AI found three fully open 3-hour windows. The email shows only the ${result.durationMinutes}-minute meeting times.`
          : `AI found three ${result.durationMinutes}-minute Zoom openings on different dates and drafted the email. Review it, then create the holds.`
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Could not find three calendar options"
      );
    } finally {
      setSuggestingTimes(false);
    }
  }

  async function handleCreate() {
    if (!formName.trim() || formSlots.length !== 3 || !formMessage.trim() || creating) {
      return;
    }

    setCreating(true);
    setActionError(null);
    try {
      const input: CreateHoldInput = {
        prospect_name: formName.trim(),
        prospect_email: formEmail.trim() || undefined,
        proposed_times: formSlots,
        meeting_mode: meetingMode,
        outreach_channel: "email",
        message_draft: formMessage.trim() || undefined,
      };
      const res = await fetch("/api/holds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        const errorBody = await res.json().catch(() => null);
        if (
          res.status === 409 &&
          errorBody &&
          typeof errorBody === "object" &&
          "code" in errorBody &&
          errorBody.code === "HOLD_CONFLICT"
        ) {
          clearPreparedResult();
          setScanNote("Calendar availability changed. Refresh the three options before creating holds.");
        }
        setActionError(
          extractErrorMessage(errorBody, "Could not create this calendar hold")
        );
        return;
      }

      setScanNote(
        meetingMode === "in_person"
          ? `Created three in-person hold sets for ${formName.trim()}, including travel before and after. The email is ready to copy.`
          : `Created three tentative Zoom holds for ${formName.trim()}. The email is ready to copy.`
      );
      setHoldsCreated(true);
      await fetchHolds();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not create this calendar hold");
    } finally {
      setCreating(false);
    }
  }

  async function handleCopyEmail() {
    try {
      await navigator.clipboard.writeText(formMessage);
      setCopiedEmail(true);
      setActionError(null);
    } catch {
      setActionError("Could not copy the email. Select the draft and copy it manually.");
    }
  }

  const scanSentMail = useCallback(async () => {
    if (scanning) return;
    setScanning(true);
    setActionError(null);
    try {
      const res = await fetch("/api/holds/discover", {
        method: "POST",
      });
      if (!res.ok) {
        setActionError(await readErrorMessage(res, "AI could not scan sent mail"));
        return;
      }
      const result = (await res.json()) as HoldDiscoveryResult;
      setScanNote(
        result.created > 0
          ? `AI added ${result.slotsCreated} calendar hold${result.slotsCreated === 1 ? "" : "s"} from sent mail.`
          : `AI checked ${result.scanned} recent sent email${result.scanned === 1 ? "" : "s"}; no new explicit holds.`
      );
      await fetchHolds();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "AI could not scan sent mail");
    } finally {
      setScanning(false);
    }
  }, [fetchHolds, scanning]);

  useEffect(() => {
    function handleDiscovery(event: Event) {
      const detail = (event as CustomEvent<{ result?: HoldDiscoveryResult; error?: string }>).detail;
      if (detail?.error) setActionError(detail.error);
      if (detail?.result) {
        const result = detail.result;
        setScanNote(
          result.created > 0
            ? `AI added ${result.slotsCreated} calendar hold${result.slotsCreated === 1 ? "" : "s"} from sent mail.`
            : `AI is watching sent mail; no new explicit holds found.`
        );
        void fetchHolds();
      }
    }
    window.addEventListener("amaru:holds-discovered", handleDiscovery);
    return () => window.removeEventListener("amaru:holds-discovered", handleDiscovery);
  }, [fetchHolds]);

  async function handleConfirm(hold: Hold) {
    setActionError(null);
    try {
      const res = await fetch(`/api/holds/${hold.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "confirmed",
          confirmed_time: hold.proposed_times[0]?.start,
        }),
      });
      if (!res.ok) {
        setActionError(await readErrorMessage(res, "Could not confirm this hold"));
        return;
      }
      await fetchHolds();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not confirm this hold");
    }
  }

  // "Release" reads as one action in the Ledger row, but preserves both of
  // the original transitions underneath: a still-live hold is declined,
  // one that's already past its own expiry is marked expired.
  async function handleRelease(hold: Hold) {
    setActionError(null);
    const alreadyPast = hold.expires_at ? new Date(hold.expires_at).getTime() <= Date.now() : false;
    try {
      const res = await fetch(`/api/holds/${hold.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: alreadyPast ? "expired" : "declined" }),
      });
      if (!res.ok) {
        setActionError(await readErrorMessage(res, "Could not release this hold"));
        return;
      }
      await fetchHolds();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not release this hold");
    }
  }

  // Resolved rows (confirmed/declined/expired) get one quiet × instead of a
  // pair — it removes the row entirely, same as the original trash icon.
  async function handleRemove(hold: Hold) {
    setActionError(null);
    try {
      const res = await fetch(`/api/holds/${hold.id}`, { method: "DELETE" });
      if (!res.ok) {
        setActionError(await readErrorMessage(res, "Could not remove this hold"));
        return;
      }
      await fetchHolds();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not remove this hold");
    }
  }

  const pendingCount = holds ? holds.filter((h) => h.status === "pending").length : 0;
  const visibleHolds = holds ? (filter === "all" ? holds : holds.filter((h) => h.status === filter)) : [];
  const phase: "skeleton" | "error" | "content" = loading ? "skeleton" : error ? "error" : "content";

  return (
    <div className="hold-scroll scroll">
      <div className="hold-col">
        <AnimatePresence mode="wait">
          <motion.div
            key={phase}
            initial={{ opacity: 0, y: reduced ? 0 : 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? DUR.fast : DUR.base, ease: EASE.ember }}
          >
            {phase === "skeleton" && (
              <div aria-busy="true" aria-label="Loading holds">
                <Skeleton className="hold-skel-kicker" />
                <Skeleton className="hold-skel-title" />
                <Skeleton className="hold-skel-sub" />
                <Skeleton className="hold-skel-row" />
                <Skeleton className="hold-skel-row" />
              </div>
            )}

            {phase === "error" && (
              <div className="hold-error" role="alert">
                <AlertCircle />
                <span>{error}</span>
              </div>
            )}

            {phase === "content" && (
              <Stagger>
                <StaggerItem>
                  <div className="hold-kicker">HOLDS · RESERVED, NOT YET CONFIRMED</div>
                  <div className="hold-head">
                    <h1 className="hold-title">Pending holds</h1>
                    <span className="hold-count">{pendingCount} active</span>
                  </div>
                  <p className="hold-subline">
                    Time and space you&apos;ve set aside but not committed. Confirm what&apos;s real;
                    release what you don&apos;t need.
                  </p>
                </StaggerItem>

                <StaggerItem>
                  <div className="hold-toolbar">
                    <div className="hold-filters" role="tablist" aria-label="Filter holds">
                      {(["all", "pending", "confirmed"] as const).map((f) => (
                        <button
                          key={f}
                          type="button"
                          role="tab"
                          aria-selected={filter === f}
                          className={cn("hold-filter", filter === f && "is-active")}
                          onClick={() => setFilter(f)}
                        >
                          {f.charAt(0).toUpperCase() + f.slice(1)}
                        </button>
                      ))}
                    </div>
                    <div className="hold-slots-actions">
                      <button
                        type="button"
                        className="hold-ai-suggest"
                        onClick={() => void scanSentMail()}
                        disabled={scanning}
                      >
                        {scanning ? <Loader2 className="animate-spin" /> : <Sparkles />}
                        {scanning ? "Scanning…" : "Scan sent mail"}
                      </button>
                      <button
                        type="button"
                        className="hold-new"
                        onClick={() => {
                          if (showCreate) resetCreateForm();
                          else setShowCreate(true);
                        }}
                        aria-expanded={showCreate}
                      >
                        <Plus />
                        {showCreate ? "Close" : "New hold"}
                      </button>
                    </div>
                  </div>
                  <p className="hold-ai-status">
                    {scanNote ?? "Find open calendar time and create tracked holds here, or scan sent email for explicit times you've already offered."}
                  </p>
                </StaggerItem>

                {showCreate && (
                  <StaggerItem>
                    <div className="hold-form">
                      <div className="hold-form-col">
                        <div className="hold-form-heading">
                          <span className="hold-form-step">1</span>
                          <div>
                            <h2>Who are you meeting?</h2>
                            <p>AI will check your live calendar for three different dates.</p>
                          </div>
                        </div>
                        <label className="hold-field">
                          <span>Person&apos;s name</span>
                          <input
                            type="text"
                            placeholder="Jane Smith"
                            value={formName}
                            onChange={(event) => {
                              setFormName(event.target.value);
                              clearPreparedResult();
                            }}
                            className="hold-input"
                            autoFocus
                            disabled={holdsCreated}
                          />
                        </label>
                        <label className="hold-field">
                          <span>Email <em>optional</em></span>
                          <input
                            type="email"
                            placeholder="jane@example.com"
                            value={formEmail}
                            onChange={(event) => setFormEmail(event.target.value)}
                            className="hold-input"
                            disabled={holdsCreated}
                          />
                        </label>
                        <fieldset className="hold-fieldset" disabled={holdsCreated}>
                          <legend>Meeting type</legend>
                          <div className="hold-channels">
                            {(["zoom", "in_person"] as const).map((mode) => (
                              <button
                                key={mode}
                                type="button"
                                onClick={() => {
                                  setMeetingMode(mode);
                                  clearPreparedResult();
                                }}
                                className={cn(
                                  "hold-channel",
                                  meetingMode === mode && "is-active"
                                )}
                              >
                                {mode === "zoom" ? "Zoom" : "In person"}
                              </button>
                            ))}
                          </div>
                          {meetingMode === "in_person" && (
                            <p className="hold-mode-note">
                              Reserves 1 hour travel before, a protected 1-hour meeting window,
                              and 1 hour travel after. The email shows only {durationMinutes === 60
                                ? "the 1-hour meeting"
                                : `${durationMinutes} minutes`}.
                            </p>
                          )}
                        </fieldset>
                        <fieldset className="hold-fieldset" disabled={holdsCreated}>
                          <legend>Meeting length</legend>
                          <div className="hold-channels">
                            {MEETING_DURATIONS.map((duration) => (
                            <button
                              key={duration.value}
                              type="button"
                              onClick={() => {
                                setDurationMinutes(duration.value);
                                clearPreparedResult();
                              }}
                              className={cn(
                                "hold-channel",
                                durationMinutes === duration.value && "is-active"
                              )}
                            >
                              {duration.label}
                            </button>
                          ))}
                          </div>
                        </fieldset>
                        <label className="hold-field">
                          <span>Calendar link</span>
                          <input
                            type="url"
                            placeholder="https://calendly.com/your-name"
                            value={bookingLink}
                            onChange={(event) => {
                              setBookingLink(event.target.value);
                              clearPreparedResult();
                            }}
                            className="hold-input"
                            disabled={holdsCreated}
                          />
                          <small>
                            Used in the email if none of the three options work. You can save a default in Settings.
                          </small>
                        </label>
                        {!holdsCreated && (
                          <button
                            type="button"
                            onClick={() => void handlePrepareHold()}
                            disabled={
                              suggestingTimes || !formName.trim() || !bookingLink.trim()
                            }
                            className="hold-form-submit hold-prepare-submit"
                          >
                            {suggestingTimes ? (
                              <Loader2 className="animate-spin" />
                            ) : (
                              <Sparkles />
                            )}
                            {suggestingTimes
                              ? "Checking your calendar…"
                              : "Find 3 times & draft email"}
                          </button>
                        )}
                      </div>

                      <div className="hold-form-col">
                        <div className="hold-form-heading">
                          <span className="hold-form-step">2</span>
                          <div>
                            <h2>Review the offer</h2>
                            <p>Create the holds before copying or sending the email.</p>
                          </div>
                        </div>

                        {formSlots.length === 3 ? (
                          <div className="hold-proposed-list" aria-label="Three proposed times">
                            {formSlots.map((slot, index) => (
                              <div key={slot.start} className="hold-proposed-row">
                                <span className="hold-proposed-number">Option {index + 1}</span>
                                <span>{formatSlotDate(slot.start)}</span>
                                <strong>{formatSlotTimeRange(slot.start, slot.end)}</strong>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="hold-prep-empty">
                            <Sparkles />
                            <p>Your three dates, times, and email draft will appear here.</p>
                          </div>
                        )}

                        {formSlots.length === 3 && (
                          <label className="hold-field hold-email-draft">
                            <span>Email draft</span>
                            <textarea
                              value={formMessage}
                              onChange={(event) => {
                                setFormMessage(event.target.value);
                                setCopiedEmail(false);
                              }}
                              rows={13}
                              className="hold-textarea"
                              aria-label="Email draft offering three meeting times"
                            />
                          </label>
                        )}

                        <div className="hold-form-actions">
                          <button
                            type="button"
                            onClick={resetCreateForm}
                            className="hold-form-cancel"
                          >
                            {holdsCreated ? "Done" : "Cancel"}
                          </button>
                          {holdsCreated ? (
                            <button
                              type="button"
                              onClick={() => void handleCopyEmail()}
                              className="hold-form-submit"
                            >
                              {copiedEmail ? <Check /> : <Copy />}
                              {copiedEmail ? "Email copied" : "Copy email"}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleCreate()}
                              disabled={
                                creating ||
                                formSlots.length !== 3 ||
                                !formMessage.trim()
                              }
                              className="hold-form-submit"
                            >
                              {creating ? <Loader2 className="animate-spin" /> : <Lock />}
                              {creating
                                ? meetingMode === "in_person"
                                  ? "Creating 3 hold sets…"
                                  : "Creating 3 holds…"
                                : meetingMode === "in_person"
                                  ? "Create 3 in-person hold sets"
                                  : "Create 3 calendar holds"}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </StaggerItem>
                )}

                {actionError && (
                  <StaggerItem>
                    <div className="hold-error" role="alert">
                      <AlertCircle />
                      <span>{actionError}</span>
                    </div>
                  </StaggerItem>
                )}

                <StaggerItem>
                  {visibleHolds.length === 0 ? (
                    <div className="hold-empty">
                      <p className="hold-empty-copy">
                        {holds && holds.length > 0
                          ? `No ${filter} holds.`
                          : "No explicit hold times found in sent mail yet. AI will keep watching."}
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="hold-list">
                        {visibleHolds.map((hold) => (
                          <HoldRow
                            key={hold.id}
                            hold={hold}
                            onConfirm={() => handleConfirm(hold)}
                            onRelease={() => handleRelease(hold)}
                            onRemove={() => handleRemove(hold)}
                          />
                        ))}
                      </div>
                      <p className="hold-footnote">Amber marks a hold expiring within a day.</p>
                    </>
                  )}
                </StaggerItem>
              </Stagger>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

function HoldRow({
  hold,
  onConfirm,
  onRelease,
  onRemove,
}: {
  hold: Hold;
  onConfirm: () => void;
  onRelease: () => void;
  onRemove: () => void;
}) {
  const isPending = hold.status === "pending";
  const urgent = isPending && isHoldExpiringSoon(hold.expires_at);
  const sub = buildHoldSub(hold);

  return (
    <div className="hold-row">
      <Lock className="hold-lock" aria-hidden="true" />
      <div className="hold-body">
        <div className="hold-name">{hold.prospect_name}</div>
        {sub && <div className="hold-sub">{sub}</div>}
      </div>
      <div className="hold-side">
        {isPending ? (
          <>
            <span className={cn("hold-expiry", urgent && "is-urgent")}>
              {urgent && <span className="hold-expiry-dot" aria-hidden="true" />}
              {holdExpiryLabel(hold.expires_at)}
            </span>
            <button
              type="button"
              className="hold-action confirm"
              onClick={onConfirm}
              title="Confirm this hold"
              aria-label={`Confirm hold for ${hold.prospect_name}`}
            >
              <Check />
            </button>
            <button
              type="button"
              className="hold-action release"
              onClick={onRelease}
              title="Release this hold"
              aria-label={`Release hold for ${hold.prospect_name}`}
            >
              <X />
            </button>
          </>
        ) : (
          <>
            <span className={cn("hold-status", hold.status === "confirmed" && "is-confirmed")}>
              {STATUS_LABEL[hold.status]}
            </span>
            <button
              type="button"
              className="hold-action release"
              onClick={onRemove}
              title="Remove from list"
              aria-label={`Remove hold for ${hold.prospect_name}`}
            >
              <X />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
