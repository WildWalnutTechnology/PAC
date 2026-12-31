import type { PacScreenPathReport, PacScreenRoute } from "@t3tools/pac-contracts";
import { relayTransport, type ScreenTransportHandlers } from "./remoteScreenTransport";

type DevicePath = PacScreenPathReport["screenPath"];
type Pair = { controller: string; path: DevicePath };

/** iPhone exposes a viewer only. It cannot open desktop windows, control the
 * local screen or dial an address named by the remote API. */
export interface MobileScreen {
  readonly supportsScreenRoutes?: boolean;
  readonly supportsGlobalAcceleration?: boolean;
  prepareDirect(computer: string, device: string, route?: PacScreenRoute): Promise<void>;
  localAddress(
    computer: string,
    device: string,
    waitForIce?: boolean,
    route?: PacScreenRoute,
  ): Promise<Pair | null>;
  take(ticket: string): { url: string; path: PacScreenPathReport["screenPath"] } | null;
}

export function mobileScreen(): MobileScreen | null {
  if (typeof window === "undefined") return null;
  const host = window as Window & { readonly __pacMobileScreen?: MobileScreen };
  return host.__pacMobileScreen ?? null;
}

export async function mobileController(
  mobile: MobileScreen,
  computer: string,
  target: string,
  route: PacScreenRoute,
  signal: AbortSignal,
): Promise<Pair | null> {
  while (!signal.aborted) {
    // Current hosts wake on the native ICE result. Older hosts ignore the
    // hint, so keep the bounded polling fallback for missing snapshots.
    const address = await mobile.localAddress(computer, target, true, route);
    if (address) return route === "weak" && address.path !== "turn" ? null : address;
    if (!signal.aborted) await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

export function mobileScreenTransport(
  mobile: MobileScreen,
  ticket: string,
  route: PacScreenRoute,
  hello: Record<string, unknown>,
  handlers: ScreenTransportHandlers,
) {
  const local = mobile.take(ticket);
  if (
    !local ||
    !/^ws:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/screen\/[A-Za-z0-9_-]{43}$/u.test(local.url) ||
    (local.path !== "p2p" && local.path !== "turn") ||
    (route === "weak" && local.path !== "turn")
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
