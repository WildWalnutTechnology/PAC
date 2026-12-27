import { avatarForStyle } from "@pac/mascot";
import { useIs3DTheme } from "../themes/themeStore";
import { useHomeLooks } from "../bots/useHomeLooks";
import { DesktopNotchBotPoseSchema } from "@t3tools/pac-bridge";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useState } from "react";
import type { PacApi } from "../api";
import { useLiveBotRoster, type BotRosterItem } from "../bots/botRoster";
import { openBotSession } from "../bots/botSession";
import {
  avatarOf,
  createBotActivityHook,
  type HomeActivity,
  type Activity,
} from "../bots/homeActivity";
import type { Live } from "./NotchPresenter";

export type { HomeActivity } from "../bots/homeActivity";

// OpenMausBot replaces an unnamed main thread's title with a fixed sentinel on the wire.
const PLACEHOLDER_TITLES = new Set(["Main", "New thread", "New task", "Shared chat"]);

const active = (task: Activity) =>
  task.activity === "working" ||
  task.activity === "waiting-on-you" ||
  (!task.activity && task.busy);

export function explicitTaskTitle(title: string | undefined): string | undefined {
  const trimmed = title?.trim();
  if (!trimmed || PLACEHOLDER_TITLES.has(trimmed)) return undefined;
  return trimmed.slice(0, 160);
}

export interface BotThreadMessage {
  readonly role?: string;
  readonly kind?: string;
  readonly text?: string;
  readonly routineRun?: { readonly name?: string };
  readonly attachments?: ReadonlyArray<{
    readonly kind?: string;
    readonly text?: string;
    readonly name?: string;
  }>;
}

export function taskTitleFromMessages(
  messages: ReadonlyArray<BotThreadMessage>,
): string | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg) continue;
    if (msg.role === "user") {
      const raw =
        msg.text ||
        msg.attachments?.find((attachment) => attachment.kind === "audio" && attachment.text)
          ?.text ||
        msg.attachments?.find((attachment) => attachment.name)?.name;
      const line = raw
        ?.split(/\r?\n/u)
        .map((part) => part.trim())
        .find(Boolean)
        ?.replace(/\s+/gu, " ");
      if (line && !PLACEHOLDER_TITLES.has(line)) return line.slice(0, 160);
    }
    if (msg.kind === "routine.run" && msg.routineRun?.name?.trim()) {
      return msg.routineRun.name.trim().slice(0, 160);
    }
  }
  return undefined;
}

type NotchRun = Live["runs"][number] & {
  path: string;
  threadId: string;
  updatedAt?: number;
  placeholderTitle?: boolean;
  botRole?: string;
};

export function notchRuns(bots: readonly HomeActivity[]) {
  const runs: NotchRun[] = [];
  const completed = new Map<string, string>();
  const avatars = new Map<string, string>();
  for (const bot of bots) {
    if (bot.hidden || bot.archived || !bot.id) continue;
    avatars.set(bot.id, avatarOf(bot));
    const tasks = (bot.tasks ?? []).filter((t) => !t.archivedAt);
    const work = tasks.filter(active);
    if (!work.length && active(bot) && !bot.tasks?.length) work.push(bot);
    for (const task of tasks) {
      if (task.activity === "idle" && task.updatedAt)
        completed.set(JSON.stringify([bot.id, task.threadId]), String(task.updatedAt));
    }
    const botRole = bot.title?.trim();
    for (const task of work) {
      if (!task.threadId) continue;
      const explicit = task === bot ? undefined : explicitTaskTitle(task.title);
      runs.push({
        id: JSON.stringify([bot.id, task.threadId]),
        botId: bot.id,
        name: bot.name,
        avatar: avatarOf(bot),
        title: (explicit || bot.name).slice(0, 160),
        waiting: task.activity === "waiting-on-you" ? "approval" : "working",
        path: "active/" + encodeURIComponent(bot.id) + "/" + encodeURIComponent(task.threadId),
        threadId: task.threadId,
        ...(task.updatedAt !== undefined ? { updatedAt: task.updatedAt } : {}),
        ...(!explicit ? { placeholderTitle: true } : {}),
        ...(botRole ? { botRole } : {}),
      });
    }
  }
  return { runs, completed, avatars };
}

const isWorkPose = Schema.is(DesktopNotchBotPoseSchema);

// One roster row represents one conversation, even when a Bot has several in flight.
export function withBotPoses(
  runs: ReturnType<typeof notchRuns>["runs"],
  roster: readonly BotRosterItem[],
  threadTitles?: ReadonlyMap<string, string>,
): Live["runs"] {
  const rows = new Map(roster.filter((item) => item.kind === "bot").map((item) => [item.id, item]));
  const working = new Map<string, number>();
  for (const run of runs) {
    if (run.waiting === "working") working.set(run.botId, (working.get(run.botId) ?? 0) + 1);
  }
  return runs.map(
    ({
      path: _path,
      threadId: _threadId,
      updatedAt: _updatedAt,
      placeholderTitle,
      botRole,
      ...run
    }) => {
      const row = rows.get(run.botId);
      const matches =
        row !== undefined &&
        (typeof row.poseThreadId === "string"
          ? run.id === JSON.stringify([run.botId, row.poseThreadId])
          : working.get(run.botId) === 1);
      const pose =
        matches && run.waiting === "working" && isWorkPose(row.pose) ? row.pose : undefined;
      let title = run.title;
      if (placeholderTitle) {
        const fetched = threadTitles?.get(run.id);
        const livePreview =
          matches && row.busy && row.preview ? explicitTaskTitle(row.preview) : undefined;
        const usablePreview = livePreview && livePreview !== botRole ? livePreview : undefined;
        title = fetched ?? usablePreview ?? run.title;
      }
      return { ...run, title, ...(pose ? { pose } : {}) };
    },
  );
}

const useLiveRuns = createBotActivityHook(notchRuns);
const emptyRuns = notchRuns([]);

function usePlaceholderRunTitles(api: PacApi | null, runs: readonly NotchRun[]) {
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(() => new Map());
  const sessionPathRef = useRef<{ api: PacApi; path: string } | null>(null);
  const fetchedRef = useRef<Map<string, number>>(new Map());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the running thread's latest prompt from OpenMausBot when its wire title is a placeholder
  useEffect(() => {
    const activeIds = new Set(runs.filter((run) => run.placeholderTitle).map((run) => run.id));
    for (const id of fetchedRef.current.keys()) {
      if (!activeIds.has(id)) fetchedRef.current.delete(id);
    }
    if (!api || activeIds.size === 0) return;
    const pending = runs.filter(
      (run) => run.placeholderTitle && fetchedRef.current.get(run.id) !== (run.updatedAt ?? -1),
    );
    if (pending.length === 0) return;

    const controller = new AbortController();
    const signal = controller.signal;
    void (async () => {
      let sessionPath = sessionPathRef.current?.api === api ? sessionPathRef.current.path : null;
      if (!sessionPath) {
        const opened = await openBotSession(api, signal).catch(() => null);
        if (!opened || signal.aborted || !/^\/pac\/omb\/~s\/[\w-]+\/$/.test(opened.path)) return;
        sessionPath = opened.path;
        sessionPathRef.current = { api, path: sessionPath };
      }
      for (const run of pending) {
        if (signal.aborted) return;
        const stamp = run.updatedAt ?? -1;
        fetchedRef.current.set(run.id, stamp);
        try {
          const page = await api.get<{ messages?: BotThreadMessage[] }>(
            sessionPath + "api/threads/" + encodeURIComponent(run.threadId) + "/messages",
            { query: { limit: 12 }, signal },
          );
          if (signal.aborted) return;
          const resolved = taskTitleFromMessages(page.messages ?? []);
          if (!resolved) continue;
          setTitles((previous) => {
            if (previous.get(run.id) === resolved) return previous;
            const next = new Map<string, string>();
            for (const [id, value] of previous) {
              if (activeIds.has(id)) next.set(id, value);
            }
            next.set(run.id, resolved);
            return next;
          });
        } catch (error) {
          fetchedRef.current.delete(run.id);
          if (
            typeof error === "object" &&
            error !== null &&
            "status" in error &&
            error.status === 401
          ) {
            sessionPathRef.current = null;
            return;
          }
        }
      }
    })();
    return () => controller.abort();
  }, [api, runs]);

  return titles;
}

export function useNotchBots(api: PacApi | null) {
  const activity = useLiveRuns(api) ?? emptyRuns;
  const roster = useLiveBotRoster(activity.runs.length && api ? api.connection.baseUrl : null);
  const style = useIs3DTheme() ? "3d" : "card";
  const looks = useHomeLooks(api);
  const avatars = new Map(activity.avatars);
  for (const [id, spec] of looks) avatars.set(id, spec);
  for (const [id, spec] of avatars) avatars.set(id, avatarForStyle(style, id, spec));
  const threadTitles = usePlaceholderRunTitles(api, activity.runs);
  const liveRuns = withBotPoses(activity.runs, roster, threadTitles).map((run) => ({
    ...run,
    avatar: avatars.get(run.botId) ?? avatarForStyle(style, run.botId, run.avatar),
  }));
  return { ...activity, avatars, liveRuns };
}
