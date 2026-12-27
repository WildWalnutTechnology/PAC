import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";
import { useMarkThreadVisited } from "~/hooks/useThreadActions";
import { useThreadTodoStore } from "~/threadTodoStore";
import type { PacApi } from "../api";
import { openBotSession } from "../bots/botSession";
import { createBotActivityHook } from "../bots/homeActivity";
import { phoneBotLink } from "../bots/phoneBotNavigation";
import {
  pacProjectKey,
  pacThreadActivityMs,
  pacThreadKey,
  type PacThreadStatus,
} from "../shell/workspaceSidebar.logic";
import { phoneBotActivity, type PhoneBot } from "./botActivity";
import { completedRunAt, taskWeek, type WorkResult } from "./phoneTaskWeek";
import { taskGroup, type TaskGroup } from "./taskGroups";
import type { WorkPanel } from "./PhoneWorkActivity";

export const usePhoneBotActivity = createBotActivityHook(phoneBotActivity);

export interface TaskRow {
  key: string;
  icon: "work" | "chats" | "assistants";
  group: TaskGroup | "completed";
  title: string;
  source: string;
  time: number;
  state: PacThreadStatus | "attention" | "review" | "completed";
  unread?: boolean;
  background?: readonly { id: string; description: string }[];
  open: () => void;
}

export type TaskReadTarget =
  | {
      readonly kind: "thread";
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly visitedAt: string;
    }
  | { readonly kind: "bot"; readonly botId: string; readonly threadId: string };

export type TaskSource = Pick<
  WorkPanel,
  "projects" | "threads" | "scratchProjectKeys" | "resolveStatus" | "nowMs"
> & { onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void };

/** The overview and Today must agree on active work, unread results and the original route. */
export function usePhoneTaskFeed(
  panel: TaskSource,
  bots: readonly PhoneBot[] | null,
  current: EnvironmentId | undefined,
  fromTasks = false,
) {
  const gt = useGT();
  const router = useRouter();
  const recent: TaskRow[] = [];
  const todo = useThreadTodoStore((state) => state.todoThreadKeys);
  const projects = new Map(
    panel.projects
      .filter((p) => p.environmentId === current && !p.archivedAt)
      .map((p) => [p.id, p]),
  );
  const results: WorkResult[] = [];
  const rows: TaskRow[] = [];
  const unreadTargets: TaskReadTarget[] = [];
  for (const thread of panel.threads) {
    if (thread.environmentId !== current || thread.archivedAt) continue;
    if (thread.lineage.relationshipToParent === "subagent") continue;
    const project = projects.get(thread.projectId);
    if (!project) continue;
    const key = pacThreadKey(thread);
    const status = panel.resolveStatus(thread);
    const at = completedRunAt(thread);
    if (at !== null) results.push({ at, review: status === "done" });
    const stage = taskGroup(status);
    const marked = stage !== "running" && !!todo[key];
    const group = marked ? "attention" : stage;
    if (!group && !at) continue;
    const unread = status === "done";
    if (unread) {
      const completedAt = thread.latestRun?.completedAt ?? thread.updatedAt;
      const visitedAt =
        Date.parse(thread.updatedAt) > Date.parse(completedAt) ? thread.updatedAt : completedAt;
      unreadTargets.push({
        kind: "thread",
        environmentId: thread.environmentId,
        threadId: thread.id,
        visitedAt,
      });
    }
    const chat = panel.scratchProjectKeys.has(pacProjectKey(project));
    const background = thread.pendingBackgroundTasks
      ?.filter((task) => !isPullRequestWatchTask(task) && task.kind !== "subagent")
      .map((task) => ({
        id: task.taskId,
        description:
          task.description?.trim() ||
          (task.kind === "command"
            ? gt`Command`
            : task.kind === "monitor"
              ? gt`Monitor`
              : gt`Task`),
      }));
    (group ? rows : recent).push({
      key,
      group: group ?? "completed",
      state: !group ? "completed" : marked && stage !== "attention" ? "attention" : status,
      ...(unread ? { unread: true } : {}),
      ...(background?.length ? { background } : {}),
      icon: chat ? "chats" : "work",
      title: thread.title.trim() || gt`New chat`,
      source: chat ? gt({ context: "PAC phone tab: conversations" })`Chats` : project.title,
      time: group ? pacThreadActivityMs(thread) : (at ?? 0),
      open: () => panel.onOpenThread(thread.environmentId, thread.id),
    });
  }
  for (const bot of bots ?? []) {
    for (const thread of bot.threads) {
      const group = thread.review ? "review" : thread.state;
      // Idle bot conversations may have turns. Only a recorded close or an unread result qualifies.
      if (group === "review") {
        const at = thread.reviewAt ?? thread.closedAt;
        if (at) results.push({ at, review: true });
      } else if (group === "completed" && thread.closedAt) {
        results.push({ at: thread.closedAt, review: false });
      }
      if (!group || (group === "completed" && !thread.closedAt)) continue;
      const unread = group === "review";
      if (unread) unreadTargets.push({ kind: "bot", botId: bot.botId, threadId: thread.id });
      (group === "completed" ? recent : rows).push({
        key: "bot:" + thread.path,
        group,
        state: group,
        ...(unread ? { unread: true } : {}),
        icon: "assistants",
        title: thread.title || bot.name,
        source: thread.title ? bot.name : (thread.project ?? gt`BOTS`),
        time: group === "completed" ? (thread.closedAt ?? thread.at) : thread.at,
        open: () => void router.navigate(phoneBotLink(current, thread.path, bot.name, fromTasks)),
      });
    }
  }
  rows.sort((a, b) => b.time - a.time);
  recent.sort((a, b) => b.time - a.time);
  return {
    rows,
    recent,
    week: taskWeek(panel.nowMs, results),
    available: projects.size > 0 || !!bots?.length,
    unreadCount: unreadTargets.length,
    unreadTargets,
  };
}

export function useMarkAllTasksRead(targets: readonly TaskReadTarget[], api: PacApi | null) {
  const markVisited = useMarkThreadVisited();
  const [marking, setMarking] = useState(false);
  const markAllRead = () => {
    if (marking || !targets.length) return;
    const bots: { botId: string; threadId: string }[] = [];
    for (const target of targets) {
      if (target.kind === "thread") {
        markVisited(scopeThreadRef(target.environmentId, target.threadId), target.visitedAt);
      } else {
        bots.push(target);
      }
    }
    if (!api || !bots.length) return;
    setMarking(true);
    const signal = AbortSignal.timeout(30_000);
    void openBotSession(api, signal)
      .then(async (session) => {
        if (!/^\/pac\/omb\/~s\/[\w-]+\/$/.test(session.path)) return;
        await Promise.all(
          bots.map((bot) =>
            api.post(
              `${session.path}api/bots/${encodeURIComponent(bot.botId)}/read`,
              { threadId: bot.threadId },
              { signal },
            ),
          ),
        );
      })
      .catch(() => undefined)
      .finally(() => setMarking(false));
  };
  return { markAllRead, marking };
}
