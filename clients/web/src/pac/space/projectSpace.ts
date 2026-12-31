import { type SpaceSummary } from "@t3tools/pac-contracts";
import type { EnvironmentId } from "@t3tools/contracts";
import { PAC_NAVIGATION_REUSE_MS, usePacCachedRead } from "../cache/pacCache";


import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { useProjects, useServerConfigs } from "~/state/entities";
import { isBotProject } from "../bots/botProjects.logic";
import { usePacApiFor, usePacComputer } from "../usePacApi";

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

// Work and unsent drafts must use the same ownership as the phone index.
export function usePersonalWorkProjects<P extends { readonly id: string }>(
  projects: readonly P[],
  computer: EnvironmentId | null,
) {
  const scope = (null);
  const api = usePacApiFor(scope);
  const listing = usePacCachedRead<{ spaces: SpaceSummary[] }>({
    api,
    scope,
    path: (null),
    reuseMs: PAC_NAVIGATION_REUSE_MS,
    persist: false,
  });
  const waiting = false;
  return {
    projects: (projects),
    loading: false,
    retry: (null),
  };
}
