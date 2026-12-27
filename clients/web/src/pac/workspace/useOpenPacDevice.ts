import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { findExistingAddProject } from "@t3tools/client-runtime/operations/projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";

import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { newProjectId } from "~/lib/utils";
import { useProjects, waitForProject } from "~/state/entities";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import type { PacWorkDevice } from "./computerLink.logic";

/**
 * Working on a device = a session in the project whose folder is the device's link folder on the
 * cloud computer. `deviceProject` finds that project or creates it (named after the device);
 * `openDevice` then opens its new-session draft. Both throw when the project cannot be created.
 */
export function useOpenPacDevice() {
  const projects = useProjects();
  const openProjectDraft = useNewThreadHandler();
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });

  /** Null when creating the project was interrupted. */
  const deviceProject = async (
    environmentId: EnvironmentId,
    device: Pick<PacWorkDevice, "name" | "folder">,
  ): Promise<EnvironmentProject | null> => {
    const existing = findExistingAddProject({ projects, environmentId, path: device.folder });
    if (existing) {
      if (existing.archivedAt != null) {
        void updateProject({
          environmentId: existing.environmentId,
          input: { projectId: existing.id, archived: false },
        });
      }
      return existing;
    }
    const projectId = newProjectId();
    const created = await createProject({
      environmentId,
      input: {
        projectId,
        title: device.name,
        workspaceRoot: device.folder,
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      },
    });
    if (created._tag === "Failure") {
      if (isAtomCommandInterrupted(created)) return null;
      throw squashAtomCommandFailure(created);
    }
    return waitForProject(scopeProjectRef(environmentId, projectId));
  };

  const openDevice = async (
    environmentId: EnvironmentId,
    device: Pick<PacWorkDevice, "name" | "folder">,
  ): Promise<void> => {
    const project = await deviceProject(environmentId, device);
    if (project !== null) {
      await openProjectDraft(scopeProjectRef(project.environmentId, project.id));
    }
  };

  return { deviceProject, openDevice };
}
