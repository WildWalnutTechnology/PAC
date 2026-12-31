import {
  isGroupContinuation,
  leadingBotMentions,
  runningActionOf,
  smartGroupRecipients,
} from "@t3tools/pac-contracts";
import type {
  BotEventCardData,
  Channel,
  DelegationCardData,
  HandoffCardData,
} from "@t3tools/pac-contracts";
import { formatFixed } from "~/lib/formatBytes";
import { isBotProjectRoot } from "./botProjects.logic";
/**
 * The Bot page without React: grouping and search, the conversation timeline, the run banner,
 * schedules in words, and which avatar state goes where. Components translate the kinds.
 */
import type {
  ApprovalCardData,
  Attachment,
  Bot,
  BotEvent,
  BotFollowUp,
  Task,
  TaskLimits,
  BotStatus,
  ChannelMessage,
  Delivery,
  DocumentCardData,
  ImConnection,
  ImConnectionCreate,
  ImKind,
  IngressStatus,
  PersonaCardData,
  ProgressCardData,
  SkillProposalCardData,
} from "@t3tools/pac-contracts";
import { compareDisplayNames } from "../messages";

/** routine / engineering / external, a label of your own, or "other" for none. */
export type BotGroupKey = string;
export const OTHER_GROUP = "other";
const BUILT_IN_ORDER = ["routine", "engineering", "external"];

export interface BotGroupSection {
  readonly key: BotGroupKey;
  readonly builtIn: boolean;
  readonly bots: ReadonlyArray<Bot>;
}

export type BotSidebarEntry =
  | {
      readonly kind: "channel";
      readonly key: string;
      readonly channel: Channel;
      readonly createdAt: string;
    }
  | {
      readonly kind: "bot";
      readonly key: string;
      readonly bot: Bot;
      readonly createdAt: string;
    };

export interface BotSidebarProjectInput {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
}

export interface BotProjectBucket {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly entries: ReadonlyArray<BotSidebarEntry>;
}

export interface BotProjectSidebarView {
  readonly projects: ReadonlyArray<BotProjectBucket>;
  readonly unarchived: ReadonlyArray<BotSidebarEntry>;
}

const normalizeProjectKey = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/u, "");

function sortSidebarEntries(entries: readonly BotSidebarEntry[]): BotSidebarEntry[] {
  return entries.toSorted((a, b) => {
    const aCreating = a.kind === "bot" && a.bot.botId.startsWith("creating-");
    const bCreating = b.kind === "bot" && b.bot.botId.startsWith("creating-");
    if (aCreating !== bCreating) return aCreating ? -1 : 1;
    return (b.createdAt ?? "").localeCompare(a.createdAt ?? "");
  });
}

/**
 * Organizes both single Bots and Group Chats strictly by bound Project (`项目`), with everything
 * unbound placed together under `未归档` (`unarchived`).
 */
export function groupSidebarByProject(
  bots: ReadonlyArray<Bot>,
  channels: ReadonlyArray<Channel>,
  projects: ReadonlyArray<BotSidebarProjectInput>,
  query = "",
): BotProjectSidebarView {
  const needle = query.trim().toLowerCase();
  const matchedBots = needle
    ? bots.filter((bot) =>
        [bot.name, bot.role, bot.activity?.lastMessage?.body ?? ""].some((text) =>
          text.toLowerCase().includes(needle),
        ),
      )
    : bots;
  const matchedChannels = needle
    ? channels.filter(
        (channel) =>
          channel.title.toLowerCase().includes(needle) ||
          channel.botIds.some((id) =>
            bots
              .find((b) => b.botId === id)
              ?.name.toLowerCase()
              .includes(needle),
          ),
      )
    : channels;

  const byRoot = new Map<string, { rawRoot: string; entries: BotSidebarEntry[] }>();
  const unarchived: BotSidebarEntry[] = [];

  for (const channel of matchedChannels) {
    const entry: BotSidebarEntry = {
      kind: "channel",
      key: `channel:${channel.channelId}`,
      channel,
      createdAt: channel.createdAt,
    };
    const raw = channel.projectPath?.trim() ?? "";
    if (!raw) {
      unarchived.push(entry);
      continue;
    }
    const key = normalizeProjectKey(raw);
    const bucket = byRoot.get(key);
    if (bucket) bucket.entries.push(entry);
    else byRoot.set(key, { rawRoot: raw, entries: [entry] });
  }

  for (const bot of matchedBots) {
    const entry: BotSidebarEntry = {
      kind: "bot",
      key: bot.botId,
      bot,
      createdAt: bot.createdAt,
    };
    const raw = bot.defaultProjectPath?.trim() ?? "";
    if (!raw || isBotProjectRoot(raw)) {
      unarchived.push(entry);
      continue;
    }
    const key = normalizeProjectKey(raw);
    const bucket = byRoot.get(key);
    if (bucket) bucket.entries.push(entry);
    else byRoot.set(key, { rawRoot: raw, entries: [entry] });
  }

  const seenRoots = new Set<string>();
  const projectBuckets: BotProjectBucket[] = [];

  for (const project of projects) {
    const rootKey = normalizeProjectKey(project.workspaceRoot);
    if (!rootKey || seenRoots.has(rootKey)) continue;
    seenRoots.add(rootKey);
    const found = byRoot.get(rootKey);
    const entries = sortSidebarEntries(found?.entries ?? []);
    if (needle && entries.length === 0 && !project.title.toLowerCase().includes(needle)) {
      continue;
    }
    projectBuckets.push({
      id: project.id,
      title: project.title,
      workspaceRoot: project.workspaceRoot,
      entries,
    });
  }

  for (const [rootKey, { rawRoot, entries }] of byRoot) {
    if (seenRoots.has(rootKey)) continue;
    seenRoots.add(rootKey);
    const title = rawRoot.split(/[\\/]/).filter(Boolean).pop() ?? rawRoot;
    projectBuckets.push({
      id: rootKey,
      title,
      workspaceRoot: rawRoot,
      entries: sortSidebarEntries(entries),
    });
  }

  return {
    projects: projectBuckets,
    unarchived: sortSidebarEntries(unarchived),
  };
}
export function groupBots(bots: ReadonlyArray<Bot>, query = ""): BotGroupSection[] {
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? bots.filter((bot) =>
        [bot.name, bot.role, bot.activity?.lastMessage?.body ?? ""].some((text) =>
          text.toLowerCase().includes(needle),
        ),
      )
    : bots;
  const byGroup = new Map<string, Bot[]>();
  for (const bot of matches) {
    const key = bot.group?.trim() || OTHER_GROUP;
    byGroup.set(key, [...(byGroup.get(key) ?? []), bot]);
  }
  const custom = [...byGroup.keys()]
    .filter((key) => !BUILT_IN_ORDER.includes(key) && key !== OTHER_GROUP)
    .toSorted(compareDisplayNames);
  return [...BUILT_IN_ORDER, ...custom, OTHER_GROUP].flatMap((key) => {
    const list = byGroup.get(key);
    if (!list?.length) return [];
    const sorted = list.toSorted((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
    return [{ key, builtIn: key !== OTHER_GROUP && BUILT_IN_ORDER.includes(key), bots: sorted }];
  });
}

export function botStatus(bot: Bot): BotStatus {
  return bot.paused ? "paused" : (bot.activity?.status ?? "idle");
}

/** Older ACO versions expose progress cards but only a coarse list status. */
export function withConversationAction(
  listed: Bot,
  deliveries: readonly Delivery[],
  messages: readonly ChannelMessage[],
): Bot {
  // A member can be working in a group while its private chat is idle.
  const activity = listed.activity;
  let bot = listed;
  if (activity?.hasDirectRun === false && activity.status === "running") {
    const { runningAction: _runningAction, ...rest } = activity;
    bot = { ...listed, activity: { ...rest, status: "idle" } };
  }
  if (bot.paused || bot.activity?.status === "waiting" || bot.activity?.status === "paused")
    return bot;
  const delivery = deliveries.findLast(
    (d) =>
      d.botId === bot.botId && (visibleDeliveryStatus(d) === "running" || d.status === "starting"),
  );
  if (!delivery) {
    if (
      (!bot.activity || bot.activity.status === "idle" || bot.activity.status === "error") &&
      deliveries.some((d) => d.botId === bot.botId && visibleDeliveryStatus(d) === "queued")
    ) {
      return {
        ...bot,
        activity: {
          ...bot.activity,
          status: "idle",
          queued: Math.max(1, bot.activity?.queued ?? 0),
        },
      };
    }
    const latest = deliveries.findLast((d) => d.botId === bot.botId);
    if (
      bot.activity?.status === "idle" &&
      latest?.status === "completed" &&
      (!bot.activity.lastCompletedAt || latest.updatedAt > bot.activity.lastCompletedAt)
    ) {
      return { ...bot, activity: { ...bot.activity, lastCompletedAt: latest.updatedAt } };
    }
    return bot;
  }
  const card = messages.findLast(
    (m) =>
      m.card?.kind === "progress" &&
      deliveryForReply(m, deliveries)?.deliveryId === delivery.deliveryId,
  )?.card;
  return {
    ...bot,
    activity: {
      queued: 0,
      ...bot.activity,
      status: "running",
      runningAction: card
        ? runningActionOf(card.data as ProgressCardData)
        : (bot.activity?.runningAction ?? "thinking"),
    },
  };
}

/** Mascot state for a bot (BotAvatar): what it is doing right now. */
export function buddyStatusOf(bot: Bot): string {
  switch (botStatus(bot)) {
    case "running":
      return bot.activity?.runningAction ?? "thinking";
    case "waiting":
      return "needYou";
    case "error":
      return "error";
    case "paused":
      return "offline";
    default:
      return (bot.activity?.queued ?? 0) > 0 ? "thinking" : "idle";
  }
}

/** A message's text on one line, for the list. */
export function oneLine(text: string, max = 60): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export type CronPlan =
  | { readonly kind: "daily"; readonly time: string }
  | { readonly kind: "weekdays"; readonly time: string }
  | { readonly kind: "weekly"; readonly weekday: number; readonly time: string }
  | { readonly kind: "monthly"; readonly day: number; readonly time: string }
  | { readonly kind: "every-minutes"; readonly every: number }
  | { readonly kind: "hourly"; readonly minute: number }
  | { readonly kind: "custom"; readonly cron: string };

const pad = (n: number) => String(n).padStart(2, "0");
const isInt = (value: string | undefined) => value !== undefined && /^\d+$/.test(value);

/** The common cron shapes in words; anything else stays a cron line. */
export function describeCron(cron: string): CronPlan {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return { kind: "custom", cron };
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  const everyMinutes = /^\*\/(\d+)$/.exec(minute);
  if (everyMinutes && hour === "*" && dom === "*" && month === "*" && dow === "*")
    return { kind: "every-minutes", every: Number(everyMinutes[1]) };
  if (isInt(minute) && hour === "*" && dom === "*" && month === "*" && dow === "*")
    return { kind: "hourly", minute: Number(minute) };
  if (!isInt(minute) || !isInt(hour) || month !== "*") return { kind: "custom", cron };
  const time = `${pad(Number(hour))}:${pad(Number(minute))}`;
  if (dom === "*" && dow === "*") return { kind: "daily", time };
  if (dom === "*" && dow === "1-5") return { kind: "weekdays", time };
  if (dom === "*" && /^[0-7]$/.test(dow)) return { kind: "weekly", weekday: Number(dow) % 7, time };
  if (isInt(dom) && dow === "*") return { kind: "monthly", day: Number(dom), time };
  return { kind: "custom", cron };
}

/** The schedule editor's choices back to cron. */
export function cronFromPlan(
  plan: "daily" | "weekdays" | "weekly",
  time: string,
  weekday = 1,
): string {
  const [h = "9", m = "0"] = time.split(":");
  const hour = Math.min(23, Math.max(0, Number(h) || 0));
  const minute = Math.min(59, Math.max(0, Number(m) || 0));
  const dow = plan === "weekdays" ? "1-5" : plan === "weekly" ? String(weekday) : "*";
  return `${minute} ${hour} * * ${dow}`;
}

/** Five cron fields (minute hour day month weekday) of the characters cron uses; the runtime checks the rest. */
export function looksLikeCron(text: string): boolean {
  const fields = text.trim().split(/\s+/);
  return fields.length === 5 && fields.every((field) => /^[\d*,/-]+$/.test(field));
}

/** "11-17 09:00" (local time), as the design's 下次运行. */
export function shortDateTime(iso: string): string {
  const date = new Date(iso);
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** "2026-11-16 09:00" (local time). */
export function fullDateTime(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${shortDateTime(iso)}`;
}

export function sameLocalDay(a: string, b: Date): boolean {
  const date = new Date(a);
  return (
    date.getFullYear() === b.getFullYear() &&
    date.getMonth() === b.getMonth() &&
    date.getDate() === b.getDate()
  );
}

/** "2.1 KB" */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${formatFixed(bytes / 1024, 1)} KB`;
  return `${formatFixed(bytes / 1024 / 1024, 1)} MB`;
}

/** The folder part of a home-relative path ("Documents/日报/a.md" -> "Documents/日报"). */
export function folderOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

export type TimelineItem =
  | {
      readonly kind: "handoff";
      readonly key: string;
      readonly message: ChannelMessage;
      readonly data: HandoffCardData;
    }
  | {
      readonly kind: "delegation";
      readonly key: string;
      readonly message: ChannelMessage;
      readonly data: DelegationCardData;
    }
  | {
      readonly kind: "bot_event";
      readonly key: string;
      readonly message: ChannelMessage;
      readonly data: BotEventCardData;
    }
  | {
      readonly kind: "continuation" | "superseded";
      readonly key: string;
      readonly message: ChannelMessage;
    }
  | {
      readonly kind: "separator";
      readonly key: string;
      readonly at: string;
      readonly today: boolean;
      /** What started the run below it. */
      readonly cause: "schedule" | "webhook" | null;
    }
  | {
      /** A scheduled or webhook run that ended with nothing new: no prompt, steps or reply. */
      readonly kind: "quiet_run";
      readonly key: string;
      readonly message: ChannelMessage;
      readonly cause: "schedule" | "webhook";
      readonly deliveryId: string;
    }
  | { readonly kind: "user"; readonly key: string; readonly message: ChannelMessage }
  | { readonly kind: "bot"; readonly key: string; readonly message: ChannelMessage }
  | { readonly kind: "system"; readonly key: string; readonly message: ChannelMessage }
  | {
      readonly kind: "progress";
      readonly key: string;
      readonly message: ChannelMessage;
      readonly data: ProgressCardData;
    }
  | {
      readonly kind: "approval";
      readonly key: string;
      readonly message: ChannelMessage;
      readonly data: ApprovalCardData;
    }
  | {
      readonly kind: "persona";
      readonly key: string;
      readonly message: ChannelMessage;
      readonly data: PersonaCardData;
    }
  | {
      readonly kind: "document";
      readonly key: string;
      readonly message: ChannelMessage;
      readonly data: DocumentCardData;
    }
  | {
      readonly kind: "skill_proposal";
      readonly key: string;
      readonly message: ChannelMessage;
      readonly data: SkillProposalCardData;
    };

/** A trigger's message: the system sender is the trigger itself (`trg_…`). */
const triggerCause = (message: ChannelMessage): "schedule" | "webhook" | null =>
  message.sender.kind === "system" && message.sender.id.startsWith("trg_")
    ? message.sender.label === "Webhook"
      ? "webhook"
      : "schedule"
    : null;

/**
 * Messages to what the conversation draws: a date line where the day changes and before each
 * scheduled or webhook run (whose prompt is not shown), bubbles, and cards.
 */
export function buildTimeline(messages: ReadonlyArray<ChannelMessage>, now: Date): TimelineItem[] {
  const items: TimelineItem[] = [];
  let previousAt: string | undefined;
  // Quiet runs keep one line; their progress cards go with them.
  const quiet = new Set(
    messages.flatMap((message) =>
      message.card?.kind === "quiet_run" && triggerCause(message) !== null
        ? [message.messageId]
        : [],
    ),
  );
  for (const message of messages) {
    const cause = triggerCause(message);
    if (cause !== null && quiet.has(message.messageId)) {
      items.push({
        kind: "quiet_run",
        key: message.messageId,
        message,
        cause,
        deliveryId: (message.card!.data as { deliveryId: string }).deliveryId,
      });
      continue;
    }
    if (message.card?.kind === "progress" && message.replyTo && quiet.has(message.replyTo))
      continue;
    if (
      cause !== null ||
      !previousAt ||
      new Date(message.createdAt).toDateString() !== new Date(previousAt).toDateString() ||
      Date.parse(message.createdAt) - Date.parse(previousAt) > 60 * 60_000
    ) {
      items.push({
        kind: "separator",
        key: `sep:${message.messageId}`,
        at: message.createdAt,
        today: sameLocalDay(message.createdAt, now),
        cause,
      });
    }
    previousAt = message.createdAt;
    if (cause !== null) continue;
    const key = message.messageId;
    const card = message.card;
    if (card?.kind === "progress")
      items.push({ kind: "progress", key, message, data: card.data as ProgressCardData });
    else if (card?.kind === "approval")
      items.push({ kind: "approval", key, message, data: card.data as ApprovalCardData });
    else if (card?.kind === "persona")
      items.push({ kind: "persona", key, message, data: card.data as PersonaCardData });
    else if (card?.kind === "document")
      items.push({ kind: "document", key, message, data: card.data as DocumentCardData });
    else if (card?.kind === "skill_proposal")
      items.push({
        kind: "skill_proposal",
        key,
        message,
        data: card.data as SkillProposalCardData,
      });
    else if (card?.kind === "handoff")
      items.push({ kind: "handoff", key, message, data: card.data as HandoffCardData });
    else if (card?.kind === "delegation")
      items.push({ kind: "delegation", key, message, data: card.data as DelegationCardData });
    else if (card?.kind === "bot_event")
      items.push({ kind: "bot_event", key, message, data: card.data as BotEventCardData });
    else if (card?.kind === "superseded" || card?.kind === "continuation")
      items.push({ kind: card.kind, key, message });
    else if (message.sender.kind === "user") items.push({ kind: "user", key, message });
    else if (message.sender.kind === "bot") items.push({ kind: "bot", key, message });
    else items.push({ kind: "system", key, message });
  }
  return items;
}

/** A finished run's thoughts and tool steps, drawn with the reply that ended the run. */
export interface RunSteps {
  readonly message: ChannelMessage;
  readonly data: ProgressCardData;
}

const runIdOf = (message: ChannelMessage, deliveries: readonly Delivery[]) =>
  message.deliveryId ??
  message.threadRef?.deliveryId ??
  deliveryForReply(message, deliveries)?.deliveryId;

/**
 * Steps stay out of the way, as OpenBot shows them: a finished run's progress card leaves the
 * timeline and goes with the last reply of the same run ("3 steps · 2m" beside the reply). A card
 * whose run is still going, or that ended without a reply, stays in place.
 */
export function foldRunSteps(
  items: ReadonlyArray<TimelineItem>,
  deliveries: readonly Delivery[],
): { readonly items: TimelineItem[]; readonly steps: ReadonlyMap<string, RunSteps> } {
  const lastReply = new Map<string, string>();
  for (const item of items) {
    if (item.kind !== "bot") continue;
    const run = runIdOf(item.message, deliveries);
    if (run) lastReply.set(run, item.key);
  }
  const steps = new Map<string, RunSteps>();
  const kept: TimelineItem[] = [];
  for (const item of items) {
    if (item.kind === "progress") {
      const run = runIdOf(item.message, deliveries);
      const delivery = run ? deliveries.find((entry) => entry.deliveryId === run) : undefined;
      const going =
        progressStateOf(item.message, item.data) === "running" &&
        (delivery === undefined || ACTIVE_RUN.has(delivery.status));
      const reply = run ? lastReply.get(run) : undefined;
      if (!going && reply && !steps.has(reply)) {
        steps.set(reply, { message: item.message, data: item.data });
        continue;
      }
    }
    kept.push(item);
  }
  return { items: kept, steps };
}

export function sameMessageGroup(previous: TimelineItem | undefined, item: TimelineItem): boolean {
  return (
    (item.kind === "user" || item.kind === "bot") &&
    previous?.kind === item.kind &&
    previous.message.sender.id === item.message.sender.id &&
    Math.abs(Date.parse(item.message.createdAt) - Date.parse(previous.message.createdAt)) <=
      5 * 60_000
  );
}

export function groupTimeline(items: ReadonlyArray<TimelineItem>): TimelineItem[][] {
  const groups: TimelineItem[][] = [];
  for (const item of items) {
    const group = groups.at(-1);
    const previous = group?.at(-1);
    if (
      group &&
      ((previous?.kind === "delegation" &&
        item.kind === "delegation" &&
        previous.data.rootTaskId === item.data.rootTaskId) ||
        (previous?.kind === "quiet_run" && item.kind === "quiet_run"))
    )
      group.push(item);
    else groups.push([item]);
  }
  return groups;
}

/** Whether a progress card's run still goes; old cards only say it in their text. */
export type ProgressState = "running" | "done" | "stopped";

export function progressStateOf(message: ChannelMessage, data: ProgressCardData): ProgressState {
  if (data.state) return data.state;
  if (message.body.startsWith("正在做")) return "running";
  return message.body.startsWith("停下了") ? "stopped" : "done";
}

const ACTIVE_RUN = new Set(["queued", "starting", "running"]);

/** The scheduler reserves a slot while the server still has a previous run in this thread. */
export function visibleDeliveryStatus(delivery: Delivery) {
  return delivery.runQueued && delivery.status === "running" ? "queued" : delivery.status;
}

export function deliveryForReply(message: ChannelMessage, candidates: readonly Delivery[]) {
  if (message.sender.kind === "user") return undefined;
  const deliveryId = message.deliveryId ?? message.threadRef?.deliveryId;
  if (deliveryId) return candidates.find((delivery) => delivery.deliveryId === deliveryId);
  if (!message.replyTo) return undefined;
  const matches = candidates.filter(
    (delivery) =>
      delivery.messageId === message.replyTo &&
      // A run that has not reported its thread yet still owns the reply (its progress card).
      (!message.threadRef?.threadId ||
        !delivery.threadId ||
        delivery.threadId === message.threadRef.threadId) &&
      (message.sender.kind !== "bot" || delivery.botId === message.sender.id),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/** Only this conversation's deliveries decide which work a person can interrupt or join. */
export function activeBotRuns(
  deliveries: readonly Delivery[],
  messages: readonly ChannelMessage[],
) {
  // A queued group hand-off can start the moment the previous worker stops. Keep it under
  // the same controls, while leaving the person's own queued messages in the editable queue.
  const active = deliveries.filter(
    (d) =>
      d.status === "running" ||
      d.status === "starting" ||
      (d.status === "queued" && d.kind === "conversation" && !!d.handoffFromBotId),
  );
  return active.map((delivery) => {
    const question = messages.find((message) => {
      if (message.card?.kind !== "approval") return false;
      const data = message.card.data as ApprovalCardData;
      return (
        data.status === "pending" &&
        (data.deliveryId
          ? data.deliveryId === delivery.deliveryId
          : !!delivery.threadId && data.threadId === delivery.threadId)
      );
    });
    const card = messages.findLast(
      (message) =>
        message.card?.kind === "progress" &&
        (message.deliveryId ?? message.threadRef?.deliveryId) === delivery.deliveryId,
    );
    const progress = card?.card?.data as ProgressCardData | undefined;
    const canJoin =
      delivery.status === "running" &&
      delivery.kind !== "trigger" &&
      !!delivery.threadId &&
      !delivery.cancelRequested &&
      !delivery.statusUnconfirmed &&
      !question &&
      !delivery.runQueued &&
      delivery.followUpMode === "steer";
    const waitingOn = question?.card
      ? (question.card.data as ApprovalCardData).requestKind === "user_input"
        ? ("question" as const)
        : ("approval" as const)
      : undefined;
    return { delivery, question, waitingOn, canJoin, progress };
  });
}

export type ActiveBotRun = ReturnType<typeof activeBotRuns>[number];

/**
 * Runs that go but have shown nothing yet (no progress card, reply or question): the page shows
 * the bot thinking for each, oldest first.
 */
export function quietRuns(
  deliveries: ReadonlyArray<Delivery>,
  messages: ReadonlyArray<ChannelMessage>,
): Delivery[] {
  const byMessage = new Map<string, Delivery[]>();
  for (const delivery of deliveries) {
    const list = byMessage.get(delivery.messageId);
    if (list) list.push(delivery);
    else byMessage.set(delivery.messageId, [delivery]);
  }
  const answered = new Set(
    messages.flatMap((message) => {
      if (!message.replyTo) return [];
      const delivery = deliveryForReply(message, byMessage.get(message.replyTo) ?? []);
      return delivery ? [delivery.deliveryId] : [];
    }),
  );
  const shown = new Set(messages.map((message) => message.messageId));
  return deliveries
    .filter(
      (delivery) =>
        ACTIVE_RUN.has(delivery.status) &&
        shown.has(delivery.messageId) &&
        !answered.has(delivery.deliveryId),
    )
    .toSorted((a, b) => (a.createdAt ?? a.updatedAt).localeCompare(b.createdAt ?? b.updatedAt));
}

/** Recipients known before the runtime accepts a group message. */
export function pendingRecipientIds(
  body: string,
  fallback: string,
  members: readonly Bot[] | undefined,
  reply: ChannelMessage | null,
  deliveries: readonly Delivery[],
  roots: readonly Pick<Task, "taskId" | "ownerBotId" | "revision">[],
): readonly string[] {
  if (!members) return [fallback];
  const mentioned = leadingBotMentions(body, members);
  if (typeof mentioned === "string") return [];
  if (mentioned.length) return mentioned;
  if (!reply) {
    if (isGroupContinuation(body)) return [];
    const smart = smartGroupRecipients(body, members);
    return smart.length ? smart : [fallback];
  }
  const id = reply.deliveryId ?? reply.threadRef?.deliveryId;
  const inChat = (run: Delivery) => !run.channelId || run.channelId === reply.channelId;
  const quoted = deliveries.filter(
    (d) => inChat(d) && (id ? d.deliveryId === id : d.messageId === reply.messageId),
  );
  const tasks = new Set(quoted.flatMap((run) => run.taskId ?? []));
  // ACO requires a mention for multiple tasks, even when they now have the same owner.
  if (tasks.size > 1) return [];
  const [taskId] = tasks;
  let recipient = reply.sender.kind === "bot" ? reply.sender.id : undefined;
  if (taskId) {
    const task = roots.find((entry) => entry.taskId === taskId);
    // Completed tasks fall out of the open roots. A handoff appends a delivery in the
    // same channel, and that change may also reach us before the refreshed task list.
    const latest = deliveries.findLast((d) => d.taskId === taskId && inChat(d));
    recipient =
      task && (task.revision ?? 0) >= (latest?.taskRevision ?? 0) ? task.ownerBotId : latest?.botId;
  } else if (!recipient && quoted.length === 1) {
    recipient = quoted[0]?.botId;
  }
  return recipient && members.some((member) => member.botId === recipient) ? [recipient] : [];
}

/** A message sent from this page, shown at once while the runtime takes it. */
export interface PendingSend {
  readonly localId: string;
  readonly recipientIds?: readonly string[];
  readonly reported?: boolean;
  readonly reply?: ChannelMessage;
  readonly recipientConflict?: boolean;
  readonly sourceEventKey?: string;
  readonly limits?: TaskLimits;
  readonly followUp?: BotFollowUp;
  readonly channelId: string;
  readonly body: string;
  readonly attachments: ReadonlyArray<Attachment>;
  /** Device time of the send (Date.now()). */
  readonly sentAtMs: number;
  /** The runtime's id, once the post answered. */
  readonly messageId: string | null;
  /** Why the post failed; the bubble then offers to send again. */
  readonly failed: string | null;
}

/** How long a sent message shows the bot thinking before the runtime reports a run for it. */
export const RUN_REPORT_WAIT_MS = 20_000;

export interface ThinkingLine {
  /** Stable across the hand-over from "just sent" to the reported run, so nothing remounts. */
  readonly key: string;
  readonly delivery: Delivery | null;
  readonly botId?: string;
  readonly sentAtMs?: number;
}

/**
 * The end of the conversation while messages go out: the sent bubbles that are not in the
 * timeline yet, and one thinking line per message the bot has not answered, from the reported
 * run or, until it is reported, from the moment of sending. `keep` is what stays pending.
 */
export function sendingView(
  pending: ReadonlyArray<PendingSend>,
  channelId: string | null,
  messages: ReadonlyArray<ChannelMessage>,
  deliveries: ReadonlyArray<Delivery>,
  nowMs: number,
): {
  readonly bubbles: PendingSend[];
  readonly thinking: ThinkingLine[];
  readonly keep: PendingSend[];
} {
  const own = channelId === null ? [] : pending.filter((send) => send.channelId === channelId);
  const shown = new Set(messages.map((message) => message.messageId));
  const answered = new Set(
    messages.flatMap((message) => (message.sender.kind === "user" ? [] : (message.replyTo ?? []))),
  );
  const reported = new Set(deliveries.map((delivery) => delivery.messageId));
  const reportedByBot = new Set(
    deliveries.map((delivery) => `${delivery.messageId}:${delivery.botId}`),
  );
  const keyOfPair = new Map<string, string>();
  const keyOfMessage = new Map<string, string>();
  for (const send of own) {
    if (!send.messageId) continue;
    const recipients = send.recipientIds ?? [];
    if (recipients.length > 1) {
      for (const botId of recipients) {
        keyOfPair.set(`${send.messageId}:${botId}`, `send:${send.localId}:${botId}`);
      }
    } else {
      keyOfMessage.set(send.messageId, `send:${send.localId}`);
    }
  }
  const thinking: ThinkingLine[] = quietRuns(deliveries, messages).map((delivery) => {
    const pairKey = `${delivery.messageId}:${delivery.botId}`;
    const key =
      keyOfPair.get(pairKey) ?? keyOfMessage.get(delivery.messageId) ?? delivery.deliveryId;
    keyOfPair.delete(pairKey);
    keyOfMessage.delete(delivery.messageId);
    return { key, delivery, botId: delivery.botId };
  });
  const keep: PendingSend[] = [];
  for (const send of pending) {
    if (send.channelId !== channelId) {
      keep.push(send);
      continue;
    }
    const id = send.messageId;
    const recipients = send.recipientIds ?? [];
    if (recipients.length > 1) {
      const withinWindow =
        send.failed === null && !send.reported && nowMs - send.sentAtMs < RUN_REPORT_WAIT_MS;
      let anyWaiting = false;
      if (withinWindow && !(id !== null && answered.has(id))) {
        for (const botId of recipients) {
          if (id !== null && reportedByBot.has(`${id}:${botId}`)) continue;
          anyWaiting = true;
          thinking.push({
            key: `send:${send.localId}:${botId}`,
            delivery: null,
            botId,
            sentAtMs: send.sentAtMs,
          });
        }
      }
      if (anyWaiting || id === null || !shown.has(id)) keep.push(send);
      continue;
    }
    const waiting =
      send.failed === null &&
      !send.reported &&
      !(id !== null && (answered.has(id) || reported.has(id))) &&
      nowMs - send.sentAtMs < RUN_REPORT_WAIT_MS;
    if (waiting)
      thinking.push({
        key: `send:${send.localId}`,
        delivery: null,
        ...(recipients[0] ? { botId: recipients[0] } : {}),
        sentAtMs: send.sentAtMs,
      });
    if (waiting || id === null || !shown.has(id)) keep.push(send);
  }
  return {
    bubbles: own.filter((send) => send.messageId === null || !shown.has(send.messageId)),
    thinking,
    keep,
  };
}

/** Whole seconds between two instants (never negative). */
export function elapsedSeconds(from: string, to: Date): number {
  const start = Date.parse(from);
  if (Number.isNaN(start)) return 0;
  return Math.max(0, Math.round((to.getTime() - start) / 1000));
}

/** Quick replies of an approval or question card: one per option, or allow / decline. */
export type QuickReply =
  | {
      readonly kind: "answer";
      readonly label: string;
      readonly answers: Record<string, string>;
    }
  | { readonly kind: "decision"; readonly decision: "accept" | "decline" };

export function quickReplies(data: ApprovalCardData): QuickReply[] {
  if (data.status !== "pending") return [];
  const question = data.questions?.length === 1 ? data.questions[0] : undefined;
  if (question && !question.multiSelect && question.options.length > 0) {
    return question.options.map((option) => ({
      kind: "answer" as const,
      label: option.label,
      answers: { [question.id]: option.value ?? option.label },
    }));
  }
  if (data.questions?.length) return [];
  return [
    { kind: "decision", decision: "accept" },
    { kind: "decision", decision: "decline" },
  ];
}

const FINISHED = new Set(["completed", "failed", "interrupted", "cancelled"]);

export interface RunBanner {
  /** The newest run that did not finish, when there is one. */
  readonly problem: Delivery | null;
  /** A later run that finished after the problem (补上了). */
  readonly recovered: Delivery | null;
  /** The newest finished run otherwise. */
  readonly latest: Delivery | null;
  /** Finished runs, newest first, for the expanded history. */
  readonly history: ReadonlyArray<Delivery>;
}

/** The collapsed line above the conversation: the last problem and whether it was made up. */
export function runBanner(deliveries: ReadonlyArray<Delivery>): RunBanner | null {
  const finished = deliveries
    .filter((delivery) => FINISHED.has(delivery.status))
    .toSorted((a, b) => (b.createdAt ?? b.updatedAt).localeCompare(a.createdAt ?? a.updatedAt));
  if (finished.length === 0) return null;
  const problemIndex = finished.findIndex(
    (delivery) => delivery.status === "failed" || delivery.status === "interrupted",
  );
  const problem = problemIndex >= 0 ? finished[problemIndex]! : null;
  const recovered =
    problem === null
      ? null
      : (finished
          .slice(0, problemIndex)
          .findLast(
            (delivery) =>
              delivery.status === "completed" &&
              delivery.botId === problem.botId &&
              delivery.messageId === problem.messageId,
          ) ?? null);
  return { problem, recovered, latest: finished[0]!, history: finished.slice(0, 20) };
}

/** The thread a conversation lives in now: the newest delivery or reply that names one. */
export function conversationThreadId(
  deliveries: ReadonlyArray<Delivery>,
  messages: ReadonlyArray<ChannelMessage>,
): string | null {
  const fromDelivery = deliveries
    .filter((delivery) => delivery.threadId)
    .toSorted((a, b) => (b.createdAt ?? b.updatedAt).localeCompare(a.createdAt ?? a.updatedAt))[0];
  if (fromDelivery?.threadId) return fromDelivery.threadId;
  return messages.findLast((message) => message.threadRef)?.threadRef?.threadId ?? null;
}

/** The add-channel form: the platform and what was typed (title plus the adapter's settings). */
export interface ChannelDraft {
  readonly kind: ImKind;
  readonly fields: Readonly<Record<string, string>>;
}

const REQUIRED_FIELDS: Record<ImKind, ReadonlyArray<string>> = {
  telegram: ["botToken"],
  slack: ["botToken", "signingSecret"],
  webhook: [],
};

export function channelDraftReady(draft: ChannelDraft): boolean {
  const replyUrl = draft.fields.replyUrl?.trim();
  if (draft.kind === "webhook" && replyUrl && !/^https?:\/\/\S+$/.test(replyUrl)) return false;
  return REQUIRED_FIELDS[draft.kind].every((key) => (draft.fields[key] ?? "").trim() !== "");
}

/** The create request: Telegram keeps a long connection (no public address); the rest are webhooks. */
export function channelCreateOf(draft: ChannelDraft, botId: string): ImConnectionCreate {
  const { title = "", ...rest } = draft.fields;
  const config = Object.fromEntries(
    Object.entries(rest).flatMap(([key, value]) => (value.trim() ? [[key, value.trim()]] : [])),
  );
  return {
    kind: draft.kind,
    botId,
    mode: draft.kind === "telegram" ? "polling" : "webhook",
    ...(title.trim() ? { title: title.trim() } : {}),
    config,
  };
}

/** One word for a channel's row: working, off, failing, or a webhook nobody can reach yet. */
export function channelState(
  connection: ImConnection,
  ingress: IngressStatus | undefined,
): "ok" | "off" | "error" | "needs-ingress" {
  if (!connection.enabled) return "off";
  if (connection.lastError) return "error";
  if (connection.mode === "webhook" && connection.kind !== "webhook" && !ingress?.connected)
    return "needs-ingress";
  return "ok";
}

/** "日报助手.pacbot.json": the 分享 file name, safe on every system. */
export function botFileName(name: string): string {
  const base =
    name
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "bot";
  return `${base}.pacbot.json`;
}

export interface BotReloads {
  readonly list: boolean;
  readonly messages: boolean;
  readonly deliveries: boolean;
  readonly suggestions: boolean;
}

/**
 * What a Bot page event makes the page re-read. `null` is a (re)connect: anything may have changed
 * while the stream was down, so everything is read again.
 */
export function reloadsFor(
  event: BotEvent | null,
  view: { readonly botId: string | null; readonly channelId: string | null },
): BotReloads {
  const none = { list: false, messages: false, deliveries: false, suggestions: false };
  if (event === null) return { list: true, messages: true, deliveries: true, suggestions: true };
  switch (event.type) {
    case "channel":
    case "hello":
      return none;
    case "bots":
      return { ...none, list: true };
    case "bot":
      return { ...none, list: true, suggestions: event.botId === view.botId };
    case "message": {
      const shown = event.channelId === view.channelId;
      return { ...none, list: true, messages: shown, suggestions: shown };
    }
    case "task":
      return {
        ...none,
        deliveries: event.channelId === view.channelId,
        messages: event.channelId === view.channelId,
      };
    case "delivery": {
      const shown = event.channelId === view.channelId || event.botId === view.botId;
      return { ...none, list: true, deliveries: shown, suggestions: shown };
    }
  }
}
