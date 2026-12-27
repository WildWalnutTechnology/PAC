// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Reads /proc and ps, and signals processes, outside Effect.
/**
 * 桌面 · 清理与优化: the processes outside containers, which of them may be ended from the widget,
 * and ending them. The runtime and what it runs under, system services and other users' processes
 * are never offered; a request is checked again against the live process list before any signal.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type {
  PacProcessUsage,
  PacStopProcessesRequest,
  PacStopProcessesResult,
} from "@t3tools/pac-contracts";

import { hostPlatform, PacHttpError, sleep } from "../util.ts";
import { computerCgroup } from "./container.ts";

export interface ProcessRow {
  pid: number;
  ppid: number;
  uid: number;
  name: string;
  startId?: string;
  managed?: boolean;
  /** Resident memory in bytes. */
  bytes: number;
}

/** Whether a /proc/<pid>/cgroup file places the process inside a container. */
export function inContainer(cgroup: string): boolean {
  return /docker[-/]|containerd|libpod|\/kubepods/.test(cgroup);
}

export function inAgentScope(cgroup: string): boolean {
  return /\/(?:app-t3code-agents(?:-[\da-f]+)?\.slice|t3code\.service|t3code-[^/\n]+\.scope)(?:\/|$)/m.test(
    cgroup,
  );
}

/** macOS ps in the C locale. lstart is independent of the changing elapsed CPU time. */
export function parsePs(text: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of text.split("\n")) {
    const match =
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.+)$/.exec(
        line,
      );
    if (!match) continue;
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      uid: Number(match[3]),
      name: NodePath.basename(match[6]!.trim()),
      startId: match[5]!.replace(/\s+/g, " "),
      bytes: Number(match[4]) * 1024,
    });
  }
  return rows;
}

/** One /proc/<pid>/status -> the row; undefined for kernel threads (no VmRSS). */
export function parseProcStatus(pid: number, status: string): ProcessRow | undefined {
  const rss = /^VmRSS:\s+(\d+)/m.exec(status);
  const ppid = /^PPid:\s+(\d+)/m.exec(status)?.[1];
  const uid = /^Uid:\s+(\d+)/m.exec(status)?.[1];
  const name = /^Name:\s+(.+)$/m.exec(status)?.[1]?.trim();
  if (!rss || !ppid || !uid || !name) return undefined;
  return {
    pid,
    ppid: Number(ppid),
    uid: Number(uid),
    name,
    bytes: Number(rss[1]) * 1024,
  };
}

const readText = (path: string) => NodeFS.promises.readFile(path, "utf8").catch(() => undefined);

export const processScanFailed = () =>
  new PacHttpError(503, "process_scan_failed", "Could not read the process list. Scan again.");

/** Linux stat field 22 is the start time in ticks. The command itself can contain ')' or spaces. */
export function parseProcStartId(stat: string): string | undefined {
  const end = stat.lastIndexOf(")");
  if (end < 0) return undefined;
  const startId = stat.slice(end + 2).split(/\s+/)[19];
  return startId && /^\d+$/.test(startId) ? startId : undefined;
}

export function inComputer(cgroup: string, group: string) {
  const path = cgroup.trim();
  const prefix = "0::" + group;
  return (
    (path === prefix || path.startsWith(prefix + "/")) && !inContainer(path.slice(prefix.length))
  );
}

async function linuxProcess(
  proc: string,
  pid: number,
  group?: string,
): Promise<ProcessRow | undefined> {
  const base = NodePath.join(proc, String(pid));
  const status = await readText(NodePath.join(base, "status"));
  const row = status ? parseProcStatus(pid, status) : undefined;
  if (!row) return undefined;
  const cgroup = await readText(NodePath.join(base, "cgroup"));
  if (!cgroup?.trim() || (group !== undefined ? !inComputer(cgroup, group) : inContainer(cgroup)))
    return undefined;
  const startId = parseProcStartId((await readText(NodePath.join(base, "stat"))) ?? "");
  // Expose the computer's processes for accounting only. Keep signal permissions unchanged.
  if (inContainer(cgroup) || inAgentScope(cgroup)) row.managed = true;
  return startId ? { ...row, startId } : row;
}

async function linuxProcesses(proc: string): Promise<ProcessRow[]> {
  let pids: string[];
  try {
    pids = (await NodeFS.promises.readdir(proc)).filter((entry) => /^\d+$/.test(entry));
  } catch {
    throw processScanFailed();
  }
  const rows: ProcessRow[] = [];
  const group = proc === "/proc" ? (await computerCgroup())?.group : undefined;
  // Avoid exhausting the file descriptor limit on a busy computer.
  for (let i = 0; i < pids.length; i += 64) {
    const batch = await Promise.all(
      pids.slice(i, i + 64).map((pid) => linuxProcess(proc, Number(pid), group)),
    );
    for (const row of batch) if (row) rows.push(row);
  }
  return rows;
}

const ps = () =>
  new Promise<string>((resolve, reject) => {
    NodeChildProcess.execFile(
      "ps",
      ["-axo", "pid=,ppid=,uid=,rss=,lstart=,comm="],
      { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, timeout: 5000, maxBuffer: 4 << 20 },
      (error, stdout) => (error ? reject(processScanFailed()) : resolve(stdout)),
    );
  });

/** Every process outside containers. */
export async function listProcesses(proc = "/proc"): Promise<ProcessRow[]> {
  const rows = hostPlatform() === "linux" ? await linuxProcesses(proc) : parsePs(await ps());
  if (!rows.some((row) => row.pid === process.pid && row.startId)) throw processScanFailed();
  return rows;
}

/** What keeps the computer reachable and running; ending one of these is never offered. */
const PROTECTED =
  /^(systemd.*|init|launchd|kernel_task|windowserver|loginwindow|sshd|dockerd|docker-proxy|containerd.*|com\.docker\..*|tailscaled|pac-node|pac-relay|aco-updater|pac-agent|pac-connection|dbus-daemon|finder|dock|systemuiserver|Xvfb|Xtigervnc|Xvnc|x11vnc|websockify|xfwm4|xfce4-session)$/i;

/**
 * The pids that may be ended: owned by the runtime's user (any, when it runs as root), not a
 * system service, and outside both the runtime's ancestor chain and its managed trees.
 */
export function stoppablePids(
  rows: ReadonlyArray<ProcessRow>,
  self: { pid: number; uid: number },
): Set<number> {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const children = new Map<number, number[]>();
  const roots = [self.pid];
  for (const row of rows) {
    if (row.managed) roots.push(row.pid);
    const siblings = children.get(row.ppid);
    if (siblings) siblings.push(row.pid);
    else children.set(row.ppid, [row.pid]);
  }
  // A provider without systemd still launches its tools below the runtime. Do not traverse
  // from the runtime's ancestors (PID 1 would pull every process into the protected set).
  const own = new Set<number>();
  for (const pid of roots) {
    if (own.has(pid)) continue;
    own.add(pid);
    for (const child of children.get(pid) ?? []) roots.push(child);
  }
  for (
    let pid = byPid.get(self.pid)?.ppid ?? 0;
    pid > 0 && !own.has(pid);
    pid = byPid.get(pid)?.ppid ?? 0
  )
    own.add(pid);
  const out = new Set<number>();
  for (const row of rows) {
    if (!row.startId || !row.name || row.uid < 0 || row.pid <= 1 || own.has(row.pid)) continue;
    if (self.uid !== 0 && row.uid !== self.uid) continue;
    if (PROTECTED.test(row.name)) continue;
    out.add(row.pid);
  }
  return out;
}

export const selfProcess = () => ({ pid: process.pid, uid: process.getuid?.() ?? -1 });

/** CPU-heavy processes need not appear among the largest memory consumers. */
export function processControls(
  top: readonly PacProcessUsage[],
  rows: readonly ProcessRow[],
  self = selfProcess(),
): PacProcessUsage[] {
  const allowed = stoppablePids(rows, self);
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  return top.map((row) => {
    const live = byPid.get(row.pid);
    return live?.startId && live.name === row.name && allowed.has(row.pid)
      ? { ...row, canStop: true, startId: live.startId }
      : { ...row, canStop: false };
  });
}

/** Still running; a zombie (ended, not yet collected by its parent) counts as gone. */
async function alive(pid: number, proc: string): Promise<boolean> {
  if (hostPlatform() === "linux") {
    const stat = await readText(NodePath.join(proc, String(pid), "stat"));
    if (stat) return stat[stat.lastIndexOf(")") + 2] !== "Z";
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

const TERM_WAIT_MS = 3000;
const KILL_WAIT_MS = 1500;
const POLL_MS = 150;

export interface StopProcessesOptions {
  proc?: string;
  list?: () => Promise<ProcessRow[]>;
  self?: { pid: number; uid: number };
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  alive?: (pid: number) => Promise<boolean>;
  waitMs?: number;
}

/**
 * Ends the listed processes of one name: SIGTERM (or SIGKILL with `force`), then waits a few
 * seconds and reports which are gone and which ignored the request.
 */
export async function stopProcesses(
  request: PacStopProcessesRequest,
  options: StopProcessesOptions = {},
): Promise<PacStopProcessesResult> {
  const proc = options.proc ?? "/proc";
  const rows = await (options.list ?? (() => listProcesses(proc)))();
  if (!rows.length) throw processScanFailed();
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const allowed = stoppablePids(rows, options.self ?? selfProcess());
  const kill = options.kill ?? ((pid, signal) => void process.kill(pid, signal));
  const isAlive = options.alive ?? ((pid: number) => alive(pid, proc));
  const signal: NodeJS.Signals = request.force ? "SIGKILL" : "SIGTERM";
  const result: PacStopProcessesResult = { stopped: [], remaining: [], failed: [] };
  let waiting: number[] = [];
  for (const pid of new Set(request.pids)) {
    const snapshot = byPid.get(pid);
    // A Linux /proc walk can take time. Re-read the selected process just before signalling it.
    const row =
      snapshot && !options.list && hostPlatform() === "linux"
        ? await linuxProcess(proc, pid)
        : snapshot;
    if (!row || !snapshot) {
      if (await isAlive(pid)) {
        result.failed.push({ pid, error: "Cannot verify this process. Scan again." });
      } else {
        result.stopped.push(pid);
      }
      continue;
    }
    if (
      row.name !== request.name ||
      !row.startId ||
      row.startId !== request.startIds?.[pid] ||
      row.startId !== snapshot.startId ||
      row.name !== snapshot.name ||
      row.uid !== snapshot.uid ||
      row.ppid !== snapshot.ppid
    ) {
      result.failed.push({ pid, error: "This process id now belongs to another program." });
      continue;
    }
    if (row.managed || !allowed.has(pid)) {
      result.failed.push({ pid, error: "This process keeps the computer running." });
      continue;
    }
    try {
      kill(pid, signal);
      waiting.push(pid);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ESRCH") result.stopped.push(pid);
      else
        result.failed.push({
          pid,
          error:
            code === "EPERM"
              ? "The system did not allow ending this process."
              : error instanceof Error
                ? error.message
                : String(error),
        });
    }
  }
  const deadline = Date.now() + (options.waitMs ?? (request.force ? KILL_WAIT_MS : TERM_WAIT_MS));
  for (;;) {
    const states = await Promise.all(
      waiting.map(async (pid) => [pid, await isAlive(pid)] as const),
    );
    for (const [pid, running] of states) if (!running) result.stopped.push(pid);
    waiting = states.filter(([, running]) => running).map(([pid]) => pid);
    if (waiting.length === 0 || Date.now() >= deadline) break;
    await sleep(POLL_MS);
  }
  result.remaining = waiting;
  return result;
}
