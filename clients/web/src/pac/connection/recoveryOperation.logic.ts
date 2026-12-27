import type { PacComputerPowerAction, PacComputerStatus, PacSoftAction } from "@t3tools/pac-bridge";

import { reachedPowerTarget, statusPollMs } from "./disconnectDiagnosis.logic";

export type RecoveryAction = PacComputerPowerAction | PacSoftAction | "restore";
export type RecoveryState =
  | "queued"
  | "running"
  | "pending"
  | "uncertain"
  | "succeeded"
  | "failed"
  | "expired";

export interface RecoveryOperation {
  readonly id: string;
  readonly action: RecoveryAction;
  readonly state: RecoveryState;
  /** Local time. A provider receipt carries timestamps from the control plane. */
  readonly startedAt: number;
  readonly sawTransition?: boolean;
  /** Only the client which submitted the action should resume a paused workspace. */
  readonly local?: boolean;
  readonly previousRestore?: string | undefined;
}

const VERIFY_MS = 15 * 60_000;
export const isSoft = (action: RecoveryAction): action is PacSoftAction =>
  action === "restart-runtime" || action === "reset-network";

export const resumesComputer = (action: RecoveryAction) =>
  action === "start" || action === "restart" || isSoft(action) || action === "restore";

export const isPending = (op: RecoveryOperation | null) =>
  !!op &&
  (op.state === "queued" ||
    op.state === "running" ||
    op.state === "pending" ||
    op.state === "uncertain");

export function recoveryLocked(op: RecoveryOperation | null, now: number) {
  return (
    op !== null && isPending(op) && (op.state !== "uncertain" || now - op.startedAt < VERIFY_MS)
  );
}

function latestReceipt(status: PacComputerStatus, now: number) {
  const restore = status.snapshotRestore;
  const operations = [
    status.powerOperation,
    status.softRecovery?.operation,
    restore && { ...restore, action: "restore" as const },
  ].filter((item) => item != null);
  const latest = operations.sort((a, b) => b.startedAt - a.startedAt)[0];
  return latest
    ? {
        ...latest,
        startedAt: now - Math.max(0, (status.checkedAt || now) - latest.startedAt),
      }
    : null;
}

/** Reconcile only the receipt for this submission. Never treat a stale running state as a reboot. */
export function observeRecovery(
  op: RecoveryOperation | null,
  status: PacComputerStatus,
  now: number,
): RecoveryOperation | null {
  const latest = latestReceipt(status, now);
  const active = isPending(latest) ? latest : null;
  if (!op || !isPending(op)) return active ?? op;
  const { action } = op;
  const receipt =
    action === "restore"
      ? status.snapshotRestore
      : isSoft(action)
        ? status.softRecovery?.operation
        : status.powerOperation;
  const matches =
    receipt &&
    (action === "restore" && op.local && op.id === ""
      ? receipt.id !== op.previousRestore
      : receipt.id === op.id && (!("action" in receipt) || receipt.action === action));
  // An expired lock can still have an uncertain receipt. A later command on another
  // client supersedes it, including when that command has already finished.
  if (latest && (matches ? latest.id !== receipt.id : !op.local || latest.startedAt > op.startedAt))
    return latest;
  if (matches) return { ...op, id: receipt.id, state: receipt.state };
  if (active && op.state === "uncertain" && recoveryLocked(active, now)) return active;
  const sawTransition = !!op.sawTransition || status.power === "busy" || status.power === "stopped";
  // Older control planes have no receipts. Only accept an observed transition for a restart.
  if (
    action !== "restore" &&
    !isSoft(action) &&
    status.powerOperation === undefined &&
    status.providerReachable &&
    reachedPowerTarget(action, status) &&
    (action !== "restart" || status.simulated || sawTransition)
  ) {
    return { ...op, state: "succeeded" };
  }
  if (
    action === "restore" &&
    status.snapshotRestore === undefined &&
    sawTransition &&
    status.power === "running"
  )
    return { ...op, state: "succeeded" };
  return {
    ...op,
    sawTransition,
    state: now - op.startedAt >= 180_000 ? "uncertain" : op.state,
  };
}

/** Hidden windows and failed requests should not compete with recovery commands. */
export function recoveryPollMs(
  status: PacComputerStatus | null,
  op: RecoveryOperation | null,
  hidden: boolean,
  failures: number,
  now: number,
) {
  if (hidden) return 90_000;
  if (failures) return Math.min(120_000, 15_000 * 2 ** Math.min(3, failures - 1));
  return statusPollMs({
    power: status?.power ?? null,
    awaiting: !!op && isPending(op) && now - op.startedAt < 180_000,
  });
}
