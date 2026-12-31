import { trackDesktopSubmission } from "../submissionAnalytics";
import { APPS, type InstalledApp } from "@t3tools/pac-contracts";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { isPacApiError, PacApiError, type PacApi } from "../api";
import { currentPacApi, pacApiScope } from "../cache/pacCache";
import { discardWarmApp } from "./appWarmup";
import { reloadDesktopApps, setAppStopped } from "./desktopStore";

function unconfirmed() {
  return new PacApiError({
    kind: "invalid-response",
    message: m(msg("Could not confirm the result. Scan again to check.")),
  });
}

/** Never repeat a stop after losing the response. Verify the same computer's live status. */
export async function stopManagedApp(api: PacApi, id: string, onlyIfUnused = false): Promise<void> {
  if (currentPacApi(api) !== api) throw unconfirmed();
  return trackDesktopSubmission(api, "app_stop", () => verifyStop(api, id, onlyIfUnused), id);
}

async function verifyStop(api: PacApi, id: string, onlyIfUnused: boolean): Promise<void> {
  const key = pacApiScope(api);
  try {
    // The runtime allows up to five minutes for Docker Compose to stop.
    const receipt = await api.post<InstalledApp | { inUse: true }>(
      APPS.action(id, onlyIfUnused ? "stop-if-unused" : "stop"),
      undefined,
      { signal: AbortSignal.timeout(360_000) },
    );
    if (onlyIfUnused && receipt && "inUse" in receipt && receipt.inUse) return;
    if (!receipt || !("id" in receipt) || receipt.id !== id || receipt.state !== "stopped")
      throw unconfirmed();
  } catch (error) {
    if (
      !isPacApiError(error) ||
      (error.kind !== "network" && error.kind !== "aborted" && error.status !== 504)
    )
      throw error;
  }
  if (currentPacApi(api) !== api) throw unconfirmed();
  const status = await api
    .get<InstalledApp & { container?: string }>(APPS.status(id), {
      query: { verifyStopped: 1 },
      signal: AbortSignal.timeout(45_000),
    })
    .catch(() => {
      throw unconfirmed();
    });
  if (currentPacApi(api) !== api || status?.id !== id) throw unconfirmed();
  if (status.state === "running" || status.container === "running") {
    throw new PacApiError({
      kind: "invalid-response",
      message: m(msg("The app is still running.")),
    });
  }
  // A failed Docker inspection must never be read as a verified stop.
  if (
    status.state !== "stopped" ||
    !status.container ||
    !["exited", "dead", "created", "missing"].includes(status.container)
  )
    throw unconfirmed();

  if (key) {
    setAppStopped(api, key, id, true);
    void reloadDesktopApps(api, key);
  } else {
    discardWarmApp(api, id);
  }
}
