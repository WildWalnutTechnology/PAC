/**
 * screen-protocol-v2 §9: `pac-node app-update request` writes `request.json`; the App checks,
 * downloads, and installs once no remote screen window is open and the computer has been idle
 * two minutes, writing each step to `status.json`, which `pac-node app-update status` prints.
 */
import type { DesktopUpdateCheckResult, DesktopUpdateState } from "@t3tools/contracts";
import type { PacInstallReason } from "@t3tools/pac-bridge";

import { nextRemoteDesktopUpdateStep } from "../updates/remoteUpdateFlow.ts";

export type PacAppUpdateStep =
  | "checking"
  | "downloading"
  | "ready"
  | "installing"
  | "current"
  | "failed";

export interface PacAppUpdateStatus {
  readonly id: string;
  readonly state: PacAppUpdateStep;
  readonly version: string | null;
  readonly error?: string;
  readonly at: string;
  readonly transferred?: number;
  readonly total?: number;
  readonly bytesPerSecond?: number;
  readonly percent?: number;
}

export const APP_UPDATE_REQUEST_FILE = "request.json";
export const APP_UPDATE_STATUS_FILE = "status.json";
export const APP_UPDATE_IDLE_SECONDS = 120;
const IDLE_RECHECK_MS = 15_000;
const STEP_WAIT_MS = 1_000;
const RETRY_MS = 250;
const MAX_INSTALL_ATTEMPTS = 3;
const INSTALL_SETTLE_MS = 60_000;
const OFFER_CHANGED = "The requested PAC version is no longer available. Request a new update.";

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/u;
const STEPS: ReadonlySet<string> = new Set([
  "checking",
  "downloading",
  "ready",
  "installing",
  "current",
  "failed",
]);

const parseObject = (text: string | null): Record<string, unknown> | null => {
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

export function parseAppUpdateRequest(text: string | null): { readonly id: string } | null {
  const id = parseObject(text)?.id;
  return typeof id === "string" && REQUEST_ID.test(id) ? { id } : null;
}

export function parseAppUpdateStatus(text: string | null): PacAppUpdateStatus | null {
  const value = parseObject(text);
  if (
    value === null ||
    typeof value.id !== "string" ||
    !REQUEST_ID.test(value.id) ||
    typeof value.state !== "string" ||
    !STEPS.has(value.state)
  ) {
    return null;
  }
  const version = value.version;
  if (version !== null && (typeof version !== "string" || !version.trim())) return null;
  if (version === null && value.state !== "checking" && value.state !== "failed") return null;
  const num = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
  const transferred = num(value.transferred);
  const total = num(value.total);
  const bytesPerSecond = num(value.bytesPerSecond);
  const percent = num(value.percent);
  return {
    id: value.id,
    state: value.state as PacAppUpdateStep,
    version,
    ...(typeof value.error === "string" ? { error: value.error } : {}),
    at: typeof value.at === "string" ? value.at : "",
    ...(transferred !== undefined ? { transferred } : {}),
    ...(total ? { total } : {}),
    ...(bytesPerSecond !== undefined ? { bytesPerSecond } : {}),
    ...(percent !== undefined ? { percent: Math.min(100, percent) } : {}),
  };
}

/** The App's updater (DesktopUpdates), as promises. */
export interface PacAppUpdater {
  readonly state: () => Promise<DesktopUpdateState>;
  readonly disabledReason: () => Promise<string | null>;
  readonly isActionActive: () => Promise<boolean>;
  readonly check: () => Promise<DesktopUpdateCheckResult>;
  readonly download: () => Promise<{ readonly accepted: boolean }>;
  /** Quits and installs when accepted. */
  readonly install: (
    version: string,
  ) => Promise<{ readonly accepted: boolean; readonly reason?: PacInstallReason | null }>;
}

export interface PacAppUpdatesDeps {
  readonly requestFile: string;
  readonly statusFile: string;
  /** Only a missing file yields null. Other read failures reject. */
  readonly readText: (path: string) => Promise<string | null>;
  readonly writeText: (path: string, content: string) => Promise<void>;
  readonly currentVersion: string;
  readonly updater: PacAppUpdater;
  readonly idleSeconds: () => number;
  /** Remote screen sessions in either direction: this App controlling a device, or being controlled. */
  readonly remoteSessions: () => Promise<number>;
  readonly sleep: (ms: number) => Promise<void>;
  /** ISO 8601, for `at`. */
  readonly timestamp: () => string;
}

type Recovery = PacAppUpdateStatus | "invalid" | "unreadable" | null;

export class PacAppUpdates {
  readonly #deps: PacAppUpdatesDeps;
  /** The newest request taken up; one being served gives way to a newer one at its next step. */
  #wanted: string | null = null;
  #running: Promise<void> = Promise.resolve();
  #startup?: Promise<Recovery> | null;
  #pollGeneration = 0;
  #written: string | null = null;
  #stopped = false;

  constructor(deps: PacAppUpdatesDeps) {
    this.#deps = deps;
  }

  /**
   * At launch: a restart that followed `installing` reports what it came back as, and a request
   * left half done is taken up again.
   */
  async #recover(): Promise<Recovery> {
    const text = await this.#deps.readText(this.#deps.statusFile).catch(() => undefined);
    if (text === undefined) return "unreadable";
    if (text === null) return null;
    const status = parseAppUpdateStatus(text);
    if (!status) return "invalid";
    if (status.state === "installing") {
      const current = status.version === this.#deps.currentVersion;
      await this.#write(
        status.id,
        current ? "current" : "failed",
        current ? this.#deps.currentVersion : status.version,
        current ? undefined : "The update was not installed.",
      ).catch(() => undefined);
      this.#wanted = status.id;
    } else if (status.state === "current" || status.state === "failed") {
      this.#wanted = status.id;
    } else {
      return status;
    }
    return null;
  }

  start(): Promise<void> {
    return this.poll();
  }

  /** Reads `request.json` and starts serving a request it has not taken up yet; does not wait for it. */
  async poll(): Promise<void> {
    if (this.#stopped) return;
    // The watcher can race both startup and the regular poll. A slow read must
    // never supersede a newer request, even after that request has finished.
    const generation = ++this.#pollGeneration;
    if (this.#startup === undefined) this.#startup = this.#recover();
    const recovery = await this.#startup;
    const text = await this.#deps.readText(this.#deps.requestFile).catch(() => undefined);
    if (this.#stopped || generation !== this.#pollGeneration || text === undefined) return;
    const request = parseAppUpdateRequest(text);
    if (!request) {
      // No request at launch means a future id cannot be the interrupted one.
      if (text === null && typeof recovery === "string") this.#startup = null;
      return;
    }
    this.#startup = null;
    if (request.id === this.#wanted) return;
    const id = request.id;
    this.#wanted = id;
    this.#running = this.#running.then(() => this.#serve(id, recovery)).catch(() => undefined);
  }

  /** Resolves once every request taken up so far has been served or given way. */
  async idle(): Promise<void> {
    let running: Promise<void>;
    do {
      running = this.#running;
      await running;
    } while (running !== this.#running);
  }

  stop(): void {
    this.#stopped = true;
  }

  #live(id: string): boolean {
    return !this.#stopped && this.#wanted === id;
  }

  async #serve(id: string, recovery: Recovery): Promise<void> {
    const { updater, sleep } = this.#deps;
    let target = typeof recovery !== "string" && recovery?.id === id ? recovery.version : null;
    let checks = 0;
    let downloads = 0;
    let installs = 0;
    try {
      if (!this.#live(id)) return;
      if (typeof recovery === "string") {
        const problem = recovery === "invalid" ? "is invalid" : "could not be read";
        await this.#write(
          id,
          "failed",
          null,
          `The previous PAC update status ${problem}. Request a new update.`,
        );
        return;
      }
      if (target === this.#deps.currentVersion) {
        await this.#write(id, "current", target);
        return;
      }
      await this.#write(id, "checking", target);
      while (this.#live(id)) {
        const state = await updater.state();
        const step = nextRemoteDesktopUpdateStep(
          state,
          { checks, downloads },
          await updater.disabledReason(),
        );
        if (!this.#live(id)) return;
        // A request owns the first release it starts downloading or preparing. A later
        // check, a deferred restart or a relaunch cannot authorize its replacement.
        if (step.action === "install") target ??= state.downloadedVersion;
        if (step.action === "download" || state.status === "downloading")
          target ??= state.availableVersion;
        if (
          (target &&
            [state.downloadedVersion, state.availableVersion].some((v) => v && v !== target)) ||
          (!target && (step.action === "install" || step.action === "download"))
        ) {
          await this.#write(id, "failed", target, OFFER_CHANGED);
          return;
        }
        switch (step.action) {
          case "wait":
            await this.#write(
              id,
              state.status === "downloading" ? "downloading" : "checking",
              target,
              undefined,
              state.status === "downloading" ? downloadMetrics(state) : undefined,
            );
            await sleep(STEP_WAIT_MS);
            break;
          case "check": {
            checks += 1;
            await this.#write(id, "checking", target);
            if (!this.#live(id)) return;
            const result = await updater.check();
            if (!this.#live(id)) return;
            if (!result.checked) {
              checks -= 1;
              await sleep(RETRY_MS);
            } else {
              // Pin the check reply before a background poll can replace its offer.
              const selected = result.state.downloadedVersion ?? result.state.availableVersion;
              if (selected && target && target !== selected) {
                await this.#write(id, "failed", target, OFFER_CHANGED);
                return;
              }
              target ??= selected;
              await this.#write(id, "checking", target);
            }
            break;
          }
          case "download":
            downloads += 1;
            await this.#write(id, "downloading", target, undefined, downloadMetrics(state));
            if (!this.#live(id)) return;
            if ((await updater.state()).availableVersion !== target) {
              await this.#write(id, "failed", target, OFFER_CHANGED);
              return;
            }
            if (!this.#live(id)) return;
            if (!(await updater.download()).accepted) {
              downloads -= 1;
              await sleep(RETRY_MS);
            }
            break;
          case "install": {
            const version = state.downloadedVersion;
            if (!version) {
              await this.#write(id, "failed", null, "Could not verify the downloaded update.");
              return;
            }
            await this.#write(id, "ready", version);
            if (
              (await updater.isActionActive()) ||
              (await this.#deps.remoteSessions()) > 0 ||
              this.#deps.idleSeconds() < APP_UPDATE_IDLE_SECONDS
            ) {
              await sleep(IDLE_RECHECK_MS);
              break;
            }
            if (installs >= MAX_INSTALL_ATTEMPTS) {
              await this.#write(
                id,
                "failed",
                version,
                state.message ?? "The update could not be installed.",
              );
              return;
            }
            installs += 1;
            await this.#write(id, "installing", version);
            if (!this.#live(id)) return;
            // Accepted, the App quits; one still running a minute later has failed to install.
            const result = await updater.install(version);
            if (!result.accepted && result.reason === "changed") {
              await this.#write(id, "failed", version, OFFER_CHANGED);
              return;
            }
            if (!result.accepted && result.reason === "busy") {
              // A cloud job is still running. This never reached the installer.
              installs -= 1;
              await this.#write(id, "ready", version);
              await sleep(IDLE_RECHECK_MS);
            } else await sleep(result.accepted ? INSTALL_SETTLE_MS : RETRY_MS);
            break;
          }
          case "done":
            if (step.outcome === "up-to-date") {
              if (target && target !== state.currentVersion)
                await this.#write(id, "failed", target, OFFER_CHANGED);
              else await this.#write(id, "current", state.currentVersion);
            } else {
              await this.#write(
                id,
                "failed",
                target ?? state.downloadedVersion ?? state.availableVersion,
                step.reason ?? "The update failed.",
              );
            }
            return;
        }
      }
    } catch (cause) {
      if (this.#live(id)) {
        await this.#write(
          id,
          "failed",
          target,
          cause instanceof Error ? cause.message : String(cause),
        );
      }
    }
  }

  async #write(
    id: string,
    state: PacAppUpdateStep,
    version: string | null,
    error?: string,
    metrics?: DownloadMetrics,
  ): Promise<void> {
    const key = JSON.stringify([id, state, version, error ?? null, metrics ?? null]);
    if (key === this.#written) return;
    const status: PacAppUpdateStatus = {
      id,
      state,
      version,
      ...(error === undefined ? {} : { error }),
      at: this.#deps.timestamp(),
      ...metrics,
    };
    await this.#deps.writeText(this.#deps.statusFile, `${JSON.stringify(status)}\n`);
    this.#written = key;
  }
}

interface DownloadMetrics {
  readonly transferred?: number;
  readonly total?: number;
  readonly bytesPerSecond?: number;
  readonly percent?: number;
}

function downloadMetrics(state: DesktopUpdateState): DownloadMetrics | undefined {
  const bytes = state.downloadProgress;
  if (bytes) {
    return {
      transferred: bytes.transferred,
      ...(bytes.total > 0 ? { total: bytes.total } : {}),
      ...(bytes.bytesPerSecond > 0 ? { bytesPerSecond: bytes.bytesPerSecond } : {}),
      ...(state.downloadPercent !== null ? { percent: state.downloadPercent } : {}),
    };
  }
  return state.downloadPercent !== null ? { percent: state.downloadPercent } : undefined;
}
