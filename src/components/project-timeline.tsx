"use client";

import type { FormEvent } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { AlertCircle, ChevronDown, Lock, Pencil, Plus } from "lucide-react";
import { daysUntil, formatCountdown } from "@/lib/projects";
import {
  dateInputTimestamp,
  formatDateLabel,
  toDateInputValue,
} from "@/lib/date-utils";
import { cn } from "@/lib/utils";

const CONFERENCE_COMPONENTS = [
  {
    id: "conference-outreach",
    label: "Outreach",
    description: "Partner outreach and early confirmations.",
  },
  {
    id: "conference-execution",
    label: "Execution",
    description: "Speaker prep and run-of-show work.",
  },
  {
    id: "conference-logistics",
    label: "Logistics",
    description: "Venue, AV, and operational coordination.",
  },
] as const;

type ConferenceComponentId = (typeof CONFERENCE_COMPONENTS)[number]["id"];

/* ─── Types ──────────────────────────────────────────── */

interface TimelineBar {
  id: string;
  title: string;
  planned_start: string | null;
  planned_end: string | null;
  deadline: string | null;
  sort_order: number;
  outgoing_link_count: number;
  incoming_link_count: number;
  progress: { done: number; total: number };
  subtasks: TimelineSubtask[];
}

interface TimelineSubtask {
  id: string;
  title: string;
  priority: number;
  status: string;
  planned_start: string | null;
  planned_end: string | null;
  deadline: string | null;
  is_blocked: boolean;
  linked_target_main_title: string | null;
  linked_target_task_title: string | null;
  link_window_start: string | null;
  link_window_end: string | null;
  link_pair_id: number | null;
  subtasks: TimelineSubtask[];
}

/* ─── Bar color logic ────────────────────────────────── */

/** Determine main bar color based on progress and position. */
function resolveMainBarColor(bar: TimelineBar, index: number) {
  const allDone = bar.progress.total > 0 && bar.progress.done === bar.progress.total;
  if (allDone) return "gray";
  // First incomplete bar is "active" (amber), rest are "upcoming" (blue)
  // But if it's the only bar, it's amber
  if (index === 0 && !allDone) return "amber";
  return "blue";
}

const MAIN_BAR_STYLES = {
  gray: {
    bar: "text-muted-foreground bg-[rgba(255,255,255,0.035)] border-[rgba(255,255,255,0.05)]",
    pill: "text-card-foreground bg-[rgba(255,255,255,0.04)] border border-[rgba(255,255,255,0.06)]",
  },
  amber: {
    bar: "text-[#fde68a] bg-[rgba(250,204,21,0.08)] border-[rgba(250,204,21,0.14)]",
    pill: "text-[#f5d0fe] bg-[rgba(192,132,252,0.12)] border border-[rgba(192,132,252,0.18)]",
  },
  blue: {
    bar: "text-[#93c5fd] bg-[rgba(59,130,246,0.08)] border-[rgba(59,130,246,0.14)]",
    pill: "text-[#f5d0fe] bg-[rgba(192,132,252,0.12)] border border-[rgba(192,132,252,0.18)]",
  },
} as const;

function resolveSubtaskStyle(subtask: TimelineBar["subtasks"][number]) {
  if (subtask.status === "done") {
    return "text-muted-foreground bg-[rgba(255,255,255,0.04)] border-[rgba(255,255,255,0.05)]";
  }
  if (subtask.is_blocked) {
    return "text-card-foreground bg-[rgba(255,255,255,0.025)] border-dashed border-[rgba(255,255,255,0.08)]";
  }
  return "text-[#fde68a] bg-[rgba(250,204,21,0.1)] border-[rgba(250,204,21,0.14)]";
}

function subtaskDotColor(subtask: TimelineBar["subtasks"][number]) {
  if (subtask.status === "done") return "#52525b";
  if (subtask.is_blocked) return "#71717a";
  if (subtask.priority === 1) return "#ef4444";
  if (subtask.priority === 2) return "#fb923c";
  return "#fde68a";
}

/* ─── Helpers ────────────────────────────────────────── */

function clamp(value: number, min = 0, max = 100) {
  return Math.min(max, Math.max(min, value));
}

function buildAxisDates(start: number, end: number, steps = 7) {
  return Array.from({ length: steps }, (_, index) => {
    const pct = steps === 1 ? 0 : index / (steps - 1);
    return new Date(start + (end - start) * pct);
  });
}

function formatWindowLabel(start: string | null, end: string | null) {
  if (!start && !end) return null;

  const startLabel = start
    ? new Date(start).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
      })
    : null;
  const endLabel = end
    ? new Date(end).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
      })
    : null;

  if (startLabel && endLabel) return `${startLabel} - ${endLabel}`;
  return startLabel ?? endLabel;
}

function flattenTimelineSubtasks(
  subtasks: TimelineSubtask[],
  depth = 0
): Array<{ task: TimelineSubtask; depth: number }> {
  return subtasks.flatMap((task) => [
    { task, depth },
    ...flattenTimelineSubtasks(task.subtasks, depth + 1),
  ]);
}

/* ─── Component ──────────────────────────────────────── */

/** Urgency zone gradient based on project health — matches mockup 06 */
const ZONE_STYLES = {
  on_track: {
    background: "linear-gradient(90deg, rgba(74,222,128,0.02), rgba(74,222,128,0.06))",
    borderLeft: "1px solid rgba(74,222,128,0.18)",
  },
  at_risk: {
    background: "linear-gradient(90deg, rgba(250,204,21,0.03), rgba(250,204,21,0.1))",
    borderLeft: "1px solid rgba(250,204,21,0.24)",
  },
  behind: {
    background: "linear-gradient(90deg, rgba(250,204,21,0.04), rgba(248,113,113,0.16))",
    borderLeft: "1px solid rgba(239,68,68,0.24)",
  },
} as const;

export function ProjectTimeline({
  projectId,
  deadline,
  startDate,
  templateId,
  projectColor: _projectColor,
  health = "on_track",
  refreshToken = 0,
  onDataChanged,
}: {
  projectId: string;
  deadline: string;
  startDate?: string;
  templateId?: string;
  projectColor?: string | null;
  health?: "on_track" | "at_risk" | "behind";
  refreshToken?: number;
  onDataChanged?: () => void;
}) {
  const [bars, setBars] = useState<TimelineBar[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [addingMainTask, setAddingMainTask] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskStart, setNewTaskStart] = useState("");
  const [newTaskEnd, setNewTaskEnd] = useState("");
  const [savingTask, setSavingTask] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [addingComponentId, setAddingComponentId] =
    useState<ConferenceComponentId | null>(null);
  const [componentError, setComponentError] = useState<string | null>(null);
  const [editingBarId, setEditingBarId] = useState<string | null>(null);
  const [editStart, setEditStart] = useState("");
  const [editEnd, setEditEnd] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const fetchTimeline = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}/timeline`);
      if (!res.ok) {
        setError("Failed to load timeline");
        return;
      }
      const nextBars = (await res.json()) as TimelineBar[];
      setBars(nextBars);
      setError(null);
      setExpandedId((current) => {
        if (current && nextBars.some((bar) => bar.id === current)) return current;
        return nextBars[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load timeline");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    fetchTimeline();
  }, [fetchTimeline, refreshToken]);

  const dueDate = useMemo(
    () => new Date(dateInputTimestamp(deadline)),
    [deadline]
  );
  const today = useMemo(() => new Date(), []);

  /* Compute axis range — clamped to project due date so bars never extend past it */
  const { axisStart, axisEnd, axisRange } = useMemo(() => {
    const startCandidates = [today.getTime(), dueDate.getTime()];
    for (const bar of bars) {
      if (bar.planned_start) startCandidates.push(dateInputTimestamp(bar.planned_start));
      for (const { task: sub } of flattenTimelineSubtasks(bar.subtasks)) {
        if (sub.planned_start) startCandidates.push(dateInputTimestamp(sub.planned_start));
      }
    }

    const start = Math.min(...startCandidates);
    // Axis end is always the project due date — tasks past it get clamped visually
    const end = dueDate.getTime();
    return { axisStart: start, axisEnd: end, axisRange: Math.max(1, end - start) };
  }, [bars, dueDate, today]);

  const toPercent = useCallback(
    (value: string) => clamp(((dateInputTimestamp(value) - axisStart) / axisRange) * 100),
    [axisRange, axisStart]
  );

  const todayPct = clamp(((today.getTime() - axisStart) / axisRange) * 100);
  const duePct = clamp(((dueDate.getTime() - axisStart) / axisRange) * 100);
  const axisDates = buildAxisDates(axisStart, axisEnd);

  const positionedBars = bars.filter((bar) => bar.planned_start && bar.planned_end);
  const unpositionedBars = bars.filter((bar) => !bar.planned_start || !bar.planned_end);
  const expandedBar = bars.find((bar) => bar.id === expandedId) ?? null;
  const activeLinkedSubtask =
    expandedBar
      ? flattenTimelineSubtasks(expandedBar.subtasks).find(
          ({ task }) => task.link_pair_id !== null
        )?.task ?? null
      : null;
  const activeWindowLabel = formatWindowLabel(
    activeLinkedSubtask?.link_window_start ?? null,
    activeLinkedSubtask?.link_window_end ?? null
  );

  /* Determine which color each positioned bar gets */
  const firstIncompleteIdx = positionedBars.findIndex(
    (bar) => bar.progress.total === 0 || bar.progress.done < bar.progress.total
  );
  const existingMainTaskTitles = useMemo(
    () => new Set(bars.map((bar) => bar.title.trim().toLowerCase())),
    [bars]
  );

  async function addConferenceComponent(componentId: ConferenceComponentId) {
    if (addingComponentId) return;

    setAddingComponentId(componentId);
    setComponentError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/components`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ componentId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setComponentError(data.error ?? "Failed to add component");
        return;
      }
      await fetchTimeline();
      onDataChanged?.();
    } catch (error) {
      console.error("Add project component failed:", error);
      setComponentError("Failed to add component");
    } finally {
      setAddingComponentId(null);
    }
  }

  async function addMainTask(event: FormEvent) {
    event.preventDefault();
    if (!newTaskTitle.trim() || savingTask) return;
    setSavingTask(true);
    setCreateError(null);
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: newTaskTitle.trim(),
          project_id: projectId,
          priority: 3,
          planned_start: newTaskStart || null,
          planned_end: newTaskEnd || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setCreateError(data.error ?? "Failed to create main task");
        return;
      }
      setNewTaskTitle("");
      setNewTaskStart("");
      setNewTaskEnd("");
      setAddingMainTask(false);
      fetchTimeline();
      onDataChanged?.();
    } catch (error) {
      console.error("Create main task failed:", error);
      setCreateError("Failed to create main task");
    } finally {
      setSavingTask(false);
    }
  }

  function startEditingBar(bar: TimelineBar) {
    setEditingBarId(bar.id);
    setEditStart(toDateInputValue(bar.planned_start));
    setEditEnd(toDateInputValue(bar.planned_end));
    setEditError(null);
  }

  async function saveBarDates(event: FormEvent) {
    event.preventDefault();
    if (!editingBarId || savingEdit) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      const res = await fetch(`/api/tasks/${editingBarId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          planned_start: editStart || null,
          planned_end: editEnd || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setEditError(data.error ?? "Failed to save dates");
        return;
      }
      setEditingBarId(null);
      fetchTimeline();
      onDataChanged?.();
    } catch (error) {
      console.error("Save bar dates failed:", error);
      setEditError("Failed to save dates");
    } finally {
      setSavingEdit(false);
    }
  }

  return (
    <section className="ember-card ember-glass overflow-hidden rounded-[28px] border border-[rgba(255,255,255,0.08)]">
      <div className="border-b border-[rgba(255,255,255,0.08)] px-6 pb-4 pt-5">
        <p className="whisper-heading text-[10px]">TIMELINE // EXECUTION</p>
        <p className="mt-2 text-[13px] leading-relaxed text-[rgba(255,255,255,0.48)]">
          Map the project phases against the runway without leaving the workbench rhythm.
        </p>
      </div>

      {/* Timeline area */}
      <div className="relative px-6 pb-6 pt-4">
        {loading ? (
          <div className="min-h-[280px] space-y-4">
            <div className="flex justify-between">
              {Array.from({ length: 7 }).map((_, i) => (
                <Skeleton key={i} className="h-3 w-10 rounded bg-muted" />
              ))}
            </div>
            <div className="space-y-[18px]">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton
                  key={i}
                  className="h-10 rounded-full bg-muted"
                  style={{ width: `${60 - i * 12}%`, marginLeft: `${i * 8}%` }}
                />
              ))}
            </div>
          </div>
        ) : error ? (
          <div className="flex min-h-[120px] items-center justify-center">
            <div className="flex items-center gap-2 rounded-2xl border border-red-400/20 bg-red-400/[0.08] px-4 py-3 text-sm text-red-200">
              <AlertCircle className="h-4 w-4 shrink-0" />
              {error}
            </div>
          </div>
        ) : bars.length === 0 ? (
          <div className="space-y-4">
            {addingMainTask ? (
              <form
                onSubmit={addMainTask}
                className="space-y-3 rounded-[22px] border border-border bg-secondary p-4"
              >
                <Input
                  value={newTaskTitle}
                  onChange={(event) => setNewTaskTitle(event.target.value)}
                  placeholder="Main task title..."
                  className="h-10 rounded-2xl border-border bg-secondary"
                  autoFocus
                />
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      Start date
                    </label>
                    <Input
                      type="date"
                      value={newTaskStart}
                      onChange={(e) => setNewTaskStart(e.target.value)}
                      className="h-9 rounded-xl border-border bg-secondary text-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      End date
                    </label>
                    <Input
                      type="date"
                      value={newTaskEnd}
                      onChange={(e) => setNewTaskEnd(e.target.value)}
                      className="h-9 rounded-xl border-border bg-secondary text-sm"
                    />
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button
                    type="submit"
                    className="rounded-full"
                    disabled={!newTaskTitle.trim() || savingTask}
                  >
                    {savingTask ? "Saving..." : "Create main task"}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="rounded-full border border-border bg-secondary"
                    onClick={() => {
                      setCreateError(null);
                      setAddingMainTask(false);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
                {createError && (
                  <p className="text-xs text-destructive">{createError}</p>
                )}
              </form>
            ) : (
              <div className="rounded-[24px] border border-dashed border-[rgba(255,255,255,0.12)] bg-[rgba(255,255,255,0.02)] px-5 py-8 text-center">
                <p className="mb-2 text-sm text-[rgba(255,255,255,0.6)]">No main tasks yet.</p>
                <p className="mb-4 text-xs text-[rgba(255,255,255,0.42)]">
                  Start from scratch or add one of the components above.
                </p>
                <button
                  type="button"
                  className="inline-flex items-center gap-2 rounded-full border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] px-4 py-2 text-sm font-medium text-[rgba(255,255,255,0.86)] transition-colors hover:bg-[rgba(255,255,255,0.06)]"
                  onClick={() => {
                    setCreateError(null);
                    if (startDate) setNewTaskStart(startDate);
                    if (deadline) setNewTaskEnd(deadline);
                    setAddingMainTask(true);
                  }}
                >
                  <Plus className="h-4 w-4" />
                  Add main task
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {/* Date axis */}
            <div className="relative z-[5] flex justify-between px-1">
              {axisDates.map((date, index) => (
                <span
                  key={`${date.toISOString()}-${index}`}
                  className="text-[10px] tracking-[0.06em] text-muted-foreground"
                >
                  {date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                </span>
              ))}
            </div>

             {/* Timeline container */}
             <div className="relative min-h-[184px] overflow-visible pb-2 pt-8">
               {activeWindowLabel && (
                 <div
                   className="absolute z-[7] rounded-full border border-[rgba(192,132,252,0.18)] bg-[rgba(15,15,20,0.94)] px-[10px] py-[7px] text-[10px] uppercase tracking-[0.08em] text-[#f5d0fe]"
                   style={{ left: `${Math.min(88, Math.max(8, todayPct + 7))}%`, top: 0 }}
                 >
                   {activeWindowLabel}
                 </div>
               )}

               {/* Urgency zone — gradient matches project health (mockup 06) */}
               <div
                 className="absolute bottom-0 top-8 z-[1] border-r border-r-[rgba(255,255,255,0.08)]"
                 style={{
                   left: `${Math.min(todayPct, duePct)}%`,
                   right: `${100 - Math.max(todayPct, duePct)}%`,
                  background: ZONE_STYLES[health]?.background ?? ZONE_STYLES.on_track.background,
                  borderLeft: ZONE_STYLES[health]?.borderLeft ?? ZONE_STYLES.on_track.borderLeft,
                }}
              />

              {/* Today marker */}
               <div
                 className="absolute bottom-0 top-8 z-[6] w-[1.5px]"
                 style={{
                   left: `${todayPct}%`,
                  background:
                    "linear-gradient(180deg, #ef4444, rgba(239,68,68,0.18))",
                }}
              >
                <span className="absolute -top-[18px] left-1/2 -translate-x-1/2 text-[8px] font-[800] uppercase tracking-[0.12em] text-[#ef4444]">
                  Today
                </span>
                <span className="absolute -left-[3px] -top-1 h-2 w-2 rounded-full bg-[#ef4444]" />
              </div>

              {/* Due marker */}
               <div
                 className="absolute bottom-0 top-8 z-[6] w-[1.5px]"
                 style={{
                   left: `${duePct}%`,
                  background:
                    "linear-gradient(180deg, rgba(255,255,255,0.26), rgba(255,255,255,0.08))",
                }}
              >
                <span className="absolute -top-[18px] left-1/2 -translate-x-1/2 text-[8px] font-[800] uppercase tracking-[0.12em] text-card-foreground">
                  Due
                </span>
              </div>

              {/* Bars */}
              <div className="relative z-[4] flex flex-col gap-[18px]">
                {positionedBars.map((bar, index) => {
                  const left = clamp(toPercent(bar.planned_start!));
                  const right = clamp(toPercent(bar.planned_end!));
                  const width = Math.max(14, right - left);
                  const isExpanded = expandedId === bar.id;
                  const allDone =
                    bar.progress.total > 0 &&
                    bar.progress.done === bar.progress.total;
                  const barTargetDate = bar.deadline ?? bar.planned_end;
                  const barRunway = barTargetDate
                    ? {
                        dateLabel: formatDateLabel(barTargetDate, {
                          month: "short",
                          day: "numeric",
                        }),
                        countdownLabel: formatCountdown(barTargetDate),
                      }
                    : null;
                  const flattenedSubtasks = flattenTimelineSubtasks(bar.subtasks);
                  const totalSubtaskRows = flattenedSubtasks.length;

                   // Color: gray if done, amber if first incomplete, blue if later
                   let colorKey: "gray" | "amber" | "blue" = "blue";
                   if (allDone) colorKey = "gray";
                   else if (index === firstIncompleteIdx) colorKey = "amber";

                   const style = MAIN_BAR_STYLES[colorKey];
                    const hasActiveSubtasks =
                      flattenedSubtasks.filter(({ task }) => task.status !== "done").length;
                   const expandedRowHeight = Math.max(
                     230,
                     86 + totalSubtaskRows * 48
                   );

                   // Main bar pill text
                   const pillText = allDone
                     ? "complete"
                     : bar.outgoing_link_count > 0
                       ? `${bar.outgoing_link_count} linked task${bar.outgoing_link_count === 1 ? "" : "s"}`
                       : bar.incoming_link_count > 0
                         ? `${bar.incoming_link_count} incoming`
                         : isExpanded
                           ? `${hasActiveSubtasks} active`
                           : `${bar.progress.done}/${bar.progress.total}`;
                   const barTag = isExpanded
                     ? "expanded"
                     : allDone
                       ? "done"
                       : bar.incoming_link_count > 0
                         ? "collapsed"
                         : index === firstIncompleteIdx
                           ? "active"
                           : "up next";

                   return (
                     <div
                       key={bar.id}
                       className="relative"
                       style={{ minHeight: isExpanded ? expandedRowHeight : 44 }}
                     >
                      {/* Main bar */}
                      <div
                        className={cn(
                          "absolute z-[5] flex h-10 items-center gap-2 rounded-full border px-4 text-[13px] font-semibold",
                          style.bar
                        )}
                        style={{ left: `${left}%`, width: `${width}%`, minWidth: 160 }}
                      >
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-center gap-2"
                          onClick={() =>
                            setExpandedId((c) => (c === bar.id ? null : bar.id))
                          }
                          >
                           <span className="truncate whitespace-nowrap">{bar.title}</span>
                           {barRunway && !allDone && (
                             <span className="truncate text-[9px] font-medium text-white/[0.38]">
                               {barRunway.dateLabel} {barRunway.countdownLabel}
                             </span>
                           )}
                           <span className="text-[10px] font-medium text-white/[0.46]">
                             {barTag}
                           </span>
                         </button>
                        <span
                          className={cn(
                            "ml-auto whitespace-nowrap rounded-full px-2 py-1 text-[9px] font-[800] uppercase tracking-[0.08em]",
                            style.pill
                          )}
                        >
                          {pillText}
                        </span>
                        <button
                          type="button"
                          className="shrink-0 rounded-full p-1 transition-colors hover:bg-muted"
                          onClick={(e) => {
                            e.stopPropagation();
                            startEditingBar(bar);
                          }}
                          title="Edit dates"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          className="shrink-0"
                          onClick={() =>
                            setExpandedId((c) => (c === bar.id ? null : bar.id))
                          }
                        >
                          <ChevronDown
                            className={cn(
                              "h-3.5 w-3.5 transition-transform",
                              isExpanded && "rotate-180"
                            )}
                          />
                        </button>
                      </div>

                      {/* Inline date editor */}
                      {editingBarId === bar.id && (
                        <form
                          onSubmit={saveBarDates}
                          className="absolute left-0 right-0 top-12 z-[8] flex flex-wrap items-end gap-2 rounded-2xl border border-border bg-card p-3 shadow-lg"
                          style={{ maxWidth: 420 }}
                        >
                          <div className="space-y-1">
                            <label className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                              Start
                            </label>
                            <Input
                              type="date"
                              value={editStart}
                              onChange={(e) => setEditStart(e.target.value)}
                              className="h-8 w-[140px] rounded-lg border-border bg-secondary text-xs"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                              End
                            </label>
                            <Input
                              type="date"
                              value={editEnd}
                              onChange={(e) => setEditEnd(e.target.value)}
                              className="h-8 w-[140px] rounded-lg border-border bg-secondary text-xs"
                            />
                          </div>
                          <Button
                            type="submit"
                            className="h-8 rounded-full px-3 text-xs"
                            disabled={savingEdit}
                          >
                            {savingEdit ? "..." : "Save"}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            className="h-8 rounded-full border border-border px-3 text-xs"
                            onClick={() => {
                              setEditError(null);
                              setEditingBarId(null);
                            }}
                          >
                            Cancel
                          </Button>
                          {editError && (
                            <p className="w-full text-xs text-destructive">{editError}</p>
                          )}
                        </form>
                      )}

                      {/* Expanded children */}
                       {isExpanded && totalSubtaskRows > 0 && (
                         <>
                           {/* Guide line */}
                           <div
                             className="absolute z-[2] w-[2px] rounded-full"
                             style={{
                               left: `${left + 4}%`,
                               top: 54,
                               height: totalSubtaskRows * 48,
                               background:
                                 colorKey === "amber"
                                   ? "linear-gradient(180deg, rgba(250,204,21,0.18), rgba(250,204,21,0.02))"
                                   : "linear-gradient(180deg, rgba(59,130,246,0.18), rgba(59,130,246,0.02))",
                            }}
                          />

                          {/* Children flow */}
                          <div
                            className="absolute z-[4] flex flex-col gap-[14px]"
                             style={{
                               left: `${left + 5}%`,
                               top: 54,
                               width: `${Math.max(40, width - 5)}%`,
                             }}
                           >
                             {flattenedSubtasks.map(({ task: subtask, depth }) => {
                               const subStart =
                                 subtask.planned_start ??
                                 subtask.deadline ??
                                 bar.planned_start!;
                              const subEnd =
                                subtask.planned_end ??
                                subtask.deadline ??
                                subtask.planned_start ??
                                bar.planned_end!;
                              const subLeft = clamp(
                                ((dateInputTimestamp(subStart) - dateInputTimestamp(bar.planned_start!)) /
                                  Math.max(1, dateInputTimestamp(bar.planned_end!) - dateInputTimestamp(bar.planned_start!))) * 100
                              );
                              const subRight = clamp(
                                ((dateInputTimestamp(subEnd) - dateInputTimestamp(bar.planned_start!)) /
                                  Math.max(1, dateInputTimestamp(bar.planned_end!) - dateInputTimestamp(bar.planned_start!))) * 100
                              );
                              const subWidth = Math.max(20, subRight - subLeft);
                              const countdownVal = subtask.deadline
                                ? daysUntil(subtask.deadline)
                                : null;
                              const deadlineLabel = subtask.deadline
                                ? formatDateLabel(subtask.deadline, {
                                    month: "short",
                                    day: "numeric",
                                  })
                                : null;
                              const subStyle = resolveSubtaskStyle(subtask);

                               const linkLabel =
                                 subtask.linked_target_main_title &&
                                 subtask.linked_target_task_title
                                   ? `${subtask.linked_target_main_title} · ${subtask.linked_target_task_title}`
                                   : null;

                                return (
                                  <div key={subtask.id} className="relative h-[34px]">
                                    <div
                                      className={cn(
                                        "absolute flex h-[30px] items-center gap-2 rounded-full border px-3 text-[11px] font-medium",
                                        subStyle
                                      )}
                                      style={{
                                        left: `${subLeft}%`,
                                        minWidth: 180,
                                        width: `${Math.max(24, subWidth)}%`,
                                        paddingLeft: 12 + depth * 12,
                                      }}
                                    >
                                      {depth > 0 && (
                                        <span className="text-[9px] font-semibold text-white/[0.35]">
                                          L{depth + 1}
                                        </span>
                                      )}
                                      {subtask.is_blocked ? (
                                        <Lock className="h-3 w-3 shrink-0" />
                                     ) : (
                                       <span
                                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                                        style={{ background: subtaskDotColor(subtask) }}
                                      />
                                     )}
                                     <span className="whitespace-nowrap">{subtask.title}</span>
                                    {deadlineLabel && (
                                      <span className="text-[9px] font-medium text-white/[0.42]">
                                        {deadlineLabel}
                                      </span>
                                    )}
                                    {countdownVal !== null && subtask.status !== "done" ? (
                                      <span className="text-[9px] font-medium text-white/[0.42]">
                                        {formatCountdown(subtask.deadline!)}
                                      </span>
                                    ) : subtask.status === "done" ? (
                                      <span className="text-[9px] font-medium text-white/[0.42]">
                                        Done
                                      </span>
                                     ) : subtask.is_blocked ? (
                                       <span className="text-[9px] font-medium text-white/[0.42]">
                                         Blocked
                                       </span>
                                     ) : null}
                                     {subtask.link_pair_id !== null && (
                                       <span className="ml-auto inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full border border-[rgba(192,132,252,0.22)] bg-[rgba(192,132,252,0.18)] px-1 text-[9px] font-[700] text-[#faf5ff]">
                                         {subtask.link_pair_id}
                                       </span>
                                     )}
                                   </div>

                                   {linkLabel && (
                                     <>
                                       <div
                                         className="absolute top-[14px] h-[1px] bg-[rgba(192,132,252,0.4)]"
                                         style={{
                                           left: `${Math.min(92, subLeft + Math.max(24, subWidth) + 2)}%`,
                                           width: "8%",
                                         }}
                                       />
                                       <div
                                         className="absolute top-0 inline-flex h-[30px] items-center gap-2 rounded-full border border-[rgba(192,132,252,0.18)] bg-[rgba(15,15,20,0.94)] px-3 text-[10px] tracking-[0.06em] text-[#f5d0fe]"
                                         style={{
                                           left: `${Math.min(78, subLeft + Math.max(24, subWidth) + 11)}%`,
                                         }}
                                       >
                                         {linkLabel}
                                       </div>
                                     </>
                                   )}
                                 </div>
                                );
                              })}
                           </div>
                         </>
                       )}

                       {isExpanded && totalSubtaskRows === 0 && (
                         <div className="absolute left-0 right-0 top-14 pl-5">
                           <div className="rounded-full border border-border bg-secondary px-3 py-1.5 text-xs text-muted-foreground">
                             No child work yet.
                           </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

             {/* Legend */}
             <div className="mt-3 flex flex-wrap gap-4 text-[10px] text-muted-foreground">
               <div className="flex items-center gap-[7px]">
                 <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full border border-[rgba(192,132,252,0.16)] bg-[rgba(192,132,252,0.12)] px-[6px] text-[9px] font-[800] text-[#f5d0fe]">
                   ↔
                 </span>
                 Shared timing window
               </div>
               <div className="flex items-center gap-[7px]">
                 <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full border border-[rgba(192,132,252,0.16)] bg-[rgba(192,132,252,0.12)] px-[6px] text-[9px] font-[800] text-[#f5d0fe]">
                   1
                 </span>
                 Main-task coordination count
               </div>
               <div className="flex items-center gap-[7px]">
                 <span className="h-[10px] w-6 bg-gradient-to-r from-[rgba(250,204,21,0.08)] to-[rgba(239,68,68,0.18)]" />
                 Runway to due date
              </div>
              <div className="flex items-center gap-[7px]">
                <span className="h-[1.5px] w-4 bg-[#ef4444]" />
                Today
              </div>
              <div className="flex items-center gap-[7px]">
                <span className="h-[1.5px] w-4 bg-white/20" />
                Due date
              </div>
            </div>

            {/* Unpositioned bars */}
            {unpositionedBars.length > 0 && (
              <div className="rounded-[22px] border border-border bg-secondary px-4 py-4">
                <p className="text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                  Needs dates — click to set
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {unpositionedBars.map((bar) => (
                    <button
                      key={bar.id}
                      type="button"
                      className="rounded-full border border-dashed border-border bg-secondary px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-border hover:text-foreground"
                      onClick={() => startEditingBar(bar)}
                    >
                      <Pencil className="mr-1 inline h-3 w-3" />
                      {bar.title}
                    </button>
                  ))}
                </div>
                {/* Inline editor for unpositioned bars */}
                {editingBarId &&
                  unpositionedBars.some((b) => b.id === editingBarId) && (
                    <form
                      onSubmit={saveBarDates}
                      className="mt-3 flex flex-wrap items-end gap-2"
                    >
                      <div className="space-y-1">
                        <label className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                          Start
                        </label>
                        <Input
                          type="date"
                          value={editStart}
                          onChange={(e) => setEditStart(e.target.value)}
                          className="h-8 w-[140px] rounded-lg border-border bg-secondary text-xs"
                          autoFocus
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                          End
                        </label>
                        <Input
                          type="date"
                          value={editEnd}
                          onChange={(e) => setEditEnd(e.target.value)}
                          className="h-8 w-[140px] rounded-lg border-border bg-secondary text-xs"
                        />
                      </div>
                      <Button
                        type="submit"
                        className="h-8 rounded-full px-3 text-xs"
                        disabled={savingEdit}
                      >
                        {savingEdit ? "..." : "Save"}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-8 rounded-full border border-border px-3 text-xs"
                        onClick={() => {
                          setEditError(null);
                          setEditingBarId(null);
                        }}
                      >
                        Cancel
                      </Button>
                      {editError && (
                        <p className="w-full text-xs text-destructive">{editError}</p>
                      )}
                    </form>
                  )}
              </div>
            )}

            {/* Add main task */}
            {addingMainTask ? (
              <form
                onSubmit={addMainTask}
                className="space-y-3 rounded-[22px] border border-border bg-secondary p-4"
              >
                <Input
                  value={newTaskTitle}
                  onChange={(event) => setNewTaskTitle(event.target.value)}
                  placeholder="Main task title..."
                  className="h-10 rounded-2xl border-border bg-secondary"
                  autoFocus
                />
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      Start date
                    </label>
                    <Input
                      type="date"
                      value={newTaskStart}
                      onChange={(e) => setNewTaskStart(e.target.value)}
                      className="h-9 rounded-xl border-border bg-secondary text-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      End date
                    </label>
                    <Input
                      type="date"
                      value={newTaskEnd}
                      onChange={(e) => setNewTaskEnd(e.target.value)}
                      className="h-9 rounded-xl border-border bg-secondary text-sm"
                    />
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button
                    type="submit"
                    className="rounded-full"
                    disabled={!newTaskTitle.trim() || savingTask}
                  >
                    {savingTask ? "Saving..." : "Create main task"}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="rounded-full border border-border bg-secondary"
                    onClick={() => {
                      setCreateError(null);
                      setAddingMainTask(false);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
                {createError && (
                  <p className="text-xs text-destructive">{createError}</p>
                )}
              </form>
            ) : (
              <button
                type="button"
                className="inline-flex items-center gap-2 rounded-full border border-border bg-muted px-4 py-2 text-sm text-foreground transition-colors hover:bg-muted"
                onClick={() => {
                  setCreateError(null);
                  if (startDate) setNewTaskStart(startDate);
                  if (deadline) setNewTaskEnd(deadline);
                  setAddingMainTask(true);
                }}
              >
                <Plus className="h-4 w-4" />
                Add main task
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
