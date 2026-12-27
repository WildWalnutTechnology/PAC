/**
 * Progress of an update for its bar: the cloud system (pac-agent), App Center apps (the runtime's
 * app manager) and this Pac App (its updater) all report a phase and, while downloading, bytes,
 * total and speed.
 */
import type { DesktopUpdateState } from "@t3tools/contracts";
import type { PacProgress } from "@t3tools/pac-contracts";

/** ACO reports identify the release being installed. Device and app updates have no target. */
export interface UpdateProgressView extends PacProgress {
  readonly target?: string;
  /** The command is still pending but its latest progress could not be verified. */
  readonly awaitingReport?: boolean;
}

/** 0–100 when the total is known, else null (the bar runs indeterminate). */
export function progressPercent(progress: UpdateProgressView): number | null {
  if (progress.phase === "ready") {
    if (progress.target === undefined) return 100;
    // Older ACO updaters marked the download complete before backup and restart.
    if (progress.percent === undefined || progress.percent >= 100) return 65;
  }
  if (progress.percent !== undefined) return Math.min(100, Math.max(0, progress.percent));
  if (progress.phase !== "downloading") return null;
  if (!progress.total || progress.transferred === undefined) return null;
  return Math.min(100, Math.max(0, (progress.transferred / progress.total) * 100));
}

/** Seconds until the download is through at the current speed, when that can be told. */
export function secondsLeft(progress: UpdateProgressView): number | null {
  if (progress.phase !== "downloading" || !progress.total || !progress.bytesPerSecond) return null;
  if (progress.transferred === undefined) return null;
  return Math.max(1, Math.ceil((progress.total - progress.transferred) / progress.bytesPerSecond));
}

/** The Pac App's own download, in the shape the other updates report. */
export function desktopUpdateProgress(
  state: DesktopUpdateState | null | undefined,
): UpdateProgressView | null {
  if (!state || state.status !== "downloading") return null;
  const bytes = state.downloadProgress;
  if (bytes) {
    return {
      phase: "downloading",
      transferred: bytes.transferred,
      ...(bytes.total > 0 ? { total: bytes.total } : {}),
      ...(bytes.bytesPerSecond > 0 ? { bytesPerSecond: bytes.bytesPerSecond } : {}),
    };
  }
  return state.downloadPercent !== null
    ? { phase: "downloading", percent: state.downloadPercent }
    : { phase: "downloading" };
}
