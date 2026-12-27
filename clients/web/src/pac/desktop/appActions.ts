import { APPS, type InstalledApp } from "@t3tools/pac-contracts";
import type { PacApi } from "../api";
import { pacApiScope } from "../cache/pacCache";
import { trackScopedSubmission } from "../submissionAnalytics";

// An app may report an error state even when its HTTP request succeeded.
export function submitAppAction(
  api: PacApi,
  id: string,
  action: Parameters<typeof APPS.action>[1],
  body?: Record<string, never>,
) {
  return trackScopedSubmission(
    pacApiScope(api),
    `app_${action}`,
    () => api.post<InstalledApp | { ok: true }>(APPS.action(id, action), body),
    (receipt) => !!receipt && ("ok" in receipt ? receipt.ok === true : receipt.state !== "error"),
    id,
  );
}
