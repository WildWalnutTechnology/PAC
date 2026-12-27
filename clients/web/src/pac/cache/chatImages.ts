import { claimChatImage } from "./chatImageUrls";

const DATABASE = "pac-chat-images-v1";
const STORE = "images";
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const DISK_BUDGET = 128 * 1024 * 1024;
const MEMORY_BUDGET = 32 * 1024 * 1024;

type ImageEntry = {
  key: string;
  version: string;
  mutation: string | null;
  // The original on-disk format stored a data URL. Read those entries in place.
  src?: string;
  blob?: Blob;
  dimensions?: { width: number; height: number };
  size: number;
  saved: number;
};

let database: Promise<IDBDatabase> | undefined;
function openDatabase() {
  if (!database) {
    database = new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(DATABASE, 1);
      open.onupgradeneeded = () => {
        open.result
          .createObjectStore(STORE, { keyPath: "key" })
          .createIndex("age", ["saved", "size"]);
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    }).catch((error: unknown) => {
      database = undefined;
      throw error;
    });
  }
  return database;
}

async function readImage(key: string): Promise<ImageEntry | undefined> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const read = db.transaction(STORE).objectStore(STORE).get(key);
    read.onsuccess = () => resolve(read.result);
    read.onerror = () => reject(read.error);
  });
}

function writeImage(db: IDBDatabase, entry: ImageEntry) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    const images = tx.objectStore(STORE);
    images.put(entry);
    // Read only index keys to trim the oldest images without loading their bytes.
    const scan = images.index("age").openKeyCursor(null, "prev");
    let total = 0;
    scan.onsuccess = () => {
      const cursor = scan.result;
      if (!cursor) return;
      const [, size] = cursor.key as [number, number];
      total += size;
      if (total > DISK_BUDGET) images.delete(cursor.primaryKey);
      cursor.continue();
    };
  });
}

export function createChatImageCache() {
  const memory = new Map<
    string,
    { entry: ImageEntry; lease: ReturnType<typeof claimChatImage> | undefined }
  >();
  const pending = new Map<string, Promise<ImageEntry | undefined>>();
  const newestRequest = new Map<string, string>();
  let used = 0;
  let generation = 0;

  function remember(entry: ImageEntry) {
    const previous = memory.get(entry.key);
    if (previous?.entry === entry) return;
    const lease = entry.blob ? claimChatImage(entry.blob) : undefined;
    previous?.lease?.release();
    used -= previous?.entry.size ?? 0;
    memory.delete(entry.key);
    memory.set(entry.key, { entry, lease });
    used += entry.size;
    for (const [key, oldest] of memory) {
      if (used <= MEMORY_BUDGET) break;
      used -= oldest.entry.size;
      oldest.lease?.release();
      memory.delete(key);
    }
  }

  return {
    peek(key: string) {
      return memory.get(key)?.entry;
    },
    load(key: string, version: string | null, mutation: string | null, url: string | null) {
      const id = JSON.stringify([key, version, version === null ? mutation : null]);
      const existing = pending.get(id);
      if (existing) return existing;
      const started = generation;
      if (version !== null) newestRequest.set(key, id);
      function publish(entry: ImageEntry, persist: boolean) {
        if (started !== generation || (version !== null && newestRequest.get(key) !== id)) return;
        if (version === null && memory.has(key)) return;
        remember(entry);
        // A full disk or unavailable storage must never delay or prevent display.
        if (persist)
          void openDatabase()
            .then((db) =>
              started === generation && memory.get(key)?.entry === entry
                ? writeImage(db, entry)
                : undefined,
            )
            .catch(() => {});
      }
      const task = (async () => {
        const saved = memory.get(key)?.entry ?? (await readImage(key).catch(() => undefined));
        if (started !== generation) return;
        if (saved && (version === null ? saved.mutation === mutation : saved.version === version)) {
          const entry = saved.mutation === mutation ? saved : { ...saved, mutation };
          publish(entry, entry !== saved);
          return entry;
        }
        if (!url || version === null) return;
        const response = await fetch(url);
        if (!response.ok) return;
        if (
          !/^image\/(png|jpeg|webp|gif|avif|bmp|x-icon)(?:;|$)/i.test(
            response.headers.get("content-type") ?? "",
          ) ||
          Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES
        ) {
          await response.body?.cancel();
          return;
        }
        const blob = await response.blob();
        if (blob.size === 0 || blob.size > MAX_IMAGE_BYTES) return;
        const lease = claimChatImage(blob);
        try {
          const image = new Image();
          image.decoding = "async";
          image.src = lease.src;
          await image.decode();
          if (started !== generation) return;
          const entry: ImageEntry = {
            key,
            version,
            mutation,
            blob,
            saved: Date.now(),
            size: blob.size,
            dimensions: { width: image.naturalWidth, height: image.naturalHeight },
          };
          publish(entry, true);
          return entry;
        } finally {
          lease.release();
        }
      })().finally(() => {
        if (pending.get(id) === task) pending.delete(id);
        if (newestRequest.get(key) === id) newestRequest.delete(key);
      });
      pending.set(id, task);
      return task;
    },
    async clear() {
      generation++;
      for (const { lease } of memory.values()) lease?.release();
      memory.clear();
      used = 0;
      pending.clear();
      newestRequest.clear();
      const db = await openDatabase();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    },
  };
}

export const chatImages = createChatImageCache();
