import { trackSubmission } from "../submissionAnalytics";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentRpcCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { CommandId, ORCHESTRATION_V2_WS_METHODS, RunId, ThreadId } from "@t3tools/contracts";
import { DateTime } from "effect";
import {
  BOTS,
  SPACE,
  type SpaceTeam,
  type SpaceConversation,
  type Bot,
  type BotUpdate,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useThreadActions } from "~/hooks/useThreadActions";
import { newThreadId, randomUUID } from "~/lib/utils";
import { useQuietThreadShells } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { joinSpace } from "./spaceAssignments";
import { useCopyConversationFiles } from "../shell/useCopyConversationFiles";
import {
  copyHistoryAttachments,
  portableHistory,
  useMoveConversation,
} from "../shell/useMoveConversation";

import {
  currentPacApi,
  invalidatePacRead,
  pacCache,
  pacCacheKey,
  pacReadName,
} from "../cache/pacCache";
import { projectTeamBots } from "../bots/ProjectBotRows";
import { workspaceTreeId } from "../shell/useWorkspaceTrees";
import { usePacWorkspaceSidebarStore } from "../shell/workspaceSidebarStore";
import { useSpaceProjects } from "./projectSpace";
import type { ResourceAction } from "./SpaceResourceDialog";
import type { SpaceNode, SpaceOverview, SpaceOverviewInput } from "./spaceOverview.types";

export type TreeActions = ReturnType<typeof useSpaceTreeActions>;

const readForkPoints = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "pac:space:fork-points",
  tag: ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
});

export function useSpaceTreeActions(
  project: SpaceOverviewInput,
  overview: SpaceOverview,
  resource: (action: ResourceAction) => void,
  open: (node: SpaceNode) => void,
) {
  const gt = useGT();
  const { environmentId, projectId, api } = project;
  const user = usePacWorkspaceSidebarStore((s) => s.userKey);
  const projects = useSpaceProjects().filter(
    (p) => p.environmentId === environmentId && p.workspaceRoot,
  );
  const create = useOrchestrationCommand(orchestrationEnvironment.v2.dispatchCommand);
  const threads = useQuietThreadShells().filter(
    (t) => t.environmentId === environmentId && t.projectId === projectId,
  );

  const { archiveThread, deleteThread, unarchiveThread, pinThread, unpinThread } =
    useThreadActions();
  const rename = useOrchestrationCommand(threadEnvironment.updateMetadata);
  const load = useAtomCommand(orchestrationEnvironment.threadTranscript);
  const readRuns = useAtomCommand(readForkPoints);
  const fork = useAtomCommand(threadEnvironment.forkFromRun);
  const merge = useAtomCommand(threadEnvironment.mergeBack);
  const move = useMoveConversation();
  const copyFile = useCopyConversationFiles();
  const ref = (n: SpaceNode) => scopeThreadRef(environmentId, ThreadId.make(n.threadId!));
  const missing = gt`This item is no longer available.`;
  const path = SPACE.collaboration(projectId);
  function currentTeam() {
    if (!overview.team) throw new Error(gt`Refresh the project to load the bot team.`);
    return overview.team;
  }
  async function writeTeam(
    operation:
      | "space_supervisor_set"
      | "space_member_add"
      | "space_member_remove"
      | "space_unassign",
    change: object,
  ) {
    return trackSubmission(
      api,
      operation,
      () => api.post<SpaceTeam>(path, change),
      (team) => Array.isArray(team?.members),
    )
      .then((updated) => {
        if (currentPacApi(api) !== api || !Array.isArray(updated?.members)) return;
        const key = pacCacheKey(environmentId, pacReadName(path));
        const current = pacCache.read(key)?.data as SpaceTeam | undefined;
        if (current && current.revision > updated.revision) return;
        invalidatePacRead(api, path);
        pacCache.write(key, updated, { persist: false });
      })
      .finally(() => overview.refresh?.());
  }
  async function updateBot(id: string, patch: BotUpdate) {
    await api.patch<Bot>(BOTS.one(id), patch);
    overview.refresh?.();
  }
  return {
    key: workspaceTreeId(user, environmentId, projectId),
    resource,
    setSupervisor(leadId: string | null) {
      const { revision, members } = currentTeam();
      return writeTeam("space_supervisor_set", { kind: "team", revision, members, leadId });
    },
    join(botId: string) {
      return writeTeam("space_member_add", joinSpace(currentTeam(), botId));
    },
    remove(botId: string, replacement: string | null) {
      const team = currentTeam();
      return writeTeam("space_member_remove", {
        kind: "team",
        revision: team.revision,
        members: team.members.filter((id) => id !== botId),
        leadId: team.leadId === botId ? replacement : team.leadId,
      });
    },
    async assign(n: SpaceNode, botId: string | null, text: string, requestId: string) {
      const { revision } = currentTeam();
      if (!n.threadId) throw new Error(missing);
      if (!botId)
        return writeTeam("space_unassign", { kind: "unassign", threadId: n.threadId, revision });
      await trackSubmission(api, "space_assign", () =>
        api.post<SpaceConversation>(path, {
          kind: "send",
          botId,
          threadId: n.threadId,
          text,
          requestId,
          revision,
        }),
      );
      const recipient = overview.nodes.find((node) => node.kind === "bot" && node.botId === botId);
      if (recipient) open(recipient);
      overview.refresh?.();
    },
    updateBot,
    open,
    projects: projects.filter((p) => p.id !== projectId),
    members: projectTeamBots(overview.bots, project.workspace, overview.team),
    // Overview summaries sample recent work. Older sessions need their own run list.
    async turns(n: SpaceNode) {
      const threadId = ref(n).threadId;
      const result = await readRuns({
        environmentId,
        input: { threadId, fields: ["runs", "messages"], acceptPrunedOffWindowMessages: true },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      const data = result.value;
      if (data.thread.projectId !== projectId || data.thread.id !== threadId)
        throw new Error(missing);
      const prompts = new Map(data.messages.map((m) => [m.id, m.text]));
      return data.runs
        .flatMap((run) =>
          run.threadId === threadId && run.status === "completed" && run.completedAt
            ? [
                {
                  runId: run.id,
                  date: DateTime.formatIso(run.completedAt),
                  label: prompts.get(run.userMessageId)?.trim() || run.modelSelection.model,
                },
              ]
            : [],
        )
        .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    },
    async rename(n: SpaceNode, title: string) {
      if (n.botId) return updateBot(n.botId, { name: title });
      const result = await rename({ environmentId, input: { threadId: ref(n).threadId, title } });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    },
    async session(n: SpaceNode, op: "archive" | "restore" | "delete" | "pin") {
      const target = ref(n);
      const result =
        op === "delete"
          ? await deleteThread(target)
          : op === "archive"
            ? await archiveThread(target)
            : op === "restore"
              ? await unarchiveThread(target, { navigate: false })
              : n.pinned
                ? await unpinThread(target)
                : await pinThread(target);
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    },
    async move(n: SpaceNode, id: string) {
      const target = projects.find((p) => p.id === id && id !== projectId);
      const source = threads.find((t) => t.id === n.threadId);
      if (!target || !source) throw new Error(missing);
      await move(source, target);
    },
    async fork(n: SpaceNode, title: string, run: string) {
      const result = await fork({
        environmentId,
        input: {
          sourceThreadId: ref(n).threadId,
          targetThreadId: newThreadId(),
          runId: RunId.make(run),
          title,
        },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    },
    async mergeBack(n: SpaceNode, to: SpaceNode, run: string) {
      const result = await merge({
        environmentId,
        input: {
          sourceThreadId: ref(n).threadId,
          targetThreadId: ref(to).threadId,
          runId: RunId.make(run),
        },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    },
    async preview(nodes: SpaceNode[]) {
      const parts: string[] = [];
      const history: Array<ReturnType<typeof portableHistory>[number]> = [];
      for (const n of nodes) {
        const result = await load({ environmentId, input: { threadId: ref(n).threadId } });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
        const records = portableHistory(result.value, gt).filter((m) => m.role !== "reasoning");
        const messages: string[] = [];
        for (const { item } of result.value.items) {
          if (item.type !== "user_message" && item.type !== "assistant_message") continue;
          if (item.textOmitted) throw new Error(gt`The full conversation has not loaded yet.`);
          messages.push(
            (item.type === "user_message" ? gt`You` : gt`Assistant`) + " · " + item.text,
            ...(item.attachments ?? []).map((a) => a.name),
          );
        }
        const files = new Set(
          overview.events.flatMap((e) =>
            e.output && e.nodeIds.includes(n.id) ? [e.output.path] : [],
          ),
        );
        const heading = ["## " + n.label, ...files].join("\n");
        parts.push([heading, ...messages].join("\n\n"));
        history.push(
          {
            role: "user",
            text: heading,
            createdAt: records[0]?.createdAt ?? result.value.updatedAt,
          },
          ...records,
        );
      }
      return { text: parts.join("\n\n---\n\n"), history };
    },
    async combine(n: SpaceNode, title: string, history: ReturnType<typeof portableHistory>) {
      const source = threads.find((t) => t.id === n.threadId);
      if (!source) throw new Error(missing);
      const threadId = newThreadId();
      const result = await create({
        environmentId,
        input: {
          type: "thread.create",
          commandId: CommandId.make(randomUUID()),
          createdBy: "user",
          creationSource: "web",
          threadId,
          projectId: source.projectId,
          title,
          titleRenamed: true,
          modelSelection: source.modelSelection,
          interactionMode: source.interactionMode,
          runtimeMode: source.runtimeMode,
          branch: null,
          worktreePath: null,
          pacHistory: await copyHistoryAttachments(history, (file) =>
            copyFile(file, environmentId, environmentId),
          ),
        },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      open({
        ...n,
        id: "session:" + threadId,
        threadId,
        sessionRootId: "session:" + threadId,
        label: title,
      });
    },
    appendDraft(n: SpaceNode, body: string) {
      const target = ref(n);
      const store = useComposerDraftStore.getState();
      const previous = store.getComposerDraft(target)?.prompt;
      store.setPrompt(target, [previous, body].filter(Boolean).join("\n\n"));
      open(n);
    },
  };
}
