// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Reads cgroup v2, /proc and docker outside Effect.
/**
 * 正在运行 and 活动管理器: what runs on this computer, one item per thing that ends as a whole. Linux
 * keeps every Agent 电脑, AI session, terminal and container in its own control group, so an item
 * counts all of its processes. Reading them starts nothing.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

import type {
  InstalledApp,
  PacActivityItem,
  PacActivityProgram,
  PacActivityReport,
  PacActivityWindow,
} from "@t3tools/pac-contracts";

import type { AppsModuleService } from "../apps/module.ts";
import { appSlug, containerName } from "../apps/manifest.ts";
import type { ComputerModuleService } from "../computer/module.ts";
import type { PacRuntimeContext } from "../module.ts";
import { hostPlatform, PacHttpError, sleep } from "../util.ts";
import { computerCgroup, containerMemory, cpuCapacity } from "./container.ts";
import { cpuPercent, readCpuTimes } from "./cpu.ts";
import { freeMemory, parseMeminfo } from "./memory.ts";
import {
  listProcesses,
  selfProcess,
  stoppablePids,
  type DesktopScopes,
  type ProcessRow,
} from "./processes.ts";

const CGROUP_ROOT = "/sys/fs/cgroup";
const MIB = 1024 ** 2;
/** Several windows and devices ask at the same time. */
const CACHE_MS = 1000;
const SAMPLE_MS = 250;
/** Two readings further apart say little about now. */
const STALE_MS = 60_000;

/** An Agent 电脑 that runs or starts (computer module). */
export interface DesktopActivity {
  desktopId: string;
  title?: string;
  starting?: true;
  busy?: true;
  /** Its systemd scope. Absent on computers without a user manager. */
  scope?: string;
  /** The processes that keep it up. */
  pids: readonly number[];
  windows?: PacActivityWindow[];
  tabs?: number;
}

/** Server sessions and terminals, by scope where there is one and by process elsewhere. */
export interface ActivityOwners {
  agents: readonly {
    agent: string;
    scope?: string;
    pid?: number;
    threadId?: string;
    title?: string;
    busy?: boolean;
  }[];
  terminals: readonly {
    pid: number;
    threadId: string;
    terminalId: string;
    title?: string;
    busy?: boolean;
  }[];
  /** The dev browser has a Chrome. */
  browser?: boolean;
}

export interface ActivityContainer {
  id: string;
  name: string;
  app?: string;
  project?: string;
}

/** One control group: the memory that comes back when it ends, and its processor time. */
export interface ActivityUnit {
  /** Below the cgroup root, such as "/system.slice/docker-….scope". */
  path: string;
  pids: readonly number[];
  memoryBytes?: number | undefined;
  cpuPercent?: number | undefined;
}

export interface ActivitySources {
  desktops(windows: boolean): Promise<readonly DesktopActivity[]>;
  apps(): Promise<readonly InstalledApp[]>;
  owners(): Promise<ActivityOwners>;
  /** Undefined when Docker did not answer. */
  containers?(): Promise<readonly ActivityContainer[] | undefined>;
  processes?(): Promise<ProcessRow[]>;
  /** Tests: another cgroup tree, and which group in it is this computer. */
  root?: string;
  group?(): Promise<string | undefined>;
}

const CONTAINER = /^(?:docker-)?([\da-f]{64})(?:\.scope)?$/;
const SCOPE = /^t3code-(.+)-[\da-f]{8}\.scope$/;
const DESKTOP = /^aco-desktop-[\da-f-]{36}\.scope$/;
/** Where systemd and Docker keep them. */
const PARENT = /\.slice$|^user@\d+\.service$|^docker$/;

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const readText = (path: string) => NodeFS.promises.readFile(path, "utf8").catch(() => "");

/** Its own pages. File cache is dropped by the kernel when needed, and may be shared. */
export function ownMemory(stat: string): number | undefined {
  const values = new Map(stat.split("\n").map((line) => line.split(" ") as [string, string]));
  if (!values.has("anon")) return undefined;
  const bytes = (name: string) => Number(values.get(name) ?? 0);
  const kernel = values.has("kernel")
    ? bytes("kernel") - bytes("slab_reclaimable")
    : bytes("kernel_stack") + bytes("pagetables") + bytes("percpu") + bytes("slab_unreclaimable");
  return bytes("anon") + bytes("shmem") + Math.max(0, kernel);
}

async function unitPaths(root: string, group: string): Promise<string[]> {
  const entries = await NodeFS.promises
    .readdir(root + group, { withFileTypes: true })
    .catch(() => []);
  const found = await Promise.all(
    entries.map(({ name }) => {
      if (CONTAINER.test(name) || SCOPE.test(name) || DESKTOP.test(name))
        return [`${group}/${name}`];
      return PARENT.test(name) ? unitPaths(root, `${group}/${name}`) : [];
    }),
  );
  return found.flat();
}

/** This computer's own group, or undefined where the groups cannot be seen. */
async function visibleGroup(): Promise<string | undefined> {
  if (hostPlatform() !== "linux" || !NodeFS.existsSync(`${CGROUP_ROOT}/cgroup.controllers`))
    return undefined;
  const computer = await computerCgroup();
  return computer ? computer.group : NodeFS.existsSync("/.dockerenv") ? undefined : "";
}

const docker = (args: string[], timeout: number) =>
  new Promise<string | undefined>((resolve) => {
    NodeChildProcess.execFile("docker", args, { timeout }, (error, stdout) =>
      resolve(error ? undefined : stdout),
    );
  });

async function runningContainers(): Promise<ActivityContainer[] | undefined> {
  const labels = ["pac.app", "com.docker.compose.project"].map((name) => `{{.Label "${name}"}}`);
  const format = ["{{.ID}}", "{{.Names}}", ...labels].join("\t");
  const text = await docker(["ps", "--no-trunc", "--format", format], 5000);
  return text
    ?.split("\n")
    .filter(Boolean)
    .map((line) => {
      const [id = "", name = "", app, project] = line.split("\t");
      return { id, name, ...(app ? { app } : {}), ...(project ? { project } : {}) };
    });
}

function appOf(container: ActivityContainer, apps: readonly InstalledApp[]) {
  return apps.find(
    (app) =>
      app.kind === "docker" &&
      (container.app === app.id || container.project === containerName(appSlug(app.id))),
  );
}

/** Adds up what is known, and leaves out what is not. */
function count(
  item: { memoryBytes?: number; cpuPercent?: number },
  { memoryBytes, cpuPercent: cpu }: Pick<ActivityUnit, "memoryBytes" | "cpuPercent">,
) {
  if (memoryBytes !== undefined) item.memoryBytes = (item.memoryBytes ?? 0) + memoryBytes;
  if (cpu !== undefined) item.cpuPercent = Math.round(((item.cpuPercent ?? 0) + cpu) * 10) / 10;
}

export interface ActivityFacts {
  units: readonly ActivityUnit[];
  desktops: readonly DesktopActivity[];
  apps: readonly InstalledApp[];
  owners: ActivityOwners;
  /** By container id. */
  containers: ReadonlyMap<string, ActivityContainer | undefined>;
  /** Every container of the computer is among `units`, so the app list cannot know better. */
  allContainers: boolean;
  usage: Pick<ActivityUnit, "memoryBytes" | "cpuPercent">;
  /** With programs only. */
  rows?: readonly ProcessRow[];
  stoppable?: ReadonlySet<number>;
  cpuOf?: (row: ProcessRow) => number | undefined;
}

export function activityItems(facts: ActivityFacts): PacActivityItem[] {
  const { units, apps, owners, rows, stoppable } = facts;
  const items: PacActivityItem[] = [];
  const byPath = new Map<string, PacActivityItem>();
  const byPid = new Map<number, PacActivityItem>();
  const add = (
    item: PacActivityItem,
    members: readonly (ActivityUnit | undefined)[],
    pids: readonly number[] = [],
  ) => {
    if (!items.includes(item)) items.push(item);
    for (const unit of members) {
      if (!unit) continue;
      byPath.set(unit.path, item);
      count(item, unit);
    }
    for (const pid of pids) byPid.set(pid, item);
  };
  const named = new Map(units.map((unit) => [nameOf(unit.path), unit]));

  for (const desktop of facts.desktops) {
    const { desktopId, scope, pids, ...state } = desktop;
    add(
      { id: `desktop:${desktopId}`, kind: "desktop", target: desktopId, ...state },
      [scope ? named.get(scope) : undefined],
      pids,
    );
  }

  const byApp = new Map<string, ActivityUnit[]>();
  for (const unit of units) {
    const container = facts.containers.get(CONTAINER.exec(nameOf(unit.path))?.[1] ?? "");
    if (!container) continue;
    const { name } = container;
    const app = appOf(container, apps);
    if (app) byApp.set(app.id, [...(byApp.get(app.id) ?? []), unit]);
    else add({ id: `container:${name}`, kind: "container", target: name, title: name }, [unit]);
  }
  for (const { id, kind, state, title } of apps) {
    if (kind !== "docker") continue;
    const members = byApp.get(id) ?? [];
    const starting = state === "starting";
    if (!members.length && !starting && (facts.allContainers || state !== "running")) continue;
    add(
      { id: `app:${id}`, kind: "app", target: id, title, ...(starting ? { starting } : {}) },
      members,
    );
  }

  const terminalItem = (owner: ActivityOwners["terminals"][number]): PacActivityItem => ({
    id: `terminal:${owner.threadId}:${owner.terminalId}`,
    kind: "terminal",
    target: owner.terminalId,
    threadId: owner.threadId,
    ...(owner.title ? { title: owner.title } : {}),
    ...(owner.busy ? { busy: true } : {}),
  });
  const agentItem = (
    id: string,
    { agent, threadId, title, busy }: ActivityOwners["agents"][number],
  ): PacActivityItem => ({
    id,
    kind: "agent",
    agent,
    ...(threadId ? { target: threadId, threadId } : {}),
    ...(title ? { title } : {}),
    ...(busy ? { busy: true } : {}),
  });
  const browser: PacActivityItem = { id: "browser", kind: "browser" };
  const unscoped = new Set(owners.terminals);
  for (const unit of units) {
    const name = nameOf(unit.path);
    const agent = SCOPE.exec(name)?.[1];
    if (!agent) continue;
    if (agent === "preview-browser") add(browser, [unit]);
    else if (agent === "terminal") {
      const owner = owners.terminals.find(({ pid }) => unit.pids.includes(pid));
      if (owner) unscoped.delete(owner);
      add(owner ? terminalItem(owner) : { id: name, kind: "terminal" }, [unit]);
    } else {
      const owner = owners.agents.find(({ scope }) => scope === name);
      add(agentItem(name, owner ?? { agent }), [unit]);
    }
  }
  for (const owner of unscoped) add(terminalItem(owner), [], [owner.pid]);
  for (const owner of owners.agents) {
    if (owner.pid !== undefined) add(agentItem(`agent:${owner.pid}`, owner), [], [owner.pid]);
  }
  if (owners.browser && !items.includes(browser)) {
    const { pid: aco } = selfProcess();
    const chrome = rows?.filter(({ name, ppid }) => ppid === aco && /^chrome-headless/.test(name));
    add(
      browser,
      [],
      chrome?.map(({ pid }) => pid),
    );
  }
  if (!rows || !stoppable) return items;

  const live = new Map(rows.map((row) => [row.pid, row]));
  const itemOf = (row: ProcessRow) => {
    for (let path = row.cgroup ?? ""; path; path = path.slice(0, path.lastIndexOf("/"))) {
      const item = byPath.get(path);
      if (item) return item;
    }
    for (let at: ProcessRow | undefined = row, depth = 0; at && depth < 100; depth++) {
      const item = byPid.get(at.pid);
      if (item) return item;
      at = live.get(at.ppid);
    }
    return undefined;
  };
  const other: PacActivityItem = { id: "other", kind: "other" };
  const system: PacActivityItem = { id: "system", kind: "system" };
  // The rest is added up from its processes.
  const measured = new Set(items.filter((item) => item.memoryBytes !== undefined));
  for (const item of items) if (!measured.has(item)) delete item.cpuPercent;
  const programs = new Map<PacActivityItem, Map<string, PacActivityProgram>>();
  for (const row of rows) {
    const stop = row.startId !== undefined && stoppable.has(row.pid);
    const item = itemOf(row) ?? (stop ? other : system);
    const use = {
      memoryBytes: row.ownBytes ?? row.bytes,
      cpuPercent: facts.cpuOf?.(row),
    };
    if (item !== system && !measured.has(item)) count(item, use);
    const name = row.program ?? row.name;
    const group = programs.get(item) ?? new Map<string, PacActivityProgram>();
    programs.set(item, group);
    // Ending checks the kernel's name of the process too, and one program can have several.
    const key = stop ? `${name}\0${row.name}` : name;
    const program = group.get(key) ?? {
      name,
      count: 0,
      memoryBytes: 0,
      ...(stop ? { stop: { name: row.name, pids: [], startIds: {} } } : {}),
    };
    group.set(key, program);
    program.count++;
    count(program, use);
    if (program.stop) {
      program.stop.pids.push(row.pid);
      program.stop.startIds[row.pid] = row.startId!;
    }
  }
  for (const [item, group] of programs) {
    const list = [...group.values()]
      .filter((program) => program.memoryBytes >= MIB || program.cpuPercent)
      .toSorted((a, b) => b.memoryBytes - a.memoryBytes);
    if (list.length) item.programs = list;
  }
  if (other.programs) items.push(other);
  // What nobody claimed: ACO, the system, and what the kernel holds for everyone.
  const left = (key: "memoryBytes" | "cpuPercent") =>
    Math.max(
      0,
      items.reduce((rest, item) => rest - (item[key] ?? 0), facts.usage[key] ?? 0),
    );
  count(system, {
    memoryBytes: left("memoryBytes"),
    cpuPercent: facts.usage.cpuPercent === undefined ? undefined : left("cpuPercent"),
  });
  return [...items, system];
}

async function memoryUse(): Promise<PacActivityReport["memory"]> {
  const computer = await computerCgroup();
  const scoped = computer && (await containerMemory(computer));
  const info = scoped ? {} : parseMeminfo(await readText("/proc/meminfo"));
  const totalBytes = scoped?.totalBytes ?? info.MemTotal ?? NodeOS.totalmem();
  const available = scoped?.availableBytes ?? info.MemAvailable ?? (await freeMemory());
  return { totalBytes, usedBytes: Math.max(0, totalBytes - available) };
}

const usedMs = (stat: string) => Number(/^usage_usec (\d+)$/m.exec(stat)?.[1]) / 1000;

export const desktopScopes = (desktops: readonly DesktopActivity[]): DesktopScopes =>
  new Map(desktops.flatMap(({ scope, pids }) => (scope ? [[scope, new Set(pids)]] : [])));

export interface ActivityOptions {
  windows: boolean;
  programs: boolean;
}

export function activityReporter(sources: ActivitySources) {
  const root = sources.root ?? CGROUP_ROOT;
  const processes = sources.processes ?? (() => listProcesses("/proc", true));
  const counters = new Map<string, { at: number; busy: number; percent: number | undefined }>();
  const reports = new Map<string, { at: number; report: Promise<PacActivityReport> }>();
  const measuredAt = { units: -Infinity, programs: -Infinity };
  let containers = new Map<string, ActivityContainer | undefined>();

  /** The share of the whole computer a counter (in ms) used since it was last read, 0-100. */
  const share = (key: string, busy: number, cores: number) => {
    const at = performance.now();
    const last = counters.get(key);
    if (!Number.isFinite(busy)) return undefined;
    if (last && at - last.at < SAMPLE_MS / 2) return last.percent;
    const percent =
      last && at - last.at < STALE_MS && busy >= last.busy
        ? cpuPercent({ busy: last.busy, total: last.at * cores }, { busy, total: at * cores })
        : undefined;
    counters.set(key, { at, busy, percent });
    return percent;
  };

  const measure = async (programs: boolean) => {
    const group = await (sources.group ?? visibleGroup)();
    const computer = await computerCgroup();
    const cpus = NodeOS.cpus();
    const [paths, rows, stat, limit, cpuset] = await Promise.all([
      group === undefined ? [] : unitPaths(root, group),
      programs ? processes() : undefined,
      computer?.file("cpu.stat"),
      computer?.file("cpu.max"),
      computer?.file("cpuset.cpus.effective"),
    ]);
    const cores = cpuCapacity(limit ?? "", cpuset ?? "", cpus.length);
    const units = await Promise.all(
      paths.map(async (path): Promise<ActivityUnit> => {
        const [memory, cpu, procs] = await Promise.all(
          ["memory.stat", "cpu.stat", "cgroup.procs"].map((name) =>
            readText(`${root}${path}/${name}`),
          ),
        );
        return {
          path,
          pids: procs!.split("\n").filter(Boolean).map(Number),
          memoryBytes: ownMemory(memory!),
          cpuPercent: share(path, usedMs(cpu!), cores),
        };
      }),
    );
    const cpuPercent = share("", stat ? usedMs(stat) : readCpuTimes(cpus).busy, cores);
    const shares = new Map<number, number | undefined>();
    for (const { pid, startId, ticks } of rows ?? [])
      if (ticks !== undefined) shares.set(pid, share(`${pid}:${startId}`, ticks * 10, cores));
    const now = performance.now();
    measuredAt.units = now;
    if (programs) measuredAt.programs = now;
    for (const [key, { at }] of counters) if (now - at > STALE_MS) counters.delete(key);
    return {
      group,
      computer,
      units,
      rows,
      cpuPercent,
      cpuOf: ({ pid }: ProcessRow) => shares.get(pid),
    };
  };

  const nameContainers = async (units: readonly ActivityUnit[]) => {
    const ids = units.flatMap(({ path }) => CONTAINER.exec(nameOf(path))?.[1] ?? []);
    if (ids.every((id) => containers.has(id))) return containers;
    const found = await (sources.containers ?? runningContainers)();
    // Podman's stay unnamed: ACO cannot stop them.
    if (found)
      containers = new Map(ids.map((id) => [id, found.find((container) => container.id === id)]));
    return containers;
  };

  const read = async ({ windows, programs }: ActivityOptions): Promise<PacActivityReport> => {
    // Processor use needs two readings.
    if (performance.now() - measuredAt[programs ? "programs" : "units"] > STALE_MS) {
      await measure(programs);
      await sleep(SAMPLE_MS);
    }
    const [{ units, rows, ...now }, memory, desktops, apps, owners] = await Promise.all([
      measure(programs),
      memoryUse(),
      sources.desktops(windows),
      sources.apps(),
      sources.owners(),
    ]);
    return {
      checkedAt: new Date().toISOString(),
      memory,
      ...(now.cpuPercent === undefined ? {} : { cpuPercent: now.cpuPercent }),
      items: activityItems({
        units,
        desktops,
        apps,
        owners,
        containers: await nameContainers(units),
        // Docker of a computer that is itself a container may run beside it.
        allContainers: now.group !== undefined && !now.computer,
        usage: { memoryBytes: memory.usedBytes, cpuPercent: now.cpuPercent },
        ...(rows
          ? {
              rows,
              stoppable: stoppablePids(rows, selfProcess(), desktopScopes(desktops)),
              cpuOf: now.cpuOf,
            }
          : {}),
      }),
    };
  };

  return (options: ActivityOptions): Promise<PacActivityReport> => {
    const key = `${options.windows} ${options.programs}`;
    const last = reports.get(key);
    if (last && performance.now() - last.at < CACHE_MS) return last.report;
    // Shared from the start, and for a second after it is done.
    const next = { at: Infinity, report: read(options) };
    reports.set(key, next);
    next.report.then(
      () => {
        next.at = performance.now();
      },
      () => reports.delete(key),
    );
    return next.report;
  };
}

const installedApps = async (ctx: PacRuntimeContext) =>
  (await ctx.getService<AppsModuleService>("apps")?.listInstalled()) ?? [];

export const runningDesktops = async (ctx: PacRuntimeContext, windows = false) =>
  (await ctx.getService<ComputerModuleService>("computer")?.runningDesktops?.(windows)) ?? [];

export const activitySources = (ctx: PacRuntimeContext): ActivitySources => ({
  desktops: (windows) => runningDesktops(ctx, windows),
  apps: () => installedApps(ctx),
  owners: async () => ({
    ...((await ctx.t3?.activityOwners?.()) ?? { agents: [], terminals: [] }),
    browser: ctx.t3?.devBrowserRuns?.() ?? false,
  }),
});

/** Ends a container that no installed app owns. An app ends through the app manager. */
export async function stopContainer(ctx: PacRuntimeContext, name: string): Promise<void> {
  const found = (await runningContainers())?.find((container) => container.name === name);
  if (!found) throw new PacHttpError(404, "not_found", "This container is no longer running.");
  if (appOf(found, await installedApps(ctx)))
    throw new PacHttpError(
      409,
      "app_container",
      "This container belongs to an app. Close the app instead.",
    );
  if ((await docker(["stop", "-t", "10", found.id], 30_000)) === undefined)
    throw new PacHttpError(502, "docker_failed", "Docker could not stop this container.");
}
