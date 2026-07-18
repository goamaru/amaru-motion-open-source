"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ArrowLeft, Pencil, X, Check, Trash2, Archive, RotateCcw } from "lucide-react";
import type { Project } from "@/lib/types";
import { HEALTH_CONFIG, formatCountdown } from "@/lib/projects";
import { ProjectForm } from "@/components/project-form";
import { formatDateLabel, toDateInputValue } from "@/lib/date-utils";
import { cn } from "@/lib/utils";

const HEALTH_ACCENT_HEX: Record<NonNullable<Project["health"]>, string> = {
  on_track: "#4ADE80",
  at_risk: "#FACC15",
  behind: "#F87171",
};

export function ProjectHeader({ project: initial }: { project: Project }) {
  const router = useRouter();
  const [project, setProject] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [statusUpdating, setStatusUpdating] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [formValues, setFormValues] = useState({
    name: project.name,
    description: project.description ?? "",
    deadline: toDateInputValue(project.deadline),
    start_date: toDateInputValue(project.start_date),
    color: project.color ?? "#4ade80",
  });

  const isArchived = project.status === "archived";
  const health = project.health ?? "on_track";
  const config = HEALTH_CONFIG[health];
  const countdown = isArchived ? "Archived" : formatCountdown(project.deadline);
  const totalTasks = project.total_tasks ?? 0;
  const remainingTasks =
    totalTasks > 0 && project.done_tasks !== undefined
      ? Math.max(0, totalTasks - project.done_tasks)
      : null;
  const accentColor = isArchived ? "rgba(255,255,255,0.35)" : HEALTH_ACCENT_HEX[health];
  const actionButtonClass =
    "inline-flex items-center gap-2 rounded-full border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] px-3 py-2 text-[10px] font-light tracking-[0.18em] text-[rgba(255,255,255,0.62)] uppercase transition-all hover:border-[rgba(255,255,255,0.14)] hover:bg-[rgba(255,255,255,0.05)] hover:text-[rgba(255,255,255,0.84)]";

  async function handleSave() {
    if (!formValues.name.trim() || !formValues.deadline || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formValues.name.trim(),
          description: formValues.description.trim() || null,
          deadline: formValues.deadline,
          start_date: formValues.start_date || undefined,
          color: formValues.color || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSaveError(data.error ?? "Failed to save project");
        return;
      }
      setProject((current) => ({ ...current, ...data }));
      setEditing(false);
    } catch (error) {
      console.error("Project save failed:", error);
      setSaveError("Failed to save project");
    } finally {
      setSaving(false);
    }
  }

  async function handleStatusChange(nextStatus: Project["status"]) {
    const actionLabel = nextStatus === "archived" ? "archive" : "restore";
    const confirmed = window.confirm(
      nextStatus === "archived"
        ? `Archive "${project.name}"? It will be removed from your active project list, but all tasks and timeline data will be preserved.`
        : `Restore "${project.name}" to your active project list?`
    );
    if (!confirmed || statusUpdating) return;

    setStatusUpdating(true);
    setSaveError(null);
    try {
      const res = await fetch(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSaveError(data.error ?? `Failed to ${actionLabel} project`);
        return;
      }
      setProject((current) => ({ ...current, ...data }));
      if (nextStatus === "archived") {
        router.push("/");
      }
    } catch (error) {
      console.error(`Project ${actionLabel} failed:`, error);
      setSaveError(`Failed to ${actionLabel} project`);
    } finally {
      setStatusUpdating(false);
    }
  }

  async function handleDelete() {
    const confirmed = window.confirm(
      `Delete "${project.name}" and all of its tasks? This cannot be undone.`
    );
    if (!confirmed || deleting) return;

    setDeleting(true);
    setSaveError(null);
    try {
      const res = await fetch(`/api/projects/${project.id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        router.push("/");
      } else {
        const data = await res.json().catch(() => ({}));
        setSaveError(data.error ?? "Failed to delete project");
      }
    } catch (error) {
      console.error("Project delete failed:", error);
      setSaveError("Failed to delete project");
    } finally {
      setDeleting(false);
    }
  }

  if (editing) {
    return (
      <section className="ember-card ember-glass overflow-hidden rounded-[30px] border border-[rgba(255,255,255,0.08)]">
        <div
          className="h-px w-full"
          style={{
            background: `linear-gradient(90deg, transparent, ${accentColor}, transparent)`,
            opacity: 0.6,
          }}
        />
        <div className="border-b border-[rgba(255,255,255,0.08)] px-6 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="whisper-heading text-[10px]">PROJECT // EDIT</p>
              <h2 className="mt-2 text-[22px] font-[620] tracking-[-0.04em] text-[rgba(255,255,255,0.92)]">
                {project.name}
              </h2>
            </div>
            <div className="flex gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 rounded-full border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] text-[rgba(255,255,255,0.72)] hover:bg-[rgba(255,255,255,0.06)] hover:text-[rgba(255,255,255,0.9)]"
              onClick={() => {
                setSaveError(null);
                setEditing(false);
              }}
            >
              <X className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              className="h-8 w-8 rounded-full bg-[rgba(220,38,38,0.18)] text-[rgba(255,255,255,0.92)] hover:bg-[rgba(220,38,38,0.26)]"
              onClick={handleSave}
              disabled={!formValues.name.trim() || !formValues.deadline || saving}
            >
              <Check className="h-4 w-4" />
            </Button>
          </div>
        </div>
        </div>
        <div className="px-6 py-5">
          <ProjectForm values={formValues} onChange={setFormValues} />
        {saveError && (
            <p className="mt-4 text-xs text-[#fca5a5]">{saveError}</p>
        )}
        </div>
      </section>
    );
  }

  return (
    <section className="ember-card ember-glass overflow-hidden rounded-[30px] border border-[rgba(255,255,255,0.08)]">
      <div
        className="h-px w-full"
        style={{
          background: `linear-gradient(90deg, transparent, ${accentColor}, transparent)`,
          opacity: 0.6,
        }}
      />
      <div className="flex flex-col gap-6 px-6 py-6">
        <button
          type="button"
          onClick={() => router.push("/")}
          className="flex w-fit items-center gap-2 text-[11px] font-light uppercase tracking-[0.22em] text-[rgba(255,255,255,0.45)] transition-colors hover:text-[rgba(255,255,255,0.78)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to workspace
        </button>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <p className="whisper-heading text-[10px]">
              PROJECT // {isArchived ? "ARCHIVED" : "ACTIVE"}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{
                  backgroundColor: accentColor,
                  boxShadow: isArchived ? undefined : `0 0 18px ${accentColor}66`,
                }}
              />
              <h1 className="text-[30px] font-[630] leading-none tracking-[-0.05em] text-[rgba(255,255,255,0.94)]">
                {project.name}
              </h1>
              <button
                type="button"
                onClick={() => {
                  setSaveError(null);
                  setEditing(true);
                }}
                className="rounded-full border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] p-2 text-[rgba(255,255,255,0.58)] transition-colors hover:bg-[rgba(255,255,255,0.06)] hover:text-[rgba(255,255,255,0.88)]"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="mt-3 max-w-3xl text-[14px] leading-relaxed text-[rgba(255,255,255,0.55)]">
              {project.description?.trim() ||
                "Shape the structure, timing, and working notes for this project from one place."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isArchived ? (
              <button
                type="button"
                onClick={() => handleStatusChange("active")}
                disabled={statusUpdating || deleting}
                className={cn(actionButtonClass, "hover:border-emerald-400/30 hover:text-emerald-200")}
              >
                <RotateCcw className="h-3 w-3" />
                {statusUpdating ? "Restoring" : "Restore"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleStatusChange("archived")}
                disabled={statusUpdating || deleting}
                className={cn(actionButtonClass, "hover:border-amber-400/30 hover:text-amber-100")}
              >
                <Archive className="h-3 w-3" />
                {statusUpdating ? "Archiving" : "Archive"}
              </button>
            )}
            <button
              type="button"
              onClick={handleDelete}
              disabled={deleting || statusUpdating}
              className={cn(actionButtonClass, "hover:border-red-400/30 hover:text-red-200")}
            >
              <Trash2 className="h-3 w-3" />
              {deleting ? "Deleting" : "Delete"}
            </button>
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-[22px] border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] px-4 py-3">
            <p className="whisper-heading text-[9px]">HEALTH</p>
            <div className="mt-2 flex items-center gap-2">
              <span
                className={`h-2 w-2 rounded-full ${
                  isArchived ? "bg-[rgba(255,255,255,0.35)]" : config.dotClass
                }`}
              />
              <span
                className={
                  isArchived
                    ? "text-[13px] text-[rgba(255,255,255,0.58)]"
                    : cn("text-[13px]", config.textClass)
                }
              >
                {isArchived ? "Archived" : config.label}
              </span>
            </div>
          </div>

          <div className="rounded-[22px] border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] px-4 py-3">
            <p className="whisper-heading text-[9px]">DEADLINE</p>
            <p className="mt-2 text-[15px] font-[550] tracking-[-0.03em] text-[rgba(255,255,255,0.88)]">
              {formatDateLabel(project.deadline, {
                month: "short",
                day: "numeric",
              })}
            </p>
            <p className="mt-1 text-[12px] text-[rgba(255,255,255,0.48)]">{countdown}</p>
          </div>

          <div className="rounded-[22px] border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] px-4 py-3">
            <p className="whisper-heading text-[9px]">WORK LEFT</p>
            <p className="mt-2 text-[15px] font-[550] tracking-[-0.03em] text-[rgba(255,255,255,0.88)]">
              {remainingTasks !== null
                ? `${remainingTasks} task${remainingTasks === 1 ? "" : "s"}`
                : "No task data"}
            </p>
            <p className="mt-1 text-[12px] text-[rgba(255,255,255,0.48)]">
              {totalTasks > 0 ? `${project.done_tasks ?? 0}/${totalTasks} completed` : "Seed tasks to track progress"}
            </p>
          </div>

          <div className="rounded-[22px] border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] px-4 py-3">
            <p className="whisper-heading text-[9px]">WINDOW</p>
            <p className="mt-2 text-[15px] font-[550] tracking-[-0.03em] text-[rgba(255,255,255,0.88)]">
              {project.start_date
                ? formatDateLabel(project.start_date, {
                    month: "short",
                    day: "numeric",
                  })
                : "Open start"}
            </p>
            <p className="mt-1 text-[12px] text-[rgba(255,255,255,0.48)]">
              {project.start_date ? "Project start date" : "Start date not pinned yet"}
            </p>
          </div>
        </div>
      </div>
      {saveError && (
        <p className="px-6 pb-6 text-xs text-[#fca5a5]">{saveError}</p>
      )}
    </section>
  );
}
