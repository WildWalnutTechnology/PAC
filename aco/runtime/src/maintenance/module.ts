// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- Files, child processes and timers outside Effect.
/**
 * 设置 · 我的PAC and 关于 PAC: restart the runtime through its service manager, preview and remove
 * caches / build output / old logs, export the home folder as an archive, report versions.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import {
  MAINTENANCE,
  PAC_PROTOCOL_VERSION,
  type PacCleanupRequest,
  type PacVersions,
} from "@t3tools/pac-contracts";

import type { FileCleanupScan } from "../files/usage.ts";
import { json, type PacModule, type PacRuntimeContext } from "../module.ts";
import { hostPlatform, PacHttpError, readJson } from "../util.ts";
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
  /** Seam for tests: the PAC runtime release this process runs. */
  runtimeRelease?: () => string | undefined;
  /** Seam for tests: the host T3 server version. */
  serverVersion?: string;
  /** Seam for tests: the clock that ages that progress. */
  now?: () => number;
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
 * The PAC runtime release this process runs. The T3 service runs a copy pinned under
 * ~/.t3/runtime/versions/<t3 version>/, so the executable path rarely names it; the service
 * environment pac-agent writes for each release (~/.t3/service.env: LD_LIBRARY_PATH,
 * PAC_APPS_CATALOG_DIR, ...) points into /opt/pac/runtime/<release>/ and is fixed at start.
 */
export function runtimeReleaseOfProcess(
  execPath: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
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
  const clock = options.now ?? Date.now;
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
    return {
      busy,
      activeRuns: activeRuns.size,
      dispatch,
      idleSince: busy ? null : new Date(lastActivity).toISOString(),
      requestedAt: null,
    };
  };

  const versions = (ctx: PacRuntimeContext): PacVersions => {
    if (pacNodeVersion === undefined) {
      pacNodeVersion = (options.pacNodeVersion ?? readPacNodeVersion)() ?? null;
    }
    const runtime = runtimeRelease();
    return {
      t3: options.serverVersion ?? runtimeServerVersion ?? "0.0.0",
      ...(runtime ? { runtime } : {}),
      ...(ctx.moduleFailures?.().some((failure) => failure.critical)
        ? { runtimeHealthy: false }
        : {}),
      protocolVersion: PAC_PROTOCOL_VERSION,
      ...(pacNodeVersion ? { pacNode: pacNodeVersion } : {}),
      deviceProtocol: PAC_PROTOCOL_VERSION,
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
    routes: (ctx) => [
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
    ],
  };
}

export const maintenanceModule = createMaintenanceModule();
