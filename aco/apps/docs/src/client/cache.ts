// 本机缓存：让打开文档不用等网络。
// - 文档列表、文件路径 → 文档 id：存 localStorage，首帧就能找到要打开的文档；
// - 正文（Yjs 状态）：存 IndexedDB，协同连接同步完成前先显示上次看到的内容。
// 列表与正文按当前实例和访问者分开。不能从旧的多人共用缓存回填内容。
// 仅在独立的只读预览中解码正文，协同文档始终从服务端同步。

import type { DocMeta } from "./api.js";

const device =
  document.querySelector<HTMLMetaElement>('meta[name="pac-docs-instance"]')?.content || "dev";
const viewer = document.querySelector<HTMLMetaElement>('meta[name="pac-docs-viewer"]')?.content || device;
const LIST_KEY = `pac-docs:${viewer}:docs`;
const TARGETS_KEY = `pac-docs:${viewer}:targets`;
const MAX_TARGETS = 200;
const MAX_BODIES = 40;

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

// 置顶是设备偏好，只存 ID，实际展示仍由当前用户有权查看的列表决定。
const PINS_KEY = `pac-docs:${device}:pins`;

export function cachedPins(): string[] {
  const ids = readJson<unknown>(PINS_KEY);
  return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
}

export function savePins(ids: string[]) {
  writeJson(PINS_KEY, ids);
}

export function cachedDocs(): DocMeta[] {
  const docs = readJson<DocMeta[]>(LIST_KEY);
  return Array.isArray(docs) ? docs : [];
}

export function saveDocs(docs: DocMeta[]) {
  writeJson(LIST_KEY, docs);
}

/** 文件页传来的目标（镜像里的 .md 路径等）上次解析到的文档 id。 */
export function cachedTarget(target: string): string | null {
  const id = readJson<Record<string, string>>(TARGETS_KEY)?.[target];
  return typeof id === "string" ? id : null;
}

export function saveTarget(target: string, docId: string | null) {
  const map = readJson<Record<string, string>>(TARGETS_KEY) ?? {};
  delete map[target];
  if (docId) map[target] = docId;
  const keys = Object.keys(map);
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_TARGETS))) delete map[key];
  writeJson(TARGETS_KEY, map);
}

// ---------- 正文 ----------

const DB_NAME = "pac-docs-cache";
const STORE = "bodies";
interface Body {
  key: string;
  update: Uint8Array;
  at: number;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    try {
      const open = indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => {
        const store = open.result.createObjectStore(STORE, { keyPath: "key" });
        store.createIndex("at", "at");
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => resolve(null);
      open.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

const bodyKey = (docId: string) => `${viewer}:${docId}`;

export async function cachedBody(docId: string): Promise<Uint8Array | null> {
  const database = await db();
  if (!database) return null;
  return new Promise((resolve) => {
    try {
      const request = database.transaction(STORE).objectStore(STORE).get(bodyKey(docId));
      request.onsuccess = () => {
        const body = request.result as Body | undefined;
        resolve(body?.update instanceof Uint8Array ? body.update : null);
      };
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveBody(docId: string, update: Uint8Array) {
  const database = await db();
  if (!database) return;
  try {
    const tx = database.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    store.put({ key: bodyKey(docId), update, at: Date.now() } satisfies Body);
    // 只留最近打开的若干篇
    const count = store.count();
    count.onsuccess = () => {
      let extra = count.result - MAX_BODIES;
      if (extra <= 0) return;
      const cursor = store.index("at").openCursor();
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c || extra <= 0) return;
        c.delete();
        extra--;
        c.continue();
      };
    };
  } catch {}
}
