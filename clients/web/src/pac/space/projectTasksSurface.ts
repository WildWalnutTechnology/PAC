import type { ProjectId, ScopedThreadRef } from "@t3tools/contracts";

import { useRightPanelStore } from "~/rightPanelStore";
import { PROJECT_TASKS_SURFACE } from "../workspace/panelSurfaces";
import type { Tab } from "./ProjectTasks";

/** Shows a project's pull requests or issues beside the thread, in one tab for both. */
export function openProjectTasks(
  threadRef: ScopedThreadRef,
  tasks: { readonly tab: Tab; readonly projectId: ProjectId; readonly title: string },
) {
  useRightPanelStore.getState().openPacApp(threadRef, {
    appId: PROJECT_TASKS_SURFACE,
    target: `${tasks.tab}:${tasks.projectId}`,
    title: tasks.title,
  });
}

/** What a tab, possibly a saved one, shows. */
export function projectTasksTarget(target: string | undefined) {
  const [, tab, projectId] = /^(prs|issues):(.+)$/s.exec(target ?? "") ?? [];
  return tab && projectId ? { tab: tab as Tab, projectId } : null;
}
