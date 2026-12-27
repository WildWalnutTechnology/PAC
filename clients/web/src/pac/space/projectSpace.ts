import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { useProjects, useServerConfigs } from "~/state/entities";
import { isBotProject } from "../bots/botProjects.logic";
import { usePacComputer } from "../usePacApi";

// Always resolve this preference against the current computer's visible projects.
export const recentProjects = new Map<string, string>();

export function initialSpaceProject(projects: ReturnType<typeof spaceProjects>, scope: string) {
  const recent = recentProjects.get(scope);
  return projects.find((project) => project.id === recent) ?? projects[0];
}

export function useSpaceProjects() {
  const { computer } = usePacComputer();
  const projects = useProjects();
  const configs = useServerConfigs();
  return spaceProjects(projects, configs, computer?.environmentId);
}

export function spaceProjects(
  projects: ReturnType<typeof useProjects>,
  configs: ReturnType<typeof useServerConfigs>,
  scope: string | undefined,
) {
  return projects.filter(
    (project) =>
      project.environmentId === scope &&
      project.archivedAt == null &&
      !isBotProject(project) &&
      !isScratchProject(project, configs.get(project.environmentId)?.scratchWorkspaceRoot),
  );
}
