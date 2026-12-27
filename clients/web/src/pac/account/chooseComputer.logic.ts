import type { PacComputer, PacSnapshot } from "@t3tools/pac-bridge";

import type { ComputerAttempt } from "../connection/computerActions";

/** What the computer list says about one computer before this device is connected to it. */
export type PacComputerListStatus =
  | "connecting"
  | "gateway"
  | "failed"
  | "online"
  | "asleep"
  | "unknown";

/** The cloud computer reports a heartbeat every five minutes; two missed ones mean it is not up. */
const ONLINE_WITHIN_MS = 11 * 60_000;

export function pacComputerListStatus(
  computer: Pick<PacComputer, "lastSeenAt">,
  attempt: ComputerAttempt | undefined,
  nowMs: number,
): PacComputerListStatus {
  if (attempt?.status === "connecting") return "connecting";
  if (attempt?.status === "waiting-for-gateway") return "gateway";
  if (attempt?.status === "failed") return "failed";
  if (computer.lastSeenAt === null) return "unknown";
  return nowMs - computer.lastSeenAt <= ONLINE_WITHIN_MS ? "online" : "asleep";
}

/** Arrow keys move through the list and wrap at both ends. */
export function moveSelection(index: number, delta: number, count: number): number {
  if (count === 0) return 0;
  return (((index + delta) % count) + count) % count;
}

/**
 * What stands in front of the App: nothing of it shows before the account is signed in and a
 * cloud computer is chosen on the list. This device's own workspace (本机) never counts as one,
 * and neither does an account without computers or a list that did not load: the list says so.
 */
export type PacEntryView = "boot" | "sign-in" | "choose" | "computer" | "app";

export function pacEntryView(input: {
  /** False outside the desktop App (the web UI in a browser for development): no account there. */
  readonly hasBridge: boolean;
  readonly snapshot: Pick<PacSnapshot, "account"> | null;
  /** The saved environments are read, so a missing computer is really missing. */
  readonly environmentsReady: boolean;
  /** A cloud computer was chosen and is still one of the saved ones. */
  readonly hasComputer: boolean;
}): PacEntryView {
  if (!input.hasBridge) return input.hasComputer ? "computer" : "app";
  if (input.snapshot === null || input.snapshot.account.status === "restoring") return "boot";
  if (input.snapshot.account.status !== "signed-in") return "sign-in";
  if (input.hasComputer) return "computer";
  return input.environmentsReady ? "choose" : "boot";
}
