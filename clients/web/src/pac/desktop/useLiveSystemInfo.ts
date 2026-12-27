import { SYSTEM, type PacSystemInfo } from "@t3tools/pac-contracts";
import { useSyncExternalStore } from "react";

import type { PacApi } from "../api";
import { useDocumentVisible } from "../useDocumentVisible";
import { rememberDesktopWidget } from "./desktopPreview";

const REFRESH_MS = 5_000;

// CPU is measured between samples. The rail and desktop widget must not race
// each other for a second, near-zero interval on the same connection.
function createSystemFeed(api: PacApi) {
  const listeners = new Set<() => void>();
  let latest: PacSystemInfo | null = null;
  let due = 0;
  let timer: number | undefined;
  let current: AbortController | undefined;

  async function read() {
    const controller = new AbortController();
    current = controller;
    const sample = await api
      .get<PacSystemInfo>(SYSTEM.info, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      })
      .catch(() => null);
    if (controller.signal.aborted) return;
    current = undefined;
    latest = sample;
    if (sample) rememberDesktopWidget(api, SYSTEM.info, sample);
    due = Date.now() + REFRESH_MS;
    timer = window.setTimeout(read, REFRESH_MS);
    for (const notify of listeners) notify();
  }

  return {
    // React reads the snapshot before subscribing again after a long pause.
    getSnapshot: () => (listeners.size === 0 && Date.now() >= due ? null : latest),
    subscribe(notify: () => void) {
      listeners.add(notify);
      if (listeners.size === 1) {
        const remaining = due - Date.now();
        if (remaining > 0 && remaining <= REFRESH_MS) {
          timer = window.setTimeout(read, remaining);
        } else {
          latest = null;
          void read();
        }
      }
      return () => {
        listeners.delete(notify);
        if (listeners.size !== 0) return;
        window.clearTimeout(timer);
        current?.abort();
      };
    },
  };
}

// A new prepared connection gets its own API, even when reconnecting to the same host.
const feeds = new WeakMap<PacApi, ReturnType<typeof createSystemFeed>>();
const inactive = { subscribe: () => () => {}, getSnapshot: () => null };

function systemFeed(api: PacApi) {
  const existing = feeds.get(api);
  if (existing) return existing;
  const feed = createSystemFeed(api);
  feeds.set(api, feed);
  return feed;
}

export function useLiveSystemInfo(api: PacApi | null) {
  const visible = useDocumentVisible();
  const feed = api && visible ? systemFeed(api) : inactive;
  return useSyncExternalStore(feed.subscribe, feed.getSnapshot);
}
