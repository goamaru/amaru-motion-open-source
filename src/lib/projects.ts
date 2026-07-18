// src/lib/projects.ts
import type { Project, Task } from './types';
import { daysFromToday, dateInputTimestamp } from './date-utils';

export type ProjectHealth = 'on_track' | 'at_risk' | 'behind';

type ProjectTaskSummary = Pick<Task, 'status' | 'estimated_minutes' | 'parent_id'>;

/**
 * Compute project health from leaf tasks (sub-items only).
 * Weighted by estimated_minutes when available.
 */
export function computeHealth(
  project: Pick<Project, 'deadline' | 'start_date' | 'status'>,
  leafTasks: Pick<Task, 'status' | 'estimated_minutes'>[]
): ProjectHealth | undefined {
  if (project.status === 'completed') return undefined;

  const now = new Date();
  const deadline = new Date(dateInputTimestamp(project.deadline));
  const startDate = new Date(dateInputTimestamp(project.start_date));
  const daysRemaining = (deadline.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);

  if (leafTasks.length === 0) return 'on_track';

  // Compute weighted completion ratio
  let weightedDone = 0;
  let weightedTotal = 0;
  for (const task of leafTasks) {
    const weight = task.estimated_minutes ?? 1;
    weightedTotal += weight;
    if (task.status === 'done') weightedDone += weight;
  }

  const completionRatio = weightedTotal > 0 ? weightedDone / weightedTotal : 0;

  // Compute time ratio (clamped to [0, 1])
  const totalDays = (deadline.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24);
  const elapsedDays = (now.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24);
  const timeRatio = Math.max(0, Math.min(1, totalDays > 0 ? elapsedDays / totalDays : 0));

  // Health rules
  if (daysRemaining < 0 && completionRatio < 1) return 'behind';
  if (daysRemaining < 3 && completionRatio < 0.70) return 'behind';
  if (daysRemaining < 7 && completionRatio < 0.70) return 'at_risk';
  if (completionRatio < timeRatio - 0.15) return 'at_risk';

  return 'on_track';
}

/**
 * Compute main task progress from children.
 */
export function computeMainTaskProgress(
  children: Pick<Task, 'status'>[]
): { done: number; total: number } {
  const total = children.length;
  const done = children.filter(c => c.status === 'done').length;
  return { done, total };
}

/**
 * Count project work items. Prefer leaf tasks; if none exist yet,
 * fall back to counting main tasks so seeded project structure does not
 * look "complete" before subtasks are added.
 */
export function computeProjectTaskCounts(tasks: ProjectTaskSummary[]): {
  done: number;
  total: number;
  leafTasks: Pick<Task, 'status' | 'estimated_minutes'>[];
} {
  const leafTasks = tasks.filter((task) => task.parent_id !== null);
  const countableTasks =
    leafTasks.length > 0 ? leafTasks : tasks.filter((task) => task.parent_id === null);

  return {
    done: countableTasks.filter((task) => task.status === 'done').length,
    total: countableTasks.length,
    leafTasks: leafTasks.map((task) => ({
      status: task.status,
      estimated_minutes: task.estimated_minutes,
    })),
  };
}

/** Priority labels for project context */
export const PRIORITY_LABELS_LONG: Record<number, string> = {
  1: 'Urgent',
  2: 'High',
  3: 'Medium',
  4: 'Low',
};

/** Health status display config — matches mockup color scheme exactly */
export const HEALTH_CONFIG = {
  on_track: {
    label: 'On Track',
    color: 'green',
    dotClass: 'bg-green-400',
    textClass: 'text-[#dcfce7]',
    bgClass: 'bg-[rgba(74,222,128,0.1)] border-[rgba(74,222,128,0.16)]',
    countdownClass: 'text-[#dcfce7]',
    gradientClass: 'from-[rgba(74,222,128,0.85)] to-[rgba(74,222,128,0.18)]',
  },
  at_risk: {
    label: 'At Risk',
    color: 'amber',
    dotClass: 'bg-yellow-400',
    textClass: 'text-[#fef3c7]',
    bgClass: 'bg-[rgba(250,204,21,0.11)] border-[rgba(250,204,21,0.18)]',
    countdownClass: 'text-[#fef3c7]',
    gradientClass: 'from-[rgba(250,204,21,0.85)] to-[rgba(250,204,21,0.18)]',
  },
  behind: {
    label: 'Behind',
    color: 'red',
    dotClass: 'bg-red-400',
    textClass: 'text-[#fee2e2]',
    bgClass: 'bg-[rgba(248,113,113,0.11)] border-[rgba(248,113,113,0.18)]',
    countdownClass: 'text-[#fee2e2]',
    gradientClass: 'from-[rgba(248,113,113,0.85)] to-[rgba(248,113,113,0.18)]',
  },
} as const;

/** Compute raw days until deadline (positive = future, negative = overdue) */
export function daysUntil(deadline: string): number {
  return daysFromToday(deadline);
}

/** Format as negative countdown string: "-20 Days", "-3 Days", "+2 Days" (overdue) */
export function formatCountdown(deadline: string): string {
  const days = daysUntil(deadline);
  if (days < 0) return `+${Math.abs(days)} Days`;
  return `-${days} Days`;
}
