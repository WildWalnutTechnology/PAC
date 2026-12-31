/**
 * What each computer last answered, kept so a page shows it at once the next time (while the
 * connection comes up, after a restart) and the new answer replaces it when it lands. Values live
 * in memory; the ones that may be saved also go to storage a moment later, oldest dropped first.
 * No React here: `pacCache.ts` holds the App's one cache and the hooks over it.
 */
export interface CachedValue {
  readonly data: unknown;
  /** When the computer gave this answer (ms since the epoch). */
  readonly at: number;
}

export interface CacheStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ResourceCacheOptions {
  /** Null keeps everything in memory only (storage blocked, tests). */
  readonly storage: CacheStorage | null;
  readonly now?: () => number;
  /** Runs `flush` a moment later; returns nothing. The default waits 400 ms. */
  readonly schedule?: (flush: () => void) => void;
  readonly maxEntries?: number;
  /** Budget in JSON characters for disk and, separately, measured idle answers. */
  readonly maxChars?: number;
  /** A larger answer is eligible for memory caching only. */
  readonly maxEntryChars?: number;
}

export interface ResourceCache {
  read(key: string): CachedValue | undefined;
  /** `persist: false` keeps the value for this run of the App only. */
  write(key: string, data: unknown, options?: { readonly persist?: boolean }): void;
  subscribe(key: string, listener: () => void): () => void;
  /** Saves what is waiting now (the page is going away). */
  flush(): void;
  /** Forgets everything, saved values included (sign-out). */
  clear(): void;
}

const PREFIX = "pac:cache:v1:";
const INDEX_KEY = `${PREFIX}index`;
const entryKey = (key: string) => `${PREFIX}e:${key}`;

/** key -> [at, chars] of every saved value. */
type Index = Map<string, readonly [number, number]>;

function readIndex(storage: CacheStorage): Index {
  const index: Index = new Map();
  try {
    const parsed: unknown = JSON.parse(storage.getItem(INDEX_KEY) ?? "{}");
    if (typeof parsed !== "object" || parsed === null) return index;
    for (const [key, value] of Object.entries(parsed)) {
      if (Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number") {
        index.set(key, [value[0], value[1]]);
      }
    }
  } catch {
    // Start empty if the saved index is unavailable.
  }
  return index;
}

export function createResourceCache(options: ResourceCacheOptions): ResourceCache {
  const now = options.now ?? Date.now;
  const schedule = options.schedule ?? ((flush) => void setTimeout(flush, 400));
  const maxEntries = options.maxEntries ?? 300;
  const maxChars = options.maxChars ?? 3_000_000;
  const maxEntryChars = options.maxEntryChars ?? 400_000;
  let storage = options.storage;

  const memory = new Map<string, CachedValue>();
  const listeners = new Map<string, Set<() => void>>();
  const dirty = new Set<string>();
  const sizes = new Map<string, number>();
  let idleChars = 0;
  let index: Index | null = null;
  let flushScheduled = false;

  const loadIndex = (): Index => {
    index ??= storage === null ? new Map() : readIndex(storage);
    return index;
  };

  // Reuse the serialized length we already paid for. Never stringify a private
  // or memory-only read just to estimate its size. Pinned readers don't spend
  // the idle budget and a large open folder must not evict all other pages.
  const measure = (key: string, chars: number) => {
    if (!listeners.has(key)) idleChars += chars - (sizes.get(key) ?? 0);
    if (chars) sizes.set(key, chars);
    else sizes.delete(key);
  };

  // Evict a response that cannot fit by itself before considering older pages.
  const discardOversize = (key: string) => {
    if ((sizes.get(key) ?? 0) <= maxChars || listeners.has(key)) return;
    measure(key, 0);
    memory.delete(key);
  };

  // A miss needs no entry: the index already knows what is on disk. Keep
  // subscribed snapshots stable and pending writes alive until the next flush.
  const trimMemory = (keep?: string) => {
    if ((memory.size <= maxEntries && idleChars <= maxChars) || memory.size === dirty.size) return;
    for (const key of memory.keys()) {
      if (key === keep || listeners.has(key) || dirty.has(key)) continue;
      if (memory.size <= maxEntries && !sizes.has(key)) continue;
      measure(key, 0);
      memory.delete(key);
      if (memory.size <= maxEntries && idleChars <= maxChars) break;
    }
  };

  const forget = (key: string) => {
    loadIndex().delete(key);
    try {
      // A full store can still remove entries, even if writing its index failed.
      options.storage?.removeItem(entryKey(key));
    } catch {
      // Nothing to remove from a storage that refuses.
    }
  };

  const oldestFirst = () => [...loadIndex()].sort((left, right) => left[1][0] - right[1][0]);
  const trim = () => {
    const entries = oldestFirst();
    let chars = entries.reduce((total, [, [, size]]) => total + size, 0);
    let count = entries.length;
    for (const [key, [, size]] of entries) {
      if (count <= maxEntries && chars <= maxChars) break;
      forget(key);
      count -= 1;
      chars -= size;
    }
  };

  const save = (key: string): boolean => {
    const value = memory.get(key);
    if (storage === null || value === undefined) return true;
    let text: string;
    try {
      text = JSON.stringify(value);
    } catch {
      if (loadIndex().has(key)) forget(key);
      return true;
    }
    measure(key, text.length);
    if (text.length > maxEntryChars || text.length > maxChars) {
      discardOversize(key);
      if (loadIndex().has(key)) forget(key);
      return true;
    }
    try {
      storage.setItem(entryKey(key), text);
    } catch {
      return false;
    }
    loadIndex().set(key, [value.at, text.length]);
    return true;
  };

  const flush = () => {
    flushScheduled = false;
    if (storage === null || dirty.size === 0) return;
    const keys = [...dirty];
    dirty.clear();
    let canEvict = true;
    for (const key of keys) {
      if (save(key)) continue;
      if (canEvict) {
        const saved = oldestFirst();
        for (const [old] of saved.slice(0, Math.ceil(saved.length / 2))) forget(old);
        if (save(key)) continue;
        // One response may exceed the remaining quota. Try smaller writes without evicting more.
        canEvict = false;
      }
      // A fresh session must not restore an obsolete snapshot of the failed write.
      if (loadIndex().has(key)) forget(key);
    }
    trimMemory();
    trim();
    try {
      storage.setItem(INDEX_KEY, JSON.stringify(Object.fromEntries(loadIndex())));
    } catch {
      // The values stay in memory; a storage that takes nothing is not asked again.
      storage = null;
    }
  };

  return {
    read(key) {
      const held = memory.get(key);
      if (held !== undefined) {
        if (!listeners.has(key)) {
          memory.delete(key);
          memory.set(key, held);
        }
        return held;
      }
      if (storage !== null && loadIndex().has(key)) {
        try {
          const text = storage.getItem(entryKey(key)) ?? "null";
          const parsed: unknown = JSON.parse(text);
          if (
            typeof parsed === "object" &&
            parsed !== null &&
            typeof (parsed as CachedValue).at === "number" &&
            "data" in parsed
          ) {
            const value = { data: parsed.data, at: (parsed as CachedValue).at };
            memory.set(key, value);
            measure(key, text.length);
            trimMemory(key);
            return value;
          }
        } catch {
          // A damaged value counts as not saved.
        }
      }
      return undefined;
    },

    write(key, data, writeOptions) {
      measure(key, 0);
      memory.delete(key);
      memory.set(key, { data, at: now() });
      if (writeOptions?.persist === false) {
        dirty.delete(key);
        if (loadIndex().has(key)) forget(key);
      } else if (storage !== null) {
        dirty.add(key);
        if (!flushScheduled) {
          flushScheduled = true;
          schedule(flush);
        }
      }
      trimMemory(key);
      for (const listener of listeners.get(key) ?? []) listener();
    },

    subscribe(key, listener) {
      let set = listeners.get(key);
      if (set === undefined) {
        idleChars -= sizes.get(key) ?? 0;
        set = new Set();
        listeners.set(key, set);
      }
      set.add(listener);
      return () => {
        if (!set.delete(listener)) return;
        if (set.size === 0) {
          listeners.delete(key);
          idleChars += sizes.get(key) ?? 0;
          discardOversize(key);
          trimMemory();
        }
      };
    },

    flush,

    clear() {
      dirty.clear();
      for (const key of loadIndex().keys()) forget(key);
      try {
        options.storage?.removeItem(INDEX_KEY);
      } catch {
        // Same as in `forget`.
      }
      index = new Map();
      const held = [...memory.keys()];
      memory.clear();
      sizes.clear();
      idleChars = 0;
      for (const key of held) for (const listener of listeners.get(key) ?? []) listener();
    },
  };
}
