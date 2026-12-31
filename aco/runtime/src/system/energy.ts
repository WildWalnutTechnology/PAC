// oxlint-disable effecttsgo/node-builtin-import -- Persist a per-ACO preference alongside the runtime state.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { PAC_ENERGY_IDLE_MS, type PacEnergyMode } from "@t3tools/pac-contracts";
import { dispatchStatus, hasActiveDispatch } from "../maintenance/dispatch.ts";
import type { PacRuntimeContext } from "../module.ts";
import { randomId } from "../util.ts";

export class EnergyPolicy {
  private readonly file: string;
  private current: PacEnergyMode = "eco";
  readonly override: number | undefined;

  constructor(dataDir: string, override = Number(process.env.PAC_COMPUTER_IDLE_MS)) {
    this.file = NodePath.join(dataDir, "energy-mode");
    this.override = Number.isFinite(override) && override >= 0 ? override : undefined;
    try {
      if (NodeFS.readFileSync(this.file, "utf8").trim() === "performance") {
        this.current = "performance";
      }
    } catch {
      // A new or unreadable preference never enables speculative starts.
    }
  }

  get mode() {
    return this.current;
  }

  get idleMs() {
    return PAC_ENERGY_IDLE_MS[this.current];
  }

  get desktopIdleMs() {
    return this.override ?? this.idleMs;
  }

  save(mode: PacEnergyMode) {
    const temp = this.file + "." + randomId(8);
    try {
      NodeFS.writeFileSync(temp, mode + "\n", { flag: "wx", mode: 0o600 });
      NodeFS.renameSync(temp, this.file);
      this.current = mode;
    } finally {
      NodeFS.rmSync(temp, { force: true });
    }
  }
}

export function energyPolicy(ctx: PacRuntimeContext) {
  return ctx.getService<{ energy?: EnergyPolicy }>("computer")?.energy;
}

/** With a server attached, a desktop needs a positive idle check before it can stop. */
export async function canSleepAutomatically(ctx: PacRuntimeContext, threadId?: string) {
  if (ctx.t3) {
    const idle =
      threadId && ctx.t3.agentThreadIdle ? ctx.t3.agentThreadIdle(threadId) : ctx.t3.agentsIdle?.();
    if (!(await idle?.catch(() => false))) return false;
  }
  const state = dispatchStatus(ctx.dataDir);
  return !state.paused && !hasActiveDispatch(state);
}
