// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Reads /proc, ps and docker outside Effect.
/**
 * 桌面 · 清理与优化: who holds the memory (app containers and processes outside them) and the
 * guards pac-agent keeps on a cloud computer. Reads only; ending processes is in processes.ts.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { PacMemoryReport, PacMemoryUser, PacResourceGuards } from "@t3tools/pac-contracts";

import { parseDockerSize } from "../files/usage.ts";
import { hostPlatform, isRecord } from "../util.ts";
import { computerCgroup, containerMemory } from "./container.ts";
import { listProcesses, selfProcess, stoppablePids } from "./processes.ts";

export const TOP_USERS = 12;
const CACHE_MS = 10_000;

/** /proc/meminfo -> bytes per field ("MemTotal: 2014312 kB"). */
export function parseMeminfo(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of text.split("\n")) {
    const match = /^([\w()]+):\s+(\d+)(?:\s+kB)?/.exec(line);
    if (match) out[match[1]!] = Number(match[2]) * (line.includes("kB") ? 1024 : 1);
  }
  return out;
}

/**
 * macOS `vm_stat` -> what programs can still get. The files a Mac keeps in memory do not count as
 * used, as in its own Activity Monitor.
 */
export function parseVmStat(text: string, totalBytes: number): number | undefined {
  const pages = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(text)?.[1]);
  const used =
    pages("Anonymous pages") -
    pages("Pages purgeable") +
    pages("Pages wired down") +
    pages("Pages occupied by compressor");
  const available = totalBytes - used * Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  return available >= 0 && available <= totalBytes ? available : undefined;
}

/** What programs can still get, where neither a control group nor /proc/meminfo tells. */
export async function freeMemory(): Promise<number> {
  const stat = hostPlatform() === "darwin" ? await run("vm_stat", [], 2000) : undefined;
  return parseVmStat(stat ?? "", NodeOS.totalmem()) ?? NodeOS.freemem();
}

/** Merges processes by name; `stoppable` holds the pids the widget may end. */
export function groupProcesses(
  rows: ReadonlyArray<{ name: string; bytes: number; pid?: number; startId?: string }>,
  stoppable: ReadonlySet<number> = new Set(),
): PacMemoryUser[] {
  const byName = new Map<
    string,
    { bytes: number; count: number; startIds: Record<string, string> }
  >();
  for (const row of rows) {
    if (!row.name || !(row.bytes > 0)) continue;
    const entry = byName.get(row.name) ?? { bytes: 0, count: 0, startIds: {} };
    entry.bytes += row.bytes;
    entry.count += 1;
    if (row.pid !== undefined && row.startId && stoppable.has(row.pid)) {
      entry.startIds[row.pid] = row.startId;
    }
    byName.set(row.name, entry);
  }
  return [...byName].map(([name, { bytes, count, startIds }]) => {
    const pids = Object.keys(startIds).map(Number);
    return {
      kind: "process" as const,
      name,
      bytes,
      count,
      ...(pids.length > 0 ? { pids, startIds } : {}),
    };
  });
}

/**
 * `docker stats --no-stream --format '{{json .}}'` lines -> containers and their memory. `self`
 * is this computer's host name: when the runtime itself runs in a container, that container holds
 * every process already listed and is left out.
 */
export function parseDockerStats(text: string, self?: string): PacMemoryUser[] {
  const out: PacMemoryUser[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as unknown;
      if (!isRecord(row) || typeof row.Name !== "string" || typeof row.MemUsage !== "string")
        continue;
      const id = typeof row.ID === "string" ? row.ID : "";
      if (
        self &&
        (row.Name === self || (id !== "" && (id.startsWith(self) || self.startsWith(id))))
      )
        continue;
      const used = row.MemUsage.split("/")[0] ?? "";
      const cpu =
        typeof row.CPUPerc === "string" ? /^(\d+(?:\.\d+)?)%$/.exec(row.CPUPerc.trim()) : null;
      out.push({
        kind: "container",
        name: row.Name,
        bytes: parseDockerSize(used),
        ...(cpu ? { cpuPercent: Number(cpu[1]) } : {}),
      });
    } catch {
      // not JSON
    }
  }
  return out;
}

/** "SystemMaxUse=500M" in a journald drop-in -> bytes. */
export function parseJournalCap(text: string): number | null {
  const match = /^\s*SystemMaxUse\s*=\s*(\d+(?:\.\d+)?)\s*([KMGT]?)/im.exec(text);
  if (!match) return null;
  const unit = { "": 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }[
    match[2]!.toUpperCase()
  ];
  return Math.round(Number(match[1]) * (unit ?? 1));
}

/** pac-agent's state file -> the last automatic cleanup. */
export function parseCareState(text: string): PacResourceGuards["lastAutoClean"] {
  try {
    const state = JSON.parse(text) as unknown;
    const last = isRecord(state) ? state.lastAutoClean : undefined;
    if (!isRecord(last) || typeof last.at !== "string") return null;
    const freed = Number(last.freedBytes);
    return { at: last.at, freedBytes: Number.isFinite(freed) && freed > 0 ? freed : 0 };
  } catch {
    return null;
  }
}

const run = (command: string, args: string[], timeout: number) =>
  new Promise<string | undefined>((resolve) => {
    NodeChildProcess.execFile(command, args, { timeout, maxBuffer: 4 << 20 }, (error, stdout) =>
      resolve(error ? undefined : stdout),
    );
  });

const readText = (path: string) => NodeFS.promises.readFile(path, "utf8").catch(() => undefined);

export interface MemoryPaths {
  proc: string;
  journalDropIn: string;
  careState: string;
  agent: string;
}

export const MEMORY_PATHS: MemoryPaths = {
  proc: "/proc",
  journalDropIn: "/etc/systemd/journald.conf.d/50-pac.conf",
  careState: "/var/lib/pac-agent/resource-care.json",
  agent: "/opt/pac/bin/aco-updater",
};

async function guards(paths: MemoryPaths): Promise<PacResourceGuards | null> {
  if (hostPlatform() !== "linux") return null;
  const managed =
    NodeFS.existsSync(paths.agent) ||
    (paths.agent === MEMORY_PATHS.agent && NodeFS.existsSync("/opt/pac/bin/pac-agent"));
  if (!managed) return null;
  const [active, swaps, dropIn, state] = await Promise.all([
    run("systemctl", ["is-active", "earlyoom"], 3000),
    readText(NodePath.join(paths.proc, "swaps")),
    readText(paths.journalDropIn),
    readText(paths.careState),
  ]);
  const installed = ["/usr/bin/earlyoom", "/usr/sbin/earlyoom"].some((bin) =>
    NodeFS.existsSync(bin),
  );
  return {
    earlyoom: active?.trim() === "active" ? "active" : installed ? "inactive" : "missing",
    zram: /\/dev\/zram/.test(swaps ?? ""),
    journalCapBytes: dropIn ? parseJournalCap(dropIn) : null,
    lastAutoClean: state ? parseCareState(state) : null,
  };
}

export async function readMemoryReport(
  paths: MemoryPaths = MEMORY_PATHS,
  now = new Date(),
): Promise<PacMemoryReport> {
  const linux = hostPlatform() === "linux";
  const group = paths.proc === MEMORY_PATHS.proc ? await computerCgroup() : undefined;
  const [meminfoText, processes, docker, guard, scoped] = await Promise.all([
    linux ? readText(NodePath.join(paths.proc, "meminfo")) : Promise.resolve(undefined),
    listProcesses(paths.proc),
    group ? undefined : run("docker", ["stats", "--no-stream", "--format", "{{json .}}"], 8000),
    guards(paths),
    group && containerMemory(group),
  ]);
  const meminfo = parseMeminfo(meminfoText ?? "");
  const totalBytes = scoped?.totalBytes ?? meminfo.MemTotal ?? NodeOS.totalmem();
  const availableBytes = scoped?.availableBytes ?? meminfo.MemAvailable ?? (await freeMemory());
  const cacheBytes = (meminfo.Buffers ?? 0) + (meminfo.Cached ?? 0) + (meminfo.SReclaimable ?? 0);
  const swapTotal = meminfo.SwapTotal ?? 0;
  const containers = parseDockerStats(docker ?? "", NodeOS.hostname());
  const top = [...containers, ...groupProcesses(processes, stoppablePids(processes, selfProcess()))]
    .filter((user) => user.bytes > 0)
    .toSorted((a, b) => b.bytes - a.bytes)
    .slice(0, TOP_USERS);
  return {
    totalBytes,
    usedBytes: Math.max(0, totalBytes - availableBytes),
    availableBytes,
    cacheBytes: scoped?.cacheBytes ?? cacheBytes,
    swap: scoped
      ? scoped.swap
      : swapTotal > 0
        ? { totalBytes: swapTotal, usedBytes: Math.max(0, swapTotal - (meminfo.SwapFree ?? 0)) }
        : null,
    top,
    ...(docker !== undefined ? { containers } : {}),
    guards: guard,
    checkedAt: now.toISOString(),
  };
}

/** Concurrent callers share one read; an answer is reused for ten seconds. */
export function memoryReporter(read: () => Promise<PacMemoryReport> = () => readMemoryReport()) {
  let cached: { at: number; value: PacMemoryReport } | undefined;
  let pending: Promise<PacMemoryReport> | undefined;
  return (refresh = false): Promise<PacMemoryReport> => {
    if (!refresh && cached && Date.now() - cached.at < CACHE_MS)
      return Promise.resolve(cached.value);
    pending ??= read()
      .then((value) => {
        cached = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}
