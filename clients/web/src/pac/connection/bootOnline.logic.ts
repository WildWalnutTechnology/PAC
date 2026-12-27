/**
 * 「开机即在线」 (remote-control-v2 §4.1): desktop App bridge shape matching `PacBootOnline` in
 * `packages/contracts`, accessed optionally until the desktop branch merges its contract export.
 */
export interface PacBootOnlineStatus {
  readonly supported: boolean;
  readonly enabled: boolean;
  readonly running: boolean;
  readonly error: string | null;
  readonly errorCode?: string;
  readonly errorDetail?: string;
}

export interface PacBootOnlineBridge {
  readonly getBootOnline: () => Promise<PacBootOnlineStatus>;
  readonly setBootOnline: (enabled: boolean) => Promise<PacBootOnlineStatus>;
}

export type BootOnlineState = "unsupported" | "running" | "installed" | "off";

export function bootOnlineState(status: PacBootOnlineStatus): BootOnlineState {
  if (!status.supported) return "unsupported";
  if (!status.enabled) return "off";
  return status.running ? "running" : "installed";
}

/** `window.desktopBridge.pac.{getBootOnline,setBootOnline}`; null in a browser or older App. */
export function bootOnlineBridge(): PacBootOnlineBridge | null {
  const host = window as unknown as {
    readonly desktopBridge?: {
      readonly pac?: {
        readonly getBootOnline?: () => Promise<PacBootOnlineStatus>;
        readonly setBootOnline?: (enabled: boolean) => Promise<PacBootOnlineStatus>;
      };
    };
  };
  const pac = host.desktopBridge?.pac;
  if (typeof pac?.getBootOnline !== "function" || typeof pac?.setBootOnline !== "function") {
    return null;
  }
  const getBootOnline = pac.getBootOnline;
  const setBootOnline = pac.setBootOnline;
  return {
    getBootOnline: () => getBootOnline(),
    setBootOnline: (enabled) => setBootOnline(enabled),
  };
}
