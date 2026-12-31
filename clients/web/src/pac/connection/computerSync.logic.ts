import type { EnvironmentId } from "@t3tools/contracts";
import type { SupervisorConnectionState } from "@t3tools/client-runtime/connection";
import type {
  PacComputer,
  PacConnectionMode,
  PacGatewayLink,
  PacSnapshot,
} from "@t3tools/pac-bridge";
import { msg } from "gt-react";
import { localizeAccountError, m } from "../messages";

/** Every PAC computer is saved under this ssh alias prefix; nothing else is. */
const PAC_ALIAS_PATTERN = /^pac-server-[A-Za-z0-9-]+$/u;

export const isPacComputerAlias = (alias: string): boolean => PAC_ALIAS_PATTERN.test(alias);

export interface SavedPacEnvironment {
  readonly environmentId: EnvironmentId;
  readonly alias: string;
}

export interface ComputerSyncPlan {
  /** Computers to register as SSH environments without asking. */
  readonly connect: ReadonlyArray<PacComputer>;
  /** Saved environments whose computer is no longer this account's. */
  readonly remove: ReadonlyArray<EnvironmentId>;
}

const NOTHING: ComputerSyncPlan = { connect: [], remove: [] };

/**
 * Auto may reveal this device's public address, including when it ends up using a relay.
 * It requires prior consent (01 · 1.9 首次连接). Relay only skips direct connections.
 */
export const canConnectUnasked = (
  computer: Pick<
    PacComputer,
    "id" | "connectionMode" | "connectionState" | "directConfirmationRequired"
  >,
  acknowledged: ReadonlySet<string>,
): boolean =>
  computer.connectionState === "ready" &&
  (computer.connectionMode === "gateway" ||
    (!computer.directConfirmationRequired && acknowledged.has(computer.id)));

export function planComputerSync(input: {
  readonly snapshot: PacSnapshot | null;
  readonly saved: ReadonlyArray<SavedPacEnvironment>;
  readonly acknowledged: ReadonlySet<string>;
  /** An active, backing-off or blocked registration already has an owner. */
  readonly settled: ReadonlySet<string>;
}): ComputerSyncPlan {
  const { snapshot, saved } = input;
  if (snapshot === null) return NOTHING;
  if (snapshot.account.status === "signed-out") {
    return { connect: [], remove: saved.map((entry) => entry.environmentId) };
  }
  // A list that failed to load proves nothing about which computers are gone.
  if (snapshot.account.status !== "signed-in" || !snapshot.computersLoaded) return NOTHING;
  const aliases = new Set(snapshot.computers.map((computer) => computer.target.alias));
  const savedAliases = new Set(saved.map((entry) => entry.alias));
  return {
    connect: snapshot.computers.filter(
      (computer) =>
        !savedAliases.has(computer.target.alias) &&
        !input.settled.has(computer.id) &&
        canConnectUnasked(computer, input.acknowledged),
    ),
    remove: saved.filter((entry) => !aliases.has(entry.alias)).map((entry) => entry.environmentId),
  };
}

/** The saved environment's connection phase, as the environment catalog reports it. */
export type SavedConnectionPhase = SupervisorConnectionState["phase"];
type SavedObservation = Pick<
  SupervisorConnectionState,
  "phase" | "desired" | "network" | "retryAt" | "lastFailure"
>;

export function deniedComputerGrant(failure: SavedObservation["lastFailure"]) {
  return (
    failure?._tag === "ConnectionBlockedError" &&
    failure.reason === "permission" &&
    failure.httpStatus === 403
  );
}

export interface SavedRetryPlan {
  /** Saved computers whose connection should try again now. */
  readonly retry: ReadonlyArray<{
    readonly computerId: string;
    readonly environmentId: EnvironmentId;
  }>;
  /** Per computer, the connection scope it was last retried for (or seen in, while waiting). */
  readonly retried: ReadonlyMap<string, string>;
  readonly gatewayObserved: ReadonlyMap<string, number>;
}

interface GatewayObservation {
  readonly links: ReadonlyArray<PacGatewayLink>;
  readonly observed: ReadonlyMap<string, number>;
  readonly now: number;
}

// A recovered reverse SSH channel is evidence that the gateway can pair
// again. It never authorizes a route, clears a refusal or proves App access.
function interruptedGateway(gateway: GatewayObservation, state: SavedObservation): boolean {
  const failure = state?.lastFailure;
  if (
    !state?.desired ||
    state.network === "offline" ||
    state.retryAt === null ||
    state.retryAt <= gateway.now ||
    failure?._tag !== "ConnectionTransientError" ||
    failure.httpStatus !== undefined
  )
    return false;
  return (
    failure.reason === "network" ||
    failure.reason === "timeout" ||
    failure.reason === "transport" ||
    (failure.reason === "remote-unavailable" &&
      /relay service unavailable: pairing closed \(1000\)|all SSH routes failed: EOF\b/u.test(
        failure.detail,
      ))
  );
}

// Only a new policy or consent can wake a blocked environment. An interrupted
// gateway may also leave backoff once for each confirmed link recovery.
export function planSavedRetries(input: {
  readonly computers: ReadonlyArray<PacComputer>;
  readonly savedByAlias: ReadonlyMap<string, EnvironmentId>;
  readonly acknowledged: ReadonlySet<string>;
  readonly stateOf: (environmentId: EnvironmentId) => SavedObservation | null;
  readonly scopeOf: (computer: PacComputer) => string;
  readonly retried: ReadonlyMap<string, string>;
  readonly gateway?: GatewayObservation;
}): SavedRetryPlan {
  const retry: Array<{ computerId: string; environmentId: EnvironmentId }> = [];
  const retried = new Map<string, string>();
  const gatewayObserved = new Map<string, number>();
  for (const computer of input.computers) {
    const environmentId = input.savedByAlias.get(computer.target.alias);
    if (!environmentId) continue;
    const scope = input.scopeOf(computer);
    const previous = input.retried.get(computer.id);
    retried.set(computer.id, previous ?? scope);
    let restored = false;
    const gateway = input.gateway;
    if (
      gateway &&
      computer.connectionMode === "gateway" &&
      computer.connectionApplied === "gateway"
    ) {
      const link = gateway.links.find((item) => item.serverId === computer.id);
      const seen = gateway.observed.get(computer.id);
      const since = link?.since ? Date.parse(link.since) : Number.NaN;
      // Compare the local node's connection time. An entire interruption
      // can fit between two status snapshots. Never wake on the first one.
      if (Number.isFinite(since) && since <= gateway.now) {
        gatewayObserved.set(computer.id, Math.max(since, seen ?? 0));
        restored =
          link?.connected === true &&
          seen !== undefined &&
          since > seen &&
          gateway.now - since < 45_000;
      } else if (seen !== undefined) {
        gatewayObserved.set(computer.id, seen);
      }
    }
    if (!canConnectUnasked(computer, input.acknowledged)) continue;
    const state = input.stateOf(environmentId);
    if (!state) continue;
    const { phase } = state;
    // The first account snapshot cannot fix a refused grant or broken local SSH setup.
    const failure = state.lastFailure;
    if (
      phase === "blocked" &&
      previous === undefined &&
      (deniedComputerGrant(failure) ||
        (failure?.hop === "device" && failure.reason === "configuration"))
    )
      continue;
    const due =
      (phase === "blocked" && previous !== scope) ||
      (phase === "backoff" &&
        previous !== undefined &&
        (previous !== scope || (restored && gateway && interruptedGateway(gateway, state))));
    if (!due) {
      if (phase === "connected" || phase === "connecting") retried.set(computer.id, scope);
      continue;
    }
    retry.push({ computerId: computer.id, environmentId });
    retried.set(computer.id, scope);
  }
  return { retry, retried, gatewayObserved };
}

/** Saved PAC environments whose host identity changed, ready to be removed and registered again. */
export function planEnvironmentRefreshes(input: {
  readonly computers: ReadonlyArray<PacComputer>;
  readonly savedByAlias: ReadonlyMap<string, EnvironmentId>;
  readonly acknowledged: ReadonlySet<string>;
  readonly stateOf: (
    environmentId: EnvironmentId,
  ) => Pick<SupervisorConnectionState, "phase" | "lastFailure"> | null;
  readonly handled: ReadonlySet<EnvironmentId>;
}): ReadonlyArray<{ readonly computerId: string; readonly environmentId: EnvironmentId }> {
  const refreshes: Array<{ computerId: string; environmentId: EnvironmentId }> = [];
  for (const computer of input.computers) {
    if (!isPacComputerAlias(computer.target.alias)) continue;
    if (!canConnectUnasked(computer, input.acknowledged)) continue;
    const environmentId = input.savedByAlias.get(computer.target.alias);
    if (!environmentId || input.handled.has(environmentId)) continue;
    const state = input.stateOf(environmentId);
    const failure = state?.lastFailure;
    if (
      state?.phase !== "blocked" ||
      failure?._tag !== "ConnectionBlockedError" ||
      failure.reason !== "configuration" ||
      failure.pacEnvironmentChanged !== true
    ) {
      continue;
    }
    refreshes.push({ computerId: computer.id, environmentId });
  }
  return refreshes;
}

/** Do not advertise a mode until the cloud computer has applied it. */
export function confirmedConnectionMode(
  computer: Pick<PacComputer, "connectionMode" | "connectionState">,
) {
  return computer.connectionState === "ready" ? computer.connectionMode : "switching";
}

/**
 * What the person can pick. "direct" is Auto in the account API. "direct-only" is Auto for the
 * account and a refusal of relays on this device.
 */
export type PacConnectionChoice = PacConnectionMode | "direct-only";

export function connectionChoice(
  computer: Pick<PacComputer, "connectionMode" | "connectionState" | "directOnly">,
): PacConnectionChoice | "switching" {
  const mode = confirmedConnectionMode(computer);
  return mode === "direct" && computer.directOnly ? "direct-only" : mode;
}

/** SSH can print a losing candidate's diagnostics before reporting the selected route. */
export function activeSshDiagnostic(message: string): string {
  const start = message.lastIndexOf("PAC route connected: ");
  if (start < 0) return message;
  const selected = message.slice(start);
  const marker = /^PAC route connected: (?:tailnet|gateway|relay) candidate [1-3](?:\r?\n|$)/u.exec(
    selected,
  );
  if (!marker) return message;
  return selected.slice(marker[0].length).trim() || selected.trim();
}

export function localSshProblem(active: string): string | null {
  if (
    /\[pac_ssh_permissions\]|UNPROTECTED PRIVATE KEY FILE|Load key [^\r\n]+: bad permissions|Bad owner or permissions on /iu.test(
      active,
    )
  ) {
    return m(
      msg(
        "PAC couldn't protect the SSH key on this device. Check the PAC data folder permissions, then retry.",
      ),
    );
  }
  if (/\[pac_ssh_client\]|spawn ssh\.exe (?:ENOENT|EACCES)/iu.test(active)) {
    return m(msg("Windows couldn't start OpenSSH. Install or repair OpenSSH Client, then retry."));
  }
  if (/CreateProcessW failed error:\s*(?:2|3|5|193|740)\b/iu.test(active)) {
    return m(msg("Windows couldn't start the PAC SSH proxy. Repair or reinstall PAC, then retry."));
  }
  if (active.includes("[pac_ssh_storage]")) {
    return m(
      msg("PAC needs disk space to save its SSH files. Free up space on this device, then retry."),
    );
  }
  return null;
}

/** Strips Electron's IPC wrapper and tagged-error prefixes from a main-process failure. */
export function mainProcessErrorText(cause: unknown): string | null {
  const raw = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  const text = activeSshDiagnostic(raw)
    .replace(/^Error invoking remote method '[^']+':\s*/u, "")
    .replace(/^(?:[A-Za-z]*Error:\s*)+/u, "")
    .trim();
  return text === "" ? null : (localSshProblem(text) ?? localizeAccountError(text));
}

/** Check early after the requested heartbeat, then ease off while waiting for a scheduled one. */
export async function pollForConnectionMode(
  mode: PacComputer["connectionMode"],
  read: () => Promise<Pick<
    PacComputer,
    "connectionMode" | "connectionState" | "connectionRevision"
  > | null>,
  wait: (ms: number) => Promise<unknown>,
  now: () => number,
  signal?: AbortSignal,
  revision?: number,
): Promise<boolean> {
  const deadline = now() + 7 * 60_000;
  let interval = 250;
  for (;;) {
    if (signal?.aborted) return false;
    const computer = await read();
    if (signal?.aborted) return false;
    if (computer && (revision === undefined || (computer.connectionRevision ?? -1) >= revision)) {
      if (computer.connectionMode !== mode) return false;
      if (computer.connectionState === "ready") return true;
    }
    const remaining = deadline - now();
    if (remaining <= 0) return false;
    await wait(Math.min(interval, remaining));
    interval = Math.min(interval * 2, 4_000);
  }
}
