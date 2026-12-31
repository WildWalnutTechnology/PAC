import {
  COMPUTER,
  DEFAULT_COMPUTER_DESKTOP_ID,
  PAC_SCREEN_MAX_VIEWPORT,
  type ComputerMediaViewer,
  type PacScreenViewport,
} from "@t3tools/pac-contracts";

import type { PacApi } from "../api";
import { isCommunity } from "../community";

const remoteDisabled = () => new Error("Remote control is disabled in this build.");

export function loadRfb() {
  // Resolve this flag before the bundler discovers dynamic entry points.
  return import.meta.env.VITE_PAC_COMMUNITY === "1" || isCommunity
    ? Promise.reject(remoteDisabled())
    : import("@novnc/novnc");
}

interface MediaTicket {
  ticket: string;
  expiresAt: string;
}

function mintTicket(api: PacApi, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(8_000);
  return api.post<MediaTicket>("/api/auth/websocket-ticket/media", undefined, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

const desktopKey = (desktopId?: string) =>
  desktopId && desktopId !== DEFAULT_COMPUTER_DESKTOP_ID ? desktopId : DEFAULT_COMPUTER_DESKTOP_ID;

// Bound to one prepared connection (including its credential), and consumed by one open.
interface PreparedTicket {
  controller: AbortController;
  pending: Promise<MediaTicket>;
  expiresAt: number | null;
}

const preparedTickets = new WeakMap<PacApi, Map<string, PreparedTicket>>();
const fresh = (expiresAt: number) => expiresAt > Date.now() + 5_000;

export function prepareVnc(api: PacApi, desktopId?: string) {
  if (isCommunity) return;
  let byDesktop = preparedTickets.get(api);
  if (!byDesktop) {
    byDesktop = new Map();
    preparedTickets.set(api, byDesktop);
  }
  const key = desktopKey(desktopId);
  const existing = byDesktop.get(key);
  if (existing && (existing.expiresAt === null || fresh(existing.expiresAt))) return;
  const controller = new AbortController();
  const pending = mintTicket(api, controller.signal);
  const prepared: PreparedTicket = { controller, pending, expiresAt: null };
  byDesktop.set(key, prepared);
  // A later hover can replace a stale ticket. Never renew an unused one on a timer.
  void pending.then(
    (ticket) => {
      prepared.expiresAt = Date.parse(ticket?.expiresAt);
    },
    () => {
      if (byDesktop.get(key) === prepared) byDesktop.delete(key);
    },
  );
  void loadRfb().catch(() => undefined);
}

export type { ComputerMediaViewer };

async function mediaUrl(
  path: typeof COMPUTER.socket | typeof COMPUTER.screen,
  api: PacApi,
  desktopId?: string,
  signal?: AbortSignal,
  viewer?: ComputerMediaViewer,
  hints: { browser?: boolean; viewport?: PacScreenViewport | null } = {},
): Promise<string> {
  if (isCommunity) throw remoteDisabled();
  signal?.throwIfAborted();
  const key = desktopKey(desktopId);
  const byDesktop = preparedTickets.get(api);
  const lease = byDesktop?.get(key);
  byDesktop?.delete(key);
  const cancel = () => lease?.controller.abort();
  if (lease) signal?.addEventListener("abort", cancel, { once: true });
  const prepared = await lease?.pending.catch(() => undefined);
  signal?.removeEventListener("abort", cancel);
  signal?.throwIfAborted();
  const minted =
    prepared && fresh(Date.parse(prepared.expiresAt)) ? prepared : await mintTicket(api, signal);
  signal?.throwIfAborted();
  // Let the first keyframe use the viewer size. The usual settings message still
  // handles rotation while connecting and nodes without this optimization.
  const viewport = hints.viewport;
  const fits = (n: number) => Number.isInteger(n) && n > 0 && n <= PAC_SCREEN_MAX_VIEWPORT;
  const query = {
    wsTicket: minted.ticket,
    ...(hints.browser ? { browser: "1" } : {}),
    ...(path === COMPUTER.screen && viewport && fits(viewport.width) && fits(viewport.height)
      ? { viewport: `${viewport.width}x${viewport.height}` }
      : {}),
    ...(key === DEFAULT_COMPUTER_DESKTOP_ID ? {} : { desktopId: key }),
    ...(viewer ? { viewerId: viewer.viewerId, connectionId: viewer.connectionId } : {}),
    ...(viewer?.expectedGeneration !== undefined
      ? { expectedGeneration: String(viewer.expectedGeneration) }
      : {}),
  };
  // VncView always opens noVNC with shared: true. Older bridges ignore this hint.
  return api
    .url(path, path === COMPUTER.socket ? { ...query, shared: "1" } : query)
    .replace(/^http/u, "ws");
}

export function vncUrl(
  api: PacApi,
  desktopId?: string,
  signal?: AbortSignal,
  viewer?: ComputerMediaViewer,
  browser = false,
) {
  return mediaUrl(COMPUTER.socket, api, desktopId, signal, viewer, { browser });
}

/** The Agent 电脑 as video (screen protocol 2), when the status reports `stream`. */
export function computerScreenUrl(
  api: PacApi,
  desktopId?: string,
  signal?: AbortSignal,
  viewer?: ComputerMediaViewer,
  viewport: PacScreenViewport | null = null,
) {
  return mediaUrl(COMPUTER.screen, api, desktopId, signal, viewer, { viewport });
}
