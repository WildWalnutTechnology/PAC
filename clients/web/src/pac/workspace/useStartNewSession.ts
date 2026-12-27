import { appUsage } from "../analytics";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";

import { useRouter, type AnyRouter } from "@tanstack/react-router";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useScratchProject } from "~/hooks/useScratchProject";

import { usePacEnteredComputer } from "../usePacApi";
import { captureRailVisit } from "../shell/chatNavigation";
import { pacNewSessionComputer } from "./newSession.logic";
import { captureThreadWorkspace } from "./threadUndo";
import { usePacComputers } from "./useComputers";

/**
 * Starts a new session the PAC way: not attached to a project, in the scratch folder of a
 * computer. Resolves false when no computer offers one, so callers can fall back to upstream's
 * "new thread in a project".
 */
export function usePacStartNewSession() {
  const router = useRouter();
  const { computer } = usePacEnteredComputer();
  const computers = usePacComputers();
  const { scratchEnvironmentId, scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const handleNewThread = useNewThreadHandler();

  const target = () => {
    if (computer) {
      return scratchWorkspaceRootFor(computer.environmentId) === null
        ? null
        : computer.environmentId;
    }
    return pacNewSessionComputer({
      upstreamChoice: scratchEnvironmentId(null),
      computers: computers.map(({ environmentId }) => ({
        environmentId,
        offersScratch: scratchWorkspaceRootFor(environmentId) !== null,
      })),
    });
  };

  const start = async (options?: {
    readonly replace?: boolean;
    readonly prompt?: string;
  }): Promise<boolean> => {
    const environmentId = target();
    if (environmentId === null) return false;
    const usage = appUsage(environmentId);
    const inWorkspace = captureThreadWorkspace();
    const opened = await openScratchDraft(
      router,
      () => openScratchProject(environmentId),
      (project) =>
        inWorkspace(project)
          ? handleNewThread(scopeProjectRef(project.environmentId, project.id), options).catch(
              () => null,
            )
          : null,
    );
    if (opened !== null && options?.prompt) {
      useComposerDraftStore.getState().setPrompt(opened.draftId, options.prompt);
    }
    if (opened !== null) usage.action("chat_new_session_opened");
    return opened !== null;
  };

  return { start, target };
}

type ScratchProject = Pick<EnvironmentProject, "environmentId" | "id">;

export async function openScratchDraft<T>(
  router: AnyRouter,
  prepare: () => Promise<ScratchProject | null>,
  open: (project: ScratchProject) => Promise<T | null> | null,
): Promise<T | null> {
  const visit = router.history.location;
  const currentVisit = captureRailVisit(router);
  const project = await prepare();
  // Leaving and returning to the same path is a new visit, even on the same computer.
  if (!project || !currentVisit() || router.history.location !== visit) return null;
  return open(project);
}
