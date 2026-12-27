import type { PacScreenPathReport } from "@t3tools/pac-contracts";
import { relayTransport, type ScreenTransportHandlers } from "./remoteScreenTransport";

type DevicePath = PacScreenPathReport["screenPath"];
type Route = DevicePath | "relay";
type Pair = { controller: string; path: DevicePath };

/** iPhone exposes a viewer only. It cannot open desktop windows, control the
 * local screen or dial an address named by the remote API. */
export interface MobileScreen {
  prepareDirect(computer: string, device: string): Promise<void>;
  localAddress(computer: string, device: string, waitForIce?: boolean): Promise<Pair | null>;
  take(ticket: string): { url: string; path: PacScreenPathReport["screenPath"] } | null;
}

// Compare the same protocol ping all the way to the same desktop. A ping to
// the cloud or the first ICE check omits part of the path. Keep only the last
// five good samples for this viewer, in memory. One spike cannot switch routes.
type Sample = { at: number; ms: number };
const histories = new WeakMap<MobileScreen, { key: string; routes: Map<Route, Sample[]> }>();

export function mobileRouteTimings(mobile: MobileScreen, key: string) {
  let history = histories.get(mobile);
  if (!history) {
    const entry = { key, routes: new Map<Route, Sample[]>() };
    // One native viewer lives for the page. iOS also sends online on resume
    // when the previous screen (and its visibility listener) has closed.
    if (typeof window !== "undefined") {
      const reset = () => entry.routes.clear();
      window.addEventListener("online", reset);
      window.addEventListener("pagehide", reset);
    }
    history = entry;
    histories.set(mobile, history);
  } else if (history.key !== key) {
    // An old session can still be tearing down and delivering late pongs.
    history.key = key;
    history.routes = new Map();
  }
  const { routes } = history;
  const median = (path: Route, at: number) => {
    const live = (routes.get(path) ?? [])
      .filter((s) => s.at <= at && at - s.at < 120_000)
      .map((s) => s.ms)
      .sort((a, b) => a - b);
    if (live.length < 3) return null;
    return (live[Math.floor((live.length - 1) / 2)]! + live[Math.floor(live.length / 2)]!) / 2;
  };
  return {
    record(path: Route, at: number, ms: number) {
      if (ms > 0 && ms < 2000)
        routes.set(path, [...(routes.get(path) ?? []).slice(-4), { at, ms }]);
    },
    preferRelay(path: DevicePath, at: number) {
      const device = median(path, at);
      const relay = median("relay", at);
      return device !== null && relay !== null && device - relay > Math.max(20, relay * 0.25);
    },
    reset: () => routes.clear(),
  };
}

export function mobileScreen(): MobileScreen | null {
  if (typeof window === "undefined") return null;
  const host = window as Window & { readonly __pacMobileScreen?: MobileScreen };
  return host.__pacMobileScreen ?? null;
}

// A forced device connection can spend its startup budget on ICE. Auto only
// considers a pair that is ready after the fresh permission check.
export async function mobileController(
  mobile: MobileScreen,
  computer: string,
  target: string,
  wait: boolean,
  signal: AbortSignal,
): Promise<Pair | null> {
  if (signal.aborted) return null;
  if (!wait) {
    // This is a local snapshot, not a network dial. If the native queue is
    // busy (e.g. during a restart), do not spend the direct dial budget on it.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        mobile.localAddress(computer, target),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 100);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  do {
    // Current hosts wake on the native ICE result. Older hosts ignore the
    // hint, so keep the bounded polling fallback for missing snapshots.
    const address = await mobile.localAddress(computer, target, true);
    if (address || signal.aborted) return address;
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  } while (!signal.aborted);
  return null;
}

export function mobileScreenTransport(
  mobile: MobileScreen,
  ticket: string,
  hello: Record<string, unknown>,
  handlers: ScreenTransportHandlers,
) {
  const local = mobile.take(ticket);
  if (
    !local ||
    !/^ws:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/screen\/[A-Za-z0-9_-]{43}$/u.test(local.url) ||
    (local.path !== "p2p" && local.path !== "turn")
  )
    throw new Error();
  // The one-use endpoint only accepts the signed hello after this candidate
  // wins the local open. A discarded socket never opens the device port.
  const channel = relayTransport(local.url, {
    ...handlers,
    opened: () => {
      channel.send(JSON.stringify(hello));
      handlers.devicePath?.(local.path);
      handlers.opened();
    },
  });
  return channel;
}
