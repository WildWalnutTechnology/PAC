import type { PacDeviceNode } from "@t3tools/pac-bridge";

import type { PacDeviceBlocker } from "../workspace/computerLink.logic";

/**
 * How far this device's connection to the cloud computer has come, without React. Nothing reports
 * real progress yet, so this is an estimate: the device's real state says which stretch of the
 * way it is on, and the clock moves the bar inside that stretch without ever finishing it.
 */
export type ConnectionProgressStage = "network" | "key" | "channel" | "access";

/** The stretch the real state puts the connection on. */
export type ConnectionProgressPhase = "network" | "channel" | "access";

export interface ConnectionProgress {
  readonly stage: ConnectionProgressStage;
  /** The stage's place among all of them, from 1. */
  readonly step: number;
  readonly total: number;
  /** Whole percent of the bar; never 100, because only the real state says it is done. */
  readonly percent: number;
}

const STAGES: ReadonlyArray<ConnectionProgressStage> = ["network", "key", "channel", "access"];

interface PhaseSpec {
  /** The percent of the whole bar the stretch starts at and closes in on. */
  readonly from: number;
  readonly to: number;
  /** How long the stretch usually takes: the bar is about two thirds through it by then. */
  readonly usualMs: number;
  /** The stages inside the stretch, each with the percent of the whole bar where it ends. */
  readonly stages: ReadonlyArray<{ readonly id: ConnectionProgressStage; readonly until: number }>;
}

const PHASES: Record<ConnectionProgressPhase, PhaseSpec> = {
  network: { from: 0, to: 30, usualMs: 6_000, stages: [{ id: "network", until: 100 }] },
  channel: {
    from: 30,
    to: 85,
    usualMs: 25_000,
    stages: [
      { id: "key", until: 50 },
      { id: "channel", until: 100 },
    ],
  },
  access: { from: 85, to: 99, usualMs: 15_000, stages: [{ id: "access", until: 100 }] },
};

export function connectionProgress(
  phase: ConnectionProgressPhase,
  elapsedMs: number,
): ConnectionProgress {
  const spec = PHASES[phase];
  const through = 1 - Math.exp(-Math.max(0, elapsedMs) / spec.usualMs);
  const percent = Math.floor(spec.from + (spec.to - spec.from) * through);
  const stage = spec.stages.find((entry) => percent < entry.until)?.id ?? phase;
  return { stage, step: STAGES.indexOf(stage) + 1, total: STAGES.length, percent };
}

/**
 * The stretch this device is on, read from the same facts its status label uses; null when it is
 * not on the way to connected (off, failed, or already there).
 */
export function deviceConnectionPhase(input: {
  readonly nodeState: PacDeviceNode["state"];
  /** What the cloud computer says about the device; null when unknown. */
  readonly reach: "reachable" | PacDeviceBlocker | null;
  /** The node is still opening its gateway channel to the cloud computer. */
  readonly channelPending: boolean;
}): ConnectionProgressPhase | null {
  if (input.nodeState === "connecting") return "network";
  if (input.nodeState !== "connected") return null;
  if (input.reach === "not-set-up") return "access";
  return input.reach === "offline" && input.channelPending ? "channel" : null;
}
