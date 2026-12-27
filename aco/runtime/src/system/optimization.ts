// oxlint-disable effecttsgo/node-builtin-import -- Reads the host's available memory outside Effect.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

import type {
  PacOptimization,
  PacOptimizationReport,
  PacOptimizationRequest,
} from "@t3tools/pac-contracts";

import type { FileCleanupScan } from "../files/usage.ts";
import type { CleanupPlanner } from "../maintenance/cleanup.ts";
import { dispatchPaused, dispatchStatus, trackDispatch } from "../maintenance/dispatch.ts";
import type { MemoryModuleService } from "../memory/module.ts";
import type { PacReleaseCounts, PacRuntimeContext } from "../module.ts";
import { hostPlatform, isRecord, PacHttpError } from "../util.ts";
import { computerCgroup, containerMemory } from "./container.ts";
import { parseMeminfo } from "./memory.ts";

type IdleProbe = () => Promise<boolean>;
interface IdleOwner {
  releaseIdle(canRelease: IdleProbe): Promise<PacReleaseCounts>;
}
interface CleanupFiles {
  scanCleanup(options: { automatic: true }): Promise<FileCleanupScan>;
}

const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{8,80}$/.test(value);

export const optimizationBusy = () =>
  new PacHttpError(409, "optimization_busy", "Another optimization is already running.");

async function available(mode: PacOptimizationRequest["mode"], homeDir: string) {
  if (mode === "junk") {
    const stats = await NodeFS.promises.statfs(homeDir);
    return stats.bavail * stats.bsize;
  }
  if (hostPlatform() !== "linux") return NodeOS.freemem();
  const group = await computerCgroup();
  if (group) return (await containerMemory(group))?.availableBytes;
  return parseMeminfo(await NodeFS.promises.readFile("/proc/meminfo", "utf8")).MemAvailable;
}

/** A single flight per computer. Resources are released by their owners, never by process name. */
export class WorkComputerOptimizer {
  private readonly recent = new Map<string, PacOptimization>();
  private work: Promise<void> | undefined;
  private closing = false;
  private lowSamples = 0;
  private nextRelease = 0;
  private lowDiskSince: number | undefined;
  private nextDiskCheck = 0;

  private readonly measure: typeof available;

  constructor(measure = available) {
    this.measure = measure;
  }

  get busy() {
    return this.work !== undefined || this.closing;
  }

  report(url: URL): PacOptimizationReport {
    const id = url.searchParams.get("requestId");
    if (id !== null && !validId(id))
      throw new PacHttpError(400, "invalid_argument", "Invalid request ID.");
    const operation = id === null ? [...this.recent.values()].at(-1) : this.recent.get(id);
    return operation ? { operation } : {};
  }

  start(ctx: PacRuntimeContext, body: unknown, installing: boolean): PacOptimization {
    if (
      !isRecord(body) ||
      Object.keys(body).length !== 2 ||
      !validId(body.requestId) ||
      (body.mode !== "performance" && body.mode !== "junk")
    ) {
      throw new PacHttpError(400, "invalid_argument", "Expected a request ID and a cleanup mode.");
    }
    const { requestId, mode } = body;
    const previous = this.recent.get(requestId);
    if (previous && previous.mode === mode) return previous;
    if (previous || this.busy) throw optimizationBusy();
    if (installing)
      throw new PacHttpError(409, "software_busy", "A software change is in progress.");
    if (dispatchPaused(ctx.dataDir))
      throw new PacHttpError(409, "update_in_progress", "ACO maintenance is in progress.");

    const op: PacOptimization = {
      requestId,
      mode,
      status: "running",
      phase: "checking",
      released: 0,
      skipped: 0,
      failed: 0,
    };
    this.recent.set(requestId, op);
    if (this.recent.size > 32) this.recent.delete(this.recent.keys().next().value!);
    this.execute(ctx, op);
    return op;
  }

  /** Reuse the system sampler. A short build spike should not evict warm sessions. */
  onMemory(
    ctx: PacRuntimeContext,
    free: number,
    total: number,
    installing: boolean,
    now = performance.now(),
  ) {
    const threshold = Math.min(1536 * 1024 ** 2, total * 0.2);
    if (!(free >= 0 && free < threshold) || process.env.PAC_PRESSURE_RECLAIM === "0") {
      this.lowSamples = 0;
      return;
    }
    this.lowSamples++;
    if (
      (this.lowSamples < 2 && free > threshold / 2) ||
      now < this.nextRelease ||
      this.busy ||
      installing ||
      dispatchPaused(ctx.dataDir)
    )
      return;
    this.lowSamples = 0;
    this.nextRelease = now + 120_000;
    // Keep the last user-requested report intact. Never run a disk cleanup under memory pressure.
    this.execute(
      ctx,
      {
        requestId: "memory-pressure",
        mode: "performance",
        status: "running",
        phase: "checking",
        released: 0,
        skipped: 0,
        failed: 0,
      },
      threshold,
    );
  }

  /** Only managed Linux installations sample the home filesystem. Allow brief build spikes. */
  onDisk(
    ctx: PacRuntimeContext,
    free: number,
    total: number,
    installing: boolean,
    now = performance.now(),
  ) {
    const threshold = Math.min(10 * 1024 ** 3, total * 0.1);
    if (
      !(free >= 0 && free < threshold) ||
      process.env.PAC_DISK_RECLAIM === "0" ||
      process.env.PAC_CARE_SKIP === "1"
    ) {
      this.lowDiskSince = undefined;
      return;
    }
    this.lowDiskSince ??= now;
    if (
      now - this.lowDiskSince < 60_000 ||
      now < this.nextDiskCheck ||
      this.busy ||
      installing ||
      !ctx.t3?.agentsIdle ||
      dispatchPaused(ctx.dataDir)
    )
      return;
    this.nextDiskCheck = now + 5 * 60_000;
    this.execute(
      ctx,
      {
        requestId: "disk-pressure",
        mode: "junk",
        status: "running",
        phase: "checking",
        released: 0,
        skipped: 0,
        failed: 0,
      },
      threshold,
    );
  }

  private execute(ctx: PacRuntimeContext, op: PacOptimization, threshold?: number) {
    const release = trackDispatch(ctx.dataDir, "apps");
    this.work = this.run(ctx, op, threshold)
      .catch(() => {
        op.failed++;
        op.status = "failed";
        ctx.log.warn("Work computer optimization failed", { mode: op.mode, phase: op.phase });
      })
      .finally(() => {
        release();
        this.work = undefined;
      });
  }

  private async run(ctx: PacRuntimeContext, op: PacOptimization, threshold?: number) {
    const measure = () => this.measure(op.mode, ctx.homeDir).catch(() => undefined);
    const before = await measure();
    const underPressure = (bytes?: number) =>
      threshold === undefined ||
      (bytes !== undefined && bytes < threshold && !this.closing && !dispatchPaused(ctx.dataDir));
    if (!underPressure(before)) return;
    const activityClear = (agentsIdle: boolean | undefined) => {
      const activity = dispatchStatus(ctx.dataDir);
      // The optimization itself holds one updater reservation throughout the operation.
      if (
        agentsIdle !== true ||
        activity.paused ||
        activity.apps !== 1 ||
        activity.bot ||
        activity.im ||
        activity.device
      ) {
        op.sharedInUse = true;
        return false;
      }
      return true;
    };
    const canRelease = async (threadId?: string) => {
      // The previous stop may already have freed enough. Run this before the owner's
      // activity check so an open or a new turn during the read still vetoes the stop.
      if (threshold !== undefined && !underPressure(await measure())) return false;
      const probe =
        threadId && ctx.t3?.agentThreadIdle
          ? ctx.t3.agentThreadIdle(threadId)
          : ctx.t3?.agentsIdle?.();
      return activityClear(await probe?.catch(() => false));
    };
    if (op.mode === "junk") {
      op.phase = "cleaning";
      const planner = ctx.getService<CleanupPlanner>("maintenance");
      if (!planner) throw new Error("Maintenance is unavailable.");
      if (threshold !== undefined) {
        // Never run manual cleanup targets (including Docker) in the background.
        const result = await planner.trimColdBuildCache(canRelease);
        if (result.freed) ctx.log.info("Reclaimed cold Go build cache", { bytes: result.freed });
        if (result.error) ctx.log.warn("Cold Go build cache cleanup incomplete");
        return;
      }
      const files = ctx.getService<CleanupFiles>("files");
      const result = await planner.cleanSafe(files?.scanCleanup({ automatic: true }), canRelease);
      op.released = result.removed.length;
      op.skipped = result.skipped?.length ?? 0;
      op.failed = result.failed.length + (files ? 0 : 1);
    } else {
      const collect = async (release: () => Promise<PacReleaseCounts> | undefined) => {
        try {
          const result = await release();
          if (!result) {
            op.skipped++;
            return;
          }
          op.released += result.released;
          op.skipped += result.skipped;
          op.failed += result.failed;
        } catch {
          op.failed++;
          ctx.log.warn("Could not release idle resources", { phase: op.phase });
        }
      };
      const owner = (name: string, probe: IdleProbe = canRelease) =>
        collect(() => ctx.getService<IdleOwner>(name)?.releaseIdle?.(probe));
      op.phase = "sessions";
      if (threshold !== undefined) {
        try {
          ctx.getService<MemoryModuleService>("memory")?.client?.trimIdle?.();
        } catch {
          // A worker may close between the idle check and the hint. Other owners are independent.
          ctx.log.warn("Could not trim idle memory worker");
        }
      }
      // The session manager can release independent idle sessions while another Agent is running.
      await collect(() => ctx.t3?.releaseIdleAgents?.());
      // Preserve later warm caches as soon as an earlier owner relieved the pressure.
      if (threshold !== undefined && !underPressure(await measure())) return;
      op.phase = "apps";
      // The bridge only releases discovery-only children, never a transport used by tools.
      await owner("toolkit", async () => activityClear(true));
      if (threshold !== undefined && !underPressure(await measure())) return;
      if (ctx.t3?.releaseIdleSpeech) {
        await collect(() => ctx.t3?.releaseIdleSpeech?.());
        if (threshold !== undefined && !underPressure(await measure())) return;
      }
      if (threshold === undefined || process.env.PAC_APPS_IDLE_STOP !== "0") await owner("apps");
      op.phase = "desktops";
      await collect(() => ctx.t3?.releaseIdlePreviews?.(canRelease));
      if (threshold === undefined || Number(process.env.PAC_COMPUTER_IDLE_MS) !== 0)
        await owner("computer");
    }
    op.phase = "measuring";
    const after = await measure();
    if (before !== undefined && after !== undefined) {
      if (op.mode === "junk") op.diskDeltaBytes = after - before;
      else op.memoryDeltaBytes = after - before;
    }
    op.status = op.failed && !op.released ? "failed" : "done";
  }

  async drain() {
    this.closing = true;
    await this.work;
  }

  reset() {
    this.recent.clear();
    this.lowSamples = 0;
    this.nextRelease = 0;
    this.lowDiskSince = undefined;
    this.nextDiskCheck = 0;
    this.closing = false;
  }
}
