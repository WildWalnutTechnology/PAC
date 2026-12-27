import { beginSubmission } from "../analytics";
import {
  MAINTENANCE,
  type PacCleanupPreview,
  type PacCleanupRequest,
  type PacCleanupResult,
} from "@t3tools/pac-contracts";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { isPacApiError, type PacApi } from "../api";
import { currentPacApi, pacApiScope, usePacCachedRead } from "../cache/pacCache";
import { careItems, cleanupIds, type CareItem } from "./care.logic";

export const updateForCleanup = () => m(msg("Update ACO on this computer to enable safe cleanup."));

export const appStatsUnavailable = () =>
  m(msg("Cannot read app usage. Check Docker or update ACO."));

export function cleanupError(error: unknown): string {
  if (
    isPacApiError(error) &&
    (error.code === "preview_expired" || error.code === "preview_changed")
  ) {
    return m(msg("The scan expired. Scan again before cleaning."));
  }
  if (isPacApiError(error) && error.code === "process_scan_failed") {
    return m(msg("Could not read the process list."));
  }
  if (
    isPacApiError(error) &&
    (error.kind === "network" || error.kind === "aborted" || error.status === 504)
  ) {
    return m(msg("Could not confirm the result. Scan again to check."));
  }
  return error instanceof Error ? error.message : String(error);
}

/** Never assemble a destructive selection from a live usage poll and an unrelated preview. */
export function useCleanupScan(api: PacApi | null) {
  const scan = usePacCachedRead<PacCleanupPreview>({
    api,
    scope: null,
    reportRefreshErrors: true,
    path: MAINTENANCE.cleanup,
    query: { includeFiles: 1 },
    timeoutMs: 120_000,
  });
  const preview = scan.loading || scan.error ? undefined : scan.data;
  const error =
    scan.error?.status === 404 || (preview && !preview.fileItems)
      ? updateForCleanup()
      : scan.error?.message;
  return { preview, items: careItems(preview), error, loading: scan.loading, reload: scan.reload };
}

export async function runCleanup(
  api: PacApi,
  picked: readonly CareItem[],
  preview: PacCleanupPreview | undefined,
): Promise<{ total: number | null; failures: string[] }> {
  if (!preview?.fileItems || !picked.length || currentPacApi(api) !== api) {
    return { total: null, failures: [m(msg("The scan expired. Scan again before cleaning."))] };
  }
  const ids = cleanupIds(picked);
  return submitCleanup(api, preview, new Map(ids.map((id, index) => [id, picked[index]!.label])));
}

export async function submitCleanup(
  api: PacApi,
  preview: PacCleanupPreview,
  labels: ReadonlyMap<string, string>,
): Promise<{ total: number | null; failures: string[] }> {
  const { previewId, snapshotBound, fileItems } = preview;
  if (snapshotBound !== true && !Array.isArray(fileItems)) {
    return { total: null, failures: [updateForCleanup()] };
  }
  const ids = [...labels.keys()];
  if (!previewId || !ids.length || currentPacApi(api) !== api) {
    return { total: null, failures: [m(msg("The scan expired. Scan again before cleaning."))] };
  }
  const finish = beginSubmission(pacApiScope(api), "computer_cleanup");
  try {
    const result = await api.post<PacCleanupResult>(
      MAINTENANCE.cleanup,
      { previewId, ids } satisfies PacCleanupRequest,
      {
        signal: AbortSignal.timeout(
          ids.some((id) => id.startsWith("files:docker")) ? 600_000 : 180_000,
        ),
      },
    );
    const completed = new Set([
      ...(result.removed ?? []),
      ...(result.skipped ?? []),
      ...(result.failed ?? []).map((entry) => entry.id),
    ]);
    if (
      !Number.isFinite(result.freedBytes) ||
      result.freedBytes < 0 ||
      !Array.isArray(result.failed) ||
      ids.some((id) => !completed.has(id))
    ) {
      finish("failure");
      return {
        total: null,
        failures: [m(msg("Could not confirm the result. Scan again to check."))],
      };
    }
    const failures = result.failed.map(({ id, error }) =>
      [labels.get(id), error].filter(Boolean).join(" · "),
    );
    if (result.skipped?.length) {
      const names = result.skipped.map((id) => labels.get(id) ?? id).join(", ");
      failures.push(m(msg("Changed or unavailable items were skipped.")) + " " + names);
    }
    finish(failures.length ? "failure" : "success");
    // An operation that failed without a measurement cannot establish that nothing was removed.
    return {
      total: result.failed.length && !result.freedBytes ? null : result.freedBytes,
      failures,
    };
  } catch (error) {
    finish("failure");
    return { total: null, failures: [cleanupError(error)] };
  }
}
