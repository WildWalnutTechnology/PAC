// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- Files, child processes and timers outside Effect.
/**
 * 设置 · 我的PAC and 关于 PAC: restart the runtime through its service manager, preview and remove
 * caches / build output / old logs, export the home folder as an archive, report versions.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

import {
  MAINTENANCE,
  PAC_PROGRESS_PHASES,
  PAC_PROTOCOL_VERSION,
  PAC_RUNTIME_UPDATE_ERRORS,
  type PacCleanupRequest,
  type PacRuntimeUpdateFailure,
  type PacRuntimeUpdateProgress,
  type PacRuntimeUpdateRequest,
  type PacRuntimeUpdateResult,
  type PacVersions,
} from "@t3tools/pac-contracts";

import { AGENT_TRIGGER, type CommandRunner, runCommand } from "../connection/module.ts";
import type { FileCleanupScan } from "../files/usage.ts";
import { json, type PacModule, type PacRuntimeContext } from "../module.ts";
import { hostPlatform, isRecord, PacHttpError, readJson } from "../util.ts";
import { CleanupPlanner } from "./cleanup.ts";
import { dispatchPaused, dispatchStatus, hasActiveDispatch } from "./dispatch.ts";
import { ArchiveExports } from "./exports.ts";
import { restartPlan, type RestartPlan } from "./restart.ts";

export interface MaintenanceModuleOptions {
  /** Seam for tests: how the restart command is started. */
  spawnDetached?: (command: string, args: string[]) => void;
  /** Seam for tests: where this process runs (systemd user unit, launchd job, or neither). */
  restartPlan?: () => RestartPlan | undefined;
  /** Seam for tests: `pac-node version` output. */
  pacNodeVersion?: () => string | undefined;
  /** Seam for tests: runs the restart shortly after the response went out. */
  schedule?: (run: () => void) => void;
  /** Seam for tests: runs `sudo` to start pac-agent for a runtime update. */
  run?: CommandRunner;
  /** Seam for tests: the platform the update route checks (only Linux cloud computers update). */
  platform?: () => NodeJS.Platform;
  /** Seam for tests: the PAC runtime release this process runs. */
  runtimeRelease?: () => string | undefined;
  /** Seam for tests: where pac-agent records a release it could not install. */
  updateStatusPath?: string;
  /** Seam for tests: where pac-agent reports its progress installing a release. */
  updateProgressPath?: string;
  /** Host server version supplied to tests. */
  serverVersion?: string;
  /** Seam for tests: the clock that ages that progress. */
  now?: () => number;
  /** Seam for tests: the state of the pac-agent unit (`systemctl show`). */
  agentUnit?: () => AgentUnitState | undefined;
}

/** Ends a run of pac-agent that hung and starts a new one; also allowed by its sudo rule. */
export const AGENT_RESTART = [
  "-n",
  "systemctl",
  "restart",
  "--no-block",
  "pac-agent.service",
] as const;

/**
 * A run of pac-agent still starting after this long, with no progress report for 15 minutes, has
 * hung (it once waited forever on a database lock). Starting the unit again does nothing while it
 * is activating, so 「更新」 restarts it instead.
 */
export const AGENT_HUNG_MS = 30 * 60_000;

export interface AgentUnitState {
  readonly activeState: string;
  /** How long the unit has been in its current state, when known. */
  readonly sinceMs?: number;
}

/** pac-agent's unit as systemd sees it (readable without root). */
export function readAgentUnit(): AgentUnitState | undefined {
  let out: string;
  try {
    out = NodeChildProcess.execFileSync(
      "systemctl",
      ["show", "pac-agent.service", "-p", "ActiveState", "-p", "StateChangeTimestampMonotonic"],
      { timeout: 3_000, stdio: ["ignore", "pipe", "ignore"] },
    ).toString();
  } catch {
    return undefined;
  }
  const fields = new Map(
    out
      .split("\n")
      .map((line) => line.split("="))
      .filter((pair): pair is [string, string] => pair.length === 2)
      .map(([key, value]) => [key.trim(), value.trim()]),
  );
  const activeState = fields.get("ActiveState");
  if (!activeState) return undefined;
  const changedUs = Number(fields.get("StateChangeTimestampMonotonic"));
  const sinceMs =
    Number.isFinite(changedUs) && changedUs > 0
      ? NodeOS.uptime() * 1000 - changedUs / 1000
      : undefined;
  return sinceMs !== undefined && sinceMs >= 0 ? { activeState, sinceMs } : { activeState };
}

/**
 * What the ACO Update Service asks before it restarts ACO on a new release
 * (GET /pac/system/update-busy, loopback only; aco/image/bootstrap.sh `switch_allowed`):
 * agent turns still running here, when the computer last did something, and when the user last
 * asked for the update in the App (then it does not wait).
 */
export interface PacUpdateBusy {
  busy: boolean;
  activeRuns: number;
  dispatch: ReturnType<typeof dispatchStatus>;
  /** ISO time since which nothing ran; null while busy. */
  idleSince: string | null;
  /** ISO time of the last 「更新」 the user asked for, when within the last half hour. */
  requestedAt: string | null;
  /** The release the user expects. Absent on requests from older clients. */
  requestedTarget?: string;
}

/** An update the user asked for in the App switches right away for this long. */
export const UPDATE_REQUEST_HOLD_MS = 30 * 60_000;
/** A run that has not reported anything for this long is not waited for (a lost run-finished). */
export const ACTIVE_RUN_STALE_MS = 6 * 60 * 60_000;

const spawnDetached = (command: string, args: string[]) => {
  const child = NodeChildProcess.spawn(command, args, { detached: true, stdio: "ignore" });
  child.unref();
};

/** "/opt/pac/runtime/0.3.0/t3" -> "0.3.0" (the layout pac-agent installs). */
export const runtimeReleaseOf = (execPath: string): string | undefined =>
  /\/runtime\/([^/]+)\/t3$/.exec(execPath)?.[1];

const RELEASE_DIR = /\/opt\/pac\/runtime\/([^/:]+)\/(?:lib|pac-apps|pac-skills|pac-proto)\b/;

/**
 * The PAC runtime release this process runs. The ACO service runs a copy pinned under
 * ~/.t3/runtime/versions/<t3 version>/, so the executable path rarely names it; the service
 * environment pac-agent writes for each release (~/.t3/service.env: LD_LIBRARY_PATH,
 * PAC_APPS_CATALOG_DIR, ...) points into /opt/pac/runtime/<release>/ and is fixed at start.
 */
export function runtimeReleaseOfProcess(
  execPath: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
  if (env.PAC_COMMUNITY === "1" && isRelease(env.PAC_COMMUNITY_ACO_VERSION))
    return env.PAC_COMMUNITY_ACO_VERSION;
  const direct = runtimeReleaseOf(execPath);
  if (direct) return direct;
  for (const key of [
    "PAC_APPS_CATALOG_DIR",
    "PAC_SKILLS_DIR",
    "PAC_PROTO_DIR",
    "LD_LIBRARY_PATH",
  ]) {
    const match = RELEASE_DIR.exec(env[key] ?? "");
    if (match?.[1]) return match[1];
  }
  return undefined;
}

const isRelease = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 64 && /^\d+(?:\.\d+)*$/u.test(value);

const isUpdateTime = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(value) &&
  Number.isFinite(Date.parse(value));

/** Written by pac-agent (aco/image/bootstrap.sh, record_update_failure); world-readable. */
export const RUNTIME_UPDATE_STATUS = "/var/lib/pac-agent/runtime-update.json";

/** The failure pac-agent recorded, when the file is there and well formed. */
export function readRuntimeUpdateFailure(path: string): PacRuntimeUpdateFailure | undefined {
  let value: unknown;
  try {
    value = JSON.parse(NodeFS.readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const { target, at } = value;
  const error = PAC_RUNTIME_UPDATE_ERRORS.find((item) => item === value.error);
  if (!isRelease(target) || !isUpdateTime(at) || !error) return undefined;
  return { target, error, at };
}

/** Written by pac-agent while it installs a release (aco/image/bootstrap.sh, progress). */
export const RUNTIME_UPDATE_PROGRESS = "/var/lib/pac-agent/runtime-update-progress.json";

/**
 * pac-agent writes the file about once a second while downloading and at each phase. One that has
 * not changed for this long belongs to a run that ended without removing it (it was killed).
 */
export const RUNTIME_PROGRESS_STALE_MS = 15 * 60_000;

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

/** pac-agent's progress, when the file is there, well formed and recent. */
export function readRuntimeUpdateProgress(
  path: string,
  now: number,
): PacRuntimeUpdateProgress | undefined {
  let value: unknown;
  try {
    value = JSON.parse(NodeFS.readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const { target, at } = value;
  const phase = PAC_PROGRESS_PHASES.find((item) => item === value.phase);
  if (!isRelease(target) || !isUpdateTime(at) || !phase) return undefined;
  const written = Date.parse(at);
  if (now - written > RUNTIME_PROGRESS_STALE_MS || written - now > 60_000) return undefined;
  const transferred = count(value.transferred);
  const total = count(value.total);
  const bytesPerSecond = count(value.bytesPerSecond);
  const percent = count(value.percent);
  return {
    target,
    phase,
    at,
    ...(transferred !== undefined ? { transferred } : {}),
    ...(total ? { total } : {}),
    ...(bytesPerSecond !== undefined ? { bytesPerSecond } : {}),
    ...(percent !== undefined ? { percent: Math.min(100, percent) } : {}),
  };
}

const PAC_NODE_CANDIDATES = ["/opt/pac/bin/pac-node", "/usr/local/bin/pac-node"];

const readPacNodeVersion = (): string | undefined => {
  const bin = [process.env.PAC_NODE_BIN, ...PAC_NODE_CANDIDATES].find(
    (path): path is string => typeof path === "string" && NodeFS.existsSync(path),
  );
  if (!bin) return undefined;
  try {
    const out = NodeChildProcess.execFileSync(bin, ["version"], { timeout: 3_000 }).toString();
    return /pac-node\s+(\S+)/.exec(out)?.[1];
  } catch {
    return undefined;
  }
};

export function createMaintenanceModule(options: MaintenanceModuleOptions = {}): PacModule {
  let cleanup: CleanupPlanner | undefined;
  let exportsService: ArchiveExports | undefined;
  let pacNodeVersion: string | null | undefined;
  let runtimeServerVersion: string | undefined;

  const planner = () => {
    if (!cleanup) throw new PacHttpError(503, "unavailable", "Maintenance is not running.");
    return cleanup;
  };
  const archives = () => {
    if (!exportsService) throw new PacHttpError(503, "unavailable", "Maintenance is not running.");
    return exportsService;
  };

  const runtimeRelease =
    options.runtimeRelease ?? (() => runtimeReleaseOfProcess(process.execPath, process.env));
  const run = options.run ?? runCommand;
  const clock = options.now ?? Date.now;
  let lastRequest: { at: number; target: string | null } | undefined;
  let lastRecovery: number | undefined;
  let triggering: Promise<PacRuntimeUpdateResult> | undefined;
  // Agent runs in progress (runId -> last heard) and when the last one ended or anything happened.
  const activeRuns = new Map<string, number>();
  let lastActivity = clock();
  let unsubscribe: (() => void) | undefined;

  const busyState = (dataDir: string): PacUpdateBusy => {
    const now = clock();
    for (const [runId, at] of activeRuns)
      if (now - at > ACTIVE_RUN_STALE_MS) activeRuns.delete(runId);
    const dispatch = dispatchStatus(dataDir);
    const busy = activeRuns.size > 0 || hasActiveDispatch(dispatch);
    const request =
      lastRequest && now - lastRequest.at < UPDATE_REQUEST_HOLD_MS ? lastRequest : undefined;
    return {
      busy,
      activeRuns: activeRuns.size,
      dispatch,
      idleSince: busy ? null : new Date(lastActivity).toISOString(),
      requestedAt: request ? new Date(request.at).toISOString() : null,
      ...(request?.target ? { requestedTarget: request.target } : {}),
    };
  };

  const versions = (ctx: PacRuntimeContext): PacVersions => {
    if (pacNodeVersion === undefined) {
      pacNodeVersion = (options.pacNodeVersion ?? readPacNodeVersion)() ?? null;
    }
    const runtime = runtimeRelease();
    const update = readRuntimeUpdateFailure(options.updateStatusPath ?? RUNTIME_UPDATE_STATUS);
    const updateProgress = readRuntimeUpdateProgress(
      options.updateProgressPath ?? RUNTIME_UPDATE_PROGRESS,
      (options.now ?? Date.now)(),
    );
    return {
      t3: options.serverVersion ?? runtimeServerVersion ?? "0.0.0",
      ...(runtime ? { runtime } : {}),
      ...(ctx.moduleFailures?.().some((failure) => failure.critical)
        ? { runtimeHealthy: false }
        : {}),
      protocolVersion: PAC_PROTOCOL_VERSION,
      ...(pacNodeVersion ? { pacNode: pacNodeVersion } : {}),
      deviceProtocol: PAC_PROTOCOL_VERSION,
      ...(update ? { update } : {}),
      ...(updateProgress ? { updateProgress } : {}),
    };
  };

  return {
    name: "maintenance",
    service: () => cleanup,
    async start(ctx: PacRuntimeContext) {
      runtimeServerVersion = ctx.serverVersion;
      lastActivity = clock();
      unsubscribe = ctx.threadEvents?.subscribe((event) => {
        const now = clock();
        if (event.type === "run-active") activeRuns.set(event.runId, now);
        else if (event.type === "run-finished") activeRuns.delete(event.runId);
        else if (event.type !== "message" && event.type !== "file-change") return;
        lastActivity = now;
      });
      cleanup = new CleanupPlanner({
        homeDir: ctx.homeDir,
        t3BaseDir: ctx.t3BaseDir,
        now: clock,
        projects: async () => (ctx.projects ? ctx.projects() : []),
      });
      exportsService = new ArchiveExports({
        homeDir: ctx.homeDir,
        dataDir: ctx.dataDir,
        t3BaseDir: ctx.t3BaseDir,
        log: ctx.log,
      });
    },
    async stop() {
      unsubscribe?.();
      unsubscribe = undefined;
      activeRuns.clear();
      exportsService?.stopAll();
      exportsService = undefined;
      cleanup = undefined;
    },
    routes: (ctx) => ([
      {
        method: "POST",
        path: MAINTENANCE.restart,
        handle: async () => {
          const plan = (options.restartPlan ?? (() => restartPlan(hostPlatform())))();
          if (!plan) {
            throw new PacHttpError(
              409,
              "not_a_service",
              "This runtime is not running as a service, so it cannot restart itself.",
            );
          }
          // The manager owns the restart, so it survives this process going away; answer first.
          const start = options.spawnDetached ?? spawnDetached;
          (options.schedule ?? ((run) => setTimeout(run, 300).unref()))(() =>
            start(plan.command, plan.args),
          );
          return json({ status: "restarting", manager: plan.manager });
        },
      },
      {
        method: "GET",
        path: MAINTENANCE.cleanup,
        handle: async (_request, { url }) => {
          if (url.searchParams.get("includeFiles") !== "1") return json(await planner().preview());
          const files = ctx.getService<{ scanCleanup(): Promise<FileCleanupScan> }>("files");
          if (!files)
            throw new PacHttpError(503, "unavailable", "The file service is not running.");
          return json(await planner().preview(files.scanCleanup()));
        },
      },
      {
        method: "POST",
        path: MAINTENANCE.cleanup,
        handle: async (request) => {
          const body = await readJson<PacCleanupRequest>(request);
          if (typeof body?.previewId !== "string" || !body.previewId) {
            throw new PacHttpError(400, "invalid_argument", "previewId is required.");
          }
          if (
            body.ids !== undefined &&
            (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== "string"))
          ) {
            throw new PacHttpError(400, "invalid_argument", "ids must be a list of item ids.");
          }
          return json(await planner().apply(body.previewId, body.ids));
        },
      },
      {
        method: "GET",
        path: MAINTENANCE.exports,
        handle: async () => json({ exports: archives().list() }),
      },
      {
        method: "POST",
        path: MAINTENANCE.exports,
        handle: async () => json(archives().start(), 202),
      },
      {
        method: "GET",
        path: "/pac/system/exports/:id",
        handle: async (_request, { params }) => json(archives().get(params.id!)),
      },
      {
        method: "DELETE",
        path: "/pac/system/exports/:id",
        handle: async (_request, { params }) => {
          archives().remove(params.id!);
          return json({ ok: true });
        },
      },
      {
        method: "GET",
        path: "/pac/system/exports/:id/download",
        handle: async (_request, { params }) => archives().download(params.id!),
      },
      {
        method: "GET",
        path: "/pac/system/update-health",
        auth: false,
        handle: async (_request, { url }) => {
          if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost")
            throw new PacHttpError(404, "not_found", "Not found.");
          const failures = ctx.moduleFailures?.() ?? [];
          return json(
            {
              runtime: runtimeRelease() ?? null,
              ...(dispatchPaused(ctx.dataDir) ? { dispatchPaused: true } : {}),
              ...(failures.length ? { failures } : {}),
            },
            failures.some((failure) => failure.critical) ? 503 : 200,
          );
        },
      },
      {
        method: "GET",
        path: "/pac/system/update-busy",
        auth: false,
        handle: async (_request, { url }) => {
          if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost")
            throw new PacHttpError(404, "not_found", "Not found.");
          return json(busyState(ctx.dataDir));
        },
      },
      {
        method: "GET",
        path: MAINTENANCE.versions,
        handle: async () => json(versions(ctx)),
      },
      {
        method: "POST",
        path: MAINTENANCE.update,
        handle: async (request) => {
          // Only cloud computers have pac-agent, the root unit that installs runtime releases.
          if ((options.platform ?? hostPlatform)() !== "linux") {
            throw new PacHttpError(
              409,
              "not_managed",
              "The ACO Update Service is unavailable on this computer.",
            );
          }
          const body = await readJson<PacRuntimeUpdateRequest>(request);
          if (!isRecord(body) || (body.target != null && !isRelease(body.target))) {
            throw new PacHttpError(400, "invalid_argument", "Expected a numeric ACO release.");
          }
          const target = body.target ?? null;
          if (triggering) {
            if (target !== lastRequest?.target)
              throw new PacHttpError(409, "update_in_progress", "Another update is starting.");
            return json(await triggering);
          }
          const current = runtimeRelease() ?? null;
          const now = clock();
          // A run that hung keeps the unit activating: a start would return at once and do nothing.
          const unit = (options.agentUnit ?? readAgentUnit)();
          const hung =
            unit?.activeState === "activating" &&
            (unit.sinceMs ?? 0) > AGENT_HUNG_MS &&
            (lastRecovery === undefined || now - lastRecovery >= 60_000) &&
            readRuntimeUpdateProgress(
              options.updateProgressPath ?? RUNTIME_UPDATE_PROGRESS,
              now,
            ) === undefined;
          // A oneshot that already exited must be woken again, even for an immediate retry.
          if (unit?.activeState === "activating" && lastRequest?.target === target && !hung) {
            const age = now - lastRequest.at;
            if (
              age < UPDATE_REQUEST_HOLD_MS &&
              (unit.sinceMs === undefined || age <= unit.sinceMs + 1_000)
            ) {
              return json({
                status: "started",
                current,
                requestedAt: new Date(lastRequest.at).toISOString(),
              } satisfies PacRuntimeUpdateResult);
            }
          }
          if (hung) {
            lastRecovery = now;
            ctx.log.warn("ACO Update Service run looks hung; restarting it", {
              activatingForMs: unit?.sinceMs,
            });
          }
          // The sudo rule in /etc/sudoers.d/80-pac-agent allows exactly these commands.
          lastRequest = { at: now, target };
          const requestedAt = new Date(now).toISOString();
          triggering = run("sudo", hung ? AGENT_RESTART : AGENT_TRIGGER).then((result) => {
            if (result.code === 0) return { status: "started", current, requestedAt };
            ctx.log.warn("ACO Update Service trigger failed", {
              code: result.code,
              stderr: result.stderr,
            });
            return { status: "scheduled", current, requestedAt };
          });
          try {
            return json(await triggering);
          } finally {
            triggering = undefined;
          }
        },
      },
    ] satisfies import("../module.ts").PacHttpRoute[]).filter((route) => process.env.PAC_COMMUNITY !== "1" ||
      !([MAINTENANCE.update, MAINTENANCE.restart] as readonly string[]).includes(route.path)),
  };
}

export const maintenanceModule = createMaintenanceModule();
