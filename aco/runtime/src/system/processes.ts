// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Reads /proc and ps, and signals processes, outside Effect.
/**
 * 桌面 · 清理与优化 and 活动管理器: the processes outside containers, which of them may be ended,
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
  /** Linux: memory that comes back when it ends, without the files it shares with others. */
  ownBytes?: number;
  /** Processor time so far, in hundredths of a second. */
  ticks?: number;
  /** Linux: its control group, such as "/user.slice/…/t3code.service". */
  cgroup?: string;
  /** Linux: the scope of the AI session, terminal or Agent 电脑 it runs in. */
  scope?: string;
  /** What runs, without its arguments. Linux: for processes in a scope, or for all when asked. */
  program?: string;
}

/** The processes that keep each running Agent 电脑 up, by the name of its scope. */
export type DesktopScopes = ReadonlyMap<string, ReadonlySet<number>>;

const SCOPE = /\/((?:t3code|aco-desktop)-[^/]+\.scope)(?:\/|$)/;
/** agentScope.ts keeps the scope of an agent loaded with it. */
const SCOPE_HOLDER = ["sleep", "2147483647", ""].join("\0");
/** Services start again what ends, but not what cron started. systemd itself sits in init.scope. */
const SERVICE = /\/(?!user@\d+\.|run-|crond?\.|atd\.)[^/]+\.service(?:\/|$)|\/init\.scope$/;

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
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d:.]+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.+)$/.exec(
        line,
      );
    if (!match) continue;
    // Minutes, seconds and hundredths: "105:24.71".
    const seconds = match[5]!.split(":").reduce((total, part) => total * 60 + Number(part), 0);
    const command = match[7]!.trim();
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      uid: Number(match[3]),
      name: NodePath.basename(command),
      // npm and others put their arguments there too.
      program: NodePath.basename(command.replace(/ --?\w.*$/, "")),
      startId: match[6]!.replace(/\s+/g, " "),
      bytes: Number(match[4]) * 1024,
      ticks: Math.round(seconds * 100),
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
  const own = /^RssAnon:\s+(\d+)/m.exec(status)?.[1];
  if (!rss || !ppid || !uid || !name) return undefined;
  return {
    pid,
    ppid: Number(ppid),
    uid: Number(uid),
    name,
    bytes: Number(rss[1]) * 1024,
    ...(own ? { ownBytes: Number(own) * 1024 } : {}),
  };
}

const RUNS_SCRIPTS = /^(?:node|nodejs|bun|deno|python[\d.]*|ruby|perl|php|sh|bash|zsh|dash)$/;
/** Flags whose value is a separate argument, so it is not the script. */
const TAKES_VALUE =
  /^(?:-[rCWX]|--(?:require|import|loader|experimental-loader|conditions|env-file))$/;
const VAGUE_SCRIPT = /^(?:index|main|cli|server|app|start|run|worker|host|__main__\.py)$/;
const VAGUE_FOLDER = /^(?:\.*|dist.*|build|bin|lib|src|out|cjs|esm|server|scripts)$/;

/** What runs, without its arguments: "node …/node_modules/vite/bin/vite.js --port 1" is "vite". */
export function programName(name: string, cmdline: string): string {
  const args = cmdline.split("\0").filter(Boolean);
  // Chrome's children and npm write their whole command line as one string.
  const argv = args.length === 1 ? args[0]!.split(" ") : args;
  const file = NodePath.posix.basename(argv[0] ?? "").replace(/^-|:$/g, "");
  if (!file) return name;
  if (/chrom(?:e|ium)/i.test(file)) return "Chrome";
  if (!RUNS_SCRIPTS.test(file)) return file;
  let script: string | undefined;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-m") return argv[i + 1] ?? file;
    if (/^-[a-z]*[ce]$/.test(arg)) return file;
    if (TAKES_VALUE.test(arg)) i++;
    else if (!arg.startsWith("-")) {
      script = arg;
      break;
    }
  }
  // "bun run dev" and "deno task dev" name a command, not a file.
  if (!script || !/[./]/.test(script)) return file;
  const installed = /^.*\/node_modules\/((?:@[^/]+\/)?[^./][^/]*)\//.exec(script)?.[1];
  if (installed) return installed;
  const path = script.split("/");
  const base = path.pop()!.replace(/\.[cm]?[jt]s$/, "");
  if (!VAGUE_SCRIPT.test(base)) return base || file;
  return path.findLast((part) => !VAGUE_FOLDER.test(part)) ?? NodePath.posix.basename(script);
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

/** Fields 14 and 15 of the same line: time in user and in kernel mode. */
export function parseProcTicks(stat: string): number | undefined {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(/\s+/);
  const ticks = Number(fields[11]) + Number(fields[12]);
  return Number.isFinite(ticks) ? ticks : undefined;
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
  programs = false,
): Promise<ProcessRow | undefined> {
  const base = NodePath.join(proc, String(pid));
  const status = await readText(NodePath.join(base, "status"));
  const row = status ? parseProcStatus(pid, status) : undefined;
  if (!row) return undefined;
  const cgroup = await readText(NodePath.join(base, "cgroup"));
  if (!cgroup?.trim() || (group !== undefined ? !inComputer(cgroup, group) : inContainer(cgroup)))
    return undefined;
  const stat = (await readText(NodePath.join(base, "stat"))) ?? "";
  const startId = parseProcStartId(stat);
  const ticks = parseProcTicks(stat);
  if (ticks !== undefined) row.ticks = ticks;
  // Expose the computer's processes for accounting only. Keep signal permissions unchanged.
  if (inContainer(cgroup) || inAgentScope(cgroup)) row.managed = true;
  const path = /^0::(.*)$/m.exec(cgroup)?.[1];
  if (path) row.cgroup = path;
  const scope = path && SCOPE.exec(path)?.[1];
  if (scope || programs) {
    const cmdline = (await readText(NodePath.join(base, "cmdline"))) ?? "";
    row.program = programName(row.name, cmdline.slice(0, 4096));
    // Managed without a scope is never offered.
    if (scope && cmdline !== SCOPE_HOLDER) row.scope = scope;
  }
  return startId ? { ...row, startId } : row;
}

async function linuxProcesses(proc: string, programs: boolean): Promise<ProcessRow[]> {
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
      pids.slice(i, i + 64).map((pid) => linuxProcess(proc, Number(pid), group, programs)),
    );
    for (const row of batch) if (row) rows.push(row);
  }
  return rows;
}

const ps = () =>
  new Promise<string>((resolve, reject) => {
    NodeChildProcess.execFile(
      "ps",
      ["-axo", "pid=,ppid=,uid=,rss=,time=,lstart=,comm="],
      { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, timeout: 5000, maxBuffer: 4 << 20 },
      (error, stdout) => (error ? reject(processScanFailed()) : resolve(stdout)),
    );
  });

/** Every process outside containers. */
export async function listProcesses(proc = "/proc", programs = false): Promise<ProcessRow[]> {
  const rows =
    hostPlatform() === "linux" ? await linuxProcesses(proc, programs) : parsePs(await ps());
  if (!rows.some((row) => row.pid === process.pid && row.startId)) throw processScanFailed();
  return rows;
}

/** What keeps the computer reachable and running; ending one of these is never offered. */
const PROTECTED =
  /^(systemd.*|init|launchd|kernel_task|windowserver|loginwindow|sshd(?:-.*)?|dockerd|docker-proxy|containerd.*|com\.docker\..*|tailscaled|pac-node|pac-relay|aco-updater|pac-agent|pac-connection|dbus-daemon|finder|dock|systemuiserver|Xvfb|Xtigervnc|Xvnc|x11vnc|websockify|xfwm4|xfce4-session|xfconfd|gvfs.*|at-spi.*|chrome_crashpad.*)$/i;

/** Whether this child of ACO, of an agent or of a desktop carries the scope it runs in. */
function carriesScope(
  row: ProcessRow,
  parent: ProcessRow | undefined,
  desktops: DesktopScopes,
): boolean {
  const { scope, program, pid } = row;
  if (!scope) return true;
  // Agents may start themselves again as a child, and Chrome always does.
  if (scope === parent?.scope)
    return program === parent.program || scope.startsWith(`t3code-${program}-`);
  const desktop = desktops.get(scope);
  return desktop ? desktop.has(pid) : !scope.startsWith("t3code-preview-browser-");
}

/**
 * The pids that may be ended: owned by the runtime's user (any, when it runs as root), not a
 * system service, and outside both the runtime's ancestor chain and its managed trees. With
 * `desktops`, also what AI sessions, terminals and Agent 电脑 started, but not the agent, the
 * shell or the screen itself. Those end with their conversation, terminal or desktop.
 */
export function stoppablePids(
  rows: ReadonlyArray<ProcessRow>,
  self: { pid: number; uid: number },
  desktops?: DesktopScopes,
): Set<number> {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const children = new Map<number, number[]>();
  const roots = [self.pid];
  for (const row of rows) {
    if (row.managed && !(desktops && row.scope)) roots.push(row.pid);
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
    for (const child of children.get(pid) ?? []) {
      if (!desktops || carriesScope(byPid.get(child)!, byPid.get(pid), desktops)) roots.push(child);
    }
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
    if (PROTECTED.test(row.name) || (row.cgroup && SERVICE.test(row.cgroup))) continue;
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
  /** Allows what AI sessions, terminals and Agent 电脑 started. See stoppablePids. */
  desktops?: DesktopScopes | undefined;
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
  const allowed = stoppablePids(rows, options.self ?? selfProcess(), options.desktops);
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
    if (row.managed !== snapshot.managed || row.scope !== snapshot.scope || !allowed.has(pid)) {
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
