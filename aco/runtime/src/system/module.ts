// oxlint-disable effecttsgo/node-builtin-import -- Reads host stats with node:os / node:fs outside Effect.
/** GET /pac/system: the computer's name, OS and live CPU / memory / disk use. */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

import {
  PAC_PROTOCOL_VERSION,
  SYSTEM,
  type PacStopBrowserResult,
  type PacStopProcessesRequest,
  type PacSystemInfo,
} from "@t3tools/pac-contracts";

import { runtimeReleaseOfProcess } from "../maintenance/module.ts";
import { json, type PacModule, type PacRuntimeContext } from "../module.ts";
import {
  hostArch,
  hostPlatform,
  isRecord,
  PacHttpError,
  readBoundedJson,
  readJson,
  requireString,
} from "../util.ts";
import {
  activityReporter,
  activitySources,
  desktopScopes,
  runningDesktops,
  stopContainer,
} from "./activity.ts";
import { cpuPercent, readCpuTimes, type CpuTimes } from "./cpu.ts";
import { computerCgroup, containerCpuReader, containerMemory } from "./container.ts";
import { detailsReporter } from "./details.ts";
import { startDiskProtection } from "./diskBudget.ts";
import { energyPolicy } from "./energy.ts";
import { createSystemEvents, type SystemEvents } from "./events.ts";
import { eventAccess } from "./eventAccess.ts";
import { freeMemory, memoryReporter } from "./memory.ts";
import { optimizationBusy, WorkComputerOptimizer } from "./optimization.ts";
import { stopProcesses } from "./processes.ts";
import { DesktopSoftware } from "./software.ts";
import { storageReporter } from "./storage.ts";

const percentOf = (used: number, total: number) =>
  total > 0 ? Math.round((used / total) * 1000) / 10 : 0;

/** "Ubuntu 24.04.1 LTS" from /etc/os-release's PRETTY_NAME, when there is one. */
export function parseOsRelease(text: string): string | undefined {
  const line = text.split("\n").find((entry) => entry.startsWith("PRETTY_NAME="));
  const value = line?.slice("PRETTY_NAME=".length).trim().replace(/^"|"$/g, "");
  return value || undefined;
}

/** "26.1" from macOS's SystemVersion.plist. */
export function parseMacProductVersion(plist: string): string | undefined {
  return /<key>ProductVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1]?.trim();
}

function osName(): string {
  if (hostPlatform() === "linux") {
    try {
      const pretty = parseOsRelease(NodeFS.readFileSync("/etc/os-release", "utf8"));
      if (pretty) return pretty;
    } catch {
      // not every Linux has it
    }
  }
  if (hostPlatform() === "darwin") {
    try {
      const plist = NodeFS.readFileSync("/System/Library/CoreServices/SystemVersion.plist", "utf8");
      const version = parseMacProductVersion(plist);
      if (version) return `macOS ${version}`;
    } catch {
      // unreadable: fall through
    }
    return "macOS";
  }
  return `${NodeOS.type()} ${NodeOS.release()}`;
}

async function diskOf(path: string): Promise<PacSystemInfo["disk"]> {
  try {
    const stats = await NodeFS.promises.statfs(path);
    const totalBytes = stats.blocks * stats.bsize;
    const usedBytes = totalBytes - stats.bfree * stats.bsize;
    return {
      path,
      totalBytes,
      usedBytes,
      availableBytes: stats.bavail * stats.bsize,
      percent: percentOf(usedBytes, totalBytes),
    };
  } catch {
    return null;
  }
}

export function createSystemModule(
  software = new DesktopSoftware(),
  optimizer = new WorkComputerOptimizer(),
): PacModule {
  let lastCpu: CpuTimes | undefined;
  const containerCpu = containerCpuReader();
  let name: string | undefined;
  const memory = memoryReporter();
  let activity: ReturnType<typeof activityReporter> | undefined;
  let storage: ReturnType<typeof storageReporter> | undefined;
  let details: ReturnType<typeof detailsReporter> | undefined;
  let protection: ReturnType<typeof startDiskProtection> | undefined;
  let events: SystemEvents | undefined;
  let access: ReturnType<typeof eventAccess> | undefined;

  const info = async (ctx: PacRuntimeContext): Promise<PacSystemInfo> => {
    const cpus = NodeOS.cpus();
    const current = readCpuTimes(cpus);
    // The first call has no earlier sample; since-boot averages are the honest fallback.
    const group = await computerCgroup();
    const [scopedCpu, scopedMemory, disk, free] = await Promise.all([
      group && containerCpu(group, cpus.length),
      group && containerMemory(group),
      diskOf(ctx.homeDir),
      freeMemory(),
    ]);
    const percent = scopedCpu?.percent ?? cpuPercent(lastCpu ?? { busy: 0, total: 0 }, current);
    lastCpu = current;
    const totalMemory = scopedMemory?.totalBytes ?? NodeOS.totalmem();
    const usedMemory = totalMemory - (scopedMemory?.availableBytes ?? free);
    const [one = 0, five = 0, fifteen = 0] = NodeOS.loadavg();
    name ??= osName();
    return {
      hostname: NodeOS.hostname(),
      os: { platform: hostPlatform(), name, release: NodeOS.release(), arch: hostArch() },
      cpu: {
        model: cpus[0]?.model.trim() ?? "",
        cores: scopedCpu?.cores ?? cpus.length,
        ...(scopedCpu ? { scope: "container" } : {}),
        percent,
        loadAverage: [one, five, fifteen],
      },
      memory: {
        totalBytes: totalMemory,
        usedBytes: usedMemory,
        percent: percentOf(usedMemory, totalMemory),
      },
      disk,
      uptimeSeconds: Math.round(NodeOS.uptime()),
      runtime: {
        protocolVersion: PAC_PROTOCOL_VERSION,
        modules: ctx.startedModules?.() ?? [],
        failures: ctx.moduleFailures?.() ?? [],
      },
    };
  };

  return {
    name: "system",
    start: async (ctx) => {
      optimizer.reset();
      events = createSystemEvents(
        ctx,
        (free, total) => optimizer.onMemory(ctx, free, total, software.busy),
        runtimeReleaseOfProcess(process.execPath, process.env)
          ? (free, total) => optimizer.onDisk(ctx, free, total, software.busy)
          : undefined,
      );
      access = eventAccess(events);
      protection = startDiskProtection(ctx.dataDir, (low) =>
        events?.record(low ? "diskLow" : "diskRecovered"),
      );
    },
    drain: () => optimizer.drain(),
    stop: async () => {
      access?.clear();
      access = undefined;
      events?.stop();
      events = undefined;
      protection?.stop();
      protection = undefined;
      await software.drain();
    },
    service: () => events,
    tools: () => access?.tools ?? [],
    routes: (ctx) => [
      ...(access?.routes ?? []),
      { method: "GET", path: SYSTEM.info, handle: async () => json(await info(ctx)) },
      {
        method: "GET",
        path: SYSTEM.optimize,
        auth: "session",
        handle: async (_request, { url }) =>
          json(optimizer.report(url), 200, { "cache-control": "private, no-store" }),
      },
      {
        method: "POST",
        path: SYSTEM.optimize,
        auth: "terminal",
        handle: async (request, { url }) => {
          if (url.search)
            throw new PacHttpError(400, "invalid_argument", "No query parameters expected.");
          const body = await readBoundedJson(request, 1024);
          return json(optimizer.start(ctx, body, software.busy), 202);
        },
      },
      {
        method: "GET",
        path: SYSTEM.software,
        auth: "session",
        handle: async () =>
          json(await software.report(), 200, { "cache-control": "private, no-store" }),
      },
      {
        method: "POST",
        path: SYSTEM.software,
        auth: "terminal",
        handle: async (request, { url }) => {
          if (url.search)
            throw new PacHttpError(400, "invalid_argument", "No query parameters expected.");
          const body = await readBoundedJson(request, 1024);
          if (optimizer.busy) throw optimizationBusy();
          return json(await software.start(ctx.dataDir, body), 202);
        },
      },
      {
        method: "GET",
        path: SYSTEM.memory,
        handle: async (_request, { url }) =>
          json(await memory(url.searchParams.get("refresh") === "1")),
      },
      {
        method: "POST",
        path: SYSTEM.stopProcesses,
        handle: async (request) => {
          const body = await readJson<Partial<PacStopProcessesRequest>>(request);
          const pids = body?.pids;
          const startIds = body?.startIds;
          if (
            typeof body?.name !== "string" ||
            body.name === "" ||
            !Array.isArray(pids) ||
            pids.length === 0 ||
            pids.length > 500 ||
            !isRecord(startIds) ||
            pids.some(
              (pid) =>
                !Number.isInteger(pid) ||
                pid <= 1 ||
                pid > 0x7fffffff ||
                typeof startIds[pid] !== "string" ||
                !startIds[pid]?.trim(),
            )
          ) {
            throw new PacHttpError(
              400,
              "invalid_argument",
              "A process name, PIDs and matching start identities are required. Update PAC and scan again.",
            );
          }
          return json(
            await stopProcesses(
              { name: body.name, pids, startIds, force: body.force === true },
              { desktops: desktopScopes(await runningDesktops(ctx)) },
            ),
          );
        },
      },
      {
        method: "GET",
        path: SYSTEM.activity,
        auth: "session",
        handle: async (_request, { url }) => {
          activity ??= activityReporter(activitySources(ctx));
          const report = await activity({
            windows: url.searchParams.get("windows") === "1",
            programs: url.searchParams.get("programs") === "1",
          });
          const energy = energyPolicy(ctx);
          return json(
            energy ? { ...report, energyMode: energy.mode, idleSleepMs: energy.override } : report,
            200,
            { "cache-control": "private, no-store" },
          );
        },
      },
      {
        method: "POST",
        path: SYSTEM.setEnergyMode,
        auth: "terminal",
        handle: async (request, { url }) => {
          const body = await readBoundedJson(request, 1024);
          if (
            url.search ||
            !isRecord(body) ||
            Object.keys(body).length !== 1 ||
            (body.mode !== "eco" && body.mode !== "performance")
          )
            throw new PacHttpError(400, "invalid_argument", "Expected eco or performance mode.");
          const energy = energyPolicy(ctx);
          if (!energy) throw new PacHttpError(503, "unavailable", "Energy settings unavailable.");
          energy.save(body.mode);
          await ctx.t3?.setAgentPerformanceMode?.(energy.mode === "performance");
          return json({ mode: energy.mode });
        },
      },
      {
        method: "POST",
        path: SYSTEM.stopContainer,
        auth: "terminal",
        handle: async (request) => {
          const body = await readBoundedJson(request, 1024);
          await stopContainer(ctx, requireString(isRecord(body) ? body : {}, "name"));
          return json({ ok: true });
        },
      },
      {
        method: "POST",
        path: SYSTEM.stopBrowser,
        handle: async () => {
          const inUse = (await ctx.t3?.stopDevBrowser?.()) ?? false;
          return json({ inUse } satisfies PacStopBrowserResult);
        },
      },
      {
        method: "GET",
        path: SYSTEM.storage,
        handle: async (_request, { url }) => {
          storage ??= storageReporter(ctx);
          return json(await storage(url.searchParams.get("refresh") === "1"));
        },
      },
      {
        method: "GET",
        path: SYSTEM.details,
        handle: async (_request, { url }) => {
          details ??= detailsReporter({ homeDir: ctx.homeDir });
          return json(
            await details(
              url.searchParams.get("refresh") === "1",
              url.searchParams.get("controls") === "1",
            ),
          );
        },
      },
    ],
  };
}

export const systemModule = createSystemModule();
