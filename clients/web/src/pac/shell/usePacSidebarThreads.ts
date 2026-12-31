

import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  resolveOptimisticThreadLastVisitedAt,
  useOptimisticThreadVisits,
} from "./optimisticThreadVisits";
import {
  useDelegatedUnderParent,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
} from "~/state/entities";
import type { SidebarThreadSummary } from "~/types";
import { useUiStateStore } from "~/uiStateStore";
import { isBotProject, isBotThread } from "../bots/botProjects.logic";
import {
  pacProjectKey,
  pacThreadKey,
  projectListThreads,
  workspaceListThreads,
} from "./workspaceSidebar.logic";

/** Navigation counts and rows must agree even when the corresponding sidebar isn't mounted. */
export function usePacSidebarThreads(projectsOnly: boolean) {
  const projects = useProjects();
  const serverConfigs = useServerConfigs();

  const allShells = useQuietThreadShells();
  const shells = (allShells);
  const delegated = useDelegatedUnderParent();
  const threads = projectsOnly
    ? projectListThreads(shells, delegated)
    : workspaceListThreads(shells, delegated, false);
  const workspaceProjects = projects.filter((project) => !isBotProject(project));
  const workspaceThreads = projectsOnly
    ? threads
    : threads.filter((thread) => !isBotThread(thread));
  const scratchProjectKeys = new Set(
    workspaceProjects
      .filter((project) =>
        isScratchProject(project, serverConfigs.get(project.environmentId)?.scratchWorkspaceRoot),
      )
      .map(pacProjectKey),
  );
  const visits = useUiStateStore((store) => store.threadLastVisitedAtById);
  const optimisticVisits = useOptimisticThreadVisits();
  const withVisit = (thread: SidebarThreadSummary) => {
    const key = pacThreadKey(thread);
    const lastVisitedAt = resolveOptimisticThreadLastVisitedAt(
      key,
      thread.lastVisitedAt,
      visits[key],
      optimisticVisits,
    );
    return lastVisitedAt === thread.lastVisitedAt ? thread : { ...thread, lastVisitedAt };
  };
  return {
    projects,
    serverConfigs,
    workspaceProjects,
    workspaceThreads,
    scratchProjectKeys,
    withVisit,
  };
}
