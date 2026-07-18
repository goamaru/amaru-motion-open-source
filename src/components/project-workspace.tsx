"use client";

import { useCallback, useState } from "react";
import { ProjectTimeline } from "@/components/project-timeline";
import { ProjectDetail } from "@/components/project-detail";

/**
 * Wrapper that synchronizes ProjectTimeline and ProjectDetail.
 * When either component mutates data, both refetch via a shared token.
 */
export function ProjectWorkspace({
  projectId,
  deadline,
  startDate,
  templateId,
  projectColor,
  health,
}: {
  projectId: string;
  deadline: string;
  startDate?: string;
  templateId?: string;
  projectColor?: string | null;
  health?: "on_track" | "at_risk" | "behind";
}) {
  const [refreshToken, setRefreshToken] = useState(0);

  const onDataChanged = useCallback(() => {
    setRefreshToken((current) => current + 1);
  }, []);

  return (
    <div className="space-y-5 lg:space-y-6">
      <ProjectTimeline
        projectId={projectId}
        deadline={deadline}
        startDate={startDate}
        templateId={templateId}
        projectColor={projectColor}
        health={health}
        refreshToken={refreshToken}
        onDataChanged={onDataChanged}
      />
      <ProjectDetail
        projectId={projectId}
        refreshToken={refreshToken}
        onDataChanged={onDataChanged}
      />
    </div>
  );
}
