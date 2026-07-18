"use client";

import { useState, type ComponentProps } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogClose,
} from "@/components/ui/dialog";
import { Plus } from "lucide-react";
import { ProjectForm } from "@/components/project-form";
import { PROJECT_TEMPLATES } from "@/lib/project-templates";
import type { ProjectTemplateId } from "@/lib/project-templates";
import { cn } from "@/lib/utils";

/* ─── Component ──────────────────────────────────────── */

const emptyForm = {
  name: "",
  description: "",
  deadline: "",
  start_date: "",
  color: "#4ade80",
};

interface CreateProjectDialogProps {
  triggerLabel?: string;
  triggerTitle?: string;
  triggerVariant?: ComponentProps<typeof Button>["variant"];
  triggerSize?: ComponentProps<typeof Button>["size"];
  triggerClassName?: string;
}

export function CreateProjectDialog({
  triggerLabel,
  triggerTitle,
  triggerVariant,
  triggerSize,
  triggerClassName,
}: CreateProjectDialogProps = {}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [values, setValues] = useState(emptyForm);
  const [templateId, setTemplateId] = useState<ProjectTemplateId>("blank");
  const hasLabel = Boolean(triggerLabel);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!values.name.trim() || !values.deadline || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: values.name.trim(),
          description: values.description.trim() || null,
          deadline: values.deadline,
          start_date: values.start_date || undefined,
          color: values.color || null,
          template_id: templateId,
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error ?? "Failed to create project");
        return;
      }
      const project = await res.json();

      setValues(emptyForm);
      setTemplateId("blank");
      setOpen(false);
      router.push(`/projects/${project.id}`);
    } catch {
      setError("Failed to create project");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button
            variant={triggerVariant ?? (hasLabel ? "outline" : "ghost")}
            size={triggerSize ?? (hasLabel ? "sm" : "icon")}
            className={cn(
              hasLabel ? "rounded-lg" : "h-7 w-7 rounded-lg",
              triggerClassName
            )}
            title={triggerTitle ?? (!hasLabel ? "Create project" : undefined)}
          >
            <Plus className={hasLabel ? "h-3.5 w-3.5" : "h-4 w-4"} />
            {hasLabel ? (
              <span>{triggerLabel}</span>
            ) : (
              <span className="sr-only">Create project</span>
            )}
          </Button>
        }
      />
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New Project</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <ProjectForm values={values} onChange={setValues} />

          {/* Template selector */}
          <div className="space-y-2">
            <p className="text-[10px] font-[700] uppercase tracking-[0.12em] text-muted-foreground">
              Starting structure
            </p>
            <div className="grid grid-cols-1 gap-2">
              {PROJECT_TEMPLATES.map((tpl) => {
                const selected = templateId === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => setTemplateId(tpl.id)}
                    className={cn(
                      "flex w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors",
                      selected
                        ? "border-primary/40 bg-primary/[0.07]"
                        : "border-border bg-secondary/50 hover:bg-secondary"
                    )}
                  >
                    {/* Radio indicator */}
                    <span
                      className={cn(
                        "mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border transition-colors",
                        selected
                          ? "border-primary bg-primary"
                          : "border-muted-foreground/40 bg-transparent"
                      )}
                    >
                      {selected && (
                        <span className="h-1.5 w-1.5 rounded-full bg-primary-foreground" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <p
                        className={cn(
                          "text-[12px] font-semibold leading-tight",
                          selected ? "text-foreground" : "text-muted-foreground"
                        )}
                      >
                        {tpl.label}
                      </p>
                      <p className="mt-0.5 text-[11px] leading-tight text-muted-foreground">
                        {tpl.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {error && <p className="text-xs text-destructive">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <DialogClose
              render={
                <Button type="button" variant="ghost" className="rounded-xl">
                  Cancel
                </Button>
              }
            />
            <Button
              type="submit"
              disabled={!values.name.trim() || !values.deadline || saving}
              className="rounded-xl"
            >
              {saving ? "Creating..." : "Create Project"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
