import { useSyncExternalStore } from "react";
export { homeAvatarSpec as avatarOf } from "@pac/mascot";
import { PacApiError, type PacApi } from "../api";
import { invalidateBotSession, openBotSession } from "./botSession";

export interface Activity {
  projectId?: string;
  pinned?: boolean;
  private?: boolean;
  outside?: boolean;
  routineRunId?: string;
  quiet?: boolean;
  hidden?: boolean;
  botApi?: boolean;
  unread?: boolean;
  threadId?: string;
  activity?: string;
  busy?: boolean;
  archivedAt?: number;
  title?: string;
  updatedAt?: number;
  createdAt?: number;
  closedBy?: { at: number };
  openedBy?: { helper?: boolean };
  usage?: { turns: number };
  shared?: boolean;
  sharedChat?: boolean;
}
export interface HomeActivity extends Activity {
  id: string;
  mainThreadId?: string;
  name: string;
  projects?: { id: string; name: string }[];
  archived?: boolean;
  color?: string;
  mascotBody?: string;
  mascotMaterial?: string | null;
  mascotBodyColor?: string | null;
  tasks?: Activity[];
}

// Keep a connected stream warm briefly across phone tab/route switches so
// returning to BOTS or Home renders instantly without re-opening SSE every time.
const IDLE_DISPOSE_MS = 15_000;
const REFRESH_DEBOUNCE_MS = 3_000;
const retryDelay = 30_000;
const retryAt = new WeakMap<PacApi, number>();
// Only hold the session path for the lifetime of its subscription. Views share a
// single event stream per computer. Full bot records never enter a view or cache.
function subscribeHomeBots(api: PacApi, update: ActivityListener) {
  const controller = new AbortController();
  const signal = controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;
  let pending = false;
  let refreshing = false;
  let path = "";
  let lastRefreshAt = 0;
  let lastBots: HomeActivity[] | null = null;
  const emit: ActivityListener = (bots, reconnecting) => {
    lastBots = bots;
    update(bots, reconnecting);
  };
  const retry = (cause?: unknown) => {
    stop?.();
    stop = undefined;
    path = "";
    pending = false;
    if (signal.aborted) return;
    clearTimeout(timer);
    emit(
      null,
      cause instanceof PacApiError && (cause.kind === "network" || (cause.status ?? 0) >= 500),
    );
    timer = setTimeout(() => void connect(), retryDelay);
  };
  const refresh = async () => {
    if (signal.aborted || refreshing) return;
    pending = false;
    refreshing = true;
    const requestedPath = path;
    try {
      const result = await api.get<{ bots: HomeActivity[] }>(requestedPath + "api/bots", {
        query: { messages: 0 },
        signal,
      });
      if (!signal.aborted && path === requestedPath) {
        lastRefreshAt = performance.now();
        emit(result.bots);
      }
    } catch (cause) {
      if (path === requestedPath) retry(cause);
      return;
    } finally {
      refreshing = false;
    }
    if (pending) {
      pending = false;
      schedule();
    }
  };
  const schedule = () => {
    if (pending || signal.aborted) return;
    pending = true;
    if (refreshing) return;
    timer = setTimeout(() => void refresh(), 250);
  };
  const connect = async () => {
    const remaining = (retryAt.get(api) ?? 0) - performance.now();
    if (remaining > 0) {
      timer = setTimeout(() => void connect(), Math.ceil(remaining));
      return;
    }
    try {
      const opened = await openBotSession(api, signal);
      if (signal.aborted) return;
      if (!/^\/pac\/omb\/~s\/[\w-]+\/$/.test(opened.path)) return retry();
      path = opened.path;
      pending = false;
      stop = api.subscribe(
        path + "api/events",
        {
          onOpen: () => {
            if (!refreshing) schedule();
          },
          onEvent: ({ data }) => {
            if (
              data &&
              typeof data === "object" &&
              "kind" in data &&
              (data.kind === "bot" || data.kind === "bot.deleted" || data.kind === "thread.deleted")
            )
              schedule();
          },
          onDisconnect: () => {
            if (!signal.aborted) emit(null, true);
          },
          onError: (e) => {
            if (e.status === 403) emit(null);
            if (e.status === 401) {
              invalidateBotSession(api);
              retry();
            }
          },
        },
        { signal, query: { screens: "off" } },
      );
      // Obtain the first projection immediately. Only subsequent bursts need coalescing.
      clearTimeout(timer);
      void refresh();
    } catch (cause) {

      retry(cause);
    }
  };
  void connect();
  return {
    latest: () => lastBots,
    isWarm: () => Boolean(path && stop && lastBots !== null),
    refresh() {
      if (path && stop && performance.now() - lastRefreshAt >= REFRESH_DEBOUNCE_MS) schedule();
    },
    dispose() {
      controller.abort();
      stop?.();
      clearTimeout(timer);
    },
  };
}

type ActivityListener = (bots: HomeActivity[] | null, reconnecting?: boolean) => void;
const feeds = new WeakMap<
  PacApi,
  {
    listeners: Set<ActivityListener>;
    stream: ReturnType<typeof subscribeHomeBots>;
    idleTimer: ReturnType<typeof setTimeout> | undefined;
  }
>();

// Today and the Dock are mounted together. Share the event stream but retain
// only the projections of mounted views (the Dock never stores thread titles).
function watchActivity(api: PacApi, listener: ActivityListener) {
  let feed = feeds.get(api);
  if (!feed) {
    const listeners = new Set([listener]);
    const stream = subscribeHomeBots(api, (bots, reconnecting) => {
      for (const emit of listeners) emit(bots, reconnecting);
    });
    feed = { listeners, stream, idleTimer: undefined };
    feeds.set(api, feed);
  } else {
    if (feed.idleTimer !== undefined) {
      clearTimeout(feed.idleTimer);
      feed.idleTimer = undefined;
    }
    feed.listeners.add(listener);
    const cached = feed.stream.latest();
    if (cached !== null) listener(cached);
    feed.stream.refresh();
  }
  return () => {
    feed.listeners.delete(listener);
    if (!feed.listeners.size) {
      if (feed.stream.isWarm()) {
        feed.idleTimer = setTimeout(() => {
          feed.idleTimer = undefined;
          if (!feed.listeners.size && feeds.get(api) === feed) {
            feed.stream.dispose();
            feeds.delete(api);
          }
        }, IDLE_DISPOSE_MS);
      } else {
        feed.stream.dispose();
        feeds.delete(api);
      }
    }
  };
}

export function createBotActivityHook<T>(project: (bots: readonly HomeActivity[]) => T) {
  const create = (api: PacApi) => {
    const listeners = new Set<() => void>();
    let value: T | null = null;
    let dispose: (() => void) | undefined;
    // Keep only this mounted view's projection through a transient outage.
    // A revoked session or the last unsubscribe always drops it.
    let last: T | null = null;
    const update: ActivityListener = (bots, reconnecting) => {
      value = bots ? project(bots) : null;
      if (!reconnecting) last = value;
      for (const notify of listeners) notify();
    };
    return {
      snapshot: () => value,
      remembered: () => last,
      subscribe(listener: () => void) {
        listeners.add(listener);
        dispose ??= watchActivity(api, update);
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0) {
            dispose?.();
            dispose = undefined;
            value = null;
            last = null;
          }
        };
      },
    };
  };
  const stores = new WeakMap<PacApi, ReturnType<typeof create>>();
  const empty = () => null;
  const inactive = () => () => {};
  return function useBotActivity(api: PacApi | null, remember = false) {
    let store = api ? stores.get(api) : undefined;
    if (api && !store) {
      store = create(api);
      stores.set(api, store);
    }
    return useSyncExternalStore(
      store?.subscribe ?? inactive,
      (remember ? store?.remembered : store?.snapshot) ?? empty,
      empty,
    );
  };
}
