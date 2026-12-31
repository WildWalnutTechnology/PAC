/** 实例概览 · 系统版本: which runtime release runs, what the latest one brings, and the update watch. */
import type { PacAccountComputer, PacRuntimeReleases } from "@t3tools/pac-bridge";
import type { PacRuntimeUpdateError, PacRuntimeUpdateFailure } from "@t3tools/pac-contracts";

export type PacRuntimeRelease = PacRuntimeReleases["releases"][number];

/** -1, 0 or 1 for dotted numeric versions ("0.5.10" > "0.5.9"); text parts compare as 0. */
export function compareVersions(a: string, b: string): number {
  const parts = (value: string) =>
    value
      .replace(/^v/u, "")
      .split(/[.-]/u)
      .map((part) => Number.parseInt(part, 10) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

/** What a computer installs next: on the development channel that is the newer development build. */
export function channelReleases(
  computer: Pick<PacAccountComputer, "runtimeChannel"> | null,
  runtime: PacRuntimeReleases | null | undefined,
): PacRuntimeReleases | null | undefined {
  const dev = runtime?.dev;
  if (computer?.runtimeChannel !== "dev" || !runtime || !dev?.latest) return runtime;
  if (runtime.latest !== null && compareVersions(dev.latest, runtime.latest) <= 0) return runtime;
  const added = new Set(dev.releases.map((release) => release.version));
  return {
    latest: dev.latest,
    releases: [
      ...dev.releases,
      ...runtime.releases.filter((release) => !added.has(release.version)),
    ],
  };
}

export type SystemVersionStatus = "up-to-date" | "available" | "unknown";

export interface SystemVersionView {
  readonly current: string | null;
  readonly latest: string | null;
  readonly status: SystemVersionStatus;
  /**
   * With an update: every release after the current one up to the latest (newest first). Up to
   * date: the current release's own notes. Unknown: the latest release's notes.
   */
  readonly whatsNew: ReadonlyArray<PacRuntimeRelease>;
  /** Every release the control plane has notes for, newest first. */
  readonly changelog: ReadonlyArray<PacRuntimeRelease>;
}

export function systemVersionView(
  current: string | null,
  runtime: PacRuntimeReleases | null | undefined,
): SystemVersionView {
  const latest = runtime?.latest ?? null;
  const releases = runtime?.releases ?? [];
  const status: SystemVersionStatus =
    current === null || latest === null
      ? "unknown"
      : compareVersions(current, latest) >= 0
        ? "up-to-date"
        : "available";
  const whatsNew =
    status === "available"
      ? releases.filter(
          (release) =>
            compareVersions(release.version, current!) > 0 &&
            compareVersions(release.version, latest!) <= 0,
        )
      : releases.filter((release) => release.version === (current ?? latest));
  return { current, latest, status, whatsNew, changelog: releases };
}

/**
 * The oldest PAC App the ACO a computer runs works with fully, from the control plane's
 * compatibility table (each release's `minAppVersion`): that of the release it runs, else of the
 * newest release before it. Null when unknown or when no minimum applies.
 */
export function requiredAppVersion(
  runtime: string | null,
  releases: PacRuntimeReleases | null | undefined,
  target: string | null = null,
): string | null {
  // Update all installs the App last. It must work with both the current and planned ACO.
  const minimumAt = (version: string | null) => {
    if (!version) return null;
    const release = (releases?.releases ?? [])
      .filter((entry) => compareVersions(entry.version, version) <= 0)
      .toSorted((a, b) => compareVersions(b.version, a.version))[0];
    return release?.minAppVersion ?? null;
  };
  const current = minimumAt(runtime);
  const planned = minimumAt(target);
  return planned && (!current || compareVersions(planned, current) > 0) ? planned : current;
}

export function meetsAppRequirement(
  version: string | null,
  minimum: string | null,
): version is string {
  return !!version && (!minimum || compareVersions(version, minimum) >= 0);
}

/** A release note line in the App's language: Chinese for zh locales, English otherwise. */
export const releaseLine = (line: { readonly zh: string; readonly en: string }, locale: string) =>
  locale.toLowerCase().startsWith("zh") ? line.zh : line.en;

/** What the App knows about an update in flight. */
export interface UpdateWatch {
  /** The release running when the update started, when the runtime reported it. */
  readonly from: string | null;
  /** The release the update installs, when the account service named it. */
  readonly target: string | null;
  /**
   * When the computer took the update request (its clock). A failure pac-agent records at or
   * after it ends the wait; older runtimes do not say.
   */
  readonly requestedAt?: string | null;
}

export type UpdateCheck =
  | { readonly kind: "waiting"; readonly watch: UpdateWatch }
  | { readonly kind: "superseded" }
  | { readonly kind: "done"; readonly version: string | null }
  | { readonly kind: "failed"; readonly error: PacRuntimeUpdateError; readonly target: string };

/** The failure pac-agent recorded for this update, if any (not one from before the request). */
function failureOf(
  watch: UpdateWatch,
  update: PacRuntimeUpdateFailure | null | undefined,
): UpdateCheck | null {
  if (!update || !watch.requestedAt) return null;
  const at = Date.parse(update.at);
  const requested = Date.parse(watch.requestedAt);
  if (Number.isNaN(at) || Number.isNaN(requested) || at < requested) return null;
  if (watch.target !== null && update.target !== watch.target) return null;
  return { kind: "failed", error: update.error, target: update.target };
}

/** A replacement may already be running by the time we reconnect, with no progress left. */
export function checkUpdate(
  watch: UpdateWatch,
  observed: {
    readonly runtime: string | null;
    readonly update?: PacRuntimeUpdateFailure | null;
    readonly pending?: boolean;
  },
): UpdateCheck {
  const failure = failureOf(watch, observed.update);
  if (failure) return failure;
  const version = observed.runtime;
  if (version !== null && !observed.pending) {
    if (watch.target !== null) {
      if (version === watch.target) return { kind: "done", version };
      if (watch.from !== null && version !== watch.from) return { kind: "superseded" };
    } else if (watch.from !== null && compareVersions(version, watch.from) > 0) {
      return { kind: "done", version };
    }
  }
  return { kind: "waiting", watch };
}
