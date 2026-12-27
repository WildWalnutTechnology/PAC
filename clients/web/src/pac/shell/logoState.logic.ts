import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { PacAccountState } from "@t3tools/pac-bridge";

/** The rail logo's five looks (design「Logo 连接状态」, tech plan 01 · 1.10). */
export type PacLogoState = "connected" | "working" | "connecting" | "offline" | "error";

export interface PacLogoInput {
  /** The PAC account; null where there is no account bridge (a browser in development). */
  readonly account: {
    readonly status: PacAccountState["status"];
    readonly error: string | null;
  } | null;
  /** The computer the workspace is on; null when there is none yet. */
  readonly computer: {
    readonly phase: EnvironmentConnectionPhase;
    readonly error: string | null;
    readonly awaitingApproval?: boolean;
  } | null;
  /** This device preparing its route (first hop, keys) or waiting for the privacy gateway. */
  readonly routePreparing: boolean;
  /** Why preparing the route failed, when the last attempt did. */
  readonly routeError: string | null;
  /** Sessions running on that computer right now. */
  readonly runningSessions: number;
}

export interface PacLogoStatus {
  readonly state: PacLogoState;
  /** What the error state shows on click; null means the generic text. */
  readonly reason: string | null;
}

const status = (state: PacLogoState, reason: string | null = null): PacLogoStatus => ({
  state,
  reason,
});

export function resolvePacLogoStatus(input: PacLogoInput): PacLogoStatus {
  const { account, computer } = input;
  // A sign-in that failed or expired: nothing reaches the computer until it is fixed.
  if (account?.status === "signed-out" && account.error !== null)
    return status("error", account.error);
  if (computer?.phase === "connected") {
    return status(input.runningSessions > 0 ? "working" : "connected");
  }
  if (input.routeError !== null) return status("error", input.routeError);
  if (computer?.phase === "error" || computer?.phase === "unsupported") {
    return status("error", computer.error);
  }
  if (
    input.routePreparing ||
    account?.status === "restoring" ||
    account?.status === "signing-in" ||
    computer?.phase === "connecting" ||
    computer?.phase === "reconnecting"
  ) {
    return status("connecting");
  }
  return status("offline");
}

const RUNNING_STATUSES = new Set(["preparing", "queued", "starting", "running"]);

/** Sessions with a run in progress, by the thread shell's status (as upstream's keep-alive counts). */
export function countRunningSessions(threads: ReadonlyArray<{ readonly status: string }>): number {
  let count = 0;
  for (const thread of threads) if (RUNNING_STATUSES.has(thread.status)) count += 1;
  return count;
}
