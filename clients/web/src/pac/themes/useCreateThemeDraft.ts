import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { sortScopedProjectsForSidebar } from "~/components/Sidebar.logic";
import { toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import {
  readProjects,
  useDelegatedUnderParent,
  useServerConfigs,
  useVisibleThreadShells,
} from "~/state/entities";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { isBotThread } from "../bots/botProjects.logic";
import { usePacNewProjectDialog } from "../newProjectDialog";
import { useChatNavigation } from "../shell/chatNavigation";
import { usePacComputer } from "../usePacApi";
import { readPacComputerLinkState } from "../workspace/useComputerLink";
import { isThemeWorkProject } from "./themeWork.logic";

export function useCreateThemeDraft() {
  const gt = useGT();
  const { computer } = usePacComputer();
  const environmentId = computer?.environmentId ?? null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const configs = useServerConfigs();
  const config = environmentId ? configs.get(environmentId) : null;
  const disabled = computer?.status !== "online" || !canOperate || !config;
  const navigation = useChatNavigation();
  const visibleThreads = useVisibleThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const newThread = useNewThreadHandler();

  function open(prompt: string) {
    if (disabled || !environmentId || !prompt.trim()) return;
    const scratchRoot = config.scratchWorkspaceRoot;
    const link = readPacComputerLinkState(environmentId);
    const projects = readProjects().filter((project) =>
      isThemeWorkProject(project, environmentId, scratchRoot, link),
    );

    const openDraft = async (project: EnvironmentProject) => {
      const ref = scopeProjectRef(project.environmentId, project.id);
      const opened = await newThread(ref, { prompt });
      // A logical project can span several computers. Keep this draft on the selected one.
      if (opened) {
        useComposerDraftStore.getState().setDraftThreadContext(opened.draftId, {
          projectRef: ref,
          environmentSelection: "manual",
          loadBalancedEnvironmentId: null,
        });
      }
    };

    if (!projects.length) {
      usePacNewProjectDialog.getState().open({
        environmentId,
        onWorkProject: async (project) => {
          if (
            !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
            !isThemeWorkProject(
              project,
              environmentId,
              scratchRoot,
              readPacComputerLinkState(environmentId),
            )
          ) {
            throw new Error(gt`Failed to open project`);
          }
          await openDraft(project);
        },
      });
      return;
    }

    // Match Work's last project on this computer. Never navigate to its existing conversation.
    const threads = filterVisibleThreadListThreads(visibleThreads, {
      environmentId,
      delegatedUnderParent,
    }).filter((thread) => !isBotThread(thread));
    const saved = navigation.work;
    const drafts = useComposerDraftStore.getState();
    const ref =
      saved?.kind === "draft" ? drafts.getPromotedDraftRedirect(saved.draftId) : saved?.threadRef;
    const session = ref
      ? threads.find(
          (thread) => thread.environmentId === ref.environmentId && thread.id === ref.threadId,
        )
      : saved?.kind === "draft"
        ? drafts.getDraftSession(saved.draftId)
        : null;
    const remembered =
      session?.environmentId === environmentId && projects.find((p) => p.id === session.projectId);
    const project = remembered || sortScopedProjectsForSidebar(projects, threads, "updated_at")[0];
    if (!project) return;
    void openDraft(project).catch(() => {
      toastManager.add({ type: "error", title: gt`Failed to open project` });
    });
  }

  return { open, disabled };
}
