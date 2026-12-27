import { COMPUTER_LINK, type PacComputerLinkState } from "@t3tools/pac-contracts";
import { useSyncExternalStore } from "react";

import type { PacApi } from "../api";
import { DEVICE_RECHECK_MS } from "./recentDeviceRead";

const TIMEOUT_MS = 15_000;
const REFRESH_TIMEOUT_MS = 25_000;

export interface VerifiedLinkSample {
  readonly api: PacApi;
  readonly signal: AbortSignal;
  readonly state: PacComputerLinkState;
}

/** Poll one cloud computer independently while its device list is visible. */
export function watchVerifiedDeviceLinks(
  readApi: () => PacApi | null,
  receive: (sample: VerifiedLinkSample | null) => void,
  options: {
    readonly refresh?: boolean;
    readonly lastCheckedAt?: () => number | null;
  } = {},
) {
  let controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let reading = false;
  let refresh = options.refresh === true;
  const read = async (signal: AbortSignal) => {
    reading = true;
    const api = readApi();
    const query = refresh ? { node: 1, refresh: 1 } : { node: 1 };
    const timeoutMs = refresh ? REFRESH_TIMEOUT_MS : TIMEOUT_MS;
    if (api) refresh = false;
    const state = await api
      ?.get<PacComputerLinkState>(COMPUTER_LINK.state, {
        query,
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      })
      .catch(() => null);
    if (signal.aborted) return;
    reading = false;
    receive(api && state ? { api, signal, state } : null);
    if (!signal.aborted && document.visibilityState === "visible") {
      timer = setTimeout(() => void read(signal), DEVICE_RECHECK_MS);
    }
  };
  const resume = () => {
    if (document.visibilityState !== "visible") return;
    const checkedAt = options.lastCheckedAt?.();
    const remaining = checkedAt == null ? 0 : DEVICE_RECHECK_MS - (Date.now() - checkedAt);
    if (remaining > 0) timer = setTimeout(() => void read(controller.signal), remaining);
    else void read(controller.signal);
  };
  const restart = () => {
    // A shared check is bounded by its own timeout and can finish across a focus change.
    if (reading && options.lastCheckedAt) return;
    reading = false;
    controller.abort();
    clearTimeout(timer);
    controller = new AbortController();
    if (!options.lastCheckedAt) receive(null);
    resume();
  };
  resume();
  document.addEventListener("visibilitychange", restart);
  const stop = () => {
    document.removeEventListener("visibilitychange", restart);
    controller.abort();
    clearTimeout(timer);
  };
  return Object.assign(stop, { isReading: () => reading });
}

export interface DeviceLinkCheck {
  readonly state: PacComputerLinkState | null;
  readonly retrying: boolean;
}

// A connection can outlive both the sidebar and Settings. Keep the last completed
// check per API client, independently of the visible views that drive polling.
function createDeviceLinkStore(api: PacApi) {
  let check: DeviceLinkCheck | null = null;
  let checkedAt: number | null = null;
  const listeners = new Set<() => void>();
  let stop: ReturnType<typeof watchVerifiedDeviceLinks> | undefined;

  function stopIfIdle() {
    if (listeners.size !== 0 || stop?.isReading()) return;
    stop?.();
    stop = undefined;
  }

  function publish(next: DeviceLinkCheck) {
    check = next;
    for (const notify of listeners) notify();
  }

  function start() {
    return watchVerifiedDeviceLinks(
      () => api,
      (sample) => {
        checkedAt = Date.now();
        publish({ state: sample?.state ?? null, retrying: false });
        stopIfIdle();
      },
      { lastCheckedAt: () => checkedAt, refresh: check?.retrying === true },
    );
  }

  function recheck(refreshAccount: boolean) {
    stop?.();
    checkedAt = null;
    if (listeners.size === 0) {
      // An update finished after leaving the page. Check again on the next visit.
      check = null;
      stop = undefined;
      return;
    }
    if (refreshAccount) publish({ state: check?.state ?? null, retrying: true });
    stop = start();
  }

  return {
    getSnapshot: () => check,
    // An explicit navigation can start the initial check before the board code
    // arrives. Only mounted views keep the polling timer alive.
    prepare() {
      stop ??= start();
      stopIfIdle();
    },
    retry: () => recheck(true),
    reload: () => recheck(false),
    subscribe(listener: () => void) {
      listeners.add(listener);
      stop ??= start();
      return () => {
        listeners.delete(listener);
        stopIfIdle();
      };
    },
  };
}

const stores = new WeakMap<PacApi, ReturnType<typeof createDeviceLinkStore>>();

export function deviceLinkStore(api: PacApi) {
  let store = stores.get(api);
  if (!store) {
    store = createDeviceLinkStore(api);
    stores.set(api, store);
  }
  return store;
}

const offlinePage = { getSnapshot: () => null, subscribe: () => () => {} };

/** A null check is pending. A completed check with a null state failed. */
export function useDeviceLinkCheck(api: PacApi | null): DeviceLinkCheck | null {
  const store = api ? deviceLinkStore(api) : offlinePage;
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

export function useVerifiedDeviceLinks(api: PacApi | null): PacComputerLinkState | null {
  return useDeviceLinkCheck(api)?.state ?? null;
}
