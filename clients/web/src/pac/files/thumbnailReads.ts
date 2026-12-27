import type { PacApi } from "../api";
import { clientId, currentPacApi } from "../cache/pacCache";

type Listener = (value: string | null, error: string | null) => void;
interface Thumbnail {
  value: string | null;
  /** Only object URLs allocated here can be revoked. Plain text may itself start with "blob:". */
  blobBytes: number | null;
}
interface Readers {
  listeners: Set<Listener>;
  loading: AbortController | null;
  saved: Thumbnail | undefined;
}

// ACO can serve the original image (up to 4 MiB) if no thumbnail tool is installed.
// Limit idle blobs as well as the number of entries. Never revoke a displayed image.
const active = new Map<string, Readers>();
const idle = new Map<string, Thumbnail>();
const MAX_IDLE_BLOB_BYTES = 16 * 1024 * 1024;
let idleBytes = 0;

export function cachedThumbnail(api: PacApi, resource: string) {
  const key = `${clientId(api)}|${resource}`;
  return (active.get(key)?.saved ?? idle.get(key))?.value;
}

function release(key: string, readers: Readers) {
  if (readers.listeners.size || active.get(key) !== readers) return;
  active.delete(key);
  readers.loading?.abort();
  const { saved } = readers;
  if (!saved) return;
  idle.set(key, saved);
  idleBytes += saved.blobBytes ?? 0;
  while (idle.size > 300 || idleBytes > MAX_IDLE_BLOB_BYTES) {
    const oldest = idle.entries().next().value;
    if (!oldest) break;
    const [oldKey, entry] = oldest;
    idle.delete(oldKey);
    if (entry.blobBytes !== null && entry.value) {
      idleBytes -= entry.blobBytes;
      URL.revokeObjectURL(entry.value);
    }
  }
}

/** Tiles and preview panels share one read per client and revision. The last
 * reader cancels unfinished work or returns a completed result to the idle cache. */
export function watchThumbnail(
  api: PacApi,
  resource: string,
  read: (signal: AbortSignal) => Promise<Blob | string | null>,
  notify: Listener,
) {
  const key = `${clientId(api)}|${resource}`;
  let readers = active.get(key);
  if (!readers) {
    const saved = idle.get(key);
    if (saved) {
      idle.delete(key);
      idleBytes -= saved.blobBytes ?? 0;
    }
    readers = { listeners: new Set(), loading: null, saved };
    active.set(key, readers);
  }
  const { listeners, saved } = readers;
  listeners.add(notify);
  if (saved) {
    notify(saved.value, null);
  } else if (!readers.loading) {
    const controller = new AbortController();
    readers.loading = controller;
    const finish = (value: Blob | string | null, error: string | null) => {
      readers.loading = null;
      if (!listeners.size || controller.signal.aborted || currentPacApi(api) !== api) return;
      if (error === null) {
        readers.saved =
          value instanceof Blob
            ? { value: URL.createObjectURL(value), blobBytes: value.size }
            : { value, blobBytes: null };
      }
      for (const listener of listeners) listener(readers.saved?.value ?? null, error);
    };
    void read(controller.signal).then(
      (value) => finish(value, null),
      (error: unknown) => finish(null, error instanceof Error ? error.message : String(error)),
    );
  }
  return () => {
    listeners.delete(notify);
    // A single React commit can detach and reattach readers of the same file.
    if (!listeners.size) queueMicrotask(() => release(key, readers));
  };
}
