import type {
  PacComputerChecks,
  PacComputerPowerAction,
  PacComputerStatus,
} from "@t3tools/pac-bridge";

import type { ConnectionStep } from "./connectionSteps.logic";

/**
 * 断连诊断页 without React: why this device cannot reach a purchased computer, from the control
 * plane's view of the computer (power, heartbeat) and this device's own connection failure.
 */
export type DisconnectKind =
  /** The provider has the computer powered off. */
  | "stopped"
  /** The computer runs the provider's rescue system, not PAC. */
  | "rescue"
  /** The provider reports the computer in an error state. */
  | "error"
  /** The computer is on, but ACO sends no heartbeat. */
  | "unresponsive"
  /** The computer is being installed, or its power is changing. */
  | "installing"
  /** The computer is fine as far as the control plane hears: the problem is on the way here. */
  | "link"
  /** Nothing more is known than this device's own connection failure. */
  | "local";

export type DisconnectStep = "start" | "restart" | "terminal" | "reconnect" | "wait";

export interface DisconnectDiagnosis {
  readonly kind: DisconnectKind;
  /** The one next step the page leads with. */
  readonly primary: DisconnectStep;
  /** In rescue mode, the way back to the normal system. */
  readonly secondary: DisconnectStep | null;
}

export function diagnoseDisconnect(input: {
  readonly status: Pick<PacComputerStatus, "diagnosis" | "actions"> | null;
  /** This App can open a terminal (the desktop App). */
  readonly canOpenTerminal: boolean;
}): DisconnectDiagnosis {
  const { status } = input;
  if (status === null) return { kind: "local", primary: "reconnect", secondary: null };
  const can = (action: PacComputerPowerAction) => status.actions.includes(action);
  const restartOr = (fallback: DisconnectStep): DisconnectStep =>
    can("restart") ? "restart" : fallback;
  switch (status.diagnosis) {
    case "stopped":
      return { kind: "stopped", primary: can("start") ? "start" : "wait", secondary: null };
    case "rescue":
      return input.canOpenTerminal
        ? { kind: "rescue", primary: "terminal", secondary: can("restart") ? "restart" : null }
        : { kind: "rescue", primary: restartOr("wait"), secondary: null };
    case "error":
      return { kind: "error", primary: restartOr("reconnect"), secondary: null };
    case "unresponsive":
      return { kind: "unresponsive", primary: restartOr("reconnect"), secondary: null };
    case "installing":
      return { kind: "installing", primary: "wait", secondary: null };
    case "ok":
      return { kind: "link", primary: "reconnect", secondary: null };
    case "unknown":
      return { kind: "local", primary: "reconnect", secondary: null };
  }
}

type AdviceReason = "account" | "service" | "route" | "ready" | "missing" | "paused";
type PromotedAction = "start" | "restart" | "restart-runtime";

/** A fresh local check can explain a missed heartbeat. Keep the least disruptive
 * useful action first, leaving the other authorized actions in the menu. */
export function recommendRecovery(input: {
  readonly diagnosis: DisconnectDiagnosis;
  readonly paused: boolean;
  readonly failedRead: boolean;
  readonly checks: PacComputerChecks | null;
  readonly runtime: PacComputerChecks["runtime"];
  readonly canRun: (action: PromotedAction) => boolean;
}): { readonly reason: AdviceReason | null; readonly promoted: PromotedAction | null } {
  const { diagnosis, checks, runtime, canRun } = input;
  const reconnect = (reason: AdviceReason | null) => ({ reason, promoted: null });
  if (input.failedRead || checks?.account === "failed") return reconnect("account");
  if (diagnosis.kind === "stopped")
    return { reason: null, promoted: canRun("start") ? "start" : null };
  if (diagnosis.kind === "installing") return reconnect(null);
  if (diagnosis.kind === "rescue")
    return {
      reason: null,
      promoted: diagnosis.primary === "restart" && canRun("restart") ? "restart" : null,
    };
  if (input.paused && !checks) return reconnect("paused");
  if (checks?.route === "failed" || checks?.ssh === "failed") return reconnect("route");
  if (checks?.runtime === "ok") return reconnect("ready");
  if (checks?.route === "unknown") return reconnect("missing");
  const serviceFailed = checks?.runtime === "failed" || runtime === "failed";
  if (serviceFailed && canRun("restart-runtime"))
    return { reason: "service", promoted: "restart-runtime" };
  if (input.paused || (!serviceFailed && runtime === "ok"))
    return reconnect(input.paused ? "paused" : null);
  return {
    reason: serviceFailed ? "service" : null,
    promoted: diagnosis.primary === "restart" && canRun("restart") ? "restart" : null,
  };
}

/** Power actions that cut the running system off without asking it. */
export const DESTRUCTIVE_POWER_ACTIONS: ReadonlySet<PacComputerPowerAction> = new Set([
  "stop",
  "rescue",
]);

/** Whole percent of the steps to the computer done; the step in progress counts half. */
export function reconnectPercent(steps: ReadonlyArray<Pick<ConnectionStep, "state">>): number {
  if (steps.length === 0) return 0;
  const done = steps.reduce(
    (sum, step) => sum + (step.state === "done" ? 1 : step.state === "active" ? 0.5 : 0),
    0,
  );
  return Math.min(99, Math.floor((done / steps.length) * 100));
}

export interface Usage {
  readonly used: number;
  readonly total: number;
  /** Whole percent, 0–100. */
  readonly percent: number;
}

export function usage(used: number | null, total: number | null): Usage | null {
  if (used === null || total === null || total <= 0) return null;
  return { used, total, percent: Math.min(100, Math.max(0, Math.round((used / total) * 100))) };
}

/** A byte count in the largest unit that keeps it at or above 1, for `Intl.NumberFormat`. */
export function byteUnit(bytes: number): {
  readonly value: number;
  readonly unit: "byte" | "kilobyte" | "megabyte" | "gigabyte" | "terabyte";
} {
  const units = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;
  let value = Math.max(0, bytes);
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return { value, unit: units[index]! };
}

export type AgoUnit = "second" | "minute" | "hour" | "day";

/** How long ago `at` was, in the largest whole unit; null without a time. */
export function ago(
  at: number | null,
  now: number,
): { readonly value: number; readonly unit: AgoUnit } | null {
  if (at === null) return null;
  const seconds = Math.max(0, Math.floor((now - at) / 1_000));
  if (seconds < 60) return { value: seconds, unit: "second" };
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return { value: minutes, unit: "minute" };
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return { value: hours, unit: "hour" };
  return { value: Math.floor(hours / 24), unit: "day" };
}

/** Readings older than the control plane's offline threshold are not the computer now. */
export const STALE_READING_MS = 15 * 60_000;

export const STATUS_POLL_MS = 15_000;
export const STATUS_BUSY_POLL_MS = 5_000;

/** How often to ask the control plane again: faster while the power is changing. */
export function statusPollMs(input: {
  readonly power: PacComputerStatus["power"] | null;
  /** An action was sent and the computer has not come back yet. */
  readonly awaiting: boolean;
}): number {
  return input.awaiting || input.power === "busy" ? STATUS_BUSY_POLL_MS : STATUS_POLL_MS;
}

/**
 * After a power action, reconnect once the computer runs again. True when this status ends
 * the wait.
 */
export function reachedPowerTarget(
  awaiting: PacComputerPowerAction | null,
  status: Pick<PacComputerStatus, "power">,
): boolean {
  if (awaiting === null) return false;
  if (awaiting === "rescue") return status.power === "rescue";
  if (awaiting === "stop" || awaiting === "shutdown") return status.power === "stopped";
  return status.power === "running";
}
