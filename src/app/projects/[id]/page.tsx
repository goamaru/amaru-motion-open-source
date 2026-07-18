import { query, queryOne } from "@/lib/db";
import type { Project, Task } from "@/lib/types";
import { computeHealth, computeProjectTaskCounts } from "@/lib/projects";
import { ProjectHeader } from "@/components/project-header";
import { ProjectWorkspace } from "@/components/project-workspace";

export default async function ProjectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  const project = await queryOne<Project>(
    `SELECT * FROM projects WHERE id = $1`,
    [id]
  );

  if (!project) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <p className="text-muted-foreground">Project not found</p>
      </div>
    );
  }

  // Compute health server-side
  const projectTasks = await query<
    Pick<Task, "status" | "estimated_minutes" | "parent_id">
  >(
    `SELECT status, estimated_minutes, parent_id FROM tasks
     WHERE project_id = $1`,
    [id]
  );
  const { leafTasks, done, total } = computeProjectTaskCounts(projectTasks);
  project.health = computeHealth(project, leafTasks);
  project.done_tasks = done;
  project.total_tasks = total;

  return (
    <div className="mx-auto max-w-[1320px] px-4 pb-10 pt-6 md:px-7 lg:pb-12 lg:pt-8">
      <div className="space-y-5 lg:space-y-6">
        <ProjectHeader project={project} />
        <ProjectWorkspace
          projectId={id}
          deadline={project.deadline}
          startDate={project.start_date}
          templateId={project.template_id}
          projectColor={project.color}
          health={project.health}
        />
      </div>
    </div>
  );
}
