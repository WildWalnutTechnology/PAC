import type { ConnectionAttemptError } from "@t3tools/client-runtime/connection";
import type { PacAccountState } from "@t3tools/pac-bridge";

/**
 * What stands between this App and a cloud computer, in the order it happens, without React:
 * the account, the computer's record, this device's place in the account network (direct
 * computers only), the tunnel, the computer's runtime, the first sync.
 */
export type ConnectionStepId =
  | "account"
  | "computer"
  | "network"
  | "tunnel"
  | "runtime"
  | "storage"
  | "sync";

export type ConnectionStepState = "done" | "active" | "failed" | "waiting";

export interface ConnectionStep {
  readonly id: ConnectionStepId;
  readonly state: ConnectionStepState;
  /** What the step itself reported: a name, an address, an error. Never translated. */
  readonly note: string | null;
}

export interface ConnectionStepsInput {
  /** Null outside the desktop App: no account, no device node. */
  readonly account: {
    readonly status: PacAccountState["status"];
    readonly email: string | null;
    readonly error: string | null;
  } | null;
  readonly computers: { readonly loaded: boolean; readonly error: string | null } | null;
  /** The account's record of the computer; null while it is not known. */
  readonly computer: { readonly mode: "direct" | "gateway" } | null;
  readonly node: {
    readonly state: "off" | "connecting" | "connected" | "offline";
    readonly hostname: string | null;
    readonly address: string | null;
    readonly error: string | null;
  } | null;
  /** The saved environment's phase; null before the computer is saved as one. */
  readonly phase: string | null;
  readonly stage: "preparing" | "opening" | "storage" | "synchronizing" | null;
  /** The last failure of the tunnel or anything behind it. */
  readonly failure: string | null;
}

export function connectionSteps(input: ConnectionStepsInput): ReadonlyArray<ConnectionStep> {
  const connected = input.phase === "connected";
  // A phase that will not try again by itself.
  const stopped = input.phase === "error" || input.phase === "offline";
  type Raw = { id: ConnectionStepId; done: boolean; error: string | null; note: string | null };
  const raw: Raw[] = [];
  if (input.account !== null) {
    raw.push({
      id: "account",
      done: input.account.status === "signed-in",
      error: input.account.status === "signed-in" ? null : input.account.error,
      note: input.account.email,
    });
    raw.push({
      id: "computer",
      done: input.computer !== null,
      error: input.computers?.error ?? null,
      note: null,
    });
    // A computer behind the privacy gateway is reached without this device's node.
    if (input.computer?.mode !== "gateway" && input.node !== null) {
      const node = input.node;
      raw.push({
        id: "network",
        done: node.state === "connected",
        error: node.state === "offline" ? (node.error ?? "") : null,
        note: [node.hostname, node.address].filter(Boolean).join(" · ") || null,
      });
    }
  }
  const behind = input.stage === "opening" || input.stage === "synchronizing";
  raw.push({ id: "tunnel", done: connected || behind, error: null, note: null });
  raw.push({
    id: "runtime",
    done: connected || input.stage === "synchronizing",
    error: null,
    note: null,
  });
  if (input.stage === "storage") {
    // Registration only reaches the local write after the tunnel and runtime answered.
    for (const step of raw) step.done = true;
    raw.push({ id: "storage", done: false, error: input.failure ?? "", note: null });
  }
  raw.push({ id: "sync", done: connected, error: null, note: null });

  let reached = false;
  return raw.map((step): ConnectionStep => {
    // Connected says everything before it worked, whatever a stale snapshot shows.
    if (connected || (step.done && !reached)) {
      return { id: step.id, state: "done", note: step.note };
    }
    if (reached) return { id: step.id, state: "waiting", note: null };
    reached = true;
    const fromConnection =
      step.id === "tunnel" || step.id === "runtime" || step.id === "sync" ? input.failure : null;
    const error = step.error ?? (stopped ? (fromConnection ?? "") : null);
    if (error !== null) return { id: step.id, state: "failed", note: error || step.note };
    if (input.phase === "available") {
      return { id: step.id, state: "waiting", note: null };
    }
    // Still trying: the last failure explains the wait.
    return { id: step.id, state: "active", note: fromConnection ?? step.note };
  });
}

/** The step the connection is at: the first one that is not done. Null once connected. */
export const currentConnectionStep = (
  steps: ReadonlyArray<ConnectionStep>,
): ConnectionStep | null => steps.find((step) => step.state !== "done") ?? null;

/** Keep verbose transport diagnostics in the log, with a single reason on the picker. */
export function connectionFailureSummary(detail: string): string {
  const firstLine = detail.trim().split(/\r?\n/, 1)[0] ?? "";
  return firstLine.length > 120 ? firstLine.slice(0, 119).trimEnd() + "…" : firstLine;
}

/** A configuration block says why the host was refused; it is not an unanswered call. */
export function connectionFailureHeadline(
  failure: ConnectionAttemptError | null,
  diagnosisHeadline: string | null | undefined,
): string | null {
  if (
    failure?._tag === "ConnectionBlockedError" &&
    failure.reason === "configuration" &&
    failure.serverUpdateRequired !== true &&
    failure.detail.trim() !== ""
  ) {
    return failure.detail;
  }
  return diagnosisHeadline ?? failure?.detail ?? failure?.reason ?? null;
}
