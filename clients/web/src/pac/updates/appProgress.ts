/** One background monitor per cloud computer. The upgrade POST keeps its own
 * deadline and must never move to another connection. */
import { appUsage, measureAppOperation } from "../analytics";
import {
  APPS,
  type AppInstallRequest,
  type AppProgress,
  type AppProgressResponse,
  type InstalledApp,
  type PacProgress,
} from "@t3tools/pac-contracts";

import { isPacApiError, PacApiError, type PacApi } from "../api";
import { currentPacApi, pacApiScope } from "../cache/pacCache";
import { isUpdateResponseLost } from "../settings/systemUpdate";
import type { UpdateProgressView } from "./progress.logic";
import { systemUpdateTimeoutText } from "./systemUpdateCopy";

const POLL_MS = 1_000;
export const APP_STALL_MS = 8 * 60_000;
export const MAX_APP_UPDATE_MS = 60 * 60_000;
export const APP_CATALOG_TIMEOUT_MS = 30_000;

// A speed estimate, a revised total or a dropped snapshot cannot advance a transfer.
export function hasAdvanced(previous: PacProgress | undefined, next: PacProgress): boolean {
  if (!previous || previous.phase !== next.phase) return true;
  if (previous.transferred !== undefined)
    return next.transferred !== undefined && next.transferred > previous.transferred;
  if (next.transferred !== undefined) return true;
  return next.percent !== undefined && next.percent > (previous.percent ?? -1);
}

export function appIdleLimit(value: PacProgress) {
  // Older image builds report only a phase for up to forty minutes.
  return value.transferred === undefined && value.percent === undefined
    ? MAX_APP_UPDATE_MS
    : APP_STALL_MS;
}

type Progress = AppProgressResponse["progress"];
type AppReport = Readonly<Record<string, AppProgress & UpdateProgressView>>;
type AppListener = (report: AppReport | null) => void;

async function readProgress(api: PacApi, signal: AbortSignal): Promise<Progress> {
  const answer = await api.get<AppProgressResponse>(APPS.progress, { signal });
  const { progress } = answer;
  if (!progress || typeof progress !== "object" || Array.isArray(progress))
    throw new TypeError("Invalid app progress map");
  if (Object.values(progress).some((value) => typeof value?.phase !== "string" || !value.phase))
    throw new TypeError("Missing app progress phase");
  return progress;
}

async function readLegacyProgress(api: PacApi, signal: AbortSignal): Promise<Progress> {
  const { apps } = await api.get<{ apps: InstalledApp[] }>(APPS.list, { signal });
  const progress: Progress = {};
  for (const app of apps) {
    if (app.state === "installing" || app.state === "starting")
      progress[app.id] = { phase: app.state };
  }
  return progress;
}

/** Poll serially. A cancelled or superseded read cannot prove the new connection is idle. */
function pollProgress(
  getApi: () => PacApi | null,
  receive: (progress: Progress) => void,
  options: {
    readonly delay: number;
    readonly interval: () => number;
    readonly onStale: () => void;
    readonly onLegacy?: () => boolean;
  },
) {
  const controller = new AbortController();
  let failures = 0;
  let legacy: PacApi | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const poll = async () => {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(3_000)]);
    try {
      const api = getApi();
      if (!api) throw new Error("Disconnected");
      let progress: Progress;
      try {
        progress =
          api === legacy ? await readLegacyProgress(api, signal) : await readProgress(api, signal);
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (api !== getApi() || api === legacy || !isPacApiError(cause) || cause.status !== 404)
          throw cause;
        if (options.onLegacy) {
          if (options.onLegacy()) return;
          throw cause;
        }
        legacy = api;
        progress = await readLegacyProgress(api, signal);
      }
      if (controller.signal.aborted) return;
      if (api !== getApi()) throw new Error("Connection changed");
      failures = 0;
      receive(progress);
    } catch {
      if (!controller.signal.aborted && ++failures >= 3) options.onStale();
    }
    if (!controller.signal.aborted)
      timer = setTimeout(() => void poll(), failures >= 3 ? 5_000 : options.interval());
  };
  timer = setTimeout(() => void poll(), options.delay);
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}

export function watchAppProgress(
  api: PacApi,
  appId: string,
  onProgress: (progress: PacProgress) => void,
  onStale: () => void,
  onLegacy: () => void,
) {
  let seen = false;
  let empty = 0;
  return pollProgress(
    () => api,
    (all) => {
      const progress = all[appId];
      if (progress) {
        seen = true;
        empty = 0;
        onProgress(progress);
      } else if (seen && ++empty === 3) onStale();
    },
    {
      delay: POLL_MS / 2,
      interval: () => POLL_MS,
      onStale,
      onLegacy: () => {
        if (seen) return false;
        onLegacy();
        return true;
      },
    },
  );
}

type MonitorKey = PacApi | string;
interface Observation {
  readonly progress: AppProgress;
  readonly advancedAt: number;
}

// A brief absence followed by the same sample is not a new transfer. A restart
// from a different offset, a new operation or a new phase gets a new deadline.
function sameSample(previous: AppProgress, next: AppProgress) {
  return (
    previous.phase === next.phase &&
    previous.operation === next.operation &&
    previous.transferred === next.transferred &&
    (previous.transferred !== undefined || previous.percent === next.percent)
  );
}
const monitors = new Map<MonitorKey, AppMonitor>();
const monitorKey = (api: PacApi) => pacApiScope(api) ?? api;
const activityListeners = new Set<() => void>();

export function onAppActivity(listener: () => void) {
  activityListeners.add(listener);
  return () => activityListeners.delete(listener);
}

function notifyActivity() {
  for (const listener of activityListeners) listener();
}

class AppMonitor {
  readonly listeners = new Set<() => void>();
  readonly installs = new Map<string, () => void>();
  readonly observations = new Map<string, Observation>();
  readonly recent = new Map<string, Observation & { absentAt: number }>();
  readonly key: MonitorKey;
  report: AppReport = {};
  summary: AppReport | null = {};
  pending = 0;
  awaitingSnapshot = false;
  foreground = 0;
  api: PacApi;
  stop: (() => void) | undefined;
  expiry: ReturnType<typeof setTimeout> | undefined;

  constructor(api: PacApi) {
    this.key = monitorKey(api);
    this.api = api;
  }

  get busy() {
    return this.pending > 0 || this.awaitingSnapshot || this.observations.size > 0;
  }

  poll(delay: number) {
    this.stop?.();
    this.stop = pollProgress(
      () => currentPacApi(this.api),
      (progress) => this.receive(progress),
      {
        delay,
        interval: () =>
          this.summary === null
            ? 5_000
            : this.observations.size
              ? POLL_MS
              : this.foreground
                ? 10_000
                : 30_000,
        onStale: () => this.publish(true),
      },
    );
  }

  receive(progress: Progress) {
    this.awaitingSnapshot = false;
    const now = Date.now();
    for (const [id, last] of this.recent) {
      if (now - last.absentAt >= APP_STALL_MS) this.recent.delete(id);
    }
    for (const [id, last] of this.observations) {
      if (Object.hasOwn(progress, id)) continue;
      this.observations.delete(id);
      this.installs.get(id)?.();
      this.installs.delete(id);
      this.recent.set(id, { ...last, absentAt: now });
    }
    for (const [id, value] of Object.entries(progress)) {
      const last = this.observations.get(id);
      const prior = this.recent.get(id);
      this.recent.delete(id);
      if (prior && sameSample(prior.progress, value)) {
        this.observations.set(id, { progress: value, advancedAt: prior.advancedAt });
      } else if (
        !last ||
        last.progress.operation !== value.operation ||
        hasAdvanced(last.progress, value)
      ) {
        this.observations.set(id, { progress: value, advancedAt: now });
        clearTimeout(this.expiry);
        this.expiry = undefined;
      } else if (value.bytesPerSecond !== undefined) {
        this.observations.set(id, {
          ...last,
          progress: { ...last.progress, bytesPerSecond: value.bytesPerSecond },
        });
      }
    }
    this.publish(false);
  }

  async trackInstall(appId: string, send: () => Promise<InstalledApp>) {
    this.pending++;
    this.prune();
    notifyActivity();
    const scope = pacApiScope(this.api);
    const finish = measureAppOperation(scope, "app_install_request", appId);
    const usage = appUsage(scope, appId);
    const installed = usage.enabled() ? usage.measure("app_install") : null;
    try {
      const app = await send();
      finish(app.state === "error" ? "failure" : "success");
      if (monitors.get(this.key) !== this) return app;
      if (app.state === "installing" || app.state === "starting") {
        if (installed && !this.installs.has(app.id)) {
          this.installs.set(app.id, () => {
            const api = currentPacApi(this.api);
            if (api && usage.enabled()) void confirmInstall(api, app.id, installed, usage.enabled);
          });
        }
        this.recent.delete(app.id);
        if (!this.observations.has(app.id))
          this.observations.set(app.id, {
            progress: { phase: "preparing", operation: "install" },
            advancedAt: Date.now(),
          });
        // A 202 only acknowledges handoff. Trust a read started after it.
        this.poll(500);
        this.publish(false);
      } else installed?.(app.state === "error" ? "failure" : "success");
      return app;
    } catch (cause) {
      finish("failure");
      if (!isUpdateResponseLost(cause)) installed?.("failure");
      // An interrupted reply cannot cancel an accepted install. A custom
      // app without a known id also needs a post-request snapshot.
      if (monitors.get(this.key) === this && isUpdateResponseLost(cause)) {
        this.awaitingSnapshot = true;
        this.poll(500);
        this.publish(true);
      }
      throw cause;
    } finally {
      this.pending--;
      this.prune();
    }
  }

  finish(id: string) {
    this.installs.delete(id);
    this.recent.delete(id);
    if (!this.observations.delete(id)) return;
    this.publish(false);
    if (this.listeners.size || this.busy) this.poll(POLL_MS);
  }

  publish(unavailable: boolean) {
    const next: Record<string, AppProgress & UpdateProgressView> = {};
    const fresh: Record<string, AppProgress> = {};
    for (const [id, { progress, advancedAt }] of this.observations) {
      if (unavailable || Date.now() - advancedAt >= appIdleLimit(progress)) {
        next[id] = {
          phase: "preparing",
          awaitingReport: true,
          ...(progress.operation && { operation: progress.operation }),
        };
      } else {
        next[id] = progress;
        fresh[id] = progress;
      }
    }
    const changed =
      this.summary === null ||
      this.awaitingSnapshot ||
      this.observations.size ||
      Object.keys(this.report).length;
    // The summary shows a single app. Never let a stalled row hide another transfer.
    this.summary =
      this.awaitingSnapshot || (this.observations.size > 0 && !Object.keys(fresh).length)
        ? null
        : fresh;
    this.report = next;
    if (changed) {
      for (const listener of this.listeners) listener();
      notifyActivity();
    }
    this.prune();
  }

  // Views can move to a different computer between the click, 202 and final
  // snapshot. Only an idle monitor can retire immediately. Bound orphaned
  // observations when a computer is removed or remains unreachable.
  prune() {
    if (monitors.get(this.key) !== this) return;
    if (this.listeners.size || this.pending) {
      clearTimeout(this.expiry);
      this.expiry = undefined;
    } else if (!this.busy) {
      this.dispose();
    } else {
      this.expiry ??= setTimeout(() => this.dispose(), MAX_APP_UPDATE_MS);
    }
  }

  dispose() {
    this.installs.clear();
    clearTimeout(this.expiry);
    this.stop?.();
    this.listeners.clear();
    if (monitors.get(this.key) === this) monitors.delete(this.key);
  }
}

// An empty progress map also follows a failed install. Only count the ACO inventory's
// terminal state, without making the UI or the restart guard wait for telemetry.
async function confirmInstall(
  api: PacApi,
  id: string,
  finish: ReturnType<typeof measureAppOperation>,
  active: () => boolean,
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    if (currentPacApi(api) !== api || !active()) return;
    try {
      const { apps } = await api.get<{ apps: InstalledApp[] }>(APPS.list, {
        signal: AbortSignal.timeout(3_000),
      });
      if (currentPacApi(api) !== api || !active()) return;
      const state = apps.find((app) => app.id === id)?.state;
      if (state === "running" || state === "stopped") return finish("success");
      if (state === "error" || state === "not-installed") return finish("failure");
    } catch {
      // No inventory is not evidence of failure.
    }
  }
}

function monitorFor(api: PacApi) {
  const key = monitorKey(api);
  let monitor = monitors.get(key);
  if (!monitor) {
    monitor = new AppMonitor(api);
    monitors.set(key, monitor);
  }
  return monitor;
}

export function resetAppProgress() {
  for (const monitor of monitors.values()) monitor.dispose();
}

export function installApp(api: PacApi, request: AppInstallRequest, signal?: AbortSignal) {
  return monitorFor(api).trackInstall("id" in request ? request.id : "other", async () => {
    const timeout = AbortSignal.timeout(60_000);
    const app = await api.post<InstalledApp>(APPS.install, request, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (
      !app?.id ||
      typeof app.id !== "string" ||
      ("id" in request && request.id !== app.id) ||
      !["installing", "starting", "running", "stopped", "error"].includes(app.state)
    )
      throw new PacApiError({ kind: "invalid-response", message: systemUpdateTimeoutText() });
    return app;
  });
}

// A successful POST can beat the next poll. Retire only the completed job.
export function finishAppProgress(api: PacApi, id: string) {
  const monitor = monitors.get(monitorKey(api));
  if (monitor && currentPacApi(monitor.api) === api) monitor.finish(id);
}

export function hasActiveAppProgress(api?: PacApi | null): boolean {
  if (api === null) return false;
  if (api) return !!monitors.get(monitorKey(api))?.busy;
  return [...monitors.values()].some((monitor) => monitor.busy);
}

/** The App Center needs individual pending rows. The rail can collapse an
 * entirely stale snapshot to a single "awaiting report" notice. */
export function observeAppProgress(
  api: PacApi,
  listener: AppListener,
  options: { readonly foreground?: boolean } = {},
) {
  const monitor = monitorFor(api);
  const previous = monitor.api;
  monitor.api = api;
  const foreground = options.foreground === true;
  const notify = () => listener(foreground ? monitor.report : monitor.summary);
  monitor.listeners.add(notify);
  monitor.prune();
  if (foreground) monitor.foreground++;
  if (previous !== api && monitor.busy) monitor.publish(true);
  else notify();
  if (!monitor.stop || previous !== api || (foreground && monitor.foreground === 1))
    monitor.poll(foreground ? 0 : 1_500);
  return () => {
    if (!monitor.listeners.delete(notify)) return;
    if (foreground) monitor.foreground--;
    monitor.prune();
  };
}
