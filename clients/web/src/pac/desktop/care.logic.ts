/**
 * 桌面 · 清理与优化 without React: one list of what can be cleaned (the files service's PAC data
 * and unused images, the maintenance planner's caches, build output and old logs), which app a
 * container belongs to, and what the widget says.
 */
import type {
  FileCleanupTarget,
  FileDockerCleanupTarget,
  FileUsage,
  PacCleanupPreview,
  PacMemoryReport,
  PacMemoryUser,
  PacSystemInfo,
} from "@t3tools/pac-contracts";

import { msg } from "gt-react";
import { m } from "~/i18n/messages";

const fileTargets = {
  cache: msg("PAC cache"),
  trash: msg("Trash"),
  uploads: msg("Uploads inactive for over 1 hour"),
  versions: msg("File version history"),
  docker: msg("Docker build cache"),
  "docker-images": msg("Unused container images, including untagged images"),
} as const;

export type CareItemSource =
  | { readonly kind: "files"; readonly target: FileCleanupTarget | FileDockerCleanupTarget }
  | { readonly kind: "maintenance"; readonly id: string };

export interface CareItem {
  /** "files:trash", "maintenance:cache:.npm/_cacache" */
  readonly id: string;
  readonly group: "pac" | "docker" | "cache" | "build" | "logs";
  readonly label: string;
  readonly path?: string;
  readonly bytes: number;
  /** Costs a download to get back: offered, not chosen ahead, and not part of the promise. */
  readonly optIn: boolean;
  readonly source: CareItemSource;
}

const GROUP_ORDER: Record<CareItem["group"], number> = {
  pac: 0,
  docker: 1,
  cache: 2,
  build: 3,
  logs: 4,
};

/** Both cleanup sources as one list, grouped, biggest first inside a group; empty items left out. */
export function careItems(preview: PacCleanupPreview | undefined): CareItem[] {
  if (!preview?.fileItems) return [];
  const items: CareItem[] = [];
  for (const entry of preview.fileItems) {
    if (!(entry.bytes > 0) || !Object.hasOwn(fileTargets, entry.target)) continue;
    items.push({
      id: `files:${entry.target}`,
      group: entry.target === "docker" || entry.target === "docker-images" ? "docker" : "pac",
      label: m(fileTargets[entry.target]),
      bytes: entry.bytes,
      optIn: entry.optIn === true,
      source: { kind: "files", target: entry.target },
    });
  }
  for (const entry of preview.items) {
    if (!(entry.bytes > 0)) continue;
    items.push({
      id: `maintenance:${entry.id}`,
      group: entry.category,
      label: entry.category === "logs" ? m(msg("Logs older than 3 days")) : entry.label,
      path: entry.path,
      bytes: entry.bytes,
      optIn: false,
      source: { kind: "maintenance", id: entry.id },
    });
  }
  return items.toSorted((a, b) => GROUP_ORDER[a.group] - GROUP_ORDER[b.group] || b.bytes - a.bytes);
}

export const totalBytes = (items: ReadonlyArray<{ readonly bytes: number }>) =>
  items.reduce((sum, item) => sum + item.bytes, 0);

/** Only replaceable caches are preselected. Recovery data and old logs require an explicit choice. */
export const defaultSelection = (items: ReadonlyArray<CareItem>): Set<string> =>
  new Set(
    items
      .filter(
        (item) =>
          !item.optIn &&
          (item.source.kind === "maintenance"
            ? item.group === "cache" || item.group === "build"
            : item.source.target === "cache" || item.source.target === "docker"),
      )
      .map((item) => item.id),
  );

export interface CareGroup {
  readonly group: CareItem["group"];
  readonly items: ReadonlyArray<CareItem>;
  readonly bytes: number;
}

/** The sorted list cut into its groups, each with its size. */
export function careGroups(items: ReadonlyArray<CareItem>): CareGroup[] {
  const groups: { group: CareItem["group"]; items: CareItem[] }[] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (last?.group === item.group) last.items.push(item);
    else groups.push({ group: item.group, items: [item] });
  }
  return groups.map((entry) => ({ ...entry, bytes: totalBytes(entry.items) }));
}

/** The server validates all items against one preview before any deletion. */
export const cleanupIds = (items: readonly CareItem[]): string[] =>
  items.map(({ source, id }) => (source.kind === "files" ? id : source.id));

/** "pac.sheets" -> "pac-sheets", as the runtime names an app's containers (apps/manifest.ts). */
export function appSlug(id: string): string {
  const slug = id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/g, "");
  return slug || "app";
}

/**
 * The app a container belongs to: `pac-app-<slug>` (one container) or `pac-app-<slug>-<service>-1`
 * (compose). The longest matching slug wins, so "pac-app-a-b" is not taken for app "a".
 */
export function appOfContainer<T extends { readonly id: string }>(
  name: string,
  apps: ReadonlyArray<T>,
): T | null {
  let best: { app: T; length: number } | null = null;
  for (const app of apps) {
    const base = `pac-app-${appSlug(app.id)}`;
    if (name !== base && !name.startsWith(`${base}-`)) continue;
    if (!best || base.length > best.length) best = { app, length: base.length };
  }
  return best?.app ?? null;
}

/** Well-known processes on a cloud computer, named for people. */
export type KnownProcess =
  | "runtime"
  | "browser"
  | "desktop"
  | "memory"
  | "docker"
  | "claude"
  | "codex"
  | "node"
  | "python";

export function knownProcess(name: string): KnownProcess | null {
  const lower = name.toLowerCase();
  if (lower === "t3" || lower.startsWith("t3-")) return "runtime";
  if (/^(chrome|chromium|google-chrome)/.test(lower)) return "browser";
  if (/^(xvfb|xtigervnc|xvnc|xfce|xfwm|x11vnc|websockify)/.test(lower)) return "desktop";
  if (lower.startsWith("everos")) return "memory";
  if (lower === "dockerd" || lower === "containerd" || lower.startsWith("containerd-"))
    return "docker";
  if (lower === "claude") return "claude";
  if (lower === "codex") return "codex";
  if (lower === "node" || lower === "bun") return "node";
  if (/^python/.test(lower)) return "python";
  return null;
}

export interface MemoryRow {
  readonly key: string;
  readonly user: PacMemoryUser;
  /** The app this container runs; null for processes and unknown containers. */
  readonly appId: string | null;
  readonly appTitle: string | null;
  readonly appRunning: boolean;
  readonly known: KnownProcess | null;
}

/** Top memory users with their apps; an app's containers (compose) are merged into one row. */
export function memoryRows(
  report: PacMemoryReport,
  apps: ReadonlyArray<{
    readonly id: string;
    readonly title: string | null;
    readonly state?: string | undefined;
  }>,
): MemoryRow[] {
  const rows: MemoryRow[] = [];
  const byApp = new Map<string, number>();
  for (const user of report.top) {
    const app = user.kind === "container" ? appOfContainer(user.name, apps) : null;
    if (app) {
      const at = byApp.get(app.id);
      if (at !== undefined) {
        const row = rows[at]!;
        rows[at] = {
          ...row,
          user: {
            ...row.user,
            bytes: row.user.bytes + user.bytes,
            ...(row.user.cpuPercent !== undefined || user.cpuPercent !== undefined
              ? { cpuPercent: (row.user.cpuPercent ?? 0) + (user.cpuPercent ?? 0) }
              : {}),
          },
        };
        continue;
      }
      byApp.set(app.id, rows.length);
    }
    rows.push({
      key: `${user.kind}:${user.name}`,
      user,
      appId: app?.id ?? null,
      appTitle: app?.title ?? null,
      appRunning: app ? app.state === "running" || app.state === undefined : false,
      known: user.kind === "process" ? knownProcess(user.name) : null,
    });
  }
  return rows.toSorted((a, b) => b.user.bytes - a.user.bytes);
}

/**
 * What a memory row offers: stop its app (it starts again when opened), end its processes, or
 * nothing (a container that is no app, the runtime, a system service).
 */
export function memoryAction(row: MemoryRow): "stop-app" | "end-processes" | null {
  if (row.appId !== null) return row.appRunning ? "stop-app" : null;
  if (
    row.user.kind === "process" &&
    row.user.pids?.length &&
    row.user.pids.every((pid) => row.user.startIds?.[pid])
  )
    return "end-processes";
  return null;
}

export interface CareSummary {
  /** Bytes the widget can promise (opt-in items left out); null until the files service answered. */
  readonly cleanableBytes: number | null;
  readonly diskPercent: number | null;
  readonly availableMemoryBytes: number | null;
  readonly memoryPercent: number | null;
  /** "warn" from 90 % disk or memory. */
  readonly tone: "ok" | "warn" | "unknown";
}

const pct = (used: number, total: number) =>
  total > 0 ? Math.min(100, Math.max(0, Math.round((used / total) * 100))) : null;

/**
 * The widget's numbers. Memory comes from the memory report (MemAvailable) when the runtime has
 * it, otherwise from /pac/system, whose "used" counts the page cache and reads high on Linux.
 */
export function careSummary(input: {
  readonly usage: FileUsage | null;
  readonly memory: PacMemoryReport | null;
  readonly system: PacSystemInfo | null;
}): CareSummary {
  const { usage, memory, system } = input;
  const diskPercent = usage ? pct(usage.disk.used, usage.disk.total) : null;
  const availableMemoryBytes = memory
    ? memory.availableBytes
    : system
      ? Math.max(0, system.memory.totalBytes - system.memory.usedBytes)
      : null;
  const memoryPercent = memory
    ? pct(memory.usedBytes, memory.totalBytes)
    : system
      ? pct(system.memory.usedBytes, system.memory.totalBytes)
      : null;
  const known = diskPercent !== null || memoryPercent !== null;
  return {
    cleanableBytes: usage ? totalBytes(usage.cleanable.filter((item) => !item.optIn)) : null,
    diskPercent,
    availableMemoryBytes,
    memoryPercent,
    tone: !known
      ? "unknown"
      : (diskPercent ?? 0) >= 90 || (memoryPercent ?? 0) >= 90
        ? "warn"
        : "ok",
  };
}
