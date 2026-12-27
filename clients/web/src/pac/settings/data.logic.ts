/** Data mapping for the PAC settings pages, without React. Each page's section is marked. */
import type { ProviderInstanceConfig, ServerProvider, ServerSettings } from "@t3tools/contracts";
import type { McpServerInfo, McpServerPreset, SkillInfo, ToolInfo } from "@t3tools/pac-contracts";
import * as Equal from "effect/Equal";

import { formatFixed } from "~/lib/formatBytes";
import { matchesServer, serverStatus } from "./connectorStatus.logic";
import type { PacTone } from "./ui.logic";
import { compareDisplayNames } from "../messages";

/* Nav counts */

/** 连接器 count: servers that are registered and not being removed. */
export const connectedServerCount = (servers: ReadonlyArray<McpServerInfo>): number =>
  servers.filter((server) => !server.disabled).length;

/** 技能 count: skills agents can find right now. */
export const enabledSkillCount = (skills: ReadonlyArray<SkillInfo>): number =>
  skills.filter((skill) => skill.enabled).length;

/* 通用 */

export const CONTRAST_VALUES = { standard: 100, high: 140 } as const;
export type ContrastLevel = keyof typeof CONTRAST_VALUES;

export const contrastLevel = (value: number): ContrastLevel =>
  value > CONTRAST_VALUES.standard ? "high" : "standard";

export function fontSizeOptions(min: number, max: number) {
  const options: { value: string; label: string }[] = [];
  for (let size = min; size <= max; size += 1)
    options.push({ value: String(size), label: `${size} px` });
  return options;
}

/* 账户与用量 */

/* Sizes */

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** exponent;
  return `${formatFixed(value, value >= 100 || exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

/** The bridge computer saved under the environment's ssh alias. */
export function bridgeComputerFor<C extends { readonly target: { readonly alias: string } }>(
  environmentId: string,
  saved: ReadonlyArray<{ readonly environmentId: string; readonly alias: string }>,
  computers: ReadonlyArray<C>,
): C | null {
  const alias = saved.find((entry) => entry.environmentId === environmentId)?.alias;
  return alias === undefined
    ? null
    : (computers.find((computer) => computer.target.alias === alias) ?? null);
}

/* 我的PAC */

export interface SpecLine {
  readonly cores: number;
  readonly memoryBytes: number;
  readonly diskBytes: number | null;
}

export function systemSpec(system: {
  readonly cpu: { readonly cores: number };
  readonly memory: { readonly totalBytes: number };
  readonly disk: { readonly totalBytes: number } | null;
}): SpecLine {
  return {
    cores: system.cpu.cores,
    memoryBytes: system.memory.totalBytes,
    diskBytes: system.disk?.totalBytes ?? null,
  };
}

/** Whole days the computer has been up, at least 0. */
export const uptimeDays = (seconds: number): number => Math.max(0, Math.floor(seconds / 86_400));

export interface StorageUse {
  readonly usedBytes: number;
  readonly totalBytes: number;
  /** 0–100, rounded. */
  readonly percent: number;
}

export function storageUse(
  disk: { readonly usedBytes: number; readonly totalBytes: number } | null,
): StorageUse | null {
  if (
    !disk ||
    !Number.isFinite(disk.totalBytes) ||
    disk.totalBytes <= 0 ||
    !Number.isFinite(disk.usedBytes) ||
    disk.usedBytes < 0
  )
    return null;
  return {
    usedBytes: disk.usedBytes,
    totalBytes: disk.totalBytes,
    percent: Math.min(100, Math.round((disk.usedBytes / disk.totalBytes) * 100)),
  };
}

export interface CleanupGroup {
  readonly category: "cache" | "build" | "logs";
  readonly bytes: number;
  readonly items: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly path: string;
    readonly bytes: number;
  }>;
}

/** The preview grouped by category (caches, build output, logs), biggest first inside each. */
export function groupCleanup(
  items: ReadonlyArray<{
    readonly id: string;
    readonly category: CleanupGroup["category"];
    readonly label: string;
    readonly path: string;
    readonly bytes: number;
  }>,
): CleanupGroup[] {
  const order: CleanupGroup["category"][] = ["cache", "build", "logs"];
  return order.flatMap((category) => {
    const inGroup = items
      .filter((item) => item.category === category)
      .toSorted((a, b) => b.bytes - a.bytes);
    return inGroup.length === 0
      ? []
      : [{ category, bytes: inGroup.reduce((sum, item) => sum + item.bytes, 0), items: inGroup }];
  });
}

/** Sum of the selected items. */
export const selectedBytes = (
  items: ReadonlyArray<{ readonly id: string; readonly bytes: number }>,
  selected: ReadonlySet<string>,
): number => items.reduce((sum, item) => (selected.has(item.id) ? sum + item.bytes : sum), 0);

/* 设备协同 */

/** Grants keys in the order the card shows them (2.7); labels come from the page. */
export const DEVICE_CAPABILITY_KEYS = [
  "gpu",
  "exec",
  "files",
  "screen",
  "camera",
  "mic",
  "clipboard",
  "forward",
] as const;
export type DeviceCapabilityKey = (typeof DEVICE_CAPABILITY_KEYS)[number];

export const ROLE_NOTE_MAX = 500;

export interface DeviceCard {
  readonly id: string;
  readonly name: string;
  readonly os: string;
  readonly tone: PacTone;
  readonly status: "available" | "busy" | "paused" | "offline";
  /** The switch on the card: lending is on (not paused). */
  readonly lending: boolean;
  readonly roleNote: string;
  readonly lastSeen: string | null;
  /** Only the capabilities this device has; on = Agents may use it. */
  readonly capabilities: ReadonlyArray<{ readonly key: DeviceCapabilityKey; readonly on: boolean }>;
  readonly active: ReadonlyArray<{
    readonly callId: string;
    readonly cap: string;
    readonly threadId: string | null;
    readonly botId: string | null;
  }>;
  readonly waitingForDevice: number;
  readonly outdated: boolean;
}

interface DeviceSource {
  readonly deviceId: string;
  readonly name: string;
  readonly os: string;
  readonly online: boolean;
  readonly lastSeen?: string;
  readonly roleNote?: string;
  readonly status: DeviceCard["status"];
  readonly paused: boolean;
  readonly outdated?: boolean;
  readonly toggles: Record<string, boolean>;
  readonly active: ReadonlyArray<{
    readonly callId: string;
    readonly cap: string;
    readonly threadId?: string;
    readonly botId?: string;
    readonly durable?: boolean;
  }>;
  readonly pendingConfirm: ReadonlyArray<unknown>;
}

const STATUS_TONE: Record<DeviceCard["status"], PacTone> = {
  available: "ok",
  busy: "warn",
  paused: "off",
  offline: "off",
};

/** Devices as cards: online first, then by name; capabilities limited to what the device has. */
export function deviceCards(devices: ReadonlyArray<DeviceSource>): DeviceCard[] {
  return devices
    .map((device): DeviceCard => ({
      id: device.deviceId,
      name: device.name,
      os: device.os,
      tone: STATUS_TONE[device.status],
      status: device.status,
      lending: !device.paused,
      roleNote: device.roleNote ?? "",
      lastSeen: device.lastSeen ?? null,
      capabilities: DEVICE_CAPABILITY_KEYS.filter((key) => key in device.toggles).map((key) => ({
        key,
        on: device.toggles[key] === true,
      })),
      active: device.active
        .filter((call) => !call.durable)
        .map((call) => ({
          callId: call.callId,
          cap: call.cap,
          threadId: call.threadId ?? null,
          botId: call.botId ?? null,
        })),
      waitingForDevice: device.pendingConfirm.length,
      outdated: device.outdated === true,
    }))
    .toSorted(
      (a, b) =>
        Number(a.status === "offline") - Number(b.status === "offline") ||
        compareDisplayNames(a.name, b.name),
    );
}

/** 「N 台启用中」: online devices that lend. */
export const lendingCount = (cards: ReadonlyArray<DeviceCard>): number =>
  cards.filter((card) => card.lending && card.status !== "offline").length;

/* Harness CLI · 模型API */

export interface HarnessRow {
  readonly instanceId: string;
  readonly name: string;
  readonly driver: string;
  readonly tone: PacTone;
  /** "ready" = enabled, installed and signed in: it shows in the session picker (4.4). */
  readonly state:
    | "ready"
    | "checking"
    | "unknown"
    | "signed-out"
    | "not-installed"
    | "disabled"
    | "error";
  readonly version: string | null;
}

interface ProviderSource {
  readonly instanceId: string;
  readonly driver: string;
  readonly displayName?: string | undefined;
  readonly enabled: boolean;
  readonly installed: boolean;
  readonly availability?: string | undefined;
  readonly status: string;
  readonly version?: string | null | undefined;
  readonly auth: { readonly status: string };
}

const HARNESS_STATE_TONE: Record<HarnessRow["state"], PacTone> = {
  ready: "ok",
  checking: "off",
  unknown: "off",
  "signed-out": "warn",
  "not-installed": "off",
  disabled: "off",
  error: "error",
};

/**
 * Which per-action rules PAC can set for a Harness: Claude Code reads its own permission rules
 * (T3's Claude driver loads the user settings); the other drivers only follow the session mode.
 */
export const harnessRuleSupport = (driver: string): "claude" | "none" =>
  driver === "claudeAgent" ? "claude" : "none";

export function harnessState(provider: ProviderSource): HarnessRow["state"] {
  if (!provider.enabled || provider.status === "disabled") return "disabled";
  if (provider.availability === "unavailable") return "error";
  // ProviderRegistry emits this placeholder between a settings write and its first probe.
  // Match the onboarding readiness check so that a refresh never offers to install over an existing CLI.
  if (!provider.installed && provider.status === "warning" && provider.auth.status === "unknown")
    return "checking";
  if (!provider.installed) return "not-installed";
  if (provider.auth.status === "unauthenticated") return "signed-out";
  if (provider.status === "error") return "error";
  return provider.auth.status === "authenticated" ? "ready" : "unknown";
}

function usesDefaultCodex(instance: ProviderInstanceConfig) {
  return (
    instance.driver === "codex" &&
    instance.enabled !== false &&
    !instance.accentColor &&
    !instance.environment?.length &&
    (!instance.displayName || instance.displayName === "Codex") &&
    (instance.config === undefined ||
      Equal.equals(instance.config, {}) ||
      Equal.equals(instance.config, { setupMode: "existing" }))
  );
}

/** The old sign-in wizard saved a numbered instance before login, sharing the default CLI and home. */
export function duplicateCodexIds(
  providers: readonly ServerProvider[],
  instances: ServerSettings["providerInstances"] | undefined,
): ReadonlySet<string> {
  const duplicates = new Set<string>();
  const base = providers.find((provider) => provider.instanceId === "codex");
  if (!instances || !base?.enabled || base.driver !== "codex" || base.status === "disabled") {
    return duplicates;
  }
  const defaults = instances[base.instanceId];
  if (defaults && !usesDefaultCodex(defaults)) return duplicates;
  for (const provider of providers) {
    if (provider.driver !== "codex" || !/^codex_(?:[2-9]|[1-9]\d+)$/.test(provider.instanceId))
      continue;
    const instance = instances[provider.instanceId];
    if (
      instance &&
      usesDefaultCodex(instance) &&
      provider.enabled &&
      provider.displayName === base.displayName &&
      !provider.accentColor &&
      provider.installed === base.installed &&
      provider.version === base.version &&
      provider.status === base.status &&
      provider.continuation?.groupKey === base.continuation?.groupKey &&
      Equal.equals(provider.runtimePaths, base.runtimePaths) &&
      Equal.equals(provider.auth, base.auth)
    ) {
      duplicates.add(provider.instanceId);
    }
  }
  return duplicates;
}

/** The computer's Harness instances: ready ones first, then by name. */
export function harnessRows(providers: ReadonlyArray<ProviderSource>): HarnessRow[] {
  const rank: Record<HarnessRow["state"], number> = {
    ready: 0,
    "signed-out": 1,
    checking: 2,
    unknown: 2,
    error: 3,
    "not-installed": 4,
    disabled: 5,
  };
  return providers
    .map((provider): HarnessRow => {
      const state = harnessState(provider);
      return {
        instanceId: provider.instanceId,
        name: provider.displayName ?? provider.driver,
        driver: provider.driver,
        tone: HARNESS_STATE_TONE[state],
        state,
        version: provider.version ?? null,
      };
    })
    .toSorted((a, b) => rank[a.state] - rank[b.state] || compareDisplayNames(a.name, b.name));
}

/** Modes above the ceiling cannot be the default (4.9). Order: least to most freedom. */
export const RUNTIME_MODE_ORDER = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
] as const;
export type PacRuntimeModeName = (typeof RUNTIME_MODE_ORDER)[number];

export function modeAllowedUnder(
  mode: PacRuntimeModeName,
  ceiling: PacRuntimeModeName | null,
): boolean {
  return (
    ceiling === null || RUNTIME_MODE_ORDER.indexOf(mode) <= RUNTIME_MODE_ORDER.indexOf(ceiling)
  );
}

/* 连接器 */

export interface ConnectorRow {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly tone: PacTone;
  readonly state: ReturnType<typeof serverStatus>;
  readonly presetId?: string;
  readonly toolCount: number;
  readonly pendingTools: number;
}

interface PresetSource {
  readonly connect: McpServerPreset["connect"];
  readonly id: string;
  readonly title: string;
  readonly description: string;
}

export function connectorRows(
  servers: ReadonlyArray<McpServerInfo>,
  presets: ReadonlyArray<PresetSource>,
): ConnectorRow[] {
  return servers.map((server) => {
    const preset = presets.find((candidate) => matchesServer(server, candidate.connect));
    const state = serverStatus(server);
    return {
      ...(preset && { presetId: preset.id }),
      name: server.name,
      title: preset?.title ?? server.name,
      description: preset?.description ?? server.endpoint,
      tone:
        state === "connected"
          ? "ok"
          : state === "down"
            ? "error"
            : state === "pending" || state === "signin" || state === "inactive"
              ? "warn"
              : "off",
      state,
      toolCount: server.toolCount,
      pendingTools: server.pendingTools,
    };
  });
}

/** Case-insensitive match on title, name and description. */
export function matchesQuery(query: string, ...fields: ReadonlyArray<string | undefined>): boolean {
  const needle = query.trim().toLocaleLowerCase();
  return needle.length === 0 || fields.some((field) => field?.toLocaleLowerCase().includes(needle));
}

/** Tools of one MCP server, and PAC's own tools grouped by source, for the tool lists. */
export function toolsOfServer<T extends { readonly source: string; readonly provider: string }>(
  tools: ReadonlyArray<T>,
  server: string,
): T[] {
  return tools.filter((tool) => tool.source === "mcp" && tool.provider === server);
}

/** Strip the PAC MCP prefix (`pac_mcp_<provider>_`) and `[provider] ` tag for display. */
export function mcpToolDisplay(tool: Pick<ToolInfo, "name" | "provider" | "description">) {
  const prefix = `pac_mcp_${tool.provider}_`
    .toLowerCase()
    .replace(/[^a-z0-9_]+/gu, "_")
    .replace(/_+/gu, "_");
  const shortName = tool.name.startsWith(prefix) ? tool.name.slice(prefix.length) : tool.name;
  const tag = `[${tool.provider}] `;
  const description = tool.description.startsWith(tag)
    ? tool.description.slice(tag.length)
    : tool.description;
  return {
    shortName,
    label: shortName.replaceAll("_", " "),
    description,
  };
}

export function builtinToolGroups<T extends { readonly source: string; readonly name: string }>(
  tools: ReadonlyArray<T>,
): { readonly source: "builtin" | "app" | "device"; readonly tools: T[] }[] {
  return (["builtin", "app", "device"] as const).flatMap((source) => {
    const inSource = tools
      .filter((tool) => tool.source === source)
      .toSorted((a, b) => compareDisplayNames(a.name, b.name));
    return inSource.length === 0 ? [] : [{ source, tools: inSource }];
  });
}

/* 技能 */

export type SkillFilter = "all" | "enabled" | "disabled";
export type SkillOrigin = "builtin" | "shared" | "mine";

export const skillOrigin = (skill: Pick<SkillInfo, "builtin" | "shared">): SkillOrigin =>
  skill.builtin ? "builtin" : skill.shared ? "shared" : "mine";

/** Filtered, built-in first, then by name. */
export function visibleSkills<S extends Pick<SkillInfo, "name" | "enabled" | "builtin" | "shared">>(
  skills: ReadonlyArray<S>,
  filter: SkillFilter,
): S[] {
  const rank: Record<SkillOrigin, number> = { builtin: 0, shared: 1, mine: 2 };
  return skills
    .filter((skill) => filter === "all" || skill.enabled === (filter === "enabled"))
    .toSorted(
      (a, b) => rank[skillOrigin(a)] - rank[skillOrigin(b)] || compareDisplayNames(a.name, b.name),
    );
}

/** A pasted SKILL.md or a git URL; null when neither. */
export function skillImportBody(text: string, shared: boolean) {
  const value = text.trim();
  if (value.length === 0) return null;
  if (/^(?:[a-z]+:\/\/|git@)/iu.test(value)) {
    if (!/^https:\/\//iu.test(value) || /[\\\s?#]/u.test(value)) return null;
    try {
      const url = new URL(value);
      if (url.username || url.password) return null;
      return { git: value, shared };
    } catch {
      return null;
    }
  }
  return { content: value, shared };
}

/* 记忆与指令 */

/** "2026-11-15T…" to a short local date; "" when missing or invalid. */
export function shortDate(iso: string | undefined, locale?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString(locale, { month: "short", day: "numeric" });
}

/* 隐私与安全 */

/** Analytics are off only when the computer's managed policy says so (image: limits.telemetry false). */
export const telemetryState = (
  policy:
    | { readonly limits?: { readonly telemetry?: boolean | undefined } | undefined }
    | null
    | undefined,
): "off" | "unlocked" => (policy?.limits?.telemetry === false ? "off" : "unlocked");

/* 关于 PAC */

export interface UpdateSummary {
  readonly kind: "available" | "downloaded" | "current" | "manual";
  readonly version: string | null;
  readonly tone: PacTone;
}

/** The desktop updater's state in one line. */
export function updateSummary(
  state: {
    readonly enabled: boolean;
    readonly status: string;
    readonly availableVersion: string | null;
    readonly downloadedVersion: string | null;
  } | null,
): UpdateSummary {
  if (state === null || !state.enabled) return { kind: "manual", version: null, tone: "off" };
  if (state.downloadedVersion)
    return { kind: "downloaded", version: state.downloadedVersion, tone: "warn" };
  if (state.availableVersion)
    return { kind: "available", version: state.availableVersion, tone: "warn" };
  return { kind: "current", version: null, tone: "ok" };
}
