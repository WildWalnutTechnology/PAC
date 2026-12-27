import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { PacComputerLinkState } from "@t3tools/pac-contracts";

import { isBotProject } from "../bots/botProjects.logic";
import { findPacLinkedPlace } from "../workspace/computerLink.logic";

/** Only native Work projects on the current computer can receive a theme draft. */
export function isThemeWorkProject(
  project:
    | {
        readonly environmentId: string;
        readonly workspaceRoot: string;
        readonly archivedAt?: string | null | undefined;
        readonly isScratch?: true;
      }
    | null
    | undefined,
  environmentId: string | null | undefined,
  scratchWorkspaceRoot: string | null | undefined,
  link?: Pick<PacComputerLinkState, "devices"> | null,
): boolean {
  return (
    project != null &&
    project.environmentId === environmentId &&
    project.archivedAt == null &&
    project.workspaceRoot.trim() !== "" &&
    !isBotProject(project) &&
    !isScratchProject(project, scratchWorkspaceRoot) &&
    // An offline device may no longer be present in the computer's cached link state.
    !/^(?:~|\/root|\/(?:home|Users)\/[^/]+)\/computers\/[^/]+(?:\/|$)/u.test(
      project.workspaceRoot,
    ) &&
    findPacLinkedPlace(link, project.workspaceRoot) === null
  );
}
