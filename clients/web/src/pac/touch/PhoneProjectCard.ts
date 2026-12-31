import { useMessages } from "gt-react";
import { useEnvironmentQuery } from "~/state/query";
import { vcsEnvironment } from "~/state/vcs";
import type { Project, SidebarThreadSummary } from "~/types";
import type { PacProjectNode } from "../shell/workspaceSidebar.logic";

export type PhoneProject = PacProjectNode<Project, SidebarThreadSummary>;

export function useProjectStatus(project: Project | undefined) {
  return useEnvironmentQuery(
    project?.workspaceRoot
      ? vcsEnvironment.status({
          environmentId: project.environmentId,
          input: { cwd: project.workspaceRoot },
        })
      : null,
    useMessages(),
  );
}
