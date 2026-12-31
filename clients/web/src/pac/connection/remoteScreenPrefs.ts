import {
  PAC_SCREEN_QUALITIES,
  PAC_SCREEN_DEFAULT_LIMITS,
  parsePacScreenLimits,
  type PacScreenLimits,
  type PacScreenQuality,
  type PacScreenRoute,
} from "@t3tools/pac-contracts";

/** "auto" uses HEVC where bandwidth is short or the picture is large. */
export type HevcChoice = "auto" | "on" | "off";

/** What the remote screen window remembers per device on this computer. */
export interface RemoteScreenPrefs {
  readonly quality: PacScreenQuality;
  readonly route: PacScreenRoute;
  readonly clipboard: boolean;
  readonly limits: PacScreenLimits;
  readonly touchMode: "direct" | "trackpad";
  readonly sensitivity: number;
  readonly swapCtrlMeta: boolean;
  readonly relativeMouse: boolean;
  /** Silence the device while it is controlled, and lock it afterwards. */
  readonly muteHost: boolean;
  readonly lockOnEnd: boolean;
  /** Whether to use HEVC in place of H.264 where both ends can. */
  readonly hevc: HevcChoice;
}

export const DEFAULT_REMOTE_SCREEN_PREFS: RemoteScreenPrefs = {
  quality: "auto",
  route: "normal",
  clipboard: true,
  limits: PAC_SCREEN_DEFAULT_LIMITS,
  touchMode: "direct",
  sensitivity: 1,
  swapCtrlMeta: false,
  relativeMouse: false,
  muteHost: false,
  lockOnEnd: false,
  hevc: "auto",
};

const storageKey = (deviceId: string) => `pac:remote-screen:v1:${deviceId}`;

export function parseRemoteScreenPrefs(raw: string | null): RemoteScreenPrefs {
  let value: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) value = parsed as Record<string, unknown>;
  } catch {
    return DEFAULT_REMOTE_SCREEN_PREFS;
  }
  const defaults = DEFAULT_REMOTE_SCREEN_PREFS;
  const limits = parsePacScreenLimits(value.limits) ?? defaults.limits;
  return {
    quality: (PAC_SCREEN_QUALITIES as readonly unknown[]).includes(value.quality)
      ? (value.quality as PacScreenQuality)
      : defaults.quality,
    route:
      value.route === "global"
        ? "global"
        : value.route === "weak" || value.route === "relay"
          ? "weak"
          : defaults.route,
    limits: limits.fps > 60 ? { ...limits, fps: 60 } : limits,
    touchMode: value.touchMode === "trackpad" ? "trackpad" : "direct",
    sensitivity:
      typeof value.sensitivity === "number" && value.sensitivity >= 0.25 && value.sensitivity <= 3
        ? value.sensitivity
        : defaults.sensitivity,
    swapCtrlMeta: value.swapCtrlMeta === true,
    relativeMouse: value.relativeMouse === true,
    muteHost: value.muteHost === true,
    lockOnEnd: value.lockOnEnd === true,
    hevc: value.hevc === "on" || value.hevc === "off" ? value.hevc : defaults.hevc,
    clipboard: typeof value.clipboard === "boolean" ? value.clipboard : defaults.clipboard,
  };
}

export function readRemoteScreenPrefs(deviceId: string): RemoteScreenPrefs {
  try {
    return parseRemoteScreenPrefs(window.localStorage.getItem(storageKey(deviceId)));
  } catch {
    return DEFAULT_REMOTE_SCREEN_PREFS;
  }
}

export function writeRemoteScreenPrefs(deviceId: string, prefs: RemoteScreenPrefs): void {
  try {
    window.localStorage.setItem(storageKey(deviceId), JSON.stringify(prefs));
  } catch {
    // Storage can be blocked; the choice still holds while the window is open.
  }
}
