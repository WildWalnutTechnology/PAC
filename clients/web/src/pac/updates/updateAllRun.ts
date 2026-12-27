import { appUsage } from "../analytics";
/**
 * The rail's 一键更新: updates the cloud system, then the apps, then this App, one after the
 * other. The run lives in a store, not in the dialog, so closing the dialog does not stop it and
 * the rail keeps showing its progress.
 */
import { APPS, type CatalogResponse, type InstalledApp } from "@t3tools/pac-contracts";
import type { DesktopBridge } from "@t3tools/contracts";
import { part, plural, msg } from "gt-react";
import { create } from "zustand";

import { installDesktopUpdate } from "~/components/desktopUpdate.logic";
import { m } from "~/i18n/messages";

import { isPacApiError, PacApiError, type PacApi } from "../api";
import { availableCatalogApps } from "../desktop/appCenter.logic";
import {
  isUpdateResponseLost,
  runSystemUpdate,
  useSystemUpdateStore,
  type SystemUpdatePhase,
  type UpdateSource,
  type VerifiedSystemUpdate,
} from "../settings/systemUpdate";
import { systemUpdateFailureText, systemUpdateTimeoutText } from "./systemUpdateCopy";
import {
  APP_CATALOG_TIMEOUT_MS,
  APP_STALL_MS,
  finishAppProgress,
  hasActiveAppProgress,
  hasAdvanced,
  appIdleLimit,
  MAX_APP_UPDATE_MS,
  resetAppProgress,
  onAppActivity,
  watchAppProgress,
} from "./appProgress";
import {
  isPacAppRestarting,
  restartStillValid,
  reservePacRestart,
  restartPacApp,
  usePacAppRestarting,
} from "./pacAppRestart";
import { pacInstallError, pacOfferChangedText } from "./pacInstall";
import { desktopUpdateProgress, type UpdateProgressView } from "./progress.logic";
import {
  appUpdates,
  type PacAppApproval,
  type PacAppUpdateInfo,
  type PacUpdateKind,
  type PacUpdateRun,
  type PacUpdates,
  type PacUpdateStep,
  readyToRestart,
  runKinds,
} from "./updates.logic";

type AppCenterEntry = Pick<PacAppApproval, "id" | "title">;
type AppCenterUpdate =
  | {
      readonly state: "running";
      readonly id: string;
      readonly progress: UpdateProgressView;
      readonly bulk: { done: number; total: number; title: string } | null;
    }
  | { readonly state: "approval"; readonly approval: PacAppApproval; readonly api: PacApi }
  | { readonly state: "failed"; readonly error: string };

type UpdateQueue = PacUpdateRun & {
  readonly appTarget?: string;
  readonly verified?: VerifiedSystemUpdate;
  readonly approvalApi?: PacApi | undefined;
};

export const usePacUpdateRun = create<{
  readonly runs: Readonly<Record<string, UpdateQueue | undefined>>;
  readonly appCenter: Readonly<Record<string, AppCenterUpdate | undefined>>;
}>(() => ({ runs: {}, appCenter: {} }));

export function resetPacUpdateRuns(): void {
  restartVote?.veto();
  resetAppProgress();
  usePacUpdateRun.setState({ runs: {}, appCenter: {} });
}

function saveRun(key: string, run: UpdateQueue | undefined): void {
  usePacUpdateRun.setState(({ runs }) => ({ runs: { ...runs, [key]: run } }));
}

export function clearPacUpdateRun(key: string): void {
  if (usePacUpdateRun.getState().runs[key]?.finished) saveRun(key, undefined);
}

function setStep(key: string, kind: PacUpdateKind, step: PacUpdateStep): void {
  const run = usePacUpdateRun.getState().runs[key];
  if (run) saveRun(key, { ...run, steps: { ...run.steps, [kind]: step } });
}

const errorText = (cause: unknown) =>
  isPacApiError(cause) ? cause.message : cause instanceof Error ? cause.message : String(cause);

async function updateSystem(
  source: UpdateSource,
  updates: PacUpdates,
  live: () => boolean,
): Promise<void> {
  const { key } = source;
  if (!source.getApi() || !updates.system) {
    setStep(key, "system", {
      state: "failed",
      detail: m(msg("The cloud computer is not connected.")),
    });
    return;
  }
  setStep(key, "system", { state: "running", detail: m(msg("Starting the update…")) });
  const outcome = await runSystemUpdate({
    source,
    from: updates.system.from,
    target: updates.system.to,
  });
  if (!live()) return;
  if (outcome.kind === "done") {
    const run = usePacUpdateRun.getState().runs[key];
    const phase = useSystemUpdateStore.getState().phases[key];
    const verified = phase?.kind === "done" ? phase.verified : undefined;
    if (!run || verified?.version !== updates.system.to || !verified.currentApi()) {
      setStep(key, "system", { state: "unconfirmed", detail: systemUpdateTimeoutText() });
      return;
    }
    saveRun(key, {
      ...run,
      verified,
      steps: { ...run.steps, system: { state: "done", detail: verified.version } },
    });
    return;
  }
  if (outcome.kind === "notInstalled") {
    setStep(key, "system", {
      state: "failed",
      detail: systemUpdateFailureText(outcome.error, outcome.target),
    });
  } else if (outcome.kind === "failed") {
    setStep(key, "system", {
      state: "failed",
      detail:
        isPacApiError(outcome.error) && outcome.error.code === "not_managed"
          ? m(msg("This computer's runtime is not installed by Pac."))
          : errorText(outcome.error),
    });
  } else {
    setStep(key, "system", { state: "unconfirmed", detail: systemUpdateTimeoutText() });
  }
}

function extractUpgradeApproval(
  cause: unknown,
  app: { readonly id: string; readonly title: string },
): PacAppApproval | null {
  if (
    !isPacApiError(cause) ||
    cause.code !== "upgrade_approval_required" ||
    !cause.details ||
    typeof cause.details !== "object" ||
    !("approval" in cause.details) ||
    typeof cause.details.approval !== "string"
  ) {
    return null;
  }
  return {
    id: app.id,
    title: app.title,
    approval: cause.details.approval,
    message: cause.message,
  };
}

function saveAppCenter(key: string, update: AppCenterUpdate | undefined) {
  usePacUpdateRun.setState(({ appCenter }) => ({ appCenter: { ...appCenter, [key]: update } }));
}

export function clearAppCenterResult(key: string) {
  const queue = usePacUpdateRun.getState().appCenter[key];
  if (queue && queue.state !== "running") saveAppCenter(key, undefined);
}

export function hasQueuedApps(run: PacUpdateRun | undefined) {
  const step = run?.steps.apps;
  return !run?.finished && (step?.state === "running" || step?.state === "queued");
}

export function appUpdatesBusy(state: ReturnType<typeof usePacUpdateRun.getState>, key: string) {
  return state.appCenter[key]?.state === "running" || hasQueuedApps(state.runs[key]);
}

export function systemSwitching(phase?: SystemUpdatePhase) {
  return phase?.kind === "starting" || (phase?.kind === "waiting" && !readyToRestart(phase));
}

// A lost response does not cancel Docker on the server. Stop waiting and release
// the queue, without retrying the mutation or authorizing a desktop restart.
async function appRequest<T>(
  live: () => boolean,
  limit: number,
  send: (signal: AbortSignal, resetIdle: (ms: number) => void) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const stopped = Promise.withResolvers<never>();
  const stop = () => {
    stopped.reject(new PacApiError({ kind: "aborted", message: systemUpdateTimeoutText() }));
    controller.abort();
  };
  const deadline = setTimeout(stop, limit);
  let idle: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = usePacUpdateRun.subscribe(() => {
    if (!live()) stop();
  });
  try {
    const request = send(controller.signal, (ms) => {
      clearTimeout(idle);
      idle = setTimeout(stop, ms);
    });
    return await Promise.race([request, stopped.promise]);
  } finally {
    clearTimeout(deadline);
    clearTimeout(idle);
    unsubscribe();
  }
}

async function upgradeApp(
  api: PacApi,
  id: string,
  approval: string | undefined,
  live: () => boolean,
  publish: (value: UpdateProgressView) => void,
) {
  let stop: (() => void) | undefined;
  try {
    const receipt = await appRequest(live, MAX_APP_UPDATE_MS, (signal, resetIdle) => {
      resetIdle(APP_STALL_MS);
      let previous: UpdateProgressView | undefined;
      let awaiting = false;
      stop = watchAppProgress(
        api,
        id,
        (progress) => {
          if (!live()) return;
          // A gap hides the last sample but cannot extend the deadline. Keep
          // the transfer watermark even if the same bytes are reported again.
          if (hasAdvanced(previous, progress)) {
            previous = progress;
            awaiting = false;
            resetIdle(appIdleLimit(progress));
          }
          if (!awaiting) publish(progress);
        },
        () => {
          if (!live() || awaiting) return;
          awaiting = true;
          if (previous && appIdleLimit(previous) === MAX_APP_UPDATE_MS) {
            previous = undefined;
            resetIdle(APP_STALL_MS);
          }
          publish({ phase: "preparing", awaitingReport: true });
        },
        () => {
          // Older ACO versions have no progress endpoint. The POST still has
          // the absolute build deadline. Avoid repeatedly polling a missing route.
          stop?.();
          resetIdle(MAX_APP_UPDATE_MS);
        },
      );
      return api.post<InstalledApp>(APPS.upgrade(id), approval ? { approval } : {}, { signal });
    });
    // Some older ACO versions only return the id and version. If a state is
    // supplied it must describe a completed upgrade, including stopped apps.
    if (
      receipt?.id !== id ||
      typeof receipt.version !== "string" ||
      !receipt.version.trim() ||
      (receipt.state !== undefined && receipt.state !== "running" && receipt.state !== "stopped")
    )
      throw new PacApiError({ kind: "invalid-response", message: systemUpdateTimeoutText() });
  } catch (cause) {
    // A background job or a second client already applied this update.
    if (!isPacApiError(cause) || cause.code !== "up_to_date") throw cause;
  } finally {
    stop?.();
  }
  if (live()) finishAppProgress(api, id);
}

/** Keep a single queue across App Center navigation, including the gaps between POSTs. */
export async function runAppCenterUpdates(
  input: { readonly source: UpdateSource; readonly onChanged: () => void } & (
    | { readonly apps: ReadonlyArray<AppCenterEntry> }
    | { readonly app: AppCenterEntry; readonly approval?: string }
  ),
): Promise<void> {
  const { key } = input.source;
  const { runs, appCenter } = usePacUpdateRun.getState();
  if (
    isPacAppRestarting() ||
    appCenter[key]?.state === "running" ||
    hasQueuedApps(runs[key]) ||
    systemSwitching(useSystemUpdateStore.getState().phases[key])
  )
    return;
  // Approval tokens describe the manifests, so the same token can still be
  // accepted after reconnect. Keep it bound to the connection that issued it.
  let api = input.source.getApi();
  if ("app" in input && input.approval) {
    const queue = appCenter[key];
    if (
      queue?.state !== "approval" ||
      queue.approval.id !== input.app.id ||
      queue.approval.approval !== input.approval
    )
      return;
    api = queue.api;
  }
  const pending = "apps" in input ? input.apps : [input.app];
  const failed: string[] = [];
  let current: AppCenterUpdate | undefined;
  const live = () => usePacUpdateRun.getState().appCenter[key] === current;
  for (const [index, app] of pending.entries()) {
    const bulk =
      "apps" in input ? { done: index + 1, total: pending.length, title: app.title } : null;
    const publish = (progress: UpdateProgressView) => {
      current = { state: "running", id: app.id, progress, bulk };
      saveAppCenter(key, current);
    };
    publish({ phase: "preparing" });
    if (!live()) return;
    if (!api || input.source.getApi() !== api) {
      failed.push(api ? systemUpdateTimeoutText() : m(msg("The cloud computer is not connected.")));
      break;
    }
    try {
      const approval = "app" in input ? input.approval : undefined;
      await upgradeApp(api, app.id, approval, live, publish);
      if (live() && input.source.getApi() === api) settleApproval(key, api, app.id);
    } catch (cause) {
      if (!live()) return;
      if (isUpdateResponseLost(cause)) {
        failed.push(`${app.title}: ${systemUpdateTimeoutText()}`);
        input.onChanged();
        break;
      }
      const approval = !bulk && extractUpgradeApproval(cause, app);
      if (approval && input.source.getApi() === api) {
        saveAppCenter(key, { state: "approval", approval, api });
        input.onChanged();
        return;
      }
      failed.push(bulk ? `${app.title}: ${errorText(cause)}` : errorText(cause));
    }
    if (!live()) return;
    // Even the last response can arrive after disconnect. Clearing a successful
    // queue here would release a waiting desktop install.
    if (input.source.getApi() !== api) {
      failed.push(systemUpdateTimeoutText());
      break;
    }
    input.onChanged();
    if (!live()) return;
  }
  if (current && live())
    saveAppCenter(key, failed.length ? { state: "failed", error: failed.join("\n") } : undefined);
}

function summarizeAppsStep(
  updatedCount: number,
  approvals: ReadonlyArray<PacAppApproval>,
  failed: ReadonlyArray<string>,
): PacUpdateStep {
  const updatedText = m(
    msg`${plural({ count: updatedCount }, { one: part`${{ count: updatedCount }} app updated`, other: part`${{ count: updatedCount }} apps updated` })}`,
  );
  const approvalText = m(
    msg`${plural({ count: approvals.length }, { one: part`${{ count: approvals.length }} app needs your approval`, other: part`${{ count: approvals.length }} apps need your approval` })}`,
  );
  if (failed.length > 0) {
    return {
      state: "failed",
      detail: failed.join("\n"),
      ...(approvals.length > 0 ? { approvals } : {}),
    };
  }
  if (approvals.length > 0) {
    return {
      state: "approval",
      detail: updatedCount > 0 ? `${updatedText} · ${approvalText}` : approvalText,
      approvals,
    };
  }
  return { state: "done", detail: updatedText };
}

interface AppsRunState {
  readonly key: string;
  readonly updatedCount: number;
  readonly failed: ReadonlyArray<string>;
  readonly finished: boolean;
}

function setAppsRunState(
  input: AppsRunState & {
    readonly approvals: ReadonlyArray<PacAppApproval>;
    readonly api?: PacApi;
  },
): void {
  const { key, updatedCount, failed, approvals, finished } = input;
  const run = usePacUpdateRun.getState().runs[key];
  if (!run) return;
  saveRun(key, {
    ...run,
    appsUpdatedCount: updatedCount,
    appsFailed: failed,
    approvalApi: approvals.length ? input.api : undefined,
    finished,
    steps: { ...run.steps, apps: summarizeAppsStep(updatedCount, approvals, failed) },
  });
}

// A permission prompt may still be open on the other surface.
function settleApproval(key: string, api: PacApi, id: string) {
  const { appCenter, runs } = usePacUpdateRun.getState();
  const queue = appCenter[key];
  if (queue?.state === "approval" && queue.api === api && queue.approval.id === id)
    saveAppCenter(key, undefined);
  const run = runs[key];
  const approvals = run?.steps.apps?.approvals;
  if (run?.finished && run.approvalApi === api && approvals?.some((entry) => entry.id === id))
    setAppsRunState({
      key,
      api,
      finished: true,
      updatedCount: run.appsUpdatedCount + 1,
      failed: run.appsFailed,
      approvals: approvals.filter((entry) => entry.id !== id),
    });
}

// A previous approval expires when the connection or its ACO prerequisite changes.
function stopAppsAfterChange(input: AppsRunState) {
  const phase = usePacUpdateRun.getState().runs[input.key]?.verified
    ? useSystemUpdateStore.getState().phases[input.key]
    : undefined;
  const detail =
    phase?.kind === "notInstalled"
      ? systemUpdateFailureText(phase.error, phase.target)
      : systemUpdateTimeoutText();
  setAppsRunState({ ...input, approvals: [], failed: [...input.failed, detail] });
}

function matchesSystemUpdate(api: PacApi | null, checkedApi: (() => PacApi | null) | undefined) {
  return !checkedApi || (api !== null && api === checkedApi());
}

async function updateApps(source: UpdateSource, live: () => boolean): Promise<void> {
  const { key } = source;
  const verified = usePacUpdateRun.getState().runs[key]?.verified;
  const api = source.getApi();
  if (!matchesSystemUpdate(api, verified?.currentApi)) {
    stopAppsAfterChange({ key, updatedCount: 0, failed: [], finished: false });
    return;
  }
  if (api === null) {
    setStep(key, "apps", {
      state: "failed",
      detail: m(msg("The cloud computer is not connected.")),
    });
    return;
  }
  setStep(key, "apps", {
    state: "running",
    detail: m(msg("Checking for app updates…")),
    progress: { phase: "preparing" },
  });
  // A system update just now may have brought newer manifests; ask again.
  let pending: PacUpdates["apps"];
  try {
    const catalog = await appRequest(live, APP_CATALOG_TIMEOUT_MS, (signal) =>
      api.get<CatalogResponse>(APPS.catalog, { signal }),
    );
    if (!live()) return;
    if (catalog.stale || !Array.isArray(catalog.apps)) {
      setStep(key, "apps", { state: "failed", detail: m(msg("No update information available.")) });
      return;
    }
    pending = appUpdates(availableCatalogApps(catalog));
  } catch {
    if (live())
      setStep(key, "apps", { state: "failed", detail: m(msg("No update information available.")) });
    return;
  }
  let updatedCount = 0;
  const approvals: PacAppApproval[] = [];
  const failed: string[] = [];
  for (const [index, app] of pending.entries()) {
    if (!live()) return;
    const detail = m(
      msg`Updating ${{ title: app.title }} (${{ done: index + 1 }} of ${{ total: pending.length }})…`,
    );
    setStep(key, "apps", { state: "running", detail, progress: { phase: "preparing" } });
    const checkedApi = verified && (await verified.recheck());
    if (!live()) return;
    const currentApi = source.getApi();
    if (currentApi !== api || !matchesSystemUpdate(currentApi, checkedApi)) {
      stopAppsAfterChange({ key, updatedCount, failed, finished: false });
      return;
    }
    try {
      await upgradeApp(currentApi, app.id, undefined, live, (progress) =>
        setStep(key, "apps", { state: "running", detail, progress }),
      );
      if (live() && source.getApi() === api) settleApproval(key, api, app.id);
      updatedCount += 1;
    } catch (cause) {
      if (!live()) return;
      if (isUpdateResponseLost(cause)) {
        setStep(key, "apps", {
          state: "unconfirmed",
          detail: [...failed, `${app.title}: ${systemUpdateTimeoutText()}`].join("\n"),
        });
        return;
      }
      const approval = extractUpgradeApproval(cause, app);
      if (approval) approvals.push(approval);
      else failed.push(`${app.title}: ${errorText(cause)}`);
    }
  }
  if (!live()) return;
  if (source.getApi() !== api || (verified && !verified.currentApi())) {
    stopAppsAfterChange({ key, updatedCount, failed, finished: false });
    return;
  }
  setAppsRunState({ key, updatedCount, approvals, api, failed, finished: false });
}

/** Approves a single pending app permission change and upgrades it in place. */
export async function approvePacAppUpdate(input: {
  readonly source: UpdateSource;
  readonly approval: PacAppApproval;
  readonly onChanged: () => void;
}): Promise<void> {
  const { key } = input.source;
  const current = usePacUpdateRun.getState().runs[key];
  if (
    isPacAppRestarting() ||
    systemSwitching(useSystemUpdateStore.getState().phases[key]) ||
    usePacUpdateRun.getState().appCenter[key]?.state === "running" ||
    !current ||
    !current.finished
  )
    return;
  const existingApprovals = current.steps.apps?.approvals ?? [];
  if (
    !existingApprovals.some(
      (item) => item.id === input.approval.id && item.approval === input.approval.approval,
    )
  )
    return;
  const detail = m(msg`Updating ${{ title: input.approval.title }}…`);
  saveRun(key, {
    ...current,
    finished: false,
    steps: {
      ...current.steps,
      apps: {
        state: "running",
        detail,
        progress: { phase: "preparing" },
        approvals: existingApprovals,
      },
    },
  });
  const { verified } = current;
  const checkedApi = verified && (await verified.recheck());
  if (usePacUpdateRun.getState().runs[key]?.kinds !== current.kinds) return;
  let updatedCount = current.appsUpdatedCount;
  const failed = [...current.appsFailed];
  let remaining = existingApprovals.filter((item) => item.id !== input.approval.id);
  const api = input.source.getApi();
  if (!api || api !== current.approvalApi || !matchesSystemUpdate(api, checkedApi)) {
    stopAppsAfterChange({ key, updatedCount, failed, finished: true });
    input.onChanged();
    return;
  }
  const live = () => usePacUpdateRun.getState().runs[key]?.kinds === current.kinds;
  try {
    await upgradeApp(api, input.approval.id, input.approval.approval, live, (progress) => {
      setStep(key, "apps", { state: "running", detail, progress, approvals: existingApprovals });
    });
    if (live() && input.source.getApi() === api) settleApproval(key, api, input.approval.id);
    updatedCount += 1;
  } catch (cause) {
    if (!live()) return;
    if (isUpdateResponseLost(cause)) {
      saveRun(key, {
        ...current,
        finished: true,
        approvalApi: undefined,
        steps: {
          ...current.steps,
          apps: { state: "unconfirmed", detail: systemUpdateTimeoutText() },
        },
      });
      input.onChanged();
      return;
    }
    const refreshed = extractUpgradeApproval(cause, input.approval);
    if (refreshed) remaining = [refreshed, ...remaining];
    else failed.push(`${input.approval.title}: ${errorText(cause)}`);
  }
  const latest = usePacUpdateRun.getState().runs[key];
  if (latest?.kinds !== current.kinds) return;
  if (input.source.getApi() !== api || (verified && !verified.currentApi()))
    stopAppsAfterChange({ key, updatedCount, failed, finished: true });
  else setAppsRunState({ key, updatedCount, approvals: remaining, api, failed, finished: true });
  input.onChanged();
}

const manualSystemUpdate = (phase: SystemUpdatePhase) =>
  phase.kind === "starting" || (phase.kind === "waiting" && phase.manual);

const hasManualUpdate = (state: ReturnType<typeof useSystemUpdateStore.getState>) =>
  Object.values(state.phases).some(manualSystemUpdate);

const hasRun = (state: ReturnType<typeof usePacUpdateRun.getState>, cloudOnly = false) =>
  Object.values(state.appCenter).some((queue) => queue?.state === "running") ||
  Object.values(state.runs).some(
    (run) => run && !run.finished && (!cloudOnly || run.steps.pacApp?.state !== "running"),
  );

function canRestart() {
  const state = usePacUpdateRun.getState();
  return (
    restartStillValid() &&
    !hasRun(state, isPacAppRestarting()) &&
    !Object.values(useSystemUpdateStore.getState().phases).some(systemSwitching) &&
    !Object.values(state.appCenter).some((entry) => entry?.state === "approval") &&
    !Object.values(state.runs).some((run) => run?.steps.apps?.approvals?.length) &&
    !hasActiveAppProgress()
  );
}

let restartVote: { veto: () => void; stop: () => void } | undefined;

/** Keep the window reserved until the main process releases it. A rollback,
 * sign-out or new background job can withdraw an earlier affirmative vote. */
export function handleRestartRequest(reserve: boolean, withdraw?: () => void): boolean {
  if (!reserve) {
    restartVote?.stop();
    restartVote = undefined;
    reservePacRestart(false);
    return true;
  }
  if (!canRestart()) return false;
  if (withdraw) {
    restartVote?.stop();
    let withdrawn = false;
    const veto = () => {
      if (withdrawn) return;
      withdrawn = true;
      withdraw();
    };
    const check = () => {
      if (!canRestart()) veto();
    };
    const stopRuns = usePacUpdateRun.subscribe(check);
    const stopApps = onAppActivity(check);
    const stopSystems = useSystemUpdateStore.subscribe(({ phases }, previous) => {
      if (
        Object.entries(phases).some(
          ([key, phase]) =>
            phase !== previous.phases[key] &&
            (phase.kind === "notInstalled" || phase.kind === "failed" || phase.kind === "timeout"),
        )
      )
        veto();
      else check();
    });
    restartVote = {
      veto,
      stop: () => {
        stopRuns();
        stopApps();
        stopSystems();
      },
    };
  }
  reservePacRestart(true);
  return true;
}

export function usePacUpdateBusy() {
  const restarting = usePacAppRestarting();
  const manual = useSystemUpdateStore(hasManualUpdate);
  const running = usePacUpdateRun(hasRun);
  return restarting || manual || running;
}

export function isPacUpdateBusy() {
  return (
    isPacAppRestarting() ||
    hasManualUpdate(useSystemUpdateStore.getState()) ||
    hasRun(usePacUpdateRun.getState())
  );
}

function showDesktopStep(step: PacUpdateStep) {
  for (const [key, run] of Object.entries(usePacUpdateRun.getState().runs)) {
    if (run && !run.finished && run.steps.pacApp?.state === "running") setStep(key, "pacApp", step);
  }
}

const waitingForCloud = (): PacUpdateStep => ({ state: "running", detail: m(msg("Waiting")) });

// Register before starting the cloud steps, so even a short-lived failure on another
// computer cancels the shared restart. Only cloud work blocks it, never another waiter.
let desktopUpdate: Promise<string> | undefined;
async function updatePacApp(bridge: DesktopBridge, pacApp: PacAppUpdateInfo): Promise<string> {
  let cancelled = false;
  let offerChanged = false;
  const cancellation = Promise.withResolvers<null>();
  const cancel = () => {
    restartVote?.veto();
    cancelled = true;
    cancellation.resolve(null);
  };
  let wake: (() => void) | undefined;
  // ACO may roll back during the desktop download, after its manual step was marked done.
  // Limit this veto to the releases that participated in this restart.
  const completed = new Map<string, VerifiedSystemUpdate>();
  const remember = (key: string, verified: VerifiedSystemUpdate | undefined) => {
    if (!verified || !verified.currentApi()) cancel();
    else completed.set(key, verified);
  };
  for (const [key, run] of Object.entries(usePacUpdateRun.getState().runs)) {
    const system = run?.steps.system;
    if (run && !run.finished && system?.state === "done") remember(key, run.verified);
  }
  const stopSystems = useSystemUpdateStore.subscribe(({ phases }, previous) => {
    for (const [key, phase] of Object.entries(previous.phases)) {
      const next = phases[key];
      if (next === phase || (next && manualSystemUpdate(next))) continue;
      if (manualSystemUpdate(phase))
        remember(key, next?.kind === "done" ? next.verified : undefined);
      else if (completed.has(key)) cancel();
    }
    wake?.();
  });
  const stopRuns = usePacUpdateRun.subscribe(({ runs, appCenter }, previous) => {
    // Joining a device-wide restart only makes sense for the same build.
    if (
      Object.values(runs).some(
        (run) => run && !run.finished && run.appTarget && run.appTarget !== pacApp.to,
      )
    ) {
      offerChanged = true;
      cancel();
    }
    for (const [key, queue] of Object.entries(previous.appCenter)) {
      if (queue?.state === "running" && appCenter[key] && appCenter[key].state !== "running")
        cancel();
    }
    for (const [key, run] of Object.entries(previous.runs)) {
      const next = runs[key];
      // A pending approval can resume its queue after this download started.
      if (run?.finished && next && !next.finished && next.verified) remember(key, next.verified);
      if (!run || run.finished) continue;
      if (!next || (next.finished && next.kinds.some((kind) => next.steps[kind]?.state !== "done")))
        cancel();
    }
    wake?.();
  });
  let download = pacApp.action === "download";
  const cloudBusy = () =>
    hasRun(usePacUpdateRun.getState(), true) || hasManualUpdate(useSystemUpdateStore.getState());
  try {
    while (!cancelled) {
      if (cloudBusy()) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      if (download) {
        if ([...completed.values()].some((update) => !update.currentApi())) break;
        const detail = m(msg("Downloading…"));
        showDesktopStep({ state: "running", detail, progress: { phase: "downloading" } });
        const unsubscribe = bridge.onUpdateState((state) => {
          const progress = desktopUpdateProgress(state);
          if (!cancelled && progress) showDesktopStep({ state: "running", detail, progress });
        });
        try {
          // The desktop can keep downloading after sign-out. Release this account's
          // waiters and subscription without ever scheduling its install.
          const result = await Promise.race([bridge.downloadUpdate(), cancellation.promise]);
          if (!result) break;
          const failure = pacInstallError(result, pacApp.to);
          if (!result.completed || failure) return failure ?? m(msg("Could not download update"));
        } finally {
          unsubscribe();
        }
        download = false;
        if (!cancelled) showDesktopStep(waitingForCloud());
        // A new cloud run could have started while the App was downloading.
        continue;
      }
      let verified: ReadonlyArray<() => PacApi | null> = [];
      if (completed.size) {
        const checks = [...completed.entries()];
        const workChanged = () =>
          cloudBusy() ||
          checks.length !== completed.size ||
          checks.some(([key, result]) => result !== completed.get(key));
        const checkedApis = await Promise.race([
          Promise.all(checks.map(([, update]) => update.recheck())),
          cancellation.promise,
        ]);
        if (!checkedApis || cancelled) break;
        if (workChanged()) continue;
        if (checkedApis.some((checkedApi) => !checkedApi())) break;
        // Offscreen computers may have stopped polling. Read the account only after
        // the slowest probe finishes, then check every connection and report again.
        const refreshers = checks.flatMap(
          ([, update]) => update.refreshAccount?.(update.version, pacApp.to) ?? [],
        );
        if (refreshers.length) {
          const fresh = await Promise.race([Promise.all(refreshers), cancellation.promise]);
          if (!fresh || cancelled || !fresh.every(Boolean)) break;
          if (workChanged()) continue;
          if (checkedApis.some((checkedApi) => !checkedApi())) break;
        }
        verified = checkedApis;
      }
      // A connection or account report can change after this window votes,
      // while another window is still deciding whether it is safe to quit.
      const valid = () => !cancelled && verified.every((check) => check() !== null);
      const stops = [...completed.values()].flatMap(
        (update) =>
          update.subscribe?.(() => {
            if (!valid()) cancel();
          }) ?? [],
      );
      try {
        if (!valid()) break;
        const result = await restartPacApp(() => {
          showDesktopStep({
            state: "running",
            detail: m(msg("Restarting Pac App…")),
            progress: { phase: "restarting" },
          });
          return installDesktopUpdate(bridge, pacApp.to);
        }, valid);
        // Success quits the App, so this only returns when the install did not happen.
        return pacInstallError(result, pacApp.to) ?? m(msg("Could not install update"));
      } finally {
        for (const stop of stops) stop();
      }
    }
    return offerChanged ? pacOfferChangedText() : m(msg("Could not install update"));
  } catch (cause) {
    return errorText(cause);
  } finally {
    stopSystems();
    stopRuns();
  }
}

/** One cloud queue per computer. All queues share the device-wide desktop update. */
export async function runPacUpdates(input: {
  readonly source: UpdateSource;
  readonly updates: PacUpdates;
  readonly bridge: DesktopBridge | undefined;
  /** Rereads what the rail shows once a step changed it. */
  readonly onChanged: () => void;
}): Promise<void> {
  const { key } = input.source;
  const current = usePacUpdateRun.getState().runs[key];
  if (isPacAppRestarting() || (current && !current.finished)) return;
  if (
    (input.updates.apps.length || input.updates.system) &&
    usePacUpdateRun.getState().appCenter[key]?.state === "running"
  )
    return;
  const kinds = runKinds(input.updates);
  if (kinds.length === 0) return;
  saveRun(key, {
    kinds,
    ...(input.updates.pacApp && { appTarget: input.updates.pacApp.to }),
    steps: Object.fromEntries(kinds.map((kind) => [kind, { state: "queued", detail: null }])),
    finished: false,
    appsUpdatedCount: 0,
    appsFailed: [],
  });
  const { bridge, updates, source } = input;
  if (updates.apps.length) appUsage(key).action("app_update_requested");
  if (bridge && updates.pacApp && !desktopUpdate) appUsage(key).action("desktop_update_requested");
  const desktop =
    bridge && updates.pacApp
      ? (desktopUpdate ??= updatePacApp(bridge, updates.pacApp).finally(() => {
          desktopUpdate = undefined;
        }))
      : null;
  // The kinds array is unique to this invocation and stable until finish. After sign-out
  // even a new run on the same computer must not receive results from the old account.
  const live = () => usePacUpdateRun.getState().runs[key]?.kinds === kinds;
  for (const kind of kinds) {
    if (!live()) return;
    try {
      if (kind === "system") await updateSystem(source, updates, live);
      else if (kind === "apps") await updateApps(source, live);
      else {
        setStep(key, kind, waitingForCloud());
        const detail = desktop ? await desktop : m(msg("Updates come from the website"));
        if (live()) setStep(key, kind, { state: "failed", detail });
      }
    } catch (cause) {
      if (live()) setStep(key, kind, { state: "failed", detail: errorText(cause) });
    }
    if (!live()) return;
    input.onChanged();
    if (usePacUpdateRun.getState().runs[key]?.steps[kind]?.state !== "done") break;
  }
  const run = usePacUpdateRun.getState().runs[key];
  if (run?.kinds === kinds)
    saveRun(key, {
      ...run,
      finished: true,
      kinds: run.kinds.filter((kind) => run.steps[kind]?.state !== "queued"),
    });
}
