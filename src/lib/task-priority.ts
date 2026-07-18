import { dateInputTimestamp, daysFromToday } from "./date-utils";
import type { Task } from "./types";

type TaskPriority = 1 | 2 | 3 | 4;
const DAY_MS = 24 * 60 * 60 * 1000;

type TaskPriorityShape = Pick<Task, "priority"> & {
  deadline?: string | null;
  status?: Task["status"];
  sort_order?: number;
  created_at?: string;
  effective_priority?: TaskPriority;
};

export function getDeadlinePriority(deadline: string | null | undefined): TaskPriority | null {
  if (!deadline) return null;

  const daysRemaining = daysFromToday(deadline);
  if (daysRemaining <= 0) return 1;
  if (daysRemaining === 1) return 2;
  if (daysRemaining === 2) return 3;
  return 4;
}

export function getEffectivePriority(task: TaskPriorityShape): TaskPriority {
  if (task.status === "done") return task.priority;

  const deadlinePriority = getDeadlinePriority(task.deadline);
  if (deadlinePriority === null) return task.priority;
  return Math.min(task.priority, deadlinePriority) as TaskPriority;
}

export function isPriorityEscalated(task: TaskPriorityShape): boolean {
  return getEffectivePriority(task) < task.priority;
}

function getCreatedAtTimestamp(task: TaskPriorityShape): number | null {
  if (!task.created_at) return null;
  const timestamp = new Date(task.created_at).getTime();
  return Number.isNaN(timestamp) ? null : timestamp;
}

function getTaskAgePressure(task: TaskPriorityShape): number {
  const createdAt = getCreatedAtTimestamp(task);
  if (createdAt === null) return 0;

  const now = Date.now();
  const ageDays = Math.max((now - createdAt) / DAY_MS, 0);
  if (!task.deadline) return ageDays;

  const deadlineTs = dateInputTimestamp(task.deadline);
  const totalRunwayDays = Math.max((deadlineTs - createdAt) / DAY_MS, 1);
  return ageDays / totalRunwayDays;
}

export function compareTaskUrgency(left: TaskPriorityShape, right: TaskPriorityShape): number {
  // Waiting tasks sink below active tasks
  const leftWaiting = left.status === "waiting" ? 1 : 0;
  const rightWaiting = right.status === "waiting" ? 1 : 0;
  if (leftWaiting !== rightWaiting) return leftWaiting - rightWaiting;

  const priorityDiff =
    (left.effective_priority ?? getEffectivePriority(left)) -
    (right.effective_priority ?? getEffectivePriority(right));
  if (priorityDiff !== 0) return priorityDiff;

  if (left.deadline && right.deadline) {
    const deadlineDiff = dateInputTimestamp(left.deadline) - dateInputTimestamp(right.deadline);
    if (deadlineDiff !== 0) return deadlineDiff;
  } else if (left.deadline) {
    return -1;
  } else if (right.deadline) {
    return 1;
  }

  const pressureDiff = getTaskAgePressure(right) - getTaskAgePressure(left);
  if (Math.abs(pressureDiff) > 0.0001) return pressureDiff;

  const leftCreated = getCreatedAtTimestamp(left) ?? 0;
  const rightCreated = getCreatedAtTimestamp(right) ?? 0;
  if (leftCreated !== rightCreated) return leftCreated - rightCreated;

  return (left.sort_order ?? 0) - (right.sort_order ?? 0);
}

export function sortTasksByUrgency<T extends TaskPriorityShape>(tasks: T[]): T[] {
  return [...tasks].sort(compareTaskUrgency);
}

export function decorateTaskPriority(task: Task): Task {
  const effectivePriority = getEffectivePriority(task);
  const subtasks = task.subtasks ? sortTasksByUrgency(task.subtasks.map(decorateTaskPriority)) : task.subtasks;

  return {
    ...task,
    effective_priority: effectivePriority,
    priority_escalated: effectivePriority < task.priority,
    subtasks,
  };
}

export function decorateTasksForDisplay(tasks: Task[]): Task[] {
  return sortTasksByUrgency(tasks.map(decorateTaskPriority));
}
