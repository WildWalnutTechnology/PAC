/**
 * The App's one cache of what its computers last answered, and the hooks pages read through.
 * A read shows the saved answer at once and asks the computer again; `usePacBusy()` says that
 * something is being asked, which the page frame draws as the thin light along its top edge.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { subscribePacSnapshot, readPacSnapshot } from "../account/pacAccountStore";
import { isPacApiError, isSpacePath, PacApiError, type PacApi, type PacQuery } from "../api";
import { createResourceCache, type CachedValue, type CacheStorage } from "./resourceCache";
import { chatImages } from "./chatImages";

function browserStorage(): CacheStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export const pacCache = createResourceCache({ storage: browserStorage() });

/** Briefly share a page's first read with the rail and with quick return visits. */
export const PAC_NAVIGATION_REUSE_MS = 8_000;
const pendingGets = new Map<string, Promise<unknown>>();

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => pacCache.flush());
  // What a computer answered belongs to the account that asked: signing out forgets it.
  subscribePacSnapshot(() => {
    const snapshot = readPacSnapshot();
    if (snapshot?.account.status === "signed-out") {
      pendingGets.clear();
      pacCache.clear();
      void chatImages.clear().catch(() => {});
    }
  });
}

/** The cache key of one read: which computer, which request. */
export const pacCacheKey = (scope: string, request: string): string => `${scope}|${request}`;

const noSubscription = () => () => undefined;
const nothing = () => undefined;

/** The saved answer under `key`, re-rendering when it is replaced. Null reads nothing. */
export function usePacCached<T>(key: string | null): { data: T; at: number } | undefined {
  const value = useSyncExternalStore<CachedValue | undefined>(
    key === null ? noSubscription : (listener) => pacCache.subscribe(key, listener),
    key === null ? nothing : () => pacCache.read(key),
    nothing,
  );
  return value as { data: T; at: number } | undefined;
}

// Requests in flight, shown only when they take long enough to notice and kept a moment after
// the last one so back-to-back reads draw one light, not a flicker.
const SHOW_AFTER_MS = 250;
const KEEP_FOR_MS = 400;
let inFlight = 0;
let busy = false;
let showTimer: ReturnType<typeof setTimeout> | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;
const busyListeners = new Set<() => void>();

function setBusy(next: boolean) {
  if (busy === next) return;
  busy = next;
  for (const listener of busyListeners) listener();
}

/** Counts a read until it settles or the view waiting for it goes away. */
export function trackPacLoad<T>(promise: Promise<T>, visit?: AbortSignal): Promise<T> {
  inFlight += 1;
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  if (!busy && showTimer === null) {
    showTimer = setTimeout(() => {
      showTimer = null;
      setBusy(true);
    }, SHOW_AFTER_MS);
  }
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    visit?.removeEventListener("abort", done);
    inFlight -= 1;
    if (inFlight > 0) return;
    if (showTimer !== null) {
      clearTimeout(showTimer);
      showTimer = null;
    }
    if (busy && hideTimer === null) {
      hideTimer = setTimeout(() => {
        hideTimer = null;
        setBusy(false);
      }, KEEP_FOR_MS);
    }
  };
  visit?.addEventListener("abort", done);
  promise.then(done, done);
  return promise;
}

const subscribeBusy = (listener: () => void) => {
  busyListeners.add(listener);
  return () => void busyListeners.delete(listener);
};
const readBusy = () => busy;

/** True while a read from a computer has been running long enough to show. */
export function usePacBusy(): boolean {
  return useSyncExternalStore(subscribeBusy, readBusy, () => false);
}

const apiScopes = new WeakMap<PacApi, { scope: string; current: () => PacApi | null }>();

/** Names the computer `api` talks to, so reads through it are saved under that computer. */
export function bindPacApiScope(
  api: PacApi,
  scope: string,
  current: () => PacApi | null = () => api,
): void {
  apiScopes.set(api, { scope, current });
}

export const pacApiScope = (api: PacApi | null): string | null =>
  api === null ? null : (apiScopes.get(api)?.scope ?? null);

/** Follow-up reads can outlive a view. Never move a mutation onto another lease. */
export function currentPacApi(api: PacApi): PacApi | null {
  const binding = apiScopes.get(api);
  return binding ? binding.current() : api;
}

const clientIds = new WeakMap<PacApi, number>();
let nextClientId = 0;

/** Tells one client from another, so a new connection to the same computer loads again. */
export function clientId(api: PacApi): number {
  let id = clientIds.get(api);
  if (id === undefined) {
    nextClientId += 1;
    id = nextClientId;
    clientIds.set(api, id);
  }
  return id;
}

export interface CachedRead<T> {
  /** The newest answer: this load's, or the saved one while it runs or cannot run. */
  readonly data: T | undefined;
  /** Why the last load failed. Opt into retaining refresh errors while an older answer stays visible. */
  readonly error: PacApiError | null;
  /** The last load's failure, kept while the next load runs. */
  readonly lastError: PacApiError | null;
  /** A load is running. */
  readonly loading: boolean;
  /** A load is running over an answer that is already on screen. */
  readonly refreshing: boolean;
  /** When the computer gave `data`; null when there is none or it is not kept. */
  readonly updatedAt: number | null;
  readonly reload: () => void;
}

// A persisted answer or one from a previous connection never suppresses a live read.
const readOwners = new WeakMap<CachedValue, number>();

function remainingReuseMs(value: CachedValue, id: number, reuseMs: number) {
  if (readOwners.get(value) !== id) return 0;
  const age = Date.now() - value.at;
  return age >= 0 && age < reuseMs ? reuseMs - age : 0;
}

/** Follow-up work must not use a stale answer after a failed or superseded prefetch. */
export function reusablePacRead<T>(
  api: PacApi,
  scope: string,
  path: string,
  query: PacQuery,
): T | undefined {
  const saved = pacCache.read(pacCacheKey(scope, pacReadName(path, query)));
  return saved && remainingReuseMs(saved, clientId(api), PAC_NAVIGATION_REUSE_MS) > 0
    ? (saved.data as T)
    : undefined;
}

/** Only opted-in GETs survive navigation. The transport timeout belongs to the
 * shared request, while each view can still discard its own result on unmount. */
function sharedGet<T>(
  api: PacApi,
  cacheKey: string,
  path: string,
  options: {
    query: PacQuery;
    reuseMs: number;
    reload: boolean;
    persist: boolean;
    timeoutMs: number | undefined;
    onReuse?: (value: CachedValue, remainingMs: number) => void;
  },
): Promise<T> {
  const { query, reuseMs, reload, persist, timeoutMs = 15_000 } = options;
  const id = clientId(api);
  const key = JSON.stringify([id, cacheKey]);
  const pending = pendingGets.get(key);
  if (!reload && pending) return pending as Promise<T>;
  const previous = pacCache.read(cacheKey);
  if (previous && readOwners.get(previous) === id) {
    const remaining = reload ? 0 : remainingReuseMs(previous, id, reuseMs);
    if (remaining > 0) {
      options.onReuse?.(previous, remaining);
      return Promise.resolve(previous.data as T);
    }
    readOwners.delete(previous);
  }
  const load = api
    .get<T>(path, { query, signal: AbortSignal.timeout(timeoutMs) })
    .then((data) => {
      if (
        pendingGets.get(key) === load &&
        currentPacApi(api) === api &&
        pacCache.read(cacheKey) === previous
      ) {
        pacCache.write(cacheKey, data, { persist });
        const saved = pacCache.read(cacheKey);
        if (saved) readOwners.set(saved, id);
      }
      return data;
    })
    .finally(() => {
      if (pendingGets.get(key) === load) pendingGets.delete(key);
    });
  pendingGets.set(key, load);
  return load;
}

export interface CachedReadInput {
  /** Null while the computer is not connected: the saved answer shows, nothing is asked. */
  readonly api: PacApi | null;
  /** The computer the answer belongs to; null keeps it for this component only. */
  readonly scope: string | null;
  readonly method?: "GET" | "POST";
  /** Null reads nothing. */
  readonly path: string | null;
  readonly query?: PacQuery | undefined;
  /** POST body; null reads nothing. */
  readonly body?: unknown;
  /** False keeps the answer out of storage (secrets, one-off answers). */
  readonly persist?: boolean;
  /** Keep a failed refresh visible until the computer confirms new data, even across retries. */
  readonly reportRefreshErrors?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
  /** Reuse recent GETs on this connection when revisiting. Explicit reload always reads. */
  readonly reuseMs?: number | undefined;
  /** Catch changes missed while away if the reused listing is still on screen at expiry. */
  readonly revalidateOnReuse?: boolean | undefined;
}

interface Settled<T> {
  readonly target: string;
  readonly request: string;
  readonly data: T | undefined;
  readonly error: PacApiError | null;
}

/**
 * Reads one route and keeps the answer in the cache: the saved answer is `data` from the first
 * render, a load runs when the computer, route or parameters change and on `reload()`, and its
 * answer replaces the saved one for every component that reads the same thing.
 */
export function usePacCachedRead<T>(input: CachedReadInput): CachedRead<T> {
  const { api, scope, path, timeoutMs, reuseMs, revalidateOnReuse } = input;
  const method = input.method ?? "GET";
  const space = path !== null && isSpacePath(path);
  const persist = !space && (input.persist ?? true);
  const paramsKey = JSON.stringify(method === "POST" ? (input.body ?? null) : (input.query ?? {}));
  const active = path !== null && (method === "GET" || paramsKey !== "null");
  const what = active ? `${method} ${path}|${paramsKey}` : null;
  const cacheKey = scope === null || what === null ? null : pacCacheKey(scope, what);
  const target = api === null || what === null ? null : `${clientId(api)}|${cacheKey ?? what}`;
  const [generation, setGeneration] = useState(0);
  const handledGeneration = useRef(0);
  const request = target === null ? null : `${target}#${generation}`;
  const cached = usePacCached<T>(cacheKey);
  const shared = method === "GET" && cacheKey !== null && reuseMs !== undefined && reuseMs > 0;
  // A quick return is already settled on the first frame. Persisted or superseded
  // answers still show as refreshing until this connection has confirmed them.
  const [settled, setSettled] = useState<Settled<T> | null>(() =>
    shared &&
    api &&
    cached &&
    target &&
    request &&
    remainingReuseMs(cached, clientId(api), reuseMs) > 0
      ? { target, request, data: undefined, error: null }
      : null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads from the computer's PAC runtime, an external system
  useEffect(() => {
    // Consume a reload once. Subsequent navigation can still reuse the new page's warm read.
    const reload = generation !== handledGeneration.current;
    handledGeneration.current = generation;
    if (api === null || path === null || target === null || request === null) return;
    const controller = new AbortController();
    let refresh: ReturnType<typeof setTimeout> | undefined;
    // A timeout is a failed read. Unmounting simply discards the result.
    let reused = false;
    const previous = space && cacheKey ? pacCache.read(cacheKey) : undefined;
    const signal =
      shared || timeoutMs === undefined
        ? controller.signal
        : AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
    const load = shared
      ? sharedGet<T>(api, cacheKey, path, {
          query: JSON.parse(paramsKey) as PacQuery,
          reuseMs,
          reload,
          persist,
          timeoutMs,
          onReuse: (value, remainingMs) => {
            reused = true;
            if (!revalidateOnReuse) return;
            refresh = setTimeout(() => {
              if (currentPacApi(api) === api && pacCache.read(cacheKey) === value) {
                setGeneration((current) => current + 1);
              }
            }, remainingMs);
          },
        })
      : method === "POST"
        ? api.post<T>(path, JSON.parse(paramsKey), { signal })
        : api.get<T>(path, { query: JSON.parse(paramsKey) as PacQuery, signal });
    const result = reused ? load : trackPacLoad(load, controller.signal);
    result.then(
      (data) => {
        if (controller.signal.aborted || currentPacApi(api) !== api) return;
        if (!shared && cacheKey !== null) pacCache.write(cacheKey, data, { persist });
        // A subscribed cache entry is already pinned. Retaining another copy here
        // would keep superseded answers alive after another view refreshes or clears it.
        const local = cacheKey === null ? data : undefined;
        setSettled((current) =>
          reused && current?.request === request && !current.error
            ? current
            : { target, request, data: local, error: null },
        );
      },
      (error: unknown) => {
        if (controller.signal.aborted || currentPacApi(api) !== api) return;
        if (
          space &&
          cacheKey &&
          pacCache.read(cacheKey) === previous &&
          isPacApiError(error) &&
          (error.status === 401 || error.status === 403 || error.status === 404)
        )
          pacCache.write(cacheKey, undefined, { persist: false });
        setSettled((current) => ({
          target,
          request,
          data: current?.target === target ? current.data : undefined,
          error: isPacApiError(error)
            ? error
            : new PacApiError({ kind: "network", message: String(error), cause: error }),
        }));
      },
    );
    return () => {
      clearTimeout(refresh);
      controller.abort();
    };
  }, [
    api,
    path,
    method,
    paramsKey,
    target,
    request,
    cacheKey,
    persist,
    timeoutMs,
    reuseMs,
    revalidateOnReuse,
    generation,
    space,
    shared,
  ]);

  const own = settled !== null && settled.target === target ? settled : null;
  const data = cached !== undefined ? cached.data : own?.data;
  const loading = request !== null && own?.request !== request;
  // With a saved answer on screen, a load that got no answer at all is not worth replacing it.
  const failure = own?.error ?? null;
  const lastError =
    failure !== null && failure.kind === "network" && data !== undefined ? null : failure;
  return {
    data,
    error: input.reportRefreshErrors && data !== undefined ? failure : loading ? null : lastError,
    lastError,
    loading,
    refreshing: loading && data !== undefined,
    updatedAt: cached?.at ?? null,
    reload: () => setGeneration((value) => value + 1),
  };
}

/** The cache's name for a GET, as `usePacCachedRead` builds it. */
export const pacReadName = (path: string, query: PacQuery = {}): string =>
  `GET ${path}|${JSON.stringify(query)}`;

/** A settings change or explicit measurement supersedes the ordinary GET, including
 * any answer still on the way. Keep its last value for offline display only. */
export function invalidatePacRead(api: PacApi | null, path: string, query?: PacQuery): void {
  const scope = pacApiScope(api);
  if (!api || scope === null || currentPacApi(api) !== api) return;
  const key = pacCacheKey(scope, pacReadName(path, query));
  pendingGets.delete(JSON.stringify([clientId(api), key]));
  const previous = pacCache.read(key);
  if (previous && readOwners.get(previous) === clientId(api)) readOwners.delete(previous);
}

/**
 * Reads `GET path` ahead of the page that will show it and saves the answer under `scope`, the
 * computer's environment id. A failure saves nothing; the page asks again when it opens.
 */
export async function prefetchPacRead(
  api: PacApi,
  scope: string,
  path: string,
  query: PacQuery = {},
  options: {
    readonly persist?: boolean;
    readonly reuseMs?: number;
    readonly timeoutMs?: number;
    /** Do not keep permission-sensitive membership after a failed refresh. */
    readonly clearOnError?: boolean;
  } = {},
): Promise<void> {
  const key = pacCacheKey(scope, pacReadName(path, query));
  const space = isSpacePath(path);
  const previous = options.clearOnError || space ? pacCache.read(key) : undefined;
  try {
    if (options.reuseMs !== undefined) {
      await sharedGet(api, key, path, {
        query,
        reuseMs: options.reuseMs,
        reload: false,
        persist: !space && (options.persist ?? true),
        timeoutMs: options.timeoutMs,
      });
      return;
    }
    const data = await api.get<unknown>(path, { query });
    if (currentPacApi(api) === api) pacCache.write(key, data, space ? { persist: false } : options);
  } catch {
    if (
      (space || options.clearOnError) &&
      currentPacApi(api) === api &&
      pacCache.read(key) === previous
    )
      pacCache.write(key, undefined, { persist: false });
  }
}
