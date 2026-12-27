/**
 * Warms a running app's open request (`POST /pac/apps/:id/open`)
 * while the pointer rests on its icon, so the click skips that round trip. Answers carry one-use
 * tickets that expire after a minute: each is used once, and only while fresh.
 */
import {
  APPS,
  COMPUTER,
  DEFAULT_COMPUTER_DESKTOP_ID,
  type AppOpenResponse,
  type ComputerStatus,
  type InstalledApp,
} from "@t3tools/pac-contracts";
import { msg } from "gt-react";

import { m, getActiveLocale } from "~/i18n/messages";
import { isPacApiError, type PacApi } from "../api";
import { currentPacApi } from "../cache/pacCache";
import { isPacWeb } from "../product";
import { prepareVnc } from "./vncAccess";

export function needsNativeApp(app: Pick<InstalledApp, "kind" | "source">): boolean {
  return app.kind === "docker" && app.source !== "pac";
}

export const nativeAppMessage = () =>
  m(msg("Connect to this computer in PAC App to open this app."));

/** Tickets live 60 s on the runtime; keep a margin for the page load that spends them. */
export const WARM_OPEN_TTL_MS = 40_000;

interface WarmOpen {
  readonly locale: string;
  readonly at: number;
  readonly promise: Promise<AppOpenResponse>;
}

const warm = new WeakMap<PacApi, Map<string, WarmOpen>>();
const stopped = new WeakMap<PacApi, Set<string>>();

const keyOf = (appId: string, target?: string) => `${appId}\u0000${target ?? ""}`;

/** A manual stop revokes every outstanding ticket for this app, including document targets. */
export function discardWarmApp(api: PacApi, appId: string): void {
  // An already scheduled hover may still carry the old "running" app record.
  const blocked = stopped.get(api) ?? new Set<string>();
  blocked.add(appId);
  stopped.set(api, blocked);
  const tickets = warm.get(api);
  if (!tickets) return;
  const prefix = keyOf(appId);
  for (const key of tickets.keys()) {
    if (key.startsWith(prefix)) tickets.delete(key);
  }
}

function requestOpen(api: PacApi, appId: string, target?: string): Promise<AppOpenResponse> {
  return api.post<AppOpenResponse>(APPS.open(appId), target ? { target } : {});
}

/** Starts opening `appId` now (when not already under way) so a click soon after is instant. */
export function warmAppOpen(
  api: PacApi | null,
  app: Pick<InstalledApp, "id" | "kind" | "source" | "state"> | undefined,
  target?: string,
  now = Date.now(),
) {
  if (
    !api ||
    app?.state !== "running" ||
    stopped.get(api)?.has(app.id) ||
    (isPacWeb() && needsNativeApp(app))
  )
    return;
  const appId = app.id;
  let byKey = warm.get(api);
  if (!byKey) {
    byKey = new Map();
    warm.set(api, byKey);
  }
  const key = keyOf(appId, target);
  const existing = byKey.get(key);
  if (existing && existing.locale === getActiveLocale() && now - existing.at < WARM_OPEN_TTL_MS)
    return;
  const promise = api.post<AppOpenResponse>(APPS.open(appId), {
    warmup: true,
    ...(target ? { target } : {}),
  });
  const entry: WarmOpen = { at: now, promise, locale: getActiveLocale() };
  byKey.set(key, entry);
  // A failed warm-up is forgotten; the real open asks again and shows the error.
  promise.catch(() => {
    if (byKey.get(key) === entry) byKey.delete(key);
  });
}

function claimTicket(api: PacApi, appId: string, target: string | undefined, now: number) {
  const byKey = warm.get(api);
  const key = keyOf(appId, target);
  const existing = byKey?.get(key);
  byKey?.delete(key);
  if (existing && existing.locale === getActiveLocale() && now - existing.at < WARM_OPEN_TTL_MS)
    return existing.promise;
}

/** A parked page can spend a hover ticket, but must never start a stopped container. */
export async function preloadAppFrame(
  api: PacApi,
  appId: string,
  signal: AbortSignal,
  target?: string,
) {
  // StrictMode can dispose the first mount before a one-use ticket is needed.
  await Promise.resolve();
  signal.throwIfAborted();
  const timeout = new AbortController();
  const request = AbortSignal.any([signal, timeout.signal]);
  const deadline = window.setTimeout(() => timeout.abort(), 5_000);
  const stopped = Promise.withResolvers<never>();
  const abort = () => stopped.reject(request.reason);
  request.addEventListener("abort", abort, { once: true });
  try {
    // A claimed hover request already has its own transport and may ignore cancellation.
    const pending =
      claimTicket(api, appId, target, Date.now()) ??
      api.post<AppOpenResponse>(
        APPS.open(appId),
        { warmup: true, ...(target ? { target } : {}) },
        { signal: request },
      );
    return await Promise.race([pending, stopped.promise]);
  } finally {
    window.clearTimeout(deadline);
    request.removeEventListener("abort", abort);
  }
}

/** The open answer for a window: the warmed one when still fresh (used once), else a new request. */
export function takeAppOpen(
  api: PacApi,
  appId: string,
  target?: string,
  now = Date.now(),
): Promise<AppOpenResponse> {
  stopped.get(api)?.delete(appId);
  const existing = claimTicket(api, appId, target, now);
  if (existing) {
    return existing.catch((error: unknown) => {
      // A real click can claim the speculative request before its "not running" reply arrives.
      if (
        isPacApiError(error) &&
        error.code === "app_not_running" &&
        !stopped.get(api)?.has(appId) &&
        currentPacApi(api) === api
      )
        return requestOpen(api, appId, target);
      throw error;
    });
  }
  return requestOpen(api, appId, target);
}

/** How long the window waits between status checks while the app starts: quick first, then calmer. */
export function startingPollDelay(attempt: number): number {
  return Math.min(400 + attempt * 200, 1_500);
}

interface ComputerWarmup {
  readonly at: number;
  readonly controller: AbortController;
  readonly timeout: AbortSignal;
  pending: Promise<ComputerStatus> | null;
}

const computers = new WeakMap<PacApi, Map<string, ComputerWarmup>>();

/**
 * The pointer rests on Agent 电脑: start its virtual desktop now (idempotent on the runtime), so
 * the window that opens a moment later finds it starting or already up.
 */
export function warmComputer(
  api: PacApi | null,
  desktopIdOrNow?: string | number,
  nowArg?: number,
) {
  if (api === null) return;
  const desktopId =
    typeof desktopIdOrNow === "string" && desktopIdOrNow !== DEFAULT_COMPUTER_DESKTOP_ID
      ? desktopIdOrNow
      : undefined;
  const now = typeof desktopIdOrNow === "number" ? desktopIdOrNow : (nowArg ?? Date.now());
  // The same intent prepares either H.264 or VNC. Merely displaying an icon needs no ticket.
  prepareVnc(api, desktopId);
  let byDesktop = computers.get(api);
  if (!byDesktop) {
    byDesktop = new Map();
    computers.set(api, byDesktop);
  }
  const key = desktopId ?? DEFAULT_COMPUTER_DESKTOP_ID;
  const last = byDesktop.get(key);
  if (last && now - last.at < WARM_OPEN_TTL_MS) return;
  const controller = new AbortController();
  const timeout = AbortSignal.timeout(30_000);
  const pending = api.post<ComputerStatus>(COMPUTER.start, undefined, {
    // A guess must not take the slot of a desktop that is running.
    query: { warmup: "1", ...(desktopId ? { desktopId } : {}) },
    signal: AbortSignal.any([controller.signal, timeout]),
  });
  const start: ComputerWarmup = { at: now, controller, timeout, pending };
  byDesktop.set(key, start);
  void pending.then(
    () => {
      start.pending = null;
    },
    () => {
      if (byDesktop.get(key) === start) byDesktop.delete(key);
    },
  );
}

/** A real window may claim one in-flight start. Never replay a completed control state. */
export function takeComputerStart(api: PacApi, desktopId: string | undefined, signal: AbortSignal) {
  const start = computers.get(api)?.get(desktopId ?? DEFAULT_COMPUTER_DESKTOP_ID);
  if (!start?.pending || start.timeout.aborted || signal.aborted) return;
  const pending = start.pending;
  start.pending = null;
  const cancel = () => start.controller.abort();
  signal.addEventListener("abort", cancel, { once: true });
  return {
    timeout: start.timeout,
    pending: pending.finally(() => signal.removeEventListener("abort", cancel)),
  };
}
