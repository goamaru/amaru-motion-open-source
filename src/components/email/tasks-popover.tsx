"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Plus, CheckCircle2, Loader2 } from "lucide-react";

// The shared task list (src/lib/types.ts `Task`) has many fields; this
// popover only ever renders id/title and a done/not-done indicator.
// Note: `Task` has no boolean `done` field — completion is
// `status === "done"` (see src/app/api/tasks/route.ts / task-panel.tsx).
interface TaskItem {
  id: string;
  title: string;
  status?: string;
}

export interface TasksPopoverProps {
  open: boolean;
  messageId: string | null;
  createState: "idle" | "pending" | "done" | string; // taskCreationState[messageId]
  onCreateFromEmail: () => void; // wire to () => handleCreateTaskFromMessage(selectedMessage)
  onClose: () => void;
}

function isTaskItem(value: unknown): value is TaskItem {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === "string" && typeof record.title === "string";
}

// Every non-2xx response from /api/tasks (400/401/404/500/503) returns
// `{ error: string }` (requireAuth, and every catch block in route.ts).
// Surface that real message instead of a bare status code when we have it.
function extractErrorMessage(body: unknown, fallback: string): string {
  if (
    body &&
    typeof body === "object" &&
    "error" in body &&
    typeof (body as { error: unknown }).error === "string"
  ) {
    return (body as { error: string }).error;
  }
  return fallback;
}

export function TasksPopover(props: TasksPopoverProps) {
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const popRef = useRef<HTMLDivElement>(null);

  // Focus management + Escape-to-close, consistent with FolderMenu (Task 4): move
  // focus into the popover when it opens (the "Add a task" input is the natural
  // first stop for keyboard users), and close on Escape from anywhere inside it.
  useEffect(() => {
    if (!props.open) return;
    const container = popRef.current;
    if (!container) return;
    const firstFocusable = container.querySelector<HTMLElement>("input, button");
    (firstFocusable ?? container).focus();
  }, [props.open]);

  // GET /api/tasks returns the task array directly — decorateTasksForDisplay
  // returns `Task[]`, not `{ tasks: [...] }`.
  const loadTasks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/tasks");
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(extractErrorMessage(body, `Tasks failed (${res.status})`));
      }
      if (!Array.isArray(body)) {
        throw new Error("Tasks response had an unexpected shape");
      }
      setTasks(body as TaskItem[]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load tasks");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!props.open) return;
    void loadTasks();
  }, [props.open, loadTasks]);

  // POST /api/tasks returns the created task directly — decorateTaskPriority
  // returns a `Task`, not `{ task: {...} }` — with status 201 on success.
  async function addTask() {
    const title = newTitle.trim();
    if (!title) return;
    setError(null);
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(extractErrorMessage(body, `Add failed (${res.status})`));
      }
      if (!isTaskItem(body)) {
        throw new Error("Add task response had an unexpected shape");
      }
      setTasks((prev) => [...prev, body]);
      setNewTitle("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to add task");
    }
  }

  // Tasks are shared state with Command's rail, so completing one here must write
  // through the same way that rail does (task-panel.tsx: PATCH the status, refetch).
  async function toggleTask(id: string, done: boolean) {
    setError(null);
    try {
      const res = await fetch(`/api/tasks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: done ? "done" : "pending" }),
      });
      if (!res.ok) {
        const body: unknown = await res.json().catch(() => null);
        throw new Error(extractErrorMessage(body, `Update failed (${res.status})`));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update task");
    } finally {
      await loadTasks();
    }
  }

  if (!props.open) return null;
  const creating = props.createState === "pending";
  const created = props.createState === "done";
  // Show active work, exactly as Command's rail does by default
  // (task-panel.tsx: `tasks.filter((t) => t.status !== "done")`). Rendering the raw
  // list buries the few live tasks under every task ever completed.
  const activeTasks = tasks.filter((t) => t.status !== "done");
  return (
    <>
      <div style={{ position: "fixed", inset: 0, zIndex: 59 }} onClick={props.onClose} aria-hidden />
      <div
        className="email-pop"
        role="dialog"
        aria-label="Tasks"
        ref={popRef}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") props.onClose();
        }}
      >
        <div className="email-pop-head"><span>Tasks</span></div>

        {error && <div style={{ color: "var(--wb-accent)", fontSize: 11, marginBottom: 8 }}>{error}</div>}
        {loading ? (
          <div className="tasks-pop-row"><Loader2 className="animate-spin" size={14} /> Loading…</div>
        ) : activeTasks.length === 0 ? (
          <div className="tasks-pop-row" style={{ color: "var(--t4)" }}>No active tasks</div>
        ) : (
          activeTasks.map((t) => (
            <div key={t.id} className="tasks-pop-row">
              <button
                type="button"
                className="tasks-pop-check"
                title="Mark done"
                aria-label={`Mark "${t.title}" done`}
                onClick={() => void toggleTask(t.id, true)}
              >
                <CheckCircle2 size={14} />
              </button>
              <span>{t.title}</span>
            </div>
          ))
        )}

        <input
          className="tasks-pop-add"
          placeholder="Add a task"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") addTask();
          }}
        />

        <button
          className="act-btn ai"
          style={{ marginTop: 10, width: "100%", justifyContent: "center" }}
          disabled={!props.messageId || creating}
          onClick={props.onCreateFromEmail}
        >
          {creating ? <Loader2 className="animate-spin" size={13} /> : <Plus size={13} />}
          {created ? "Task created" : "Create task from this email"}
        </button>
      </div>
    </>
  );
}
