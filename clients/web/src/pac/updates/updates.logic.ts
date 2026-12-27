/**
 * The rail's update notice without React: what can be updated on the three layers PAC ships
 * separately — the cloud system (ACO runtime), this PAC App, and the apps installed from App
 * Center — and the order an update-everything run walks them in.
 */
import { appName } from "../appNames";
import type { CatalogApp } from "@t3tools/pac-contracts";

import { catalogAction } from "../desktop/desktop.logic";
import type { SystemUpdatePhase } from "../settings/systemUpdate";
import { meetsAppRequirement, type SystemVersionView } from "../settings/systemVersion.logic";
import type { UpdateProgressView } from "./progress.logic";
import { compareDisplayNames } from "../messages";

export type PacUpdateKind = "system" | "pacApp" | "apps";

/**
 * System first: a new runtime brings the app manifests (and may be what a new app version
 * requires). Apps next, on the new runtime. The App last, because installing it restarts it.
 */
export const PAC_UPDATE_ORDER: ReadonlyArray<PacUpdateKind> = ["system", "apps", "pacApp"];

export interface PacSystemUpdate {
  readonly from: string | null;
  readonly to: string;
}

export interface PacAppUpdateInfo {
  readonly from: string;
  readonly to: string;
  /** "download" first fetches it; "install" has it on disk already. */
  readonly action: "download" | "install";
}

export interface PacAppUpdate {
  readonly id: string;
  readonly title: string;
  readonly from: string | null;
  readonly to: string;
}

/** This App is older than the connected computer's ACO works with fully. */
export interface PacAppRequired {
  readonly minimum: string;
  readonly current: string;
}

export interface PacUpdates {
  readonly system: PacSystemUpdate | null;
  readonly pacApp: PacAppUpdateInfo | null;
  readonly apps: ReadonlyArray<PacAppUpdate>;
  /** Set when the computer needs a newer App, whether or not the update is found yet. */
  readonly appRequired: PacAppRequired | null;
  /** Runnable updates only. A minimum version without a suitable offer is a separate notice. */
  readonly count: number;
}

/** Installed catalog apps that have a newer version, by title. */
export function appUpdates(entries: ReadonlyArray<CatalogApp>): PacAppUpdate[] {
  return entries
    .filter((entry) => catalogAction(entry, undefined) === "update")
    .map((entry) => ({
      id: entry.id,
      title: appName(entry.id, entry.title),
      from: entry.installedVersion ?? null,
      to: entry.version,
    }))
    .toSorted((a, b) => compareDisplayNames(a.title, b.title));
}

export function pacUpdates(input: {
  readonly system: Pick<SystemVersionView, "status" | "current" | "latest"> | null;
  readonly pacApp: {
    readonly action: "download" | "install" | "none";
    readonly current: string;
    readonly next: string | null;
  } | null;
  readonly catalog: ReadonlyArray<CatalogApp> | null;
  /** The oldest App the connected computer's ACO works with (requiredAppVersion). */
  readonly appRequired?: string | null;
}): PacUpdates {
  const system =
    input.system?.status === "available" && input.system.latest !== null
      ? { from: input.system.current, to: input.system.latest }
      : null;
  const apps = appUpdates(input.catalog ?? []);
  const minimum = input.appRequired ?? null;
  const appRequired =
    input.pacApp !== null && minimum !== null && !meetsAppRequirement(input.pacApp.current, minimum)
      ? { minimum, current: input.pacApp.current }
      : null;
  // The updater can retain a download from before this computer was selected.
  const pacApp =
    input.pacApp !== null &&
    input.pacApp.action !== "none" &&
    meetsAppRequirement(input.pacApp.next, minimum)
      ? { from: input.pacApp.current, to: input.pacApp.next, action: input.pacApp.action }
      : null;
  return {
    system,
    pacApp,
    apps,
    appRequired,
    count: (system ? 1 : 0) + (pacApp ? 1 : 0) + apps.length,
  };
}

export type PacUpdateStepState =
  | "queued"
  | "running"
  | "approval"
  | "done"
  | "failed"
  | "unconfirmed";

export interface PacAppApproval {
  readonly id: string;
  readonly title: string;
  readonly approval: string;
  readonly message: string;
}

export interface PacUpdateStep {
  readonly state: PacUpdateStepState;
  /** Running: what it does now. Failed: why. Done: what it ended on. */
  readonly detail: string | null;
  /** Running: the phase, and while downloading the bytes, total and speed, when reported. */
  readonly progress?: UpdateProgressView | null;
  /** Apps waiting for the user to approve manifest permission changes. */
  readonly approvals?: ReadonlyArray<PacAppApproval>;
}

export interface PacUpdateRun {
  readonly kinds: ReadonlyArray<PacUpdateKind>;
  readonly steps: Readonly<Partial<Record<PacUpdateKind, PacUpdateStep>>>;
  readonly finished: boolean;
  readonly appsUpdatedCount: number;
  readonly appsFailed: ReadonlyArray<string>;
}

export function readyToRestart(phase: SystemUpdatePhase) {
  return (
    phase.kind === "waiting" &&
    !phase.manual &&
    phase.progress.phase === "ready" &&
    !phase.reconnecting
  );
}

/** The rail, dialog and General settings report the same outcome for all three steps. */
export function pacUpdateStatus(
  phase: SystemUpdatePhase,
  run: PacUpdateRun | null,
  liveApps: boolean,
  appStatusPending = false,
) {
  if ((run && !run.finished) || liveApps || phase.kind === "starting") return "running";
  if (phase.kind === "waiting") return readyToRestart(phase) ? "ready" : "running";
  const steps = run?.kinds.map((kind) => run.steps[kind]?.state) ?? [];
  if (phase.kind === "notInstalled" || phase.kind === "failed" || steps.includes("failed"))
    return "failed";
  if (appStatusPending || phase.kind === "timeout" || steps.includes("unconfirmed"))
    return "pending";
  if (steps.includes("approval")) return "approval";
  return run ? "done" : "available";
}

/** The kinds a run updates, in `PAC_UPDATE_ORDER`. */
export function runKinds(updates: PacUpdates): PacUpdateKind[] {
  return PAC_UPDATE_ORDER.filter((kind) =>
    kind === "system"
      ? updates.system !== null
      : kind === "pacApp"
        ? updates.pacApp !== null
        : updates.apps.length > 0,
  );
}
