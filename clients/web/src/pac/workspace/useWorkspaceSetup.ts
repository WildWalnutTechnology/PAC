import type { EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import { ThreadId } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import type { NewThreadHandler } from "~/hooks/useHandleNewThread";
import { waitForProject } from "~/state/entities";
import { useProjectClone } from "~/state/projectClones";
import { sourceControlEnvironment } from "~/state/sourceControl";
import { useAtomCommand } from "~/state/use-atom-command";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  SPACE,
  type SupervisorConversation,
  type PacWorkspaceSource,
} from "@t3tools/pac-contracts";
import { saveWorkspaceSources } from "./workspaceSources.logic";
import { useProjectBotList } from "../bots/ProjectBotRows";
import { createBot } from "../bots/useBotsData";
import { joinProjectTeam } from "../bots/WorkspaceBotDialog";
import { usePacApiFor } from "../usePacApi";
import type { usePacNewProjectDialog } from "../newProjectDialog";
import { openWorkspaceSpace } from "./openWorkspaceConversation";

type PendingSetup = {
  ref: ScopedProjectRef;
  grouped: boolean;
  linked?: boolean;
  cloning: boolean;
  botId?: string;
};

export function useWorkspaceSetup(input: {
  environmentId: EnvironmentId | null;
  onWorkspaceCreated: ReturnType<typeof usePacNewProjectDialog.getState>["onWorkspaceCreated"];
  onSpaceProject: ReturnType<typeof usePacNewProjectDialog.getState>["onSpaceProject"];
  lead: boolean;
  goal: string;
  sources: PacWorkspaceSource[];
  close: () => void;
  isCurrent: () => boolean;
  setError: (error: string | null) => void;
  setSubmitting: (busy: boolean) => void;
  handleNewThread: NewThreadHandler;
}) {
  const gt = useGT();
  const router = useRouter({ warn: false });
  const api = usePacApiFor(input.environmentId);
  const list = useProjectBotList(input.lead ? input.environmentId : null);
  const [pending, setPending] = useState<PendingSetup | null>(null);
  const clone = useProjectClone(pending?.cloning ? pending.ref : null);
  const retryClone = useAtomCommand(sourceControlEnvironment.retryProjectClone, {
    reportFailure: false,
  });
  const failed = clone?.phase === "failed" || clone?.phase === "cancelled";

  const complete = async (state: PendingSetup) => {
    const { ref } = state;
    const { environmentId, projectId } = ref;
    if (!input.isCurrent()) return false;
    setPending(state);
    if (!state.grouped) {
      await input.onWorkspaceCreated?.({ environmentId, id: projectId });
      state = { ...state, grouped: true };
      setPending(state);
    }
    if (state.cloning) return false;
    const project = await waitForProject(ref);
    if (!input.isCurrent()) return false;
    if (!project) throw new Error(gt`Failed to open workspace`);
    if (input.sources.length && !state.linked) {
      if (!api || environmentId !== input.environmentId) throw new Error(gt`Not connected`);
      await saveWorkspaceSources(api, projectId, project.workspaceRoot, input.sources);
      state = { ...state, linked: true };
      setPending(state);
    }
    if (!input.isCurrent()) return false;
    if (input.onSpaceProject && !input.lead) {
      input.onSpaceProject(project);
      return true;
    }
    const goal = input.goal;
    if (!input.lead) {
      await input.handleNewThread(ref, goal ? { prompt: goal } : undefined);
      return true;
    }
    if (!api || environmentId !== input.environmentId) throw new Error(gt`Not connected`);
    let botId = state.botId;
    if (!botId) {
      const bot = await createBot(api, {
        name: project.title,
        role: gt`Supervisor`,
        defaultProjectPath: project.workspaceRoot,
      });
      botId = bot.botId;
      setPending({ ...state, botId });
      list.addCreated(bot);
    }
    const joined = await joinProjectTeam(
      api,
      { environmentId, projectId, title: project.title, workspaceRoot: project.workspaceRoot },
      botId,
      { previous: null, existing: false },
    );
    if (!joined) throw new Error(gt`Could not set the supervisor. Retry to finish setup.`);
    if (!input.isCurrent()) return false;
    if (goal) {
      const { bot, thread } = await api.post<SupervisorConversation>(
        SPACE.collaboration(projectId),
        { kind: "open-supervisor", botId },
      );
      if (!input.isCurrent()) return false;
      if (!bot || !thread) throw new Error(gt`Could not open supervisor conversation`);
      const target = {
        environmentId,
        threadId: ThreadId.make("pac-bot:bot:" + bot + ":" + thread),
      };
      const store = useComposerDraftStore.getState();
      if (!store.getComposerDraft(target)?.prompt) store.setPrompt(target, goal);
    }
    if (!input.isCurrent()) return false;
    if (input.onSpaceProject) {
      input.onSpaceProject(project);
      return true;
    }
    await openWorkspaceSpace(router, environmentId, projectId);
    return true;
  };

  const retry = async () => {
    if (!pending) return;
    input.setSubmitting(true);
    input.setError(null);
    const attempt = async () => {
      if (pending.cloning && failed) {
        const result = await retryClone({
          environmentId: pending.ref.environmentId,
          input: { projectId: pending.ref.projectId },
        });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
        return;
      }
      if (
        (await complete({ ...pending, cloning: pending.cloning && clone?.phase !== "done" })) &&
        input.isCurrent()
      )
        input.close();
    };
    await attempt()
      .catch((cause: unknown) => {
        input.setError(cause instanceof Error ? cause.message : gt`Failed to open workspace`);
      })
      .finally(() => input.setSubmitting(false));
  };
  const resume = useEffectEvent(retry);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the clone stream settles the path before the Bot may use it.
  useEffect(() => {
    if (!pending?.cloning || !pending.grouped || clone?.phase !== "done") return;
    let active = true;
    queueMicrotask(() => {
      if (active) void resume();
    });
    return () => {
      active = false;
    };
  }, [pending?.cloning, pending?.grouped, clone?.phase]);

  return {
    pending: pending !== null,
    progress:
      pending?.cloning && pending.grouped && !failed && input.environmentId
        ? gt`Cloning repository…` + (clone?.percent != null ? " " + clone.percent + "%" : "")
        : null,
    cloneError: failed ? clone.error || gt`Could not clone the repository.` : null,
    finish: (ref: ScopedProjectRef, cloning: boolean) =>
      complete({
        ref,
        grouped: false,
        cloning: cloning && (input.lead || input.sources.length > 0),
      }),
    retry,
  };
}
