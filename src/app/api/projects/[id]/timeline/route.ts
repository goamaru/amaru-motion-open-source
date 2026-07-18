import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth-guard';
import { query, queryOne } from '@/lib/db';
import type { Task } from '@/lib/types';
import { computeMainTaskProgress } from '@/lib/projects';

type TimelineTaskRow = Pick<
  Task,
  'id' | 'title' | 'priority' | 'status' | 'planned_start' | 'planned_end' | 'deadline' | 'parent_id'
> & {
  is_blocked: boolean;
};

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

function collectDescendants(
  parentId: string,
  taskMap: Map<string, TimelineTaskRow[]>,
  ancestry = new Set<string>()
): TimelineTaskRow[] {
  const children = taskMap.get(parentId) ?? [];
  const descendants: TimelineTaskRow[] = [];

  for (const child of children) {
    if (ancestry.has(child.id)) continue;
    const nextAncestry = new Set(ancestry);
    nextAncestry.add(child.id);
    descendants.push(child, ...collectDescendants(child.id, taskMap, nextAncestry));
  }

  return descendants;
}

function buildTimelineSubtasks(
  parentId: string,
  taskMap: Map<string, TimelineTaskRow[]>,
  externalLinkMap: Map<
    string,
    {
      depends_on_title: string;
      depends_on_parent_title: string | null;
      depends_on_start: string | null;
      depends_on_end: string | null;
      depends_on_deadline: string | null;
      pairId: number;
    }
  >,
  ancestry = new Set<string>()
): TimelineSubtask[] {
  const children = taskMap.get(parentId) ?? [];

  return children.flatMap((child) => {
    if (ancestry.has(child.id)) return [];

    const linked = externalLinkMap.get(child.id);
    const sourceStart = child.planned_start ?? child.deadline ?? null;
    const sourceEnd = child.planned_end ?? child.deadline ?? sourceStart;
    const targetStart = linked?.depends_on_start ?? linked?.depends_on_deadline ?? null;
    const targetEnd = linked?.depends_on_end ?? linked?.depends_on_deadline ?? targetStart;

    let windowStart: string | null = null;
    let windowEnd: string | null = null;
    if (sourceStart && sourceEnd && targetStart && targetEnd) {
      const overlapStart = new Date(
        Math.max(new Date(sourceStart).getTime(), new Date(targetStart).getTime())
      );
      const overlapEnd = new Date(
        Math.min(new Date(sourceEnd).getTime(), new Date(targetEnd).getTime())
      );

      if (overlapStart.getTime() <= overlapEnd.getTime()) {
        windowStart = overlapStart.toISOString();
        windowEnd = overlapEnd.toISOString();
      } else {
        windowStart = targetStart;
        windowEnd = targetEnd;
      }
    } else if (targetStart || targetEnd) {
      windowStart = targetStart;
      windowEnd = targetEnd;
    }

    const nextAncestry = new Set(ancestry);
    nextAncestry.add(child.id);

    return [
      {
        id: child.id,
        title: child.title,
        priority: child.priority,
        status: child.status,
        planned_start: child.planned_start,
        planned_end: child.planned_end,
        deadline: child.deadline,
        is_blocked: child.is_blocked,
        linked_target_main_title: linked?.depends_on_parent_title ?? null,
        linked_target_task_title: linked?.depends_on_title ?? null,
        link_window_start: windowStart,
        link_window_end: windowEnd,
        link_pair_id: linked?.pairId ?? null,
        subtasks: buildTimelineSubtasks(child.id, taskMap, externalLinkMap, nextAncestry),
      },
    ];
  });
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;
  const { id } = await params;

  const project = await queryOne(`SELECT id FROM projects WHERE id = $1`, [id]);
  if (!project) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  }

  const mainTasks = await query<Task>(
    `SELECT id, title, status, planned_start, planned_end, deadline, sort_order FROM tasks
     WHERE project_id = $1 AND parent_id IS NULL
     ORDER BY sort_order ASC, planned_start ASC NULLS LAST`,
    [id]
  );

  const timelineTasks = await query<TimelineTaskRow>(
    `SELECT t.id, t.title, t.priority, t.status, t.planned_start, t.planned_end, t.deadline, t.parent_id,
            CASE WHEN EXISTS (
              SELECT 1 FROM task_dependencies td
              JOIN tasks dep ON dep.id = td.depends_on_id
              WHERE td.task_id = t.id AND dep.status != 'done'
            ) THEN true ELSE false END as is_blocked
     FROM tasks t
     WHERE t.project_id = $1 AND t.parent_id IS NOT NULL
     ORDER BY t.sort_order ASC, t.priority ASC`,
    [id]
  );

  const subtaskMap = new Map<string, TimelineTaskRow[]>();
  for (const task of timelineTasks) {
    const siblings = subtaskMap.get(task.parent_id!) ?? [];
    siblings.push(task);
    subtaskMap.set(task.parent_id!, siblings);
  }

  const bars: TimelineBar[] = [];

  for (const main of mainTasks) {
    const descendants = collectDescendants(main.id, subtaskMap, new Set([main.id]));
    const descendantIds = descendants.map((child) => child.id);
    const descendantIdSet = new Set(descendantIds);

    const externalLinks = descendantIds.length
      ? await query<{
          task_id: string;
          depends_on_id: string;
          depends_on_title: string;
          depends_on_parent_id: string | null;
          depends_on_parent_title: string | null;
          depends_on_start: string | null;
          depends_on_end: string | null;
          depends_on_deadline: string | null;
        }>(
          `SELECT
             td.task_id,
             td.depends_on_id,
             dep.title AS depends_on_title,
             dep.parent_id AS depends_on_parent_id,
             parent.title AS depends_on_parent_title,
             dep.planned_start AS depends_on_start,
             dep.planned_end AS depends_on_end,
             dep.deadline AS depends_on_deadline
            FROM task_dependencies td
            JOIN tasks dep ON dep.id = td.depends_on_id
            LEFT JOIN tasks parent ON parent.id = dep.parent_id
            WHERE td.task_id = ANY($1)`,
          [descendantIds]
        )
      : [];

    const incomingLinkRows = descendantIds.length
      ? await query<{ count: string }>(
          `SELECT COUNT(*)::text AS count
           FROM task_dependencies td
           JOIN tasks source ON source.id = td.task_id
           WHERE td.depends_on_id = ANY($1)
             AND source.parent_id IS NOT NULL
             AND NOT (source.id = ANY($2))`,
          [descendantIds, descendantIds]
        )
      : [{ count: "0" }];

    const externalLinkMap = new Map<
      string,
      {
        depends_on_title: string;
        depends_on_parent_title: string | null;
        depends_on_start: string | null;
        depends_on_end: string | null;
        depends_on_deadline: string | null;
        pairId: number;
      }
    >();
    let pairCounter = 0;

    for (const link of externalLinks) {
      if (descendantIdSet.has(link.depends_on_id)) {
        continue;
      }
      if (externalLinkMap.has(link.task_id)) continue;
      pairCounter += 1;
      externalLinkMap.set(link.task_id, {
        depends_on_title: link.depends_on_title,
        depends_on_parent_title: link.depends_on_parent_title,
        depends_on_start: link.depends_on_start,
        depends_on_end: link.depends_on_end,
        depends_on_deadline: link.depends_on_deadline,
        pairId: pairCounter,
      });
    }

    bars.push({
      id: main.id,
      title: main.title,
      planned_start: main.planned_start,
      planned_end: main.planned_end,
      deadline: main.deadline,
      sort_order: main.sort_order,
      outgoing_link_count: externalLinkMap.size,
      incoming_link_count: Number(incomingLinkRows[0]?.count ?? "0"),
      progress: descendants.length > 0
        ? computeMainTaskProgress(descendants)
        : { done: main.status === "done" ? 1 : 0, total: 1 },
      subtasks: buildTimelineSubtasks(main.id, subtaskMap, externalLinkMap, new Set([main.id])),
    });
  }

  return NextResponse.json(bars);
}
