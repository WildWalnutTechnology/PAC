import { appUsage } from "../analytics";
import { EnvironmentId } from "@t3tools/contracts";
import {
  COMPUTER_LINK,
  isPacScreenOpenId,
  remoteActionUsesScreen,
  type PacRemoteScreenBridge,
  type PacRemoteWindowAction,
} from "@t3tools/pac-contracts";
import { useNavigate } from "@tanstack/react-router";

import type { PacApi } from "../api";
import { remoteScreenBridge } from "../connection/remoteScreenAccess";

declare module "@tanstack/react-router" {
  interface HistoryState {
    pacScreenWindow?: { deviceId: string; query: string };
  }
}

export interface RemoteScreenTarget {
  readonly phoneWindow?: string | undefined;
  readonly replace?: boolean;
  readonly environmentId: string;
  readonly slug: string;
  readonly name: string;
  readonly deviceId?: string;
  readonly action?: PacRemoteWindowAction;
  readonly clickedAt?: number;
}

/** The device and cloud computer a `/pac/remote/<slug>?environmentId=…` address names. */
export function remotePageTarget(
  subpath: string,
  search: Readonly<Record<string, unknown>>,
  selectedEnvironmentId: string | null,
): { readonly slug: string; readonly environmentId: string | null } {
  const [first = ""] = subpath.split("/");
  let slug = first;
  try {
    slug = decodeURIComponent(first);
  } catch {
    // A malformed escape is shown as typed; no device has that slug.
  }
  const environmentId =
    typeof search.environmentId === "string" && search.environmentId !== ""
      ? search.environmentId
      : selectedEnvironmentId;
  return { slug, environmentId };
}

/** Reuse the opener's authenticated API for one permission read while the new renderer
 * establishes its own connection. A refocused window or a legacy host needs no probe. */
export async function openRemoteWindow(
  bridge: Pick<PacRemoteScreenBridge, "openWindow">,
  target: RemoteScreenTarget,
  probeApi: PacApi | null,
) {
  appUsage(target.environmentId).action(`remote_${target.action ?? "control"}_requested`);
  if (!remoteActionUsesScreen(target.action)) {
    await bridge.openWindow(target);
    return;
  }
  const id = await bridge.openWindow(probeApi ? { ...target, prepareScreen: true } : target);
  if (!probeApi || !isPacScreenOpenId(id)) return;
  void probeApi
    .get(COMPUTER_LINK.state, {
      query: { screen: target.slug, prepareScreen: id },
      signal: AbortSignal.timeout(8_000),
    })
    .catch(() => undefined);
}

/** Opens a device's screen: its own window in the desktop App, this window otherwise. */
export function useOpenRemoteScreen(
  probeApi: PacApi | null = null,
): (target: RemoteScreenTarget, overrideProbeApi?: PacApi | null) => void {
  const navigate = useNavigate();
  return (target, overrideProbeApi) => {
    const here = () =>
      void navigate({
        to: "/pac/$",
        params: { _splat: `remote/${encodeURIComponent(target.slug)}` },
        replace: target.replace ?? false,
        state:
          target.phoneWindow && target.deviceId
            ? { pacScreenWindow: { deviceId: target.deviceId, query: target.phoneWindow } }
            : {},
        search: {
          environmentId: EnvironmentId.make(target.environmentId),
          ...(target.deviceId ? { screenTarget: target.deviceId } : {}),
          ...(target.action ? { remoteAction: target.action } : {}),
        },
      });
    const bridge = remoteScreenBridge();
    if (bridge === null || (target.action && !bridge.supportsWindowActions)) {
      appUsage(target.environmentId).action(`remote_${target.action ?? "control"}_requested`);
      return here();
    }
    void openRemoteWindow(bridge, target, overrideProbeApi ?? probeApi).catch(here);
  };
}
