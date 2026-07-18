/**
 * Pure display helpers for the Projects screen
 * (src/components/workbench/projects-panel.tsx). No React, no I/O.
 *
 * This complements @/lib/projects, which owns the shared health/task-count
 * *domain* logic consumed by the API route (src/app/api/projects/route.ts)
 * and the project detail page (src/app/projects/[id]/page.tsx). Everything
 * here is presentation-only: turning the fields that route already computes
 * into the strings/percentages the Ledger row renders.
 */
import type { Project } from "./types";
import { formatDateLabel, isValidDateInput } from "./date-utils";

/**
 * The Projects screen's three status-pill states, per the Ledger source
 * design (docs/design-handoff/v5-platform/README.md, screen 4: Projects):
 * On track (green), Needs you (ember), At risk / Awaiting sign (amber).
 *
 * "done" is a fourth state this module adds on top of the source: the
 * mock's five sample rows are all in-flight projects, but the real screen
 * also has a Done filter (for `status: 'completed'` projects), and
 * `computeHealth()` in @/lib/projects deliberately returns `undefined` once
 * a project is completed — there is no "at risk" for finished work. Rather
 * than force a completed project into one of the three in-flight colours
 * (or invent a fourth colour the source never uses), "done" reuses green,
 * matching the "Ledger semantics" comment already established for the
 * Command rail's project cards in src/components/workbench/right-panel.tsx.
 */
export type ProjectStatusPill = "on-track" | "needs-you" | "at-risk" | "done";

export interface ProjectStatusMeta {
  label: string;
  /** A ready-to-use CSS colour value, e.g. "var(--green)". */
  color: string;
}

export const PROJECT_STATUS_META: Record<ProjectStatusPill, ProjectStatusMeta> = {
  "on-track": { label: "On track", color: "var(--green)" },
  "needs-you": { label: "Needs you", color: "var(--wb-accent)" },
  "at-risk": { label: "At risk", color: "var(--amber)" },
  done: { label: "Done", color: "var(--green)" },
};

/**
 * Maps the API's real status/health fields onto the source design's status
 * pill. `Project.status` is 'active' | 'completed' | 'archived'
 * (db/migrations/002-projects.sql); `Project.health` is a *computed* field
 * ('on_track' | 'at_risk' | 'behind' | undefined) from computeHealth() —
 * undefined once a project is completed, and also until the caller has
 * actually run that computation.
 *
 *  - status === 'completed'   -> "done"       (green — nothing left to flag)
 *  - health === 'behind'      -> "needs-you"  (ember, the one warm accent —
 *    the same choice right-panel.tsx's Command rail already makes: a
 *    project behind schedule is what most needs the owner's direct
 *    attention, which is exactly what ember means everywhere else in Ledger)
 *  - health === 'at_risk'     -> "at-risk"    (amber)
 *  - anything else (on_track, undefined, or an unrecognised value) ->
 *    "on-track" (green) — the safe default. Never invents a colour outside
 *    this set (no purple, no orange — orange is reserved for HubSpot).
 */
export function deriveProjectStatusPill(
  project: Pick<Project, "status" | "health">
): ProjectStatusPill {
  if (project.status === "completed") return "done";
  if (project.health === "behind") return "needs-you";
  if (project.health === "at_risk") return "at-risk";
  return "on-track";
}

/**
 * Progress percentage for the row's "NN%" label and its bar fill.
 *
 * Guards the divide-by-zero a brand-new project (0 tasks) would otherwise
 * hit: 0 tasks reads as 0%, never `NaN%` and never a false 100%. Also
 * clamps to [0, 100] and treats non-finite/negative input as 0, so a bad
 * `done_tasks`/`total_tasks` pair from the API can never leak a broken
 * number into the UI (nothing here fails silently).
 */
export function computeProjectProgress(done: number, total: number): number {
  const safeTotal = Number.isFinite(total) && total > 0 ? total : 0;
  if (safeTotal === 0) return 0;

  const safeDone = Number.isFinite(done) ? Math.max(0, done) : 0;
  const pct = Math.round((safeDone / safeTotal) * 100);
  return Math.min(100, Math.max(0, pct));
}

/**
 * "Due Sep 12" from a raw deadline, or "No deadline" when it's missing or
 * unparseable. `Project.deadline` is typed as a required string, but this
 * stays defensive at the runtime boundary (API responses aren't
 * type-checked) — the same "No deadline" fallback copy right-panel.tsx's
 * Command rail already uses for the identical case, so the two screens
 * read consistently.
 */
export function humanizeProjectDeadline(deadline: string | null | undefined): string {
  if (!deadline || !isValidDateInput(deadline)) return "No deadline";
  return `Due ${formatDateLabel(deadline, { month: "short", day: "numeric" })}`;
}

/**
 * The row's sub-line. The source mock reads "{client} · next: {milestone}"
 * (README.md screen 4) — but neither a client nor a milestone field exists
 * on the real Project (db/migrations/002-projects.sql has no such columns;
 * see the Project interface in ./types). Rather than invent them, this
 * pairs the two real signals the API actually returns: the project's own
 * free-text `description` (when the user set one) and its task-completion
 * count — the same "N of M tasks complete" copy the Command rail already
 * shows in the identical no-better-data case
 * (src/components/workbench/right-panel.tsx). When both are present they
 * join with the same " · " the source uses, keeping the row's rhythm.
 */
export function buildProjectSubline(
  project: Pick<Project, "description">,
  done: number,
  total: number
): string {
  const taskCopy =
    total > 0 ? `${done} of ${total} task${total === 1 ? "" : "s"} complete` : "No tasks yet";
  const description = project.description?.trim();
  return description ? `${description} · ${taskCopy}` : taskCopy;
}
