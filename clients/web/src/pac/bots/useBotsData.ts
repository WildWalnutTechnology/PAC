import { trackSubmission } from "../submissionAnalytics";
/**
 * The Bot page's reads, kept fresh by the Bot service's event stream (BOTS_EXTRA.events), and its
 * writes. Every call goes to the current computer's runtime through usePacApi.
 */
import type {
  ApprovalResponse,
  BotFollowUp,
  TaskLimits,
  BotRunSubagent,
  BotTaskAction,
  BotTaskNode,
  Task,
} from "@t3tools/pac-contracts";
import {
  BOTS,
  BOTS_EXTRA,
  type Bot,
  type BotCreate,
  type BotDescribe,
  type BotEvent,
  type BotExport,
  type BotLibrary,
  type BotModels,
  type BotsSettings,
  type BotSuggestion,
  type BotUpdate,
  type BotUsage,
  type Trigger,
  type Channel,
  type ChannelMessage,
  type ChannelList,
  type Delivery,
  type ImConnection,
  type ImConnectionCreate,
  type ImTestResult,
  type IngressStatus,
  PAC_UPLOADS_DIR,
} from "@t3tools/pac-contracts";
import { useEffect, useEffectEvent } from "react";

import { joinPath } from "../files/files.logic";
import { PAC_NAVIGATION_REUSE_MS } from "../cache/pacCache";
import { uploadFile } from "../files/uploadRunner";
import type { PacApi } from "../api";
import { usePacApi, usePacResource } from "../usePacApi";
import { reloadsFor, type BotReloads } from "./botsPage.logic";
import { noteServerTime } from "./serverClock";

const BOT_EVENT_TYPES = new Set(["hello", "bots", "bot", "message", "delivery", "task", "channel"]);
const isBotEvent = (value: unknown): value is BotEvent =>
  typeof value === "object" &&
  value !== null &&
  BOT_EVENT_TYPES.has((value as { type?: unknown }).type as string);

/**
 * Follows the Bot service's event stream and says what to re-read. On every (re)connect it asks
 * for everything, since changes made while the stream was down were not seen.
 */
export function useBotEvents(
  view: { readonly botId: string | null; readonly channelId: string | null },
  onReload: (reloads: BotReloads, event: BotEvent | null) => void,
) {
  const api = usePacApi();
  const handle = useEffectEvent((event: BotEvent | null) =>
    onReload(reloadsFor(event, view), event),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the Bot service's event stream open
  useEffect(() => {
    if (api === null) return;
    return api.subscribe(BOTS_EXTRA.events, {
      onOpen: () => handle(null),
      onEvent: (event) => {
        if (isBotEvent(event.data)) handle(event.data);
      },
    });
  }, [api]);
}

export function useBotList() {
  return usePacResource<{ bots: Bot[] }>(BOTS.list, { reuseMs: PAC_NAVIGATION_REUSE_MS });
}

export function useBotChannels() {
  return usePacResource<ChannelList>(BOTS.channels, { query: { kind: "group" }, persist: false });
}

export function useBotConversation(
  bot: Bot | null,
  channelId: string | null,
  selectedRootId?: string,
) {
  const messages = usePacResource<{ messages: ChannelMessage[] }>(
    channelId ? BOTS.messages(channelId) : null,
    { query: { limit: 300, recent: 1, includePending: 1 } },
  );
  const deliveries = usePacResource<{ deliveries: Delivery[] }>(
    channelId ? BOTS.deliveries : null,
    {
      query: { channelId: channelId ?? "" },
    },
  );
  const tasks = usePacResource<{ tasks: Task[] }>(
    channelId ? BOTS_EXTRA.channelTasks(channelId) : null,
  );
  const roots = tasks.data?.tasks ?? [];
  const visibleDeliveries = (deliveries.data?.deliveries ?? []).filter((d) =>
    d.channelId
      ? d.channelId === channelId
      : channelId === bot?.activity?.channelId && d.botId === bot.botId,
  );
  const running = visibleDeliveries.find((d) => d.status === "running" || d.status === "starting");
  const root =
    roots.find((task) => task.taskId === selectedRootId) ??
    roots.find((task) => task.taskId === running?.taskId) ??
    roots.find((task) => task.status === "working" || task.status === "waiting") ??
    roots[0];
  const tree = usePacResource<{ nodes: BotTaskNode[] }>(
    root ? BOTS_EXTRA.taskTree(root.taskId) : null,
  );
  const privateConversation = !!bot && channelId === (bot.activity?.channelId ?? null);
  const suggestions = usePacResource<{ suggestions: BotSuggestion[] }>(
    privateConversation ? BOTS_EXTRA.suggestions(bot.botId) : null,
  );
  return {
    channelId,
    messages: (messages.data?.messages ?? []).filter((m) => m.channelId === channelId),
    messagesError: messages.error?.message ?? null,
    messagesLoaded:
      messages.data?.messages.every((message) => message.channelId === channelId) ?? false,
    deliveries: visibleDeliveries,
    roots,
    root,
    nodes: (tree.data?.nodes ?? []).filter((node) => node.task.rootTaskId === root?.taskId),
    suggestions: privateConversation ? (suggestions.data?.suggestions ?? []) : [],
    reload: () => {
      messages.reload();
      deliveries.reload();
      suggestions.reload();
      tasks.reload();
      tree.reload();
    },
    reloadSome: (reloads: BotReloads) => {
      if (reloads.messages) {
        messages.reload();
        tree.reload();
      }
      if (reloads.deliveries) tasks.reload();
      if (reloads.deliveries) deliveries.reload();
      if (reloads.suggestions) suggestions.reload();
    },
  };
}

export function useBotDelivery(id: string | null, fallback: Delivery | undefined) {
  const read = usePacResource<Delivery>(id && !fallback ? BOTS_EXTRA.delivery(id) : null);
  const delivery = fallback ?? (read.data?.deliveryId === id ? read.data : undefined);
  const messages = usePacResource<{ messages: ChannelMessage[] }>(
    id && delivery?.channelId ? BOTS.messages(delivery.channelId) : null,
    { query: { limit: 300, recent: 1, includePending: 1 } },
  );
  return {
    delivery,
    messages: (messages.data?.messages ?? []).filter(
      (message) => message.channelId === delivery?.channelId,
    ),
    reload: () => {
      read.reload();
      messages.reload();
    },
  };
}

export function useBotRunSubagents(delivery: Delivery | undefined) {
  return usePacResource<{ subagents: BotRunSubagent[] }>(
    delivery?.threadId ? BOTS_EXTRA.threadSubagents(delivery.threadId) : null,
    { query: delivery?.runId ? { runId: delivery.runId } : {} },
  );
}

export function useBotLibrary(bot: Bot | null, path: string, active: boolean) {
  return usePacResource<BotLibrary>(bot && active ? BOTS_EXTRA.library(bot.botId) : null, {
    query: { path },
  });
}

/** Every IM connection on the computer (the panel shows the selected bot's). */
export function useImConnections() {
  return usePacResource<{ connections: ImConnection[] }>(BOTS_EXTRA.imConnections);
}

export function useIngressStatus() {
  return usePacResource<IngressStatus>(BOTS_EXTRA.ingressStatus);
}

/** Every schedule and webhook of a bot. */
export function useBotTriggers(botId: string | null) {
  return usePacResource<{ triggers: Trigger[] }>(botId ? BOTS.triggers : null, {
    query: botId ? { botId } : {},
  });
}

/** Runs a schedule or webhook started (newest last). */
export function useTriggerRuns(triggerId: string | null) {
  return usePacResource<{ deliveries: Delivery[] }>(triggerId ? BOTS.deliveries : null, {
    query: triggerId ? { triggerId } : {},
  });
}

/** 用量: runs and tokens over the last `days` days. */
export function useBotUsage(botId: string | null, days = 30) {
  return usePacResource<BotUsage>(botId ? BOTS_EXTRA.usage(botId) : null, {
    query: { days: String(days) },
  });
}

/** The computer's Bot settings (permission ceiling, pinned bots). */
export function useBotsSettings() {
  return usePacResource<BotsSettings>(BOTS_EXTRA.settings);
}

export function useBotModels() {
  return usePacResource<BotModels>(BOTS_EXTRA.models);
}

export function createBot(
  api: PacApi,
  input: Omit<BotCreate, "role"> & { role?: string },
): Promise<Bot> {
  const instructions = input.instructions?.trim();
  return trackSubmission(api, "bot_create", () =>
    api.post<Bot>(BOTS.list, {
      ...input,
      ...(instructions ? { instructions } : {}),
      role: input.role?.trim() ?? instructions?.slice(0, 200) ?? "",
    }),
  );
}

/** The writes the page makes; null while the computer is not connected. */
export function useBotActions() {
  const api = usePacApi();
  if (api === null) return null;
  return {
    createGroup: (title: string, botIds: string[], projectPath?: string | null) =>
      api.post<Channel>(BOTS.channels, {
        kind: "group",
        title,
        botIds,
        ...(projectPath !== undefined ? { projectPath } : {}),
      }),
    updateGroup: (group: Channel, title: string, botIds: string[], projectPath?: string | null) =>
      api.patch<Channel>(BOTS.channel(group.channelId), {
        title,
        botIds,
        ...(projectPath !== undefined ? { projectPath } : {}),
        previous: { title: group.title, botIds: group.botIds },
      }),
    updateGroupProject: (channelId: string, projectPath: string | null) =>
      api.patch<Channel>(BOTS.channel(channelId), { projectPath }),
    send: (
      channelId: string,
      body: string,
      attachments?: ReadonlyArray<{ path: string }>,
      routing?: {
        replyTo?: string;
        expectedRecipientIds?: readonly string[];
        sourceEventKey?: string;
        limits?: TaskLimits;
        followUp?: BotFollowUp;
      },
    ) => {
      const sentAt = Date.now();
      const fields = routing ?? {};
      return api
        .post<ChannelMessage & { duplicate?: boolean }>(
          fields.followUp
            ? BOTS.followUps(channelId)
            : fields.limits?.review
              ? BOTS.reviewedMessages(channelId)
              : fields.limits
                ? BOTS.limitedMessages(channelId)
                : BOTS.messages(channelId),
          {
            body,
            ...(attachments?.length ? { attachments } : {}),
            ...fields,
          },
        )
        .then((created) => {
          // A deduplicated receipt carries the original timestamp, not the time of this retry.
          if (!created.duplicate) noteServerTime(created.createdAt, sentAt, Date.now());
          return created;
        });
    },
    /** Puts a file from this device into 上传, where every upload lands (a same name keeps both). */
    attach: (file: File, onProgress?: (loaded: number) => void) =>
      uploadFile(api, file, joinPath(PAC_UPLOADS_DIR, file.name), {
        askConflict: () => Promise.resolve("keep-both"),
        ...(onProgress ? { onProgress } : {}),
      }).then((result) => result.entry),
    describe: (input: BotDescribe) => api.post<Bot>(BOTS_EXTRA.describe, input),
    create: (input: Parameters<typeof createBot>[1]) => createBot(api, input),
    update: (botId: string, patch: BotUpdate) => api.patch<Bot>(BOTS.one(botId), patch),
    remove: (botId: string) => api.delete<{ ok: true }>(BOTS.one(botId)),
    pause: (botId: string, paused: boolean) => api.post<Bot>(BOTS.pause(botId), { paused }),
    instructions: (botId: string) =>
      api.get<Bot & { instructions: string }>(BOTS.one(botId)).then((bot) => bot.instructions),
    setInstructions: (botId: string, instructions: string) =>
      api.post(BOTS.persona(botId), { instructions }),
    revertPersona: (botId: string, version: number, messageId: string) =>
      api.post(BOTS_EXTRA.personaRevert(botId), { version, messageId }),
    revertDocument: (botId: string, file: string, version: number, messageId: string) =>
      api.post(BOTS_EXTRA.documentRevert(botId), { file, version, messageId }),
    respondSkillProposal: (botId: string, messageId: string, action: "approve" | "dismiss") =>
      api.post(BOTS_EXTRA.skillProposalRespond(botId, messageId), { action }),
    respond: (channelId: string, messageId: string, body: ApprovalResponse) =>
      api.post(BOTS_EXTRA.respond(channelId, messageId), body),
    controlTask: (taskId: string, action: Exclude<BotTaskAction, "cancel">, toBot?: string) =>
      api.post<Task>(BOTS.task(taskId), {
        action,
        ...(toBot ? { toBot } : {}),
      }),
    cancelTask: (task: Pick<Task, "taskId" | "revision" | "status">) =>
      api.post<Task>(BOTS.task(task.taskId), {
        action: "cancel",
        expectedStatus: task.status,
        ...(task.revision !== undefined ? { revision: task.revision } : {}),
      }),
    retry: (deliveryId: string) => api.post(BOTS_EXTRA.delivery(deliveryId), { action: "retry" }),
    steer: (deliveryId: string, targetId?: string) =>
      api.post(BOTS_EXTRA.delivery(deliveryId), {
        action: "steer",
        ...(targetId ? { targetId } : {}),
      }),
    withdraw: (deliveryId: string) =>
      api.post(BOTS_EXTRA.delivery(deliveryId), { action: "withdraw" }),
    cancel: (deliveryId: string) => api.post(BOTS_EXTRA.delivery(deliveryId), { action: "cancel" }),
    setTrigger: (
      triggerId: string,
      patch: { enabled?: boolean; config?: { cron?: string; prompt?: string } },
    ) => api.patch(BOTS_EXTRA.trigger(triggerId), patch),
    findSchedule: async (botId: string, cron: string, prompt: string) => {
      const { triggers } = await api.get<{ triggers: Trigger[] }>(BOTS.triggers, {
        query: { botId },
      });
      return triggers.find(
        (trigger) =>
          trigger.botId === botId &&
          trigger.kind === "schedule" &&
          !trigger.reviewed &&
          trigger.config.cron === cron &&
          trigger.config.prompt === prompt,
      );
    },
    addSchedule: (botId: string, cron: string, prompt: string) =>
      api.post(BOTS.triggers, { botId, kind: "schedule", config: { cron, prompt } }),
    /** A webhook trigger; the response carries its secret, shown only this once. */
    addEvent: (botId: string, config: Trigger["config"]) =>
      api.post<Trigger>(BOTS.triggers, { botId, kind: "event", config }),
    addWebhook: (botId: string, prompt: string) =>
      api.post<Trigger>(BOTS.triggers, { botId, kind: "webhook", config: { prompt } }),
    removeTrigger: (triggerId: string) => api.delete<{ ok: true }>(BOTS_EXTRA.trigger(triggerId)),
    runTriggerNow: (triggerId: string) =>
      api.post<{ messageId: string; deliveryId?: string }>(BOTS_EXTRA.triggerRun(triggerId), {}),
    removeGroup: (channelId: string) => api.delete<{ ok: true }>(BOTS.channel(channelId)),
    setPinnedBots: (botIds: readonly string[]) =>
      api.put<BotsSettings>(BOTS_EXTRA.settings, { pinnedBotIds: botIds }),
    exportBot: (botId: string) => api.get<BotExport>(BOTS_EXTRA.export(botId)),
    saveBotFile: (botId: string) => api.post<{ path: string }>(BOTS_EXTRA.export(botId), {}),
    importBot: (data: unknown) => api.post<Bot>(BOTS_EXTRA.import, data),
    addChannel: (input: ImConnectionCreate) =>
      api.post<ImConnection>(BOTS_EXTRA.imConnections, input),
    retryMessage: (
      connectionId: string,
      messageId: string,
      attempts: number,
      confirmUnknown: boolean,
    ) => api.post(BOTS_EXTRA.imRetry(connectionId, messageId), { attempts, confirmUnknown }),
    testChannel: (connectionId: string) =>
      api.post<ImTestResult>(BOTS_EXTRA.imTest(connectionId), {}),
    setChannelEnabled: (connectionId: string, enabled: boolean) =>
      api.patch<ImConnection>(BOTS_EXTRA.imConnection(connectionId), { enabled }),
    removeChannel: (connectionId: string) =>
      api.delete<{ ok: true }>(BOTS_EXTRA.imConnection(connectionId)),
    triggerPrompt: (botId: string, triggerId: string) =>
      api
        .get<{ triggers: { triggerId: string; config: { prompt?: string } }[] }>(BOTS.triggers, {
          query: { botId },
        })
        .then((list) => list.triggers.find((t) => t.triggerId === triggerId)?.config.prompt ?? ""),
  };
}
export type BotActions = NonNullable<ReturnType<typeof useBotActions>>;
