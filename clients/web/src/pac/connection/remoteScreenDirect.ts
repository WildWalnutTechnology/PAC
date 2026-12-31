import { remoteScreenBridge } from "./remoteScreenAccess";

import { readRemoteScreenPrefs } from "./remoteScreenPrefs";

/** Only after a device was chosen. Permission checks and ticket issuance stay on the open path. */
export function prepareRemoteScreen(computerId: string | null, target: string) {
  const bridge = remoteScreenBridge() ?? null;
  if (!computerId || !bridge?.prepareDirect) return;
  const { route } = readRemoteScreenPrefs(target);
  if (route !== "normal" && !bridge.supportsScreenRoutes) return;
  if (route === "global" && !bridge.supportsGlobalAcceleration) return;
  void bridge.prepareDirect(computerId, target, route).catch(() => undefined);
}
