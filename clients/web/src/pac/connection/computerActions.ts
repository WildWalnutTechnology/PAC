import { beginSubmission } from "../analytics";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import type { PacComputer, PacSnapshot } from "@t3tools/pac-bridge";
import { msg } from "gt-react";
import { create } from "zustand";

import { formatDesktopSshConnectionError } from "~/components/settings/ConnectionsSettings.logic";
import { environmentCatalog } from "~/connection/catalog";
import { connectSshEnvironment } from "~/connection/onboarding";
import { m } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";

import { pacBridge, readPacSnapshot } from "../account/pacAccountStore";
import { closeOnboarding, openOnboarding } from "../onboarding/onboardingStore";
import { enterPacComputer } from "../usePacApi";
import { leavePacComputer, switchToLocalComputer, useSelectedComputer } from "../workspaceScope";
import type { PacComputer as WorkspaceComputer } from "../workspace/computers.logic";
import {
  canConnectUnasked,
  mainProcessErrorText,
  type PacConnectionChoice,
  planEnvironmentRefreshes,
  planSavedRetries,
  pollForConnectionMode,
  type SavedPacEnvironment,
} from "./computerSync.logic";
import {
  isLocalRegistrationFailure,
  RegistrationRetry,
  retryableRegistrationFailure,
} from "./registrationRetry";
import { ACKNOWLEDGED_KEY, readAcknowledged } from "./connectionConsent";

export type ComputerAttempt = { readonly count?: number } & (
  | {
      readonly status: "connecting";
      readonly stage: "preparing-route" | "connecting-ssh" | "retrying";
    }
  /** Waiting for the cloud computer to confirm relay-only mode before connecting. */
  | { readonly status: "waiting-for-gateway" }
  | {
      readonly status: "failed";
      readonly stage?: "route" | "ssh" | "gateway" | "storage";
      readonly error: string | null;
    }
);

interface PacConnectionState {
  readonly choice: {
    readonly id: string;
    readonly email: string | null;
    readonly guideFrom?: string;
  } | null;
  readonly attempts: Readonly<Record<string, ComputerAttempt>>;
  /** Direct computers whose "may see your public IP" notice was accepted on this device. */
  readonly acknowledged: ReadonlySet<string>;
  /** The computer the first-connection notice is open for. */
  readonly noticeFor: string | null;
}

export const usePacConnection = create<PacConnectionState>(() => ({
  choice: null,
  attempts: {},
  acknowledged: typeof window === "undefined" ? new Set() : readAcknowledged(),
  noticeFor: null,
}));

function setAttempt(computerId: string, attempt: ComputerAttempt | null) {
  usePacConnection.setState((state) => {
    const { [computerId]: _previous, ...rest } = state.attempts;
    return { attempts: attempt === null ? rest : { ...rest, [computerId]: attempt } };
  });
}

function rememberConsent(computerId: string, accepted: boolean) {
  const acknowledged = new Set(usePacConnection.getState().acknowledged);
  if (accepted) acknowledged.add(computerId);
  else if (!acknowledged.delete(computerId)) return;
  usePacConnection.setState({ acknowledged });
  try {
    window.localStorage.setItem(ACKNOWLEDGED_KEY, JSON.stringify([...acknowledged]));
  } catch {
    // The notice shows again next time; nothing else depends on it.
  }
}

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

function selectConnection(id: string, guideFrom?: string) {
  const email = readPacSnapshot()?.account.user?.email ?? null;
  const previous = usePacConnection.getState().choice;
  // Approval and retry continue the same picker visit.
  const origin =
    guideFrom ?? (previous?.id === id && previous.email === email ? previous.guideFrom : undefined);
  const choice = { id, email, ...(origin ? { guideFrom: origin } : {}) };
  usePacConnection.setState({ choice });
  return choice;
}

export function clearConnectionChoice(): void {
  usePacConnection.setState({ choice: null, noticeFor: null });
}

interface Registration {
  readonly scope: string;
  readonly retry: RegistrationRetry;
}

// The catalog is the authority once the environment appears. Keep a completed registration
// settled until that catalog update arrives, even if React publishes an intermediate snapshot.
const inFlight = new Map<string, Registration>();
const settled = new Map<string, string>();
const confirming = new Map<string, AbortController>();
const synchronized = new Set<string>();
let listRetry: RegistrationRetry | null = null;
let savedByAlias = new Map<string, EnvironmentId>();
/** Per saved computer, the connection scope its environment was last nudged for (planSavedRetries). */
let savedRetried: ReadonlyMap<string, string> = new Map();
let gatewayObserved: ReadonlyMap<string, number> = new Map();
/** Saved environments already handed to identity refresh, so a lingering block does not loop. */
const refreshedIdentities = new Set<EnvironmentId>();

function savedConnection(environmentId: EnvironmentId) {
  const state = AsyncResult.value(appAtomRegistry.get(environmentCatalog.stateAtom(environmentId)));
  return Option.isSome(state) ? state.value : null;
}

function scopeOf(snapshot: PacSnapshot, computer: PacComputer): string {
  return JSON.stringify([
    snapshot.account.user?.email,
    computer.id,
    computer.target.alias,
    computer.connectionMode,
    computer.connectionRevision,
    computer.connectionState,
    computer.directConfirmationRequired === true,
    computer.directOnly === true,
  ]);
}

function cancelRegistration(id: string): void {
  inFlight.get(id)?.retry.cancel();
  inFlight.delete(id);
  settled.delete(id);
  if (usePacConnection.getState().attempts[id]) setAttempt(id, null);
}

/** A restored workspace may have no pending picker choice. Cancel its wait too. */
export function returnToPhoneComputers(): void {
  const entered = useSelectedComputer.getState().enteredId;
  const restored = entered
    ? readPacSnapshot()?.computers.find((item) => savedByAlias.get(item.target.alias) === entered)
    : undefined;
  cancelConnectionChoice(restored?.id);
  leavePacComputer();
}

export function cancelConnectionChoice(restoredId?: string): void {
  const id = usePacConnection.getState().choice?.id ?? restoredId;
  const snapshot = readPacSnapshot();
  const computer = snapshot?.computers.find((entry) => entry.id === id);
  if (id) {
    confirming.get(id)?.abort();
    confirming.delete(id);
    cancelRegistration(id);
    if (snapshot && computer) settled.set(id, scopeOf(snapshot, computer));
  }
  clearConnectionChoice();
}

export function wakeRegistrations(): boolean {
  listRetry?.wake();
  for (const job of inFlight.values()) job.retry.wake();
  return listRetry !== null;
}

// A failed first list has no computers to schedule individually. Stop as soon as ownership is known.
function recoverComputerList(snapshot: PacSnapshot): void {
  if (
    snapshot.account.status !== "signed-in" ||
    snapshot.computersLoaded ||
    !retryableRegistrationFailure(snapshot.computersError)
  ) {
    listRetry?.cancel();
    listRetry = null;
    return;
  }
  if (listRetry) return;
  const retry = new RegistrationRetry();
  listRetry = retry;
  void retry
    .run(
      async () => {
        const latest = readPacSnapshot();
        if (
          latest?.account.status !== "signed-in" ||
          latest.computersLoaded ||
          latest.account.user?.email !== snapshot.account.user?.email
        )
          return;
        const refreshed = await pacBridge()?.refreshComputers();
        if (refreshed && !refreshed.computersLoaded && refreshed.computersError) {
          throw new Error(refreshed.computersError);
        }
      },
      () => {
        // The account snapshot already carries the load error presented by the computer list.
      },
    )
    .finally(() => {
      if (listRetry === retry) listRetry = null;
    });
}

/** Opens the connection notice for a saved computer, once per connection scope. */
function askOnce(computerId: string, scope: string): void {
  const { noticeFor, choice } = usePacConnection.getState();
  if (synchronized.has(scope) || noticeFor || choice || confirming.has(computerId)) return;
  synchronized.add(scope);
  usePacConnection.setState({ noticeFor: computerId });
}

/** Synchronize consent before the desktop restores saved SSH environments, even on cold launch. */
export function syncRegistrations(
  snapshot: PacSnapshot | null,
  saved: readonly SavedPacEnvironment[],
): void {
  savedByAlias = new Map(saved.map((entry) => [entry.alias, entry.environmentId]));
  if (!snapshot || snapshot.account.status === "restoring") return;
  recoverComputerList(snapshot);
  const signedIn = snapshot.account.status === "signed-in";
  if (signedIn && !snapshot.computersLoaded) return;
  const owned = new Map(
    (signedIn ? snapshot.computers : []).map((computer) => [computer.id, computer]),
  );
  const notice = usePacConnection.getState().noticeFor;
  if (notice && owned.get(notice)?.connectionMode !== "direct") {
    usePacConnection.setState({ noticeFor: null });
  }
  for (const id of Object.keys(usePacConnection.getState().attempts)) {
    if (!owned.has(id)) setAttempt(id, null);
  }
  for (const [id, controller] of confirming) {
    if (owned.has(id)) continue;
    controller.abort();
    confirming.delete(id);
  }
  for (const id of new Set([...inFlight.keys(), ...settled.keys()])) {
    const computer = owned.get(id);
    if (!computer || (inFlight.get(id)?.scope ?? settled.get(id)) !== scopeOf(snapshot, computer)) {
      cancelRegistration(id);
      continue;
    }
    const savedId = savedByAlias.get(computer.target.alias);
    if (savedId) {
      const pending = inFlight.has(id);
      cancelRegistration(id);
      if (pending) enterChoice(id, savedId);
    }
  }
  const allowed = new Set<string>();
  for (const computer of owned.values()) {
    if (computer.connectionMode !== "direct") continue;
    const key = scopeOf(snapshot, computer);
    if (computer.directConfirmationRequired) {
      // A lost privacy-switch reply invalidates the old "direct" consent, including after restart.
      rememberConsent(computer.id, false);
      allowed.add(key);
      if (savedByAlias.has(computer.target.alias)) askOnce(computer.id, key);
      continue;
    }
    if (!usePacConnection.getState().acknowledged.has(computer.id)) {
      // The mode belongs to the cloud computer, consent to this device. A computer saved here and
      // switched to Auto elsewhere is refused by the desktop until someone answers, so ask once.
      const savedId = savedByAlias.get(computer.target.alias);
      if (!savedId || computer.connectionState !== "ready") continue;
      const entry = appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.get(savedId);
      if (entry && !entry.enabled) continue;
      allowed.add(key);
      askOnce(computer.id, key);
      continue;
    }
    allowed.add(key);
    if (!synchronized.has(key)) {
      synchronized.add(key);
      void pacBridge()
        ?.acknowledgeDirect(computer.id)
        .catch(() => synchronized.delete(key));
    }
  }
  for (const key of synchronized) if (!allowed.has(key)) synchronized.delete(key);

  // A PAC cloud computer that was rebuilt or re-provisioned reports a new environment identity.
  // Remove the stale saved environment; the account sync registers it again with the new one.
  const refreshes = planEnvironmentRefreshes({
    computers: [...owned.values()],
    savedByAlias,
    acknowledged: usePacConnection.getState().acknowledged,
    stateOf: savedConnection,
    handled: refreshedIdentities,
  });
  const refreshing = new Set(refreshes.map(({ computerId }) => computerId));
  for (const { computerId, environmentId } of refreshes) {
    refreshedIdentities.add(environmentId);
    cancelRegistration(computerId);
    void removeEnvironment(environmentId).then((removed) => {
      if (!removed) refreshedIdentities.delete(environmentId);
    });
  }

  // A saved computer that stopped (refused, e.g. waiting for consent) or is waiting out a failure
  // tries again once it may connect unasked, e.g. after switching to relay-only mode.
  const retries = planSavedRetries({
    computers: [...owned.values()].filter((computer) => !refreshing.has(computer.id)),
    savedByAlias,
    acknowledged: usePacConnection.getState().acknowledged,
    stateOf: savedConnection,
    scopeOf: (computer) => scopeOf(snapshot, computer),
    retried: savedRetried,
    gateway: {
      links: snapshot.deviceNode.state === "connected" ? snapshot.deviceNode.gatewayLinks : [],
      observed: gatewayObserved,
      now: Date.now(),
    },
  });
  savedRetried = retries.retried;
  gatewayObserved = retries.gatewayObserved;
  for (const { computerId, environmentId } of retries.retry) {
    if (confirming.has(computerId) || inFlight.has(computerId)) continue;
    void runAtomCommand(appAtomRegistry, environmentCatalog.retryNow, environmentId, {
      reportFailure: false,
    }).catch(() => undefined);
  }
}

function enterChoice(id: string, environmentId: EnvironmentId): void {
  const { choice } = usePacConnection.getState();
  const snapshot = readPacSnapshot();
  if (
    choice?.id !== id ||
    snapshot?.account.status !== "signed-in" ||
    (snapshot.account.user?.email ?? null) !== choice.email ||
    !snapshot.computers.some((computer) => computer.id === id)
  )
    return;
  if (choice.guideFrom) {
    closeOnboarding(choice.guideFrom);
    openOnboarding(environmentId, "harness");
    clearConnectionChoice();
  }
  enterPacComputer(environmentId);
}

interface ConnectionChoiceOptions {
  readonly guideFrom?: string;
  readonly retry?: boolean;
}

export async function connectComputer(
  computerId: string,
  options: ConnectionChoiceOptions & { readonly choose?: boolean } = {},
): Promise<void> {
  const bridge = pacBridge();
  const snapshot = readPacSnapshot();
  const computer = snapshot?.computers.find((entry) => entry.id === computerId);
  if (!bridge || snapshot?.account.status !== "signed-in" || !snapshot.computersLoaded || !computer)
    return;
  const selection = options.choose ? selectConnection(computerId, options.guideFrom) : null;
  if (
    confirming.has(computerId) ||
    !canConnectUnasked(computer, usePacConnection.getState().acknowledged)
  )
    return;
  const scope = scopeOf(snapshot, computer);
  const savedId = savedByAlias.get(computer.target.alias);
  if (savedId) {
    if (!options.choose) return;
    const cancelled = () =>
      false;
    if (computer.connectionMode === "direct") {
      try {
        await bridge.acknowledgeDirect(computerId);
      } catch (cause) {
        if (cancelled()) return;
        setAttempt(computerId, {
          status: "failed",
          stage: "route",
          count: 1,
          error: mainProcessErrorText(cause),
        });
        return;
      }
    }
    if (cancelled() || !currentScope(computerId, scope)) return;
    setAttempt(computerId, null);
    enterChoice(computerId, savedId);
    const entry = appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.get(savedId);
    if (entry && !entry.enabled) {
      await runAtomCommand(appAtomRegistry, environmentCatalog.setEnabled, {
        environmentId: savedId,
        enabled: true,
      });
    } else {
      // retryNow interrupts an in-flight handshake. A first selection can join it.
      const phase = savedConnection(savedId)?.phase;
      if (!options.retry && (phase === "connecting" || phase === "connected")) return;
      await runAtomCommand(appAtomRegistry, environmentCatalog.retryNow, savedId, {
        reportFailure: false,
      });
    }
    return;
  }
  const existing = inFlight.get(computerId);
  if (existing?.scope === scope) {
    if (options.choose) existing.retry.wake();
    return;
  }
  if (!options.choose && settled.get(computerId) === scope) return;
  cancelRegistration(computerId);
  const job = { scope, retry: new RegistrationRetry() };
  inFlight.set(computerId, job);
  const current = () => !job.retry.signal.aborted && currentScope(computerId, scope);
  if (!navigator.onLine) setAttempt(computerId, { status: "connecting", stage: "retrying" });
  let ssh = false;
  let count = 0;
  const environmentId = await job.retry.run(
    async (signal) => {
      if (!current()) return null;
      ssh = false;
      count++;
      setAttempt(computerId, { status: "connecting", stage: "preparing-route", count });
      if (computer.connectionMode === "direct") await bridge.acknowledgeDirect(computerId);
      if (!current()) return null;
      const prepared = await bridge.connect(computerId);
      if (!current()) return null;
      if (scopeOf(snapshot, prepared) !== scope) {
        await bridge.refreshComputers();
        return null;
      }
      ssh = true;
      setAttempt(computerId, { status: "connecting", stage: "connecting-ssh", count });
      const result = await runAtomCommand(
        appAtomRegistry,
        connectSshEnvironment,
        { target: prepared.target, label: prepared.label },
        { label: connectSshEnvironment.label, reportFailure: false, reportDefect: true, signal },
      );
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      return result.value;
    },
    (cause, retrying) => {
      if (!current()) {
        job.retry.cancel();
        return;
      }
      setAttempt(
        computerId,
        retrying
          ? { status: "connecting", stage: "retrying", count }
          : {
              status: "failed",
              count,
              stage: isLocalRegistrationFailure(cause) ? "storage" : ssh ? "ssh" : "route",
              error: mainProcessErrorText(cause)?.startsWith("[pac_mobile_revoked]")
                ? m(
                    msg`Access to this cloud computer was revoked. Sign out of PAC and sign in again to reconnect.`,
                  )
                : ssh
                  ? formatDesktopSshConnectionError(cause)
                  : mainProcessErrorText(cause),
            },
      );
    },
  );
  if (inFlight.get(computerId) !== job) return;
  inFlight.delete(computerId);
  if (!current()) {
    setAttempt(computerId, null);
    return;
  }
  if (!environmentId && usePacConnection.getState().attempts[computerId]?.status === "failed") {
    settled.set(computerId, scope);
    return;
  }
  if (environmentId) settled.set(computerId, scope);
  setAttempt(computerId, null);
  if (environmentId) enterChoice(computerId, environmentId);
}

function currentScope(id: string, scope: string): boolean {
  const snapshot = readPacSnapshot();
  const computer = snapshot?.computers.find((entry) => entry.id === id);
  return Boolean(
    snapshot?.account.status === "signed-in" &&
    snapshot.computersLoaded &&
    computer &&
    scopeOf(snapshot, computer) === scope &&
    canConnectUnasked(computer, usePacConnection.getState().acknowledged),
  );
}

/** The first-run "connect" button: a direct computer shows its notice once before connecting. */
export function requestConnect(computer: PacComputer, options: ConnectionChoiceOptions = {}): void {
  const { acknowledged } = usePacConnection.getState();
  if (
    computer.connectionMode === "direct" &&
    (computer.directConfirmationRequired || !acknowledged.has(computer.id))
  ) {
    selectConnection(computer.id, options.guideFrom);
    usePacConnection.setState({ noticeFor: computer.id });
    return;
  }
  void connectComputer(computer.id, { ...options, choose: true });
}

/** The settings picker switches the whole App for account cloud computers. */
export function switchPacComputer(computer: WorkspaceComputer): void {
  if (computer.isLocal) {
    switchToLocalComputer(computer.environmentId);
    return;
  }
  if (!pacBridge()) {
    enterPacComputer(computer.environmentId);
    return;
  }
  const target = readPacSnapshot()?.computers.find(
    (item) => savedByAlias.get(item.target.alias) === computer.environmentId,
  );
  if (target) requestConnect(target);
}

export function dismissNotice(): void {
  if (usePacConnection.getState().noticeFor) clearConnectionChoice();
}

/** "直连": the person accepted that the computer may see this device's public address. */
export async function connectDirect(computerId: string): Promise<void> {
  const bridge = pacBridge();
  const before = readPacSnapshot();
  if (
    !bridge ||
    before?.account.status !== "signed-in" ||
    usePacConnection.getState().noticeFor !== computerId
  )
    return;
  // The prompt may also have been opened by a restored phone workspace.
  const phoneChoice =
    (null);
  const cancelled = () =>
    phoneChoice !== null && usePacConnection.getState().choice !== phoneChoice;
  usePacConnection.setState({ noticeFor: null });
  try {
    await bridge.acknowledgeDirect(computerId, true);
  } catch (cause) {
    if (cancelled()) return;
    setAttempt(computerId, {
      status: "failed",
      stage: "route",
      count: 1,
      error: mainProcessErrorText(cause),
    });
    return;
  }
  if (cancelled()) return;
  const latest = readPacSnapshot();
  if (
    latest?.account.status !== "signed-in" ||
    latest.account.user?.email !== before.account.user?.email ||
    !latest.computers.some((entry) => entry.id === computerId && entry.connectionMode === "direct")
  )
    return;
  rememberConsent(computerId, true);
  await connectComputer(computerId, { choose: true });
}

/**
 * Both the account menu and Settings require explicit confirmation before leaving PAC Channel.
 * Direct only is stored on this device before Auto is enabled, so no relay is tried in between.
 */
export async function changeConnectionMode(computerId: string, choice: PacConnectionChoice) {
  const bridge = pacBridge();
  const directOnly = choice === "direct-only";
  if (!bridge || (directOnly && !bridge.setDirectOnly)) return;
  const mode = directOnly ? "direct" : choice;
  const snapshot = readPacSnapshot();
  const previous = snapshot?.computers.find((entry) => entry.id === computerId);
  const previousSettled = settled.get(computerId);
  cancelRegistration(computerId);
  // Suppress the previous mode until the desktop publishes the replacement.
  if (snapshot && previous) settled.set(computerId, scopeOf(snapshot, previous));
  const finish = beginSubmission(
    previous ? (savedByAlias.get(previous.target.alias) ?? null) : null,
    "connection_mode_change",
  );
  try {
    if (mode === "direct") {
      await bridge.acknowledgeDirect(computerId);
      await bridge.setDirectOnly?.(computerId, directOnly);
    }
    // Keep the choice if this fails: PAC Channel ignores it, and if only the reply was lost
    // the account is on Auto now, where clearing it would let this device use a relay.
    if (mode !== previous?.connectionMode || previous.directConfirmationRequired)
      await bridge.setConnectionMode(computerId, mode);
    finish("success");
    if (mode === "direct") {
      rememberConsent(computerId, true);
    }
  } catch (error) {
    finish("failure");
    if (previousSettled === undefined) settled.delete(computerId);
    else settled.set(computerId, previousSettled);
    throw error;
  }
}

/** Wait for confirmation that the direct path is closed before connecting. */
export async function enableGatewayThenConnect(computerId: string): Promise<void> {
  const bridge = pacBridge();
  if (!bridge || confirming.has(computerId)) return;
  usePacConnection.setState({ noticeFor: null });
  const choice = selectConnection(computerId);
  const controller = new AbortController();
  confirming.set(computerId, controller);
  cancelRegistration(computerId);
  setAttempt(computerId, { status: "waiting-for-gateway" });
  try {
    const requested = await bridge.setConnectionMode(computerId, "gateway");
    if (controller.signal.aborted) return;
    const confirmed = await pollForConnectionMode(
      "gateway",
      () => bridge.getConnectionStatus(computerId).catch(() => null),
      wait,
      Date.now,
      controller.signal,
      requested.connectionRevision,
    );
    if (controller.signal.aborted) return;
    if (!confirmed) {
      setAttempt(computerId, {
        status: "failed",
        stage: "gateway",
        count: 1,
        error: m(
          msg("The cloud computer did not confirm PAC Channel mode. No connection was made."),
        ),
      });
      return;
    }
  } catch (cause) {
    if (!controller.signal.aborted)
      setAttempt(computerId, {
        status: "failed",
        stage: "route",
        count: 1,
        error: mainProcessErrorText(cause),
      });
    return;
  } finally {
    if (confirming.get(computerId) === controller) {
      confirming.delete(computerId);
      const snapshot = readPacSnapshot();
      const current = snapshot?.computers.find((entry) => entry.id === computerId);
      if (
        snapshot &&
        current &&
        usePacConnection.getState().attempts[computerId]?.status === "failed"
      ) {
        settled.set(computerId, scopeOf(snapshot, current));
      }
    }
  }
  setAttempt(computerId, null);
  const current = readPacSnapshot()?.computers.find((entry) => entry.id === computerId);
  if (current?.connectionMode === "gateway" && current.connectionState === "ready") {
    await connectComputer(computerId, { choose: usePacConnection.getState().choice === choice });
  }
}

export async function removeEnvironment(environmentId: EnvironmentId): Promise<boolean> {
  const result = await runAtomCommand(appAtomRegistry, environmentCatalog.remove, environmentId, {
    label: environmentCatalog.remove.label,
    reportFailure: false,
    reportDefect: false,
  });
  return result._tag === "Success";
}
