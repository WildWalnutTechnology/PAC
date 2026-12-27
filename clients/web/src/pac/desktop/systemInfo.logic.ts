/**
 * Pure formatting and data shaping for the 工作电脑 (SystemInfoWindow) desktop app.
 */
import type {
  DesktopEgress,
  EnvironmentCapabilities,
  InstalledApp,
  PacMemoryReport,
  PacProcessUsage,
  PacSystemDetails,
  PacSystemInfo,
  PacVersions,
} from "@t3tools/pac-contracts";

import { formatBytes, formatFixed } from "~/lib/formatBytes";

import { memoryRows } from "./care.logic";
import type { ConnectionReadout } from "./desktop.logic";

export interface UptimeParts {
  readonly days: number;
  readonly hours: number;
  readonly minutes: number;
}

export function uptimeParts(seconds: number): UptimeParts {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const days = Math.floor(safe / 86_400);
  const hours = Math.floor((safe % 86_400) / 3_600);
  const minutes = Math.floor((safe % 3_600) / 60);
  return { days, hours, minutes };
}

export function formatClockSpeed(mhz: number | null | undefined): string | null {
  if (mhz === null || mhz === undefined || !Number.isFinite(mhz) || mhz <= 0) return null;
  if (mhz >= 1_000) return `${formatFixed(mhz / 1_000, 2)} GHz`;
  return `${Math.round(mhz)} MHz`;
}

export function formatLoadAverage(load: readonly [number, number, number]): string {
  return load.map((value) => formatFixed(Number.isFinite(value) ? value : 0, 2)).join(" · ");
}

export type UsageLevel = "normal" | "high" | "warn";

export function usageLevel(percent: number): UsageLevel {
  if (percent >= 90) return "warn";
  if (percent >= 75) return "high";
  return "normal";
}

export interface MemorySegments {
  readonly totalBytes: number;
  readonly usedBytes: number;
  readonly availableBytes: number;
  readonly cacheBytes: number;
  readonly usedPercent: number;
  readonly cachePercent: number;
  readonly swap: {
    readonly totalBytes: number;
    readonly usedBytes: number;
    readonly percent: number;
  } | null;
}

/** Combines live PacSystemInfo with richer PacMemoryReport when available. */
export function memorySegments(
  info: PacSystemInfo | null,
  memory: PacMemoryReport | null,
): MemorySegments | null {
  const totalBytes = memory?.totalBytes ?? info?.memory.totalBytes ?? 0;
  if (totalBytes <= 0) return null;
  const usedBytes = memory?.usedBytes ?? info?.memory.usedBytes ?? 0;
  const availableBytes = memory?.availableBytes ?? Math.max(0, totalBytes - usedBytes);
  const cacheBytes = memory?.cacheBytes ?? 0;
  const usedPercent = Math.min(100, Math.max(0, Math.round((usedBytes / totalBytes) * 100)));
  const rawCachePercent = Math.min(100, Math.max(0, Math.round((cacheBytes / totalBytes) * 100)));
  const cachePercent = Math.min(rawCachePercent, Math.max(0, 100 - usedPercent));
  const swap =
    memory?.swap && memory.swap.totalBytes > 0
      ? {
          totalBytes: memory.swap.totalBytes,
          usedBytes: memory.swap.usedBytes,
          percent: Math.min(
            100,
            Math.max(0, Math.round((memory.swap.usedBytes / memory.swap.totalBytes) * 100)),
          ),
        }
      : null;
  return {
    totalBytes,
    usedBytes,
    availableBytes,
    cacheBytes,
    usedPercent,
    cachePercent,
    swap,
  };
}

export type ProcessSort = "cpu" | "memory";

export type CleanupTask = {
  readonly name: string;
  readonly bytes: number;
  readonly cpu: number | null;
} & (
  | { readonly kind: "app"; readonly id: string }
  | { readonly kind: "process"; readonly pid: number; readonly startId: string | null }
);

/** A process needs identity from its own sample. A matching name in a separate report is insufficient. */
export function cleanupTasks(
  sort: ProcessSort,
  processes: readonly PacProcessUsage[],
  memory: PacMemoryReport | undefined,
  apps: readonly InstalledApp[],
): CleanupTask[] {
  const tasks: CleanupTask[] = processes.map((proc) => ({
    kind: "process",
    name: proc.name,
    pid: proc.pid,
    bytes: proc.rssBytes,
    cpu: proc.cpuPercent,
    startId: proc.canStop && proc.startId ? proc.startId : null,
  }));
  if (memory?.containers) {
    const rows = memoryRows(
      { ...memory, top: memory.containers },
      apps.filter((app) => app.kind === "docker"),
    );
    for (const row of rows) {
      if (!row.appId || !row.appRunning) continue;
      tasks.push({
        kind: "app",
        id: row.appId,
        name: row.appTitle ?? row.user.name,
        bytes: row.user.bytes,
        cpu: row.user.cpuPercent ?? null,
      });
    }
  }
  return tasks.toSorted((a, b) => {
    const cpu = (b.cpu ?? -1) - (a.cpu ?? -1);
    const bytes = b.bytes - a.bytes;
    return sort === "cpu" ? cpu || bytes : bytes || cpu;
  });
}

export function sortProcesses(
  processes: ReadonlyArray<PacProcessUsage>,
  sortBy: ProcessSort,
  limit = 10,
): PacProcessUsage[] {
  return processes
    .toSorted((a, b) =>
      sortBy === "cpu"
        ? b.cpuPercent - a.cpuPercent || b.rssBytes - a.rssBytes
        : b.rssBytes - a.rssBytes || b.cpuPercent - a.cpuPercent,
    )
    .slice(0, limit);
}

const TOOLCHAIN_ORDER = [
  "node",
  "python",
  "go",
  "rust",
  "java",
  "docker",
  "git",
  "cuda",
  "claude",
  "codex",
];

export function sortToolchains(
  toolchains: Readonly<Record<string, string>> | undefined,
): Array<readonly [string, string]> {
  if (!toolchains) return [];
  return Object.entries(toolchains).toSorted(([a], [b]) => {
    const aIdx = TOOLCHAIN_ORDER.indexOf(a);
    const bIdx = TOOLCHAIN_ORDER.indexOf(b);
    if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
    if (aIdx !== -1) return -1;
    if (bIdx !== -1) return 1;
    return a.localeCompare(b);
  });
}

/** Builds a plain-text diagnostic summary for clipboard export. */
export function formatSystemSummary(input: {
  readonly label: string | null;
  readonly info: PacSystemInfo | null;
  readonly details: PacSystemDetails | null;
  readonly memory: PacMemoryReport | null;
  readonly capabilities: EnvironmentCapabilities | null;
  readonly versions: PacVersions | null;
  readonly egress: DesktopEgress | null;
  readonly readout: ConnectionReadout;
}): string {
  const lines: string[] = [];
  const name = input.label ?? input.info?.hostname ?? "Work computer";
  lines.push(`Computer: ${name}`);
  if (input.info) {
    lines.push(`Hostname: ${input.info.hostname}`);
    lines.push(
      `OS: ${input.info.os.name} (${input.info.os.platform}/${input.info.os.arch}, kernel ${input.info.os.release})`,
    );
    const speed = formatClockSpeed(input.details?.hardware.cpuSpeedMHz);
    lines.push(
      `CPU: ${input.info.cpu.model || "Unknown"} · ${input.info.cpu.cores} cores${speed ? ` · ${speed}` : ""} (${Math.round(input.info.cpu.percent)}%${input.info.cpu.scope === "container" ? "" : `, load ${formatLoadAverage(input.info.cpu.loadAverage)}`})`,
    );
  }
  if (input.details?.hardware.model) {
    lines.push(
      `Hardware: ${input.details.hardware.model}${input.details.hardware.virtualization ? ` (${input.details.hardware.virtualization})` : ""}`,
    );
  }
  const gpus = input.capabilities?.gpus ?? [];
  if (gpus.length > 0) {
    lines.push(
      `GPU: ${gpus.map((gpu) => `${gpu.name}${gpu.memoryMb ? ` (${formatBytes(gpu.memoryMb * 1024 * 1024)})` : ""}`).join(", ")}`,
    );
  }
  const mem = memorySegments(input.info, input.memory);
  if (mem) {
    lines.push(
      `Memory: ${formatBytes(mem.usedBytes)} / ${formatBytes(mem.totalBytes)} (${mem.usedPercent}%)`,
    );
  }
  if (input.info?.disk) {
    lines.push(
      `Disk (${input.info.disk.path}): ${formatBytes(input.info.disk.usedBytes)} / ${formatBytes(input.info.disk.totalBytes)} (${Math.round(input.info.disk.percent)}%)`,
    );
  }
  if (input.readout.tailnetHost) {
    lines.push(
      `Network: ${input.readout.tailnetHost}${input.readout.path ? ` · ${input.readout.path}` : ""}${input.readout.latencyMs !== null ? ` · ${input.readout.latencyMs} ms` : ""}`,
    );
  }
  if (input.egress?.ok) {
    lines.push(`Public IP: ${input.egress.ip}${input.egress.org ? ` (${input.egress.org})` : ""}`);
  }
  if (input.versions) {
    const parts = [
      input.versions.runtime ? `runtime ${input.versions.runtime}` : null,
      `t3 ${input.versions.t3}`,
      input.versions.pacNode ? `Pac device service ${input.versions.pacNode}` : null,
    ].filter(Boolean);
    lines.push(`Versions: ${parts.join(" · ")}`);
  }
  const tools = sortToolchains(input.capabilities?.toolchains);
  if (tools.length > 0) {
    lines.push(`Toolchains: ${tools.map(([k, v]) => `${k} ${v}`).join(", ")}`);
  }
  return lines.join("\n");
}
