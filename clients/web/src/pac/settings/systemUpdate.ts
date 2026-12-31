import { appUsage } from "../analytics";
import type { PacAccountComputer } from "@t3tools/pac-bridge";
import {
  CONNECTION,
  MAINTENANCE,
  type PacConnectionHeartbeatResult,
  type PacProgress,
  type PacRuntimeUpdateError,
  type PacRuntimeUpdateFailure,
  type PacRuntimeUpdateProgress,
  type PacRuntimeUpdateResult,
  type PacVersions,
} from "@t3tools/pac-contracts";
import { create } from "zustand";

import { isPacApiError, PacApiError, type PacApi } from "../api";
import { isPacAppRestarting } from "../updates/pacAppRestart";
import { checkUpdate, type UpdateWatch } from "./systemVersion.logic";

export const SYSTEM_PROGRESS_POLL_MS = 2_000;
const STARTED_TIMEOUT_MS = 8 * 60_000;
const SCHEDULED_TIMEOUT_MS = 12 * 60_000;
export const MAX_UPDATE_WAIT_MS = 45 * 60_000;
const REPORT_TTL_MS = 15 * 60_000;
export const UPDATE_REQUESTED: PacProgress = { phase: "preparing" };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type AccountReport = NonNullable<PacAccountComputer["runtimeUpdate"]>;

export interface UpdateSource {
  readonly key: string;
  /** Stable for one prepared connection only, even when a reconnect reuses its credentials. */
  readonly getApi: () => PacApi | null;
  readonly accountReport?: (mode?: "cached") => AccountReport | null;
  readonly refreshAccount?: (runtime: string, app: string) => Promise<boolean>;
  /** Watch the connection and account through the last native restart vote. */
  readonly subscribe?: (listener: () => void) => () => void;
  readonly publish?: (versions: PacVersions) => void;
  readonly persist?: (pending: PendingUpdate | null) => void;
}

export interface PendingUpdate {
  readonly watch: UpdateWatch;
  readonly startedAt: number;
  readonly scheduled: boolean;
  readonly progress: PacProgress;
  readonly reportedAt?: number;
  readonly confirmed?: boolean;
}

/** Only a live manual check can authorize follow-up work on this connection. */
export interface VerifiedSystemUpdate {
  readonly version: string;
  readonly currentApi: () => PacApi | null;
  readonly refreshAccount?: (runtime: string, app: string) => Promise<boolean>;
  /** Watch the connection and account through the last native restart vote. */
  readonly subscribe?: (listener: () => void) => () => void;
  /** Run a live probe, then call its result synchronously just before the operation. */
  readonly recheck: () => Promise<() => PacApi | null>;
}

export type SystemUpdatePhase =
  | { readonly kind: "idle" }
  | { readonly kind: "starting" }
  | {
      readonly kind: "waiting";
      readonly scheduled: boolean;
      readonly target: string | null;
      readonly progress: PacProgress;
      readonly reconnecting: boolean;
      readonly confirmed: boolean;
      readonly from: string | null;
      readonly manual: boolean;
    }
  | {
      readonly kind: "done";
      readonly version: string | null;
      readonly verified?: VerifiedSystemUpdate;
    }
  | { readonly kind: "timeout"; readonly target: string | null }
  | {
      readonly kind: "notInstalled";
      readonly error: PacRuntimeUpdateError;
      readonly target: string;
    }
  | { readonly kind: "failed"; readonly error: unknown };

export const useSystemUpdateStore = create<{
  readonly phases: Readonly<Record<string, SystemUpdatePhase>>;
}>(() => ({ phases: {} }));

// A computer can lose its last observer on navigation. A passive report still
// protects it, but only for the same lifetime as the control-plane report.
const passiveExpiry = new Map<string, ReturnType<typeof setTimeout>>();

function setPhase(key: string, phase: SystemUpdatePhase): void {
  clearTimeout(passiveExpiry.get(key));
  passiveExpiry.delete(key);
  if (phase.kind !== "idle") dismissedFailures.delete(key);
  if (phase.kind === "waiting" && !phase.manual) {
    const expires = (lastReports.get(key) ?? Date.now()) + REPORT_TTL_MS;
    passiveExpiry.set(
      key,
      setTimeout(
        () => {
          if (useSystemUpdateStore.getState().phases[key] === phase)
            setPhase(key, { kind: "timeout", target: phase.target });
        },
        Math.max(0, expires - Date.now()),
      ),
    );
  }
  useSystemUpdateStore.setState((state) => ({ phases: { ...state.phases, [key]: phase } }));
}

async function startRuntimeUpdate(
  api: PacApi,
  target: string | null,
): Promise<PacRuntimeUpdateResult> {
  try {
    const reply = await api.post<PacRuntimeUpdateResult>(
      MAINTENANCE.update,
      target ? { target } : {},
      {
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (reply?.status !== "started" && reply?.status !== "scheduled")
      throw new PacApiError({ kind: "invalid-response", message: "Missing ACO update status" });
    return reply;
  } catch (cause) {
    if (!isPacApiError(cause) || cause.status !== 404) throw cause;
  }
  try {
    const kick = await api.post<PacConnectionHeartbeatResult>(
      CONNECTION.heartbeat,
      {},
      {
        signal: AbortSignal.timeout(15_000),
      },
    );
    return { status: kick?.triggered ? "started" : "scheduled", current: null };
  } catch (cause) {
    if (isPacApiError(cause) && cause.status === 404) return { status: "scheduled", current: null };
    throw cause;
  }
}

type Report =
  | PacRuntimeUpdateProgress
  | AccountReport
  | (PacRuntimeUpdateFailure & { phase: "failed" });

/** Both sources carry the updater's clock. Ignore cached reports for previous attempts. */
export function latestUpdateReport(
  versions: PacVersions | null,
  account: AccountReport | null,
  watch?: UpdateWatch,
): Report | null {
  const now = Date.now();
  const since = watch?.requestedAt ? Date.parse(watch.requestedAt) : now - REPORT_TTL_MS;
  const failure = versions?.update;
  const reports: (Report | null | undefined)[] = [
    versions?.updateProgress,
    failure ? { ...failure, phase: "failed" } : null,
    account,
  ];
  let latest: Report | null = null;
  for (const report of reports) {
    if (!report) continue;
    // The service can replace the requested release in either direction.
    // A sample for the original running release belongs to a different attempt.
    if (watch?.target && report.target !== watch.target && report.target === watch.from) continue;
    const at = Date.parse(report.at);
    if (!Number.isFinite(at) || at < since || at > now + REPORT_TTL_MS) continue;
    if (
      latest === null ||
      at > Date.parse(latest.at) ||
      (at === Date.parse(latest.at) &&
        (report.phase === "failed" || (report.phase === "done" && latest.phase !== "failed")))
    )
      latest = report;
  }
  return latest;
}

export async function readUpdateVersions(
  source: UpdateSource,
  api = source.getApi(),
): Promise<PacVersions | null> {
  if (api === null) return null;
  try {
    const versions = await api.get<PacVersions>(MAINTENANCE.versions, {
      signal: AbortSignal.timeout(4_000),
    });
    return api === source.getApi() ? versions : null;
  } catch {
    return null;
  }
}

type Waiting = Extract<SystemUpdatePhase, { kind: "waiting" }>;

function passiveProgress(
  report: Exclude<Report, { phase: "failed" }>,
  versions: PacVersions | null,
  from: string | null,
): Waiting {
  return {
    kind: "waiting",
    target: report.target,
    progress:
      report.phase === "done"
        ? { phase: "starting", percent: 100 }
        : { ...report, phase: report.phase },
    scheduled: false,
    from: versions?.runtime ?? from,
    manual: false,
    confirmed: report.phase === "done" && versions === null,
    reconnecting: versions === null || report.phase === "done",
  };
}

export async function pollUntilUpdated(input: {
  readonly source: UpdateSource;
  readonly pending: PendingUpdate;
  readonly isLive: () => boolean;
  readonly onProgress: (phase: Waiting) => void;
}): Promise<SystemUpdatePhase> {
  const { pending, source } = input;
  const watch = {
    ...pending.watch,
    requestedAt: pending.watch.requestedAt ?? new Date(pending.startedAt).toISOString(),
  };
  const hardDeadline = pending.startedAt + MAX_UPDATE_WAIT_MS;
  let stallDeadline = Date.now() + (pending.scheduled ? SCHEDULED_TIMEOUT_MS : STARTED_TIMEOUT_MS);
  let shown = pending.progress;
  let scheduled = pending.scheduled;
  let lastReportAt = pending.reportedAt ?? 0;
  let confirmed = pending.confirmed ?? false;
  let target = watch.target;
  while (Date.now() < Math.min(stallDeadline, hardDeadline)) {
    await sleep(SYSTEM_PROGRESS_POLL_MS);
    if (!input.isLive()) return { kind: "idle" };
    const remote = source.accountReport?.() ?? null;
    const api = source.getApi();
    const versions = await readUpdateVersions(source, api);
    if (!input.isLive()) return { kind: "idle" };
    if (versions) source.publish?.(versions);
    const report = latestUpdateReport(versions, remote, { ...watch, target });
    if (
      report &&
      (Date.parse(report.at) > lastReportAt ||
        (report.phase === "done" && !confirmed && Date.parse(report.at) === lastReportAt))
    ) {
      lastReportAt = Date.parse(report.at);
      lastReports.set(source.key, lastReportAt);
      // A click only authorizes restarting for the named release. Stop the
      // manual queue and let the user confirm a replacement once it is ready.
      if (target && target !== report.target && report.phase !== "failed") {
        return passiveProgress(report, versions, watch.from);
      }
      stallDeadline = Date.now() + STARTED_TIMEOUT_MS;
      scheduled = false;
      target = report.target;
      confirmed = report.phase === "done";
      if (report.phase !== "failed") {
        shown =
          report.phase === "done"
            ? { phase: "starting", percent: 100 }
            : { ...report, phase: report.phase };
        source.persist?.({
          ...pending,
          watch: { ...watch, target },
          scheduled,
          progress: shown,
          reportedAt: lastReportAt,
          confirmed,
        });
      }
    }
    const runtime = versions?.runtime ?? null;
    const result = checkUpdate(
      { ...watch, target },
      {
        runtime,
        // A candidate can answer before the updater accepts it or starts a rollback.
        pending:
          versions?.runtimeHealthy === false ||
          shown.phase === "rollingBack" ||
          (!confirmed && versions?.updateProgress?.target === runtime),
        update: report?.phase === "failed" && Date.parse(report.at) >= lastReportAt ? report : null,
      },
    );
    if (result.kind === "done" && api && result.version)
      return { ...result, verified: verifiedSystemUpdate(source, api, result.version) };
    if (result.kind === "superseded") return { kind: "timeout", target };
    if (result.kind === "failed") {
      return { kind: "notInstalled", target: result.target, error: result.error };
    }
    input.onProgress({
      kind: "waiting",
      target,
      from: watch.from,
      manual: true,
      scheduled,
      progress: confirmed && versions !== null ? { phase: "starting" } : shown,
      reconnecting: versions === null || confirmed,
      confirmed: confirmed && versions === null,
    });
  }
  return { kind: "timeout", target };
}

/** A proxy timeout can follow a successful submission. A structured rejection is definitive. */
export function isUpdateResponseLost(cause: unknown): boolean {
  return (
    isPacApiError(cause) &&
    (cause.kind === "network" ||
      cause.kind === "aborted" ||
      cause.kind === "invalid-response" ||
      (cause.kind === "http" && /^http_(502|503|504|520|522|524)$/.test(cause.code)))
  );
}

/** A single manual operation per environment, shared by Settings and Update all. */
const running = new Map<string, Promise<SystemUpdatePhase>>();
// An account refresh can finish after the local check. Never let an older response
// replace a failure, or bring back an earlier attempt when manual polling ends.
const lastReports = new Map<string, number>();
// The updater repeats its last failure, sometimes with a fresh timestamp. A dismissed one stays
// away until any other phase is shown: a new attempt, a success or a different failure.
const dismissedFailures = new Map<
  string,
  { readonly at: number; readonly phase: SystemUpdatePhase }
>();

export function runSystemUpdate(input: {
  readonly source: UpdateSource;
  readonly from: string | null;
  readonly target: string | null;
  readonly resume?: PendingUpdate;
}): Promise<SystemUpdatePhase> {
  const { source, target, from } = input;
  const existing = running.get(source.key);
  if (existing) {
    return existing.then((phase) =>
      target && phase.kind === "done" && phase.version !== target
        ? { kind: "timeout", target }
        : phase,
    );
  }
  if (!input.resume && isPacAppRestarting()) return Promise.resolve({ kind: "idle" });
  const publish = (phase: SystemUpdatePhase) => setPhase(source.key, phase);
  const isLive = (): boolean => running.get(source.key) === task;
  const run = async (): Promise<SystemUpdatePhase> => {
    let pending = input.resume;
    if (!pending) {
      const api = source.getApi();
      if (!api) return { kind: "timeout", target };
      publish({ kind: "starting" });
      const startedAt = Date.now();
      source.persist?.({
        startedAt,
        watch: { from, target, requestedAt: new Date(startedAt).toISOString() },
        scheduled: false,
        progress: UPDATE_REQUESTED,
      });
      let result: PacRuntimeUpdateResult;
      try {
        appUsage(source.key).action("system_update_requested");
        result = await startRuntimeUpdate(api, target);
      } catch (cause) {
        // A lost HTTP response may mean the switch already started. Never POST a second time.
        if (!isUpdateResponseLost(cause)) {
          return { kind: "failed", error: cause };
        }
        result = {
          status: "started",
          current: from,
          requestedAt: new Date(startedAt).toISOString(),
        };
      }
      if (!isLive()) return { kind: "idle" };
      pending = {
        startedAt,
        watch: {
          from: typeof result.current === "string" && result.current ? result.current : from,
          target,
          requestedAt:
            typeof result.requestedAt === "string" &&
            Number.isFinite(Date.parse(result.requestedAt))
              ? result.requestedAt
              : new Date(startedAt).toISOString(),
        },
        scheduled: result.status === "scheduled",
        progress: UPDATE_REQUESTED,
      };
      source.persist?.(pending);
    }
    lastReports.set(
      source.key,
      pending.reportedAt ??
        (pending.watch.requestedAt ? Date.parse(pending.watch.requestedAt) : pending.startedAt),
    );
    publish({
      kind: "waiting",
      scheduled: pending.scheduled,
      target: pending.watch.target,
      progress: pending.progress,
      reconnecting: source.getApi() === null,
      from: pending.watch.from,
      manual: true,
      confirmed: pending.confirmed ?? false,
    });
    return pollUntilUpdated({
      source,
      pending,
      isLive,
      onProgress: publish,
    });
  };
  const task: Promise<SystemUpdatePhase> = run()
    .catch((error: unknown): SystemUpdatePhase => ({ kind: "failed", error }))
    .then((phase) => {
      if (running.get(source.key) === task) {
        running.delete(source.key);
        source.persist?.(null);
        publish(phase);
      }
      return phase.kind === "done" ? { kind: "done", version: phase.version } : phase;
    });
  running.set(source.key, task);
  return task;
}

// Bind follow-ups to the actual poll that confirmed this release. A later manual
// run for the very same version must not revive an old queue or approval.
function verifiedSystemUpdate(
  source: UpdateSource,
  api: PacApi,
  version: string,
): VerifiedSystemUpdate {
  const unavailable = () => null;
  const conflicts = (report: Report | null, since: number) =>
    report !== null &&
    Date.parse(report.at) >= since &&
    (report.target !== version || report.phase === "failed" || report.phase === "rollingBack");
  const verified: VerifiedSystemUpdate = {
    version,
    ...(source.refreshAccount && { refreshAccount: source.refreshAccount }),
    ...(source.subscribe && { subscribe: source.subscribe }),
    currentApi: () => {
      const phase = useSystemUpdateStore.getState().phases[source.key];
      return phase?.kind === "done" &&
        phase.version === version &&
        phase.verified === verified &&
        source.getApi() === api
        ? api
        : null;
    },
    recheck: async () => {
      if (!verified.currentApi()) return unavailable;
      const versions = await readUpdateVersions(source, api);
      if (
        !verified.currentApi() ||
        versions?.runtime !== version ||
        versions.runtimeHealthy === false
      )
        return unavailable;
      const lastAt = lastReports.get(source.key) ?? 0;
      const report = latestUpdateReport(versions, source.accountReport?.("cached") ?? null);
      if (conflicts(report, lastAt)) return unavailable;
      const checkedAt = Math.max(lastAt, report ? Date.parse(report.at) : 0);
      // Navigation can stop the observer. A newer account report can still veto
      // the operation while another computer is being checked. Never repoll here.
      return () => {
        if (!verified.currentApi()) return null;
        const latest = latestUpdateReport(null, source.accountReport?.("cached") ?? null);
        return conflicts(latest, Math.max(checkedAt, lastReports.get(source.key) ?? 0))
          ? null
          : api;
      };
    },
  };
  return verified;
}

/** A background install or a request made on another device has no local POST to resume. */
export function observeSystemUpdate(
  key: string,
  versions: PacVersions | null,
  report: Report | null,
): void {
  if (running.has(key)) return;
  const previous = useSystemUpdateStore.getState().phases[key];
  const current = versions?.runtime;
  const tracked =
    previous?.kind === "waiting" ||
    previous?.kind === "timeout" ||
    previous?.kind === "notInstalled"
      ? previous.target
      : null;
  const lastAt = lastReports.get(key) ?? 0;
  const missingReport = report === null;
  if (report) {
    const at = Date.parse(report.at);
    if (
      at < lastAt ||
      (report.phase === "failed" && isDismissed(key, report)) ||
      (at === lastAt &&
        (previous?.kind === "timeout" ||
          (previous?.kind === "idle" && report.phase === "ready") ||
          ((previous?.kind === "notInstalled" || previous?.kind === "done") &&
            report.phase !== "failed")))
    ) {
      report = null;
    } else {
      lastReports.set(key, at);
    }
  }
  const target = report?.target ?? tracked;
  if (report?.phase === "failed") {
    if (
      previous?.kind !== "notInstalled" ||
      previous.error !== report.error ||
      previous.target !== report.target
    ) {
      setPhase(key, { kind: "notInstalled", target: report.target, error: report.error });
    }
    return;
  }
  if (
    current &&
    current === target &&
    report?.phase !== "rollingBack" &&
    versions.runtimeHealthy !== false &&
    versions.updateProgress?.target !== current &&
    !(previous?.kind === "notInstalled" && previous.error === "rollback_failed" && !report)
  ) {
    if (previous?.kind !== "done" || previous.version !== current) {
      setPhase(key, { kind: "done", version: current });
    }
    return;
  }
  if (!report) {
    if (previous?.kind === "done" && previous.verified) {
      // A changed or unhealthy runtime may have no remaining updater report.
      // Preserve the last displayed success on disconnect, never its authorization.
      if (!versions) setPhase(key, { kind: "done", version: previous.version });
      else if (current !== previous.version || versions.runtimeHealthy === false)
        setPhase(key, { kind: "idle" });
    }
    if (previous?.kind === "waiting") {
      // A withdrawn preinstall disappears from both sources. A stale sample
      // rejected above or a disconnected runtime cannot dismiss the action.
      if (
        missingReport &&
        previous.progress.phase === "ready" &&
        current &&
        current !== target &&
        versions.runtimeHealthy !== false &&
        !versions.updateProgress
      )
        setPhase(key, { kind: "idle" });
      else if (Date.now() - lastAt >= REPORT_TTL_MS) setPhase(key, { kind: "timeout", target });
      else if (versions === null && !previous.reconnecting)
        setPhase(key, { ...previous, reconnecting: true });
    }
    return;
  }
  if (
    previous?.kind === "done" &&
    previous.version === report.target &&
    !versions &&
    report.phase !== "rollingBack"
  ) {
    if (previous.verified) setPhase(key, { kind: "done", version: previous.version });
    return;
  }
  setPhase(
    key,
    passiveProgress(report, versions, previous?.kind === "waiting" ? previous.from : null),
  );
}

function isDismissed(key: string, report: PacRuntimeUpdateFailure): boolean {
  const dismissed = dismissedFailures.get(key);
  if (!dismissed) return false;
  const { at, phase } = dismissed;
  return (
    Date.parse(report.at) <= at ||
    (phase.kind === "notInstalled" &&
      phase.target === report.target &&
      phase.error === report.error)
  );
}

/** Closing the update dialog acknowledges a failure. An update still in progress stays. */
export function dismissSystemUpdateFailure(key: string): void {
  const phase = useSystemUpdateStore.getState().phases[key];
  if (running.has(key) || (phase?.kind !== "notInstalled" && phase?.kind !== "failed")) return;
  dismissedFailures.set(key, { at: lastReports.get(key) ?? 0, phase });
  setPhase(key, { kind: "idle" });
}

export function resetSystemUpdates(): void {
  running.clear();
  lastReports.clear();
  dismissedFailures.clear();
  for (const timer of passiveExpiry.values()) clearTimeout(timer);
  passiveExpiry.clear();
  useSystemUpdateStore.setState({ phases: {} });
}

export function hasSystemUpdate(key: string): boolean {
  return running.has(key);
}
