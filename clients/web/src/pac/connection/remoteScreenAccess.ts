import {
  remoteActionUsesScreen,
  type PacLinkedDevice,
  type PacRemoteScreenBridge,
  type PacRemoteWindowAction,
} from "@t3tools/pac-contracts";

import { pacDeviceBlocker } from "../workspace/computerLink.logic";

/** Why clicking a device cannot open its screen; the explanation page says what to do. */
export type RemoteScreenBlocker =
  | "this-device"
  | "offline"
  | "control-off"
  | "not-set-up"
  | "unsupported"
  | "screen-off"
  | "desktop-unavailable"
  | "permissions";

export function remoteScreenBlocker(
  device: Pick<
    PacLinkedDevice,
    "online" | "controlEnabled" | "ready" | "os" | "hostname" | "screen"
  >,
  localHostname: string | null,
  action: PacRemoteWindowAction = "control",
): RemoteScreenBlocker | null {
  if (localHostname !== null && device.hostname === localHostname) return "this-device";
  const blocker = pacDeviceBlocker(device);
  if (blocker !== null || !remoteActionUsesScreen(action)) return blocker;
  // The link state usually has no screen report; probe via the session/ticket route on every OS
  // (including Linux X11 vs Wayland) instead of rejecting by OS name alone.
  const screen = device.screen ?? null;
  if (screen === null) return null;
  if (!screen.supported) return "unsupported";
  // Windows also withholds live sharing while the switch is off or the desktop is locked.
  if (device.os === "windows" && screen.canShare === false) {
    if (!screen.enabled) return "screen-off";
    if (!screen.screenRecording || !screen.accessibility) return "desktop-unavailable";
  }
  if (screen.canShare === false) return "unsupported";
  if (!screen.enabled) return "screen-off";
  if (!screen.screenRecording || (action === "control" && !screen.accessibility))
    return "permissions";
  return null;
}

/** Maps a stable ticket or session error code from ACO/device to a targeted explanation page. */
export function screenErrorToBlocker(code: string | null | undefined): RemoteScreenBlocker | null {
  switch (code) {
    case "unsupported":
      return "unsupported";
    case "screen_control_off":
      return "screen-off";
    case "desktop_unavailable":
      return "desktop-unavailable";
    case "screen_recording_denied":
    case "accessibility_denied":
    case "permissions":
      return "permissions";
    case "device_offline":
      return "offline";
    case "device_unavailable":
      return "control-off";
    default:
      return null;
  }
}

/** `window.desktopBridge.pac.remoteScreen` of the desktop App; null in a browser or an older App. */
export function remoteScreenBridge(): PacRemoteScreenBridge | null {
  const host = window as unknown as {
    readonly desktopBridge?: { readonly pac?: { readonly remoteScreen?: PacRemoteScreenBridge } };
  };
  return host.desktopBridge?.pac?.remoteScreen ?? null;
}
