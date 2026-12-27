import { ui } from "./i18n";
import type { Op, Visitor } from "./types";

export type LocalRecord = { at: number; reason: string; ops: Op[]; label?: string };

const DB_NAME = "pac-sheets-edits";
const STORE = "pending";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error(ui("本地存储正被占用")));
  });
}

function transact<T extends IDBRequest>(db: IDBDatabase, mode: IDBTransactionMode, operation: (s: IDBObjectStore) => T): Promise<T["result"]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = operation(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error ?? new Error(ui("无法写入本机")));
  });
}

// 同源的不同 PAC 工作区及账号各自恢复。网关路径只参与摘要，不把会话地址存进备份。
async function prefixFor(id: string, visitor: Visitor | null) {
  const actor = [visitor?.kind, visitor?.id || visitor?.label];
  const prefix = "pac-sheets-pending-" + id + ":";
  const bytes = new TextEncoder().encode(JSON.stringify([new URL(".", document.baseURI).pathname, actor]));
  if (!crypto.subtle) {
    // 非安全上下文没有 SubtleCrypto。用路径和账号的指纹区分同源工作区，不保存原始路径。
    let hash = 0xcbf29ce484222325n;
    for (const byte of bytes) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
    return prefix + hash.toString(16) + ":";
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return prefix + Array.from(digest, (v) => v.toString(16).padStart(2, "0")).join("") + ":";
}

// 同时打开同一份表时，每个标签页只重放自己的待保存编辑。重开时可以接管已关闭窗口的队列。
const randomId = () => crypto.getRandomValues(new Uint32Array(4)).join("-");
type Release = () => void;

async function acquire(key: string): Promise<Release | null> {
  return new Promise((resolve, reject) => {
    navigator.locks.request(key, { ifAvailable: true }, (lock) => {
      if (!lock) return resolve(null);
      return new Promise<void>((release) => resolve(release));
    }).catch(reject);
  });
}

// 缺少 Web Locks 的内嵌浏览器总是给新窗口分配随机键。仅在尝试恢复已有队列时
// 询问其他窗口。两个窗口同时恢复时，由随机标识较小的一方接管。
async function claimByChannel(key: string, existing: boolean): Promise<Release | null> {
  const token = randomId();
  const channel = new BroadcastChannel(key);
  let waiting = existing;
  let busy = false;
  channel.onmessage = ({ data }) => {
    if (data?.kind === "busy" && data.for === token) busy = true;
    if (data?.kind !== "claim" || typeof data.token !== "string") return;
    if (!waiting || token < data.token) channel.postMessage({ kind: "busy", for: data.token });
    else busy = true;
  };
  if (waiting) {
    channel.postMessage({ kind: "claim", token });
    await new Promise((resolve) => setTimeout(resolve, 120));
    waiting = false;
    if (busy) {
      channel.close();
      return null;
    }
  }
  return () => channel.close();
}

/** 整份待保存队列原子替换。IndexedDB 不可用时退回浏览器的同步本地存储。 */
export class PendingStore {
  private constructor(
    private db: IDBDatabase | null,
    private key: string,
    private release: () => void,
    private legacyKey: string,
  ) {}

  static async open(id: string, visitor: Visitor | null) {
    const prefix = await prefixFor(id, visitor);
    const db = await openDatabase().catch(() => null);
    const keys = new Set<string>();
    let preferred = "";
    try { preferred = sessionStorage.getItem(prefix) ?? ""; } catch {}
    if (db) {
      const existing = await transact(db, "readonly", (s) => s.getAllKeys(IDBKeyRange.bound(prefix, prefix + "\uffff")));
      for (const k of existing) if (typeof k === "string") keys.add(k);
    }
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith(prefix)) keys.add(k);
    } catch {}
    const main = prefix + "main";
    // 旧版没有记录账号和工作区。只允许独立运行的匿名实例查看，不能归给碰巧打开这张表的账号。
    const old = !visitor && new URL(".", document.baseURI).pathname === "/" ? "pac-sheets-pending-" + id : "";
    try { if (old && localStorage.getItem(old)) keys.add(main); } catch {}
    const candidates = [...keys];
    if (keys.has(preferred)) candidates.unshift(...candidates.splice(candidates.indexOf(preferred), 1));
    let locks = !!navigator.locks?.request;
    let channel = typeof BroadcastChannel !== "undefined";
    if (locks && !keys.has(main)) candidates.push(main);
    for (;;) {
      const key = candidates.shift() ?? prefix + randomId();
      let release: Release | null = null;
      if (locks) {
        try { release = await acquire(key); } catch { locks = false; }
        if (locks && !release) continue;
      }
      if (!locks) {
        if (key === main && !keys.has(main)) continue;
        if (channel) {
          try { release = await claimByChannel(key, keys.has(key)); } catch { channel = false; }
          if (channel && !release) continue;
        }
        // 两种跨窗口机制都不可用时，只恢复同一标签页此前保存的队列。
        if (!channel && (!keys.has(key) || key === preferred)) release = () => {};
      }
      if (!release) continue;
      try { sessionStorage.setItem(prefix, key); } catch {}
      const legacy = key === main ? old : "";
      return new PendingStore(db, key, release, legacy);
    }
  }

  private importedKey = "";
  private importedRaw = "";

  async read(): Promise<unknown> {
    if (this.db) {
      const saved = await transact(this.db, "readonly", (s) => s.get(this.key));
      if (saved !== undefined) return saved;
    }
    // 兼容原来按工作簿存放的同步队列。新备份落盘之前不移除旧记录。
    for (const key of [this.key, this.legacyKey]) {
      if (!key) continue;
      let raw: string | null;
      try { raw = localStorage.getItem(key); } catch { continue; }
      if (!raw) continue;
      this.importedKey = key;
      this.importedRaw = raw;
      return JSON.parse(raw);
    }
    return null;
  }

  private get recordPrefix() {
    return this.key.slice(0, this.key.lastIndexOf(":") + 1).replace("pending-", "recovery-");
  }

  async recordKeys() {
    const prefix = this.recordPrefix;
    const keys = new Set<string>();
    if (this.db) {
      const existing = await transact(this.db, "readonly", (s) => s.getAllKeys(IDBKeyRange.bound(prefix, prefix + "\uffff")));
      for (const key of existing) if (typeof key === "string") keys.add(key.slice(prefix.length));
    }
    try {
      for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) keys.add(key.slice(prefix.length));
    } catch {}
    return [...keys].sort().reverse();
  }

  async record(id: string): Promise<LocalRecord | null> {
    const key = this.recordPrefix + id;
    const item = (this.db ? await transact(this.db, "readonly", (s) => s.get(key)) : undefined)
      ?? JSON.parse(localStorage.getItem(key) ?? "null");
    if (!item) return null;
    if (Array.isArray(item)) {
      // 旧版冲突备份只有原队列。仅供查看，不把整份队列直接重放。
      const ops = item.flatMap((b) => Array.isArray(b) ? b : b?.ops ?? (b?.direction === "undo" ? b.undo : b?.redo) ?? []);
      return { at: Number(id.split(":").at(-1)) || 0, reason: ui("旧版本保留的本地编辑"), ops };
    }
    if (!Array.isArray(item.ops) || !Number.isFinite(item.at) || typeof item.reason !== "string" ||
        (item.label != null && typeof item.label !== "string")) throw new Error(ui("本地记录格式无效"));
    return item;
  }

  async removeRecord(id: string) {
    const key = this.recordPrefix + id;
    if (this.db) await transact(this.db, "readwrite", (s) => s.delete(key));
    try { localStorage.removeItem(key); } catch (e) { if (!this.db) throw e; }
  }

  async write(items: unknown[], records: Map<string, LocalRecord>) {
    if (this.db) {
      // 旧队列删除和冲突记录落盘必须在同一事务里，避免空间已满时两份都丢失。
      await transact(this.db, "readwrite", (s) => {
        for (const [id, record] of records) s.put(record, this.recordPrefix + id);
        return items.length ? s.put(items, this.key) : s.delete(this.key);
      });
    } else {
      for (const [id, record] of records) localStorage.setItem(this.recordPrefix + id, JSON.stringify(record));
      if (items.length) localStorage.setItem(this.key, JSON.stringify(items));
      else localStorage.removeItem(this.key);
    }
    if (this.importedKey) {
      if ((this.db || this.importedKey !== this.key) && localStorage.getItem(this.importedKey) === this.importedRaw) {
        localStorage.removeItem(this.importedKey);
      }
      this.importedKey = "";
      this.importedRaw = "";
    }
  }

  close() {
    this.db?.close();
    this.release();
  }
}
