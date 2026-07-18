"use client";

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { AnimatePresence, motion } from "motion/react";
import { AlertCircle, ArrowLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import type { Project } from "@/lib/types";
import {
  PROJECT_STATUS_META,
  buildProjectSubline,
  computeProjectProgress,
  deriveProjectStatusPill,
  humanizeProjectDeadline,
} from "@/lib/projects-helpers";
import { Stagger, StaggerItem } from "@/components/motion/stagger";
import { useMotionProfile } from "@/lib/use-motion-profile";
import { DUR, EASE } from "@/lib/motion";
import { ProjectWorkspace } from "@/components/project-workspace";

type FilterValue = "all" | "active" | "done";

const FILTERS: { id: FilterValue; label: string }[] = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "done", label: "Done" },
];

/* ─── Display helpers local to this component (the math that has a
   boundary to get wrong — progress %, status→colour, deadline humanising —
   lives in @/lib/projects-helpers with its own tests) ─────────────────── */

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

function emptyFilterCopy(filter: FilterValue): string {
  if (filter === "active") return "No active projects.";
  if (filter === "done") return "No completed projects.";
  return "No projects.";
}

/* ─── Component ──────────────────────────────────────────────────────── */

export function ProjectsPanel() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterValue>("all");
  const [selectedProject, setSelectedProject] = useState<Project | null>(null);
  const { reduced } = useMotionProfile();

  const fetchProjects = useCallback(async () => {
    try {
      const res = await fetch("/api/projects");
      if (!res.ok) {
        setError(await readErrorMessage(res, "Failed to load projects"));
        return;
      }
      setProjects(await res.json());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load projects");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchProjects();
  }, [fetchProjects]);

  // Independent of the selected filter tab — mirrors Holds' pendingCount
  // and Command rail's activeProjects.length, both of which always count
  // against the real status rather than whatever's currently visible.
  const activeCount = projects ? projects.filter((p) => p.status === "active").length : 0;

  const visibleProjects = projects
    ? filter === "all"
      ? projects
      : projects.filter((p) => (filter === "active" ? p.status === "active" : p.status === "completed"))
    : [];

  const phase: "skeleton" | "error" | "content" = loading ? "skeleton" : error ? "error" : "content";

  if (selectedProject) {
    return (
      <div className="proj-scroll scroll">
        <div className="proj-workspace">
          <button
            type="button"
            className="proj-back"
            onClick={() => {
              setSelectedProject(null);
              void fetchProjects();
            }}
          >
            <ArrowLeft />
            All projects
          </button>
          <div className="proj-detail-head">
            <div>
              <div className="proj-kicker">PROJECT · IN MOTION</div>
              <h1 className="proj-detail-title">{selectedProject.name}</h1>
              {selectedProject.description && (
                <p className="proj-detail-copy">{selectedProject.description}</p>
              )}
            </div>
            <span className="proj-detail-due">
              {humanizeProjectDeadline(selectedProject.deadline)}
            </span>
          </div>
          <ProjectWorkspace
            projectId={selectedProject.id}
            deadline={selectedProject.deadline}
            startDate={selectedProject.start_date}
            templateId={selectedProject.template_id}
            projectColor={selectedProject.color}
            health={selectedProject.health}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="proj-scroll scroll">
      <div className="proj-col">
        <AnimatePresence mode="wait">
          <motion.div
            key={phase}
            initial={{ opacity: 0, y: reduced ? 0 : 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? DUR.fast : DUR.base, ease: EASE.ember }}
          >
            {phase === "skeleton" && (
              <div aria-busy="true" aria-label="Loading projects">
                <Skeleton className="proj-skel-kicker" />
                <Skeleton className="proj-skel-title" />
                <Skeleton className="proj-skel-row" />
                <Skeleton className="proj-skel-row" />
                <Skeleton className="proj-skel-row" />
              </div>
            )}

            {phase === "error" && (
              <div className="proj-error" role="alert">
                <AlertCircle />
                <span>{error}</span>
              </div>
            )}

            {phase === "content" && (
              <Stagger>
                <StaggerItem>
                  <div className="proj-kicker">PROJECTS · WHAT&apos;S IN MOTION</div>
                  <div className="proj-head">
                    <h1 className="proj-title">Active work</h1>
                    <div className="proj-toolbar">
                      <div className="proj-filters" role="tablist" aria-label="Filter projects">
                        {FILTERS.map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            role="tab"
                            aria-selected={filter === f.id}
                            className={cn("proj-filter", filter === f.id && "is-active")}
                            onClick={() => setFilter(f.id)}
                          >
                            {f.label}
                          </button>
                        ))}
                      </div>
                      <span className="proj-count">{activeCount} active</span>
                    </div>
                  </div>
                </StaggerItem>

                <StaggerItem>
                  {visibleProjects.length === 0 ? (
                    <div className="proj-empty">
                      <p className="proj-empty-copy">
                        {projects && projects.length > 0
                          ? emptyFilterCopy(filter)
                          : "No projects yet. Start one from Command to see it here."}
                      </p>
                    </div>
                  ) : (
                    <div className="proj-list">
                      {visibleProjects.map((project) => (
                        <ProjectRow
                          key={project.id}
                          project={project}
                          onOpen={() => setSelectedProject(project)}
                        />
                      ))}
                    </div>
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

function ProjectRow({ project, onOpen }: { project: Project; onOpen: () => void }) {
  const pill = deriveProjectStatusPill(project);
  const meta = PROJECT_STATUS_META[pill];
  const done = Math.max(0, project.done_tasks ?? 0);
  const total = Math.max(0, project.total_tasks ?? 0);
  const percent = computeProjectProgress(done, total);
  const sub = buildProjectSubline(project, done, total);
  const due = humanizeProjectDeadline(project.deadline);

  return (
    <button
      type="button"
      className="proj-row"
      style={{ "--proj-c": meta.color } as CSSProperties}
      onClick={onOpen}
      aria-label={`Open ${project.name}`}
    >
      <div className="proj-row-main">
        <div className="proj-row-top">
          <span className="proj-name">{project.name}</span>
          <span className={cn("proj-pill", `is-${pill}`)}>
            <span className="proj-pill-dot" />
            {meta.label}
          </span>
        </div>
        <div className="proj-sub">{sub}</div>
      </div>

      <div className="proj-meta">
        <div className="proj-meta-top">
          <span className="proj-due">{due}</span>
          <span className="proj-pct">{percent}%</span>
        </div>
        <div className="proj-bar">
          <i style={{ width: `${percent}%` }} />
        </div>
      </div>

      <ChevronRight className="proj-chevron" aria-hidden="true" />
    </button>
  );
}
