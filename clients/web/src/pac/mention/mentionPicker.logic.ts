import { appDescription, appName, appNameAliases, withAppName } from "../appNames";
import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  isListedThreadLineage,
  type AssistantCitation,
  type EnvironmentId,
  type MessageId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  PAC_CREATE_APP_ID,
  PAC_HERE_MENTION_ID,
  PAC_LOCAL_MENTION_ID,
  appTitleAliases,
  pacAppMentionId,
  pacMentionForAgent,
  pacDeviceMentionId,
  type InstalledApp,
} from "@t3tools/pac-contracts";
import { registerRecordlessContextFormatter } from "@t3tools/shared/composerContextReferences";

registerRecordlessContextFormatter(pacMentionForAgent);

import type { ComposerCommandItem } from "~/components/chat/ComposerCommandMenu";

import type { PacDeviceBlocker, PacWorkDevice } from "../workspace/computerLink.logic";
import type { PacComputer } from "../workspace/computers.logic";
import { PAC_APP_IDS } from "../desktop/desktop.logic";
import { compareDisplayNames } from "../messages";

/** The picker's tabs, in the order ←→ walks them. */
export const PAC_MENTION_TABS = [
  "recent",
  "bots",
  "apps",
  "devices",
  "files",
  "threads",
  "outputs",
] as const;
export type PacMentionTab = (typeof PAC_MENTION_TABS)[number];

export function pacMentionTabOf(item: ComposerCommandItem): PacMentionTab | null {
  switch (item.type) {
    case "pac-here":
    case "pac-device":
    case "environment":
      return "devices";
    case "pac-bot":
      return "bots";
    case "pac-theme":
    case "pac-app":
      return "apps";
    case "thread":
      return "threads";
    case "path":
      return "files";
    case "pac-output":
      return "outputs";
    default:
      return null;
  }
}

const fold = (text: string) => text.normalize("NFC").toLowerCase();

export function matchesPacMentionQuery(
  query: string,
  ...fields: ReadonlyArray<string | null | undefined>
): boolean {
  const needle = fold(query.trim());
  if (needle.length === 0) return true;
  return fields.some((field) => field != null && fold(field).includes(needle));
}

// ── Devices ──────────────────────────────────────────────────────────────────────────────────

const LOCAL_DEVICE_ALIASES =
  "本机 这台电脑 此设备 本地电脑 本地设备 this device this computer local";
const AGENT_COMPUTER_ALIASES = "VNC Agent 电脑 Agent电脑 Agent computer 云电脑";

type HereMention = Extract<ComposerCommandItem, { type: "pac-here" }>;
type DeviceMention = Extract<ComposerCommandItem, { type: "pac-device" }>;

export interface PacUnavailableDevice {
  readonly id: string;
  readonly name: string;
  readonly os: string | null;
  readonly blocker: PacDeviceBlocker;
}

const platformAliases = (os: string | null | undefined) => (os === "darwin" ? "Mac macOS" : os);

/** The session desktop first, then linked devices. A locally hosted ACO still uses VNC. */
export function pacComputerMentionItems(input: {
  readonly current: Pick<PacComputer, "isLocal" | "localAppHost" | "label" | "os"> | undefined;
  readonly devices: ReadonlyArray<PacWorkDevice>;
  readonly canPinDeviceMention: boolean;
  readonly query: string;
  readonly local: Pick<HereMention, "label" | "description">;
  readonly cloud: Pick<HereMention, "label" | "description">;
  readonly describe: (device: PacWorkDevice) => string;
}) {
  const { current, query } = input;
  const localAgent = current?.isLocal === true && !current.localAppHost;
  const here: HereMention = {
    type: "pac-here",
    id: localAgent ? PAC_LOCAL_MENTION_ID : PAC_HERE_MENTION_ID,
    ...(localAgent ? input.local : input.cloud),
  };
  let matchesHere = matchesPacMentionQuery(
    query,
    here.label,
    here.description,
    localAgent ? LOCAL_DEVICE_ALIASES : AGENT_COMPUTER_ALIASES,
    current?.label,
    localAgent ? platformAliases(current.os) : null,
  );
  const items: (HereMention | DeviceMention)[] = [];
  const unavailable: PacUnavailableDevice[] = [];
  // Recents always resolve against the full set of reachable registrations, even while typing.
  const deviceLookup = new Map<string, DeviceMention>();
  let hasLinkedDevices = false;
  for (const device of input.devices) {
    const matches = matchesPacMentionQuery(
      query,
      device.name,
      device.slug,
      device.hostname,
      platformAliases(device.os),
      device.isLocal ? LOCAL_DEVICE_ALIASES : null,
    );
    // Merge only the App's own registration, keeping its searchable names on the native row.
    if (localAgent && device.isLocal) {
      matchesHere ||= matches;
      continue;
    }
    hasLinkedDevices = true;
    const deviceId = input.canPinDeviceMention ? device.id : undefined;
    if (device.blocker !== null || pacDeviceMentionId(device.slug, deviceId) === null) {
      if (matches) {
        unavailable.push({
          id: `pac-device:${device.slug}`,
          name: device.name,
          os: device.os,
          blocker: device.blocker ?? "not-set-up",
        });
      }
      continue;
    }
    const item: DeviceMention = {
      id: `pac-device:${device.slug}`,
      type: "pac-device",
      slug: device.slug,
      ...(deviceId ? { deviceId } : {}),
      os: device.os,
      label: device.name,
      description: input.describe(device),
    };
    deviceLookup.set(item.slug, item);
    if (matches) items.push(item);
  }
  if (matchesHere) items.unshift(here);
  return { here, items, unavailable, deviceLookup, hasLinkedDevices };
}

// ── Apps ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The apps installed on the cloud computer that the Agent can work in: those whose manifest
 * declares an MCP endpoint, so their tools reach the Agent. Apps without one (and the built-in
 * pages 文件, 设置, which have no manifest) are left out; Agent 电脑 has its own entry. The list follows the
 * installed apps, so a newly installed app shows up with the next app list.
 */
export function pacAppHasMcp(app: InstalledApp): boolean {
  return (
    app.id !== PAC_CREATE_APP_ID &&
    app.id !== PAC_APP_IDS.computer &&
    app.state !== "not-installed" &&
    app.manifest?.mcp !== undefined
  );
}

type AppMention = Extract<ComposerCommandItem, { type: "pac-app" }>;
const CREATE_APP_ALIASES = ["创建应用", "Create app", "CreateApp", "App builder"];

/** The creator belongs to the current workspace, even while the desktop app list is unavailable. */
export function pacCreateAppMentionItem(
  query: string,
  label: string,
  description: string,
): AppMention | null {
  if (
    !matchesPacMentionQuery(query, label, description, PAC_CREATE_APP_ID, ...CREATE_APP_ALIASES)
  ) {
    return null;
  }
  return {
    id: `pac-app:${PAC_CREATE_APP_ID}`,
    type: "pac-app",
    appId: PAC_CREATE_APP_ID,
    label,
    description,
  };
}

const AGENT_DESKTOP_ALIASES = [
  "Agent 电脑",
  "Agent电脑",
  "Agent computer",
  "VNC",
  "远程桌面",
  "桌面",
  "desktop",
];

/**
 * The VNC desktop of the cloud computer the session runs on. It is built in, without a manifest,
 * so it never comes with the installed apps; the Agent drives it with the pac_computer_* tools.
 */
export function pacAgentComputerMentionItem(
  query: string,
  label: string,
  description: string,
): AppMention | null {
  if (
    !matchesPacMentionQuery(
      query,
      label,
      description,
      PAC_APP_IDS.computer,
      ...AGENT_DESKTOP_ALIASES,
    )
  ) {
    return null;
  }
  return {
    id: `pac-app:${PAC_APP_IDS.computer}`,
    type: "pac-app",
    appId: PAC_APP_IDS.computer,
    label,
    description,
  };
}

const FALLBACK_APP_ALIASES: Readonly<Record<string, readonly string[]>> = {
  "pac.create-app": ["创造", "创造应用", "新建应用", "Create App", "App Studio"],
  "pac.paper": ["设计", "画布", "原型", "UI设计", "海报"],
  "pac.board": ["流程图", "架构图", "思维导图", "草图"],
  "pac.docs": ["文章", "报告", "Markdown"],
  "pac.sheets": ["电子表格", "Excel", "数据表"],
  "pac.calendar": ["PAC Calendar", "日历", "日程", "会议"],
};

/** Installed apps matching the query, most recently @-ed first and then by title. */
export function pacAppMentionItems(
  apps: ReadonlyArray<InstalledApp> | undefined,
  query: string,
  describe: (app: InstalledApp) => string,
  lastUsed: ReadonlyMap<string, number> = new Map(),
): AppMention[] {
  const needle = fold(query.trim());
  return (apps ?? [])
    .map(withAppName)
    .filter((app) => {
      if (!pacAppHasMcp(app) || pacAppMentionId(app.id) === null) return false;
      const aliases = app.manifest?.ui?.aliases ?? FALLBACK_APP_ALIASES[app.id] ?? [];
      return matchesPacMentionQuery(
        query,
        app.title,
        app.id,
        appDescription(app.id, app.manifest?.description ?? ""),
        ...appNameAliases(app.id),
        ...appTitleAliases(app.id),
        ...aliases,
      );
    })
    .toSorted(
      (left, right) =>
        Number(fold(right.title) === needle) - Number(fold(left.title) === needle) ||
        (lastUsed.get(right.id) ?? 0) - (lastUsed.get(left.id) ?? 0) ||
        compareDisplayNames(left.title, right.title),
    )
    .map((app) => ({
      id: `pac-app:${app.id}`,
      type: "pac-app" as const,
      appId: app.id,
      icon: app.icon,
      label: app.title,
      description: describe(app),
    }));
}

/** When each app was last picked from the @ picker, from 最近 (kept on this device). */
export function pacAppLastUsed(recents: ReadonlyArray<PacMentionRecent>): Map<string, number> {
  const lastUsed = new Map<string, number>();
  for (const { item, usedAt } of recents) {
    if (item.type !== "pac-app") continue;
    lastUsed.set(item.appId, Math.max(lastUsed.get(item.appId) ?? 0, usedAt));
  }
  return lastUsed;
}

// ── Sessions ─────────────────────────────────────────────────────────────────────────────────

export interface PacMentionThreadShell {
  readonly id: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly archivedAt: string | null;
  readonly latestUserMessageAt: string | null;
  readonly updatedAt: string;
  readonly lineage: Parameters<typeof isListedThreadLineage>[0];
}

/**
 * The most recently active sessions, for a bare @ (a typed query ranks with the upstream thread
 * search instead). Same reach as that search: this computer and the computers it links to.
 */
export function recentThreadMentionItems(input: {
  readonly shells: ReadonlyArray<PacMentionThreadShell>;
  readonly environmentId: EnvironmentId;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
  readonly excludeThreadId: ThreadId | null;
  readonly limit: number;
  readonly describe: (machine: string | undefined) => string;
}): Extract<ComposerCommandItem, { type: "thread" }>[] {
  const activity = (shell: PacMentionThreadShell) => shell.latestUserMessageAt ?? shell.updatedAt;
  return input.shells
    .filter(
      (shell) =>
        (shell.environmentId === input.environmentId ||
          input.linkedEnvironments.has(shell.environmentId)) &&
        shell.id !== input.excludeThreadId &&
        shell.archivedAt === null &&
        isListedThreadLineage(shell.lineage),
    )
    .toSorted((left, right) => activity(right).localeCompare(activity(left)))
    .slice(0, input.limit)
    .map((shell) => ({
      id: `thread:${shell.environmentId}:${shell.id}`,
      type: "thread" as const,
      thread: { environmentId: shell.environmentId, threadId: shell.id },
      label: shell.title,
      description: input.describe(
        shell.environmentId === input.environmentId
          ? undefined
          : input.linkedEnvironments.get(shell.environmentId),
      ),
    }));
}

// ── Earlier replies ──────────────────────────────────────────────────────────────────────────

export interface PacMentionReply {
  readonly messageId: MessageId;
  readonly text: string;
}

const LABEL_MAX_CHARS = 80;

/** The reply's first line of prose, without Markdown marks, to name it in the list. */
export function pacReplyLabel(text: string): string {
  let inFence = false;
  let line = "";
  for (const raw of text.split("\n")) {
    if (/^\s*(?:```|~~~)/u.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    line = raw
      .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/u, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
      .replace(/[*_`~]/gu, "")
      .trim();
    if (line.length > 0) break;
  }
  return line.length > LABEL_MAX_CHARS ? `${line.slice(0, LABEL_MAX_CHARS - 1)}…` : line;
}

/** Cuts at most `max` UTF-16 units without splitting a surrogate pair. */
function clampText(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** A whole reply as a quote, the way selecting its text and quoting it would. */
export function pacReplyCitation(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly reply: PacMentionReply;
}): AssistantCitation | null {
  const text = clampText(input.reply.text.trim(), ASSISTANT_CITATION_MAX_TEXT_LENGTH);
  if (text.length === 0) return null;
  return {
    version: 1,
    environmentId: input.environmentId,
    threadId: input.threadId,
    messageId: input.reply.messageId,
    text,
    start: 0,
    end: text.length,
    prefix: "",
    suffix: "",
  };
}

/** This session's finished replies, newest first. */
export function outputMentionItems(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly replies: ReadonlyArray<PacMentionReply>;
  readonly query: string;
  readonly limit: number;
  readonly description: string;
}): Extract<ComposerCommandItem, { type: "pac-output" }>[] {
  const items: Extract<ComposerCommandItem, { type: "pac-output" }>[] = [];
  for (const reply of input.replies.toReversed()) {
    if (items.length >= input.limit) break;
    if (!matchesPacMentionQuery(input.query, reply.text)) continue;
    const citation = pacReplyCitation({
      environmentId: input.environmentId,
      threadId: input.threadId,
      reply,
    });
    if (citation === null) continue;
    items.push({
      id: `pac-output:${input.threadId}:${reply.messageId}`,
      type: "pac-output",
      citation,
      label: pacReplyLabel(reply.text) || input.description,
      description: input.description,
    });
  }
  return items;
}

// ── 最近使用 (kept on this device) ────────────────────────────────────────────────────────────

const RECENTS_STORAGE_KEY = "pac:mention-recents:v1";
const RECENTS_KEPT = 30;
export const RECENTS_SHOWN = 12;

export interface PacMentionRecent {
  readonly item: ComposerCommandItem;
  readonly usedAt: number;
}

/** Files are only the same file in the same folder of the same computer. */
function recentKey(item: ComposerCommandItem): string {
  return item.type === "path"
    ? `${item.searchTarget.environmentId}:${item.searchTarget.cwd}:${item.id}`
    : item.id;
}

const RECORDED_TYPES = new Set<ComposerCommandItem["type"]>([
  "path",
  "thread",
  "environment",
  "pac-device",
  "pac-here",
  "pac-app",
  "pac-output",
]);

export function readPacMentionRecents(
  storage: Pick<Storage, "getItem"> | null,
): PacMentionRecent[] {
  try {
    const raw = storage?.getItem(RECENTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is PacMentionRecent =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as PacMentionRecent).usedAt === "number" &&
        typeof (entry as PacMentionRecent).item?.id === "string" &&
        RECORDED_TYPES.has((entry as PacMentionRecent).item.type),
    );
  } catch {
    return [];
  }
}

export function withPacMentionUsed(
  recents: ReadonlyArray<PacMentionRecent>,
  item: ComposerCommandItem,
  now: number,
): PacMentionRecent[] {
  if (!RECORDED_TYPES.has(item.type)) return [...recents];
  const key = recentKey(item);
  return [
    { item, usedAt: now },
    ...recents.filter((recent) => recentKey(recent.item) !== key),
  ].slice(0, RECENTS_KEPT);
}

export function writePacMentionRecents(
  storage: Pick<Storage, "setItem"> | null,
  recents: ReadonlyArray<PacMentionRecent>,
): void {
  try {
    storage?.setItem(RECENTS_STORAGE_KEY, JSON.stringify(recents));
  } catch {
    // Private windows and full storage only lose the list.
  }
}

/**
 * The recents that still mean something here, refreshed against what the picker knows now:
 * files of this folder, sessions this computer reaches, devices that can take work.
 */
export function usablePacMentionRecents(input: {
  readonly recents: ReadonlyArray<PacMentionRecent>;
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly query: string;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
  readonly excludeThreadId: ThreadId | null;
  readonly devices: ReadonlyMap<string, DeviceMention>;
  /** This session's desktop as the picker names it now. */
  readonly here: HereMention | null;
  /** The apps installed there now; undefined while not loaded (recent apps are kept). */
  readonly apps?: ReadonlyMap<string, AppMention>;
  readonly createApp?: AppMention | null;
  /** The session's Agent 电脑; null where it has none, or it does not match the query. */
  readonly agentComputer?: AppMention | null;
}): ComposerCommandItem[] {
  const usable: ComposerCommandItem[] = [];
  for (const { item } of input.recents) {
    if (usable.length >= RECENTS_SHOWN) break;
    if (item.type === "pac-app" && item.appId === PAC_CREATE_APP_ID) {
      if (input.createApp) usable.push(input.createApp);
      continue;
    }
    if (item.type === "pac-app" && item.appId === PAC_APP_IDS.computer) {
      if (input.agentComputer) usable.push(input.agentComputer);
      continue;
    }
    if (item.type === "pac-app") {
      const current = input.apps?.get(item.appId);
      if (input.apps && !current) continue;
      const app = current ?? { ...item, label: appName(item.appId, item.label) };
      if (
        matchesPacMentionQuery(
          input.query,
          app.label,
          app.description,
          ...appNameAliases(item.appId),
          ...appTitleAliases(item.appId),
        )
      )
        usable.push(app);
      continue;
    }
    if (!matchesPacMentionQuery(input.query, item.label, item.description)) continue;
    switch (item.type) {
      case "path":
        if (
          item.searchTarget.environmentId !== input.environmentId ||
          item.searchTarget.cwd !== input.cwd
        ) {
          continue;
        }
        // Selecting checks the item came from the current search.
        usable.push({
          ...item,
          searchTarget: { ...item.searchTarget, query: input.query.trim() },
        });
        continue;
      case "thread":
        if (
          item.thread.threadId === input.excludeThreadId ||
          (item.thread.environmentId !== input.environmentId &&
            !input.linkedEnvironments.has(item.thread.environmentId))
        ) {
          continue;
        }
        usable.push(item);
        continue;
      case "environment":
        if (item.environmentId !== input.environmentId) usable.push(item);
        continue;
      case "pac-device": {
        const current = input.devices.get(item.slug);
        if (current && (!item.deviceId || current.deviceId === item.deviceId)) usable.push(current);
        continue;
      }
      case "pac-here":
        // From another cloud computer's session it still means the one this session runs on.
        if (input.here?.id === item.id) usable.push(input.here);
        continue;
      default:
        usable.push(item);
    }
  }
  return usable;
}
