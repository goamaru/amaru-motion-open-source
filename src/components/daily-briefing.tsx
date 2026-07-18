"use client";

import { useCallback, useEffect, useState } from "react";
import { AnimatePresence, motion, useAnimationControls } from "motion/react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Clock,
  Reply,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { BriefingData } from "@/lib/briefing";
import { PRIORITY_LABELS } from "@/lib/types";
import { ScheduleButton } from "@/components/schedule-preview";
import { formatDateLabel } from "@/lib/date-utils";
import { Stagger, StaggerItem } from "@/components/motion/stagger";
import { useMotionProfile } from "@/lib/use-motion-profile";
import { DUR, EASE } from "@/lib/motion";

type CalendarEvent = BriefingData["calendar"]["events"][number];

const USER_FIRST_NAME =
  process.env.NEXT_PUBLIC_USER_FIRST_NAME?.trim() || "there";

/* ─── Copy helpers ───────────────────────────────── */

function pluralize(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function joinClauses(items: string[]): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

// The old UI surfaced meeting/hold/email/task counts as standalone pills.
// The source design has no pill row — those same counts become the prose
// that frames the day under the greeting.
function buildSubline(data: BriefingData, meetingCount: number, holdCount: number): string {
  const clauses: string[] = [];

  if (meetingCount > 0) {
    clauses.push(
      `${pluralize(meetingCount, "meeting")} on the calendar${
        holdCount > 0 ? ` (${pluralize(holdCount, "hold")})` : ""
      }`
    );
  } else if (holdCount > 0) {
    clauses.push(`${pluralize(holdCount, "hold")} on the calendar`);
  }

  if (data.emails.unread > 0) {
    clauses.push(`${pluralize(data.emails.unread, "email")} to read`);
  }

  if (data.tasks.total > 0) {
    clauses.push(pluralize(data.tasks.total, "active task"));
  }

  if (clauses.length === 0) {
    return "A quiet stretch ahead — nothing urgent on the calendar or your list.";
  }

  return `A day ahead with ${joinClauses(clauses)}.`;
}

function formatTaskCountdown(deadline: string | null): string | null {
  if (!deadline) return null;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(deadline);
  target.setHours(0, 0, 0, 0);

  const diffDays = Math.round((target.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
  if (diffDays === 0) return "today";
  if (diffDays > 0) return `in ${diffDays}d`;
  return `${Math.abs(diffDays)}d overdue`;
}

function getFocusCopy(
  data: BriefingData,
  nextMeeting: CalendarEvent | undefined
): { headline: string; detail: string } {
  const topTask = data.tasks.items[0];

  if (!topTask) {
    return {
      headline: "No urgent blockers",
      detail: nextMeeting
        ? `Your next live item is ${nextMeeting.title} at ${nextMeeting.time}.`
        : "Use the open time to clean up follow-ups, scheduling, and inbox debt.",
    };
  }

  const countdown = formatTaskCountdown(topTask.deadline);
  const priorityTone =
    topTask.priority === 1
      ? "It is the most urgent item on your board."
      : topTask.priority === 2
        ? "It is sitting in your high-priority lane."
        : "It is the best next move after urgency, due date, and task age are weighed together.";

  const windowHint = nextMeeting
    ? `Finish a meaningful chunk before ${nextMeeting.title} at ${nextMeeting.time}.`
    : "You have room to make a clean dent in it before the day fragments.";

  return {
    headline: topTask.title,
    detail: `${priorityTone}${countdown ? ` It is due ${countdown}.` : ""} ${windowHint}`,
  };
}

function clampPriority(value: number): 1 | 2 | 3 | 4 {
  const rounded = Math.round(value);
  if (rounded <= 1) return 1;
  if (rounded >= 4) return 4;
  return rounded as 2 | 3;
}

// Mirrors the "amber marks a hold expiring within a day" rule from the Holds screen.
function isExpiringSoon(expiresAt: string | null): boolean {
  if (!expiresAt) return false;
  return new Date(expiresAt).getTime() - Date.now() <= 24 * 60 * 60 * 1000;
}

function formatHoldExpiry(expiresAt: string | null): string {
  if (!expiresAt) return "pending";
  const diffMs = new Date(expiresAt).getTime() - Date.now();
  if (diffMs <= 0) return "expired";
  const hours = diffMs / 3_600_000;
  if (hours < 1) return `in ${Math.max(1, Math.round(diffMs / 60_000))}m`;
  if (hours < 24) return `in ${Math.round(hours)}h`;
  return `in ${Math.round(hours / 24)}d`;
}

interface WaitItem {
  key: string;
  kind: "email" | "hold";
  title: string;
  meta: string;
  urgent: boolean;
}

// WAITING ON YOU has no dedicated data source of its own — it's populated
// from the two real "still needs you" signals the briefing API already
// fetches: unread inbox messages and pending prospect holds.
function buildWaitingItems(data: BriefingData): WaitItem[] {
  const emailItems: WaitItem[] = data.emails.items.map((email) => ({
    key: `wait-email-${email.from}-${email.subject}`,
    kind: "email",
    title: `Reply to ${email.from}`,
    meta: email.subject,
    urgent: false,
  }));

  const holdItems: WaitItem[] = data.holds.items.map((hold) => ({
    key: `wait-hold-${hold.prospectName}-${hold.expiresAt ?? ""}`,
    kind: "hold",
    title: `${hold.prospectName} — hold expiring`,
    meta: formatHoldExpiry(hold.expiresAt),
    urgent: isExpiringSoon(hold.expiresAt),
  }));

  return [...emailItems, ...holdItems];
}

/* ─── Small building blocks ──────────────────────── */

function SectionHeader({
  label,
  count,
  open,
  onToggle,
}: {
  label: string;
  count: string;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button type="button" className="brief-section-head" onClick={onToggle} aria-expanded={open}>
      <span className="brief-section-label">
        {label}
        <span className="brief-section-count">{count}</span>
      </span>
      {open ? <ChevronDown className="brief-chevron" /> : <ChevronRight className="brief-chevron" />}
    </button>
  );
}

/* ─── Component ──────────────────────────────────── */

export function DailyBriefing() {
  const [data, setData] = useState<BriefingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { reduced } = useMotionProfile();
  const controls = useAnimationControls();
  const [pulseKey, setPulseKey] = useState(0);

  const [moveOpen, setMoveOpen] = useState(true);
  const [calOpen, setCalOpen] = useState(true);
  const [priOpen, setPriOpen] = useState(true);
  const [waitOpen, setWaitOpen] = useState(false);

  const fetchBriefing = useCallback(async () => {
    try {
      const res = await fetch("/api/briefing");
      if (!res.ok) {
        setError("Failed to load briefing");
        return;
      }
      setData(await res.json());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load briefing");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchBriefing();
  }, [fetchBriefing]);

  useEffect(() => {
    const handleRefresh = () => {
      void fetchBriefing();
      setPulseKey((k) => k + 1);
    };

    window.addEventListener("amaru:briefing-refresh", handleRefresh);
    return () => {
      window.removeEventListener("amaru:briefing-refresh", handleRefresh);
    };
  }, [fetchBriefing]);

  // Whole-column opacity dip when a refresh lands (no re-stagger). Inert under reduced motion.
  useEffect(() => {
    if (pulseKey > 0 && !reduced) {
      void controls.start({
        opacity: [1, 0.55, 1],
        transition: { duration: DUR.slow, ease: EASE.emberInOut },
      });
    }
  }, [pulseKey, reduced, controls]);

  const meetingCount = data ? data.calendar.events.filter((e) => !e.isHold).length : 0;
  const holdCount = data ? data.calendar.events.filter((e) => e.isHold).length : 0;
  const nextMeeting = data ? data.calendar.events.find((e) => !e.isHold) : undefined;
  const focus = data ? getFocusCopy(data, nextMeeting) : null;
  const waitingItems = data ? buildWaitingItems(data) : [];
  const phase: "skeleton" | "error" | "empty" | "content" =
    loading ? "skeleton" : error ? "error" : !data ? "empty" : "content";

  const kickerTime = new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

  return (
    <div className="brief-scroll scroll">
      <motion.div animate={controls} className="brief-col">
        <AnimatePresence mode="wait">
          <motion.div
            key={phase}
            initial={{ opacity: 0, y: reduced ? 0 : 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? DUR.fast : DUR.base, ease: EASE.ember }}
          >
            {phase === "skeleton" && (
              <div aria-busy="true" aria-label="Loading briefing">
                <Skeleton className="brief-skel-kicker" />
                <Skeleton className="brief-skel-title" />
                <Skeleton className="brief-skel-sub" />
                <Skeleton className="brief-skel-move" />
              </div>
            )}

            {phase === "error" && (
              <div className="brief-error" role="alert">
                <AlertCircle />
                <span>{error}</span>
              </div>
            )}

            {phase === "empty" && <p className="brief-empty">No briefing data available yet.</p>}

            {phase === "content" && data && focus && (
              <Stagger>
                {/* Kicker + greeting */}
                <StaggerItem>
                  <div className="brief-kicker">
                    THE BRIEFING · {data.date} · {kickerTime}
                  </div>
                  <h1 className="brief-greeting">
                    {data.greeting}, {USER_FIRST_NAME}.
                  </h1>
                  <p className="brief-subline">{buildSubline(data, meetingCount, holdCount)}</p>
                </StaggerItem>

                {/* THE NEXT MOVE — the screen's single ember highlight */}
                <StaggerItem>
                  <div className="brief-move">
                    <button
                      type="button"
                      className="brief-move-head"
                      onClick={() => setMoveOpen((v) => !v)}
                      aria-expanded={moveOpen}
                    >
                      <span className="brief-move-kicker">
                        <span className="brief-move-dot" />
                        <span className="brief-move-label">THE NEXT MOVE</span>
                      </span>
                      {moveOpen ? (
                        <ChevronDown className="brief-chevron" />
                      ) : (
                        <ChevronRight className="brief-chevron" />
                      )}
                    </button>

                    {moveOpen && (
                      <div className="brief-move-body">
                        <div className="brief-move-statement">{focus.headline}</div>
                        <p className="brief-move-detail">{focus.detail}</p>
                        <div className="brief-move-actions">
                          <button
                            type="button"
                            className="brief-cta"
                            disabled
                            title="AI drafting isn't wired up yet"
                          >
                            <Sparkles />
                            Draft with AI
                          </button>
                          <button
                            type="button"
                            className="brief-cta-ghost"
                            disabled
                            title="Threaded chat isn't available yet"
                          >
                            Open thread
                          </button>
                          <ScheduleButton unscheduledCount={data.tasks.unscheduledCount} />
                        </div>
                      </div>
                    )}
                  </div>
                </StaggerItem>

                {/* ON THE CALENDAR */}
                <StaggerItem>
                  <div className="brief-section brief-section--first">
                    <SectionHeader
                      label="ON THE CALENDAR"
                      count={pluralize(data.calendar.events.length, "event")}
                      open={calOpen}
                      onToggle={() => setCalOpen((v) => !v)}
                    />
                    {calOpen && (
                      <div className="brief-section-body">
                        {data.calendar.events.length === 0 ? (
                          <p className="brief-empty">No events today</p>
                        ) : (
                          data.calendar.events.map((event) => {
                            const isNext = event === nextMeeting;
                            return (
                              <div key={`cal-${event.time}-${event.title}`} className="brief-cal-row">
                                <span className={cn("brief-cal-time", isNext && "is-next")}>
                                  {event.time}
                                </span>
                                <span
                                  className={cn(
                                    "brief-cal-tick",
                                    event.isHold && "is-hold",
                                    isNext && !event.isHold && "is-next"
                                  )}
                                />
                                <div className="min-w-0">
                                  <div className={cn("brief-cal-title", isNext && "is-next")}>
                                    {event.title}
                                  </div>
                                  {event.isHold && <div className="brief-cal-sub">Tentative hold</div>}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                </StaggerItem>

                {/* PRIORITIES */}
                <StaggerItem>
                  <div className="brief-section">
                    <SectionHeader
                      label="PRIORITIES"
                      count={`${data.tasks.items.length} open`}
                      open={priOpen}
                      onToggle={() => setPriOpen((v) => !v)}
                    />
                    {priOpen && (
                      <div className="brief-section-body">
                        {data.tasks.items.length === 0 ? (
                          <p className="brief-empty">No active tasks</p>
                        ) : (
                          data.tasks.items.map((task) => {
                            const p = clampPriority(task.priority);
                            const dueLabel = task.deadline
                              ? formatDateLabel(task.deadline, { month: "short", day: "numeric" })
                              : null;
                            return (
                              <div
                                key={`task-${task.title}-${task.deadline ?? ""}`}
                                className="brief-pri-row"
                              >
                                <span className="brief-check" />
                                <div className="min-w-0 flex-1">
                                  <div className="brief-pri-title">{task.title}</div>
                                  {(dueLabel || task.estimatedMinutes) && (
                                    <div className="brief-pri-meta">
                                      {dueLabel && `Due ${dueLabel}`}
                                      {dueLabel && task.estimatedMinutes ? " · " : ""}
                                      {task.estimatedMinutes && `${task.estimatedMinutes}m`}
                                    </div>
                                  )}
                                </div>
                                <span className={cn("pri", `p${p}`)}>{PRIORITY_LABELS[p] ?? "Low"}</span>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                </StaggerItem>

                {/* WAITING ON YOU (collapsed by default, hidden entirely when empty) + sign-off */}
                <StaggerItem>
                  {waitingItems.length > 0 && (
                    <div className="brief-section">
                      <SectionHeader
                        label="WAITING ON YOU"
                        count={String(waitingItems.length)}
                        open={waitOpen}
                        onToggle={() => setWaitOpen((v) => !v)}
                      />
                      {waitOpen && (
                        <div className="brief-section-body">
                          {waitingItems.map((item) => (
                            <div key={item.key} className="brief-wait-row">
                              <span className={cn("brief-wait-icon", item.urgent && "is-urgent")}>
                                {item.kind === "hold" ? <Clock /> : <Reply />}
                              </span>
                              <span className="brief-wait-title">{item.title}</span>
                              <span className={cn("brief-wait-meta", item.urgent && "is-urgent")}>
                                {item.meta}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <hr className="brief-fadeline" />
                  <p className="brief-signoff">
                    That&apos;s the shape of it. I&apos;ll resurface anything that turns urgent. — KITT
                  </p>
                </StaggerItem>
              </Stagger>
            )}
          </motion.div>
        </AnimatePresence>
      </motion.div>
    </div>
  );
}
