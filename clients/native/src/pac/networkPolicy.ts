/**
 * ARCHITECTURE 01 · 1.8 on this device. The App's pages send external requests through the
 * dynamic forward of a connected computer's SSH tunnel, so the cloud computer fetches them;
 * loopback stays direct and WebRTC may not use UDP outside the proxy. The account client
 * has its own session, so the control plane stays reachable while a tunnel is down.
 */
import * as Electron from "electron";

import { installAppFrameHeaders } from "./appFrameHeaders.ts";

const ACCOUNT_PARTITION = "pac-account";
const PAGE_PROXY_BYPASS = "127.0.0.1;localhost;[::1];*.localhost";
// While a privacy route is down, external pages must not silently switch to the
// Mac's internet connection. The account session and loopback remain reachable.
const BLOCKED_PORT = 1;
let requireProxy = true;

export type PageProxyConfig =
  | { readonly mode: "system" }
  | {
      readonly mode: "fixed_servers";
      readonly proxyRules: string;
      readonly proxyBypassRules: string;
    };

export function pageProxyConfig(port: number | null): PageProxyConfig {
  return port === null
    ? { mode: "system" }
    : {
        mode: "fixed_servers",
        proxyRules: `socks5://127.0.0.1:${port}`,
        proxyBypassRules: PAGE_PROXY_BYPASS,
      };
}

/** Which computer's forward the pages use: the most recently connected one still held. */
export class PageProxyRegistry {
  readonly #ports = new Map<string, number>();

  use(computerId: string, port: number): number | null {
    this.#ports.delete(computerId);
    this.#ports.set(computerId, port);
    return this.current();
  }

  release(computerId: string): number | null {
    this.#ports.delete(computerId);
    return this.current();
  }

  current(): number | null {
    return [...this.#ports.values()].at(-1) ?? null;
  }

  /** The dynamic forward of one computer's tunnel, while it is held. */
  port(computerId: string): number | null {
    return this.#ports.get(computerId) ?? null;
  }
}

const registry = new PageProxyRegistry();
const sessions = new Set<Electron.Session>();
const deviceBrowserSessions = new WeakSet<Electron.Session>();

export function registerDeviceBrowserSession(session: Electron.Session): void {
  deviceBrowserSessions.add(session);
}

let installed = false;
let applied: number | null | undefined;

const accountSession = (): Electron.Session => Electron.session.fromPartition(ACCOUNT_PARTITION);

function applyTo(session: Electron.Session, port: number | null): void {
  void session.setProxy(pageProxyConfig(port)).then(
    () => session.closeAllConnections(),
    () => undefined,
  );
}

function applyAll(): void {
  const port = registry.current() ?? (requireProxy ? BLOCKED_PORT : null);
  if (applied === port) return;
  applied = port;
  for (const session of sessions) applyTo(session, port);
}

function track(session: Electron.Session): void {
  if (deviceBrowserSessions.has(session) || session === accountSession() || sessions.has(session))
    return;
  sessions.add(session);
  installAppFrameHeaders(session);
  applyTo(session, registry.current() ?? (requireProxy ? BLOCKED_PORT : null));
}

/** Once, before the App is ready. */
export function installPacNetworkPolicy(): void {
  if (installed) return;
  installed = true;
  Electron.app.on("web-contents-created", (_event, contents) => {
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  });
  Electron.app.on("session-created", (session) => {
    // Electron emits synchronously inside fromPartition, before its caller can identify the session.
    if (Electron.app.isReady()) queueMicrotask(() => track(session));
  });
  void Electron.app.whenReady().then(() => {
    track(Electron.session.defaultSession);
  });
}

export const pacPageProxy = {
  protect(enabled: boolean): void {
    requireProxy = enabled;
    if (Electron.app.isReady()) applyAll();
  },
  use(computerId: string, port: number): void {
    registry.use(computerId, port);
    if (Electron.app.isReady()) applyAll();
  },
  release(computerId: string): void {
    registry.release(computerId);
    if (Electron.app.isReady()) applyAll();
  },
  port(computerId: string): number | null {
    return registry.port(computerId);
  },
};

/** Fetch for the account client: the system's proxy settings, never the page proxy. */
export function accountFetch(url: string, init: RequestInit): Promise<Response> {
  return accountSession().fetch(url, init);
}
