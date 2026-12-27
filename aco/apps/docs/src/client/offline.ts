// 离线编辑（飞书「离线编辑」）：断网时照常编辑，没同步到服务器的改动先存在本机，
// 关掉页面再打开也不丢；重新联网后由协同连接自动合并上去，服务器确认后清掉本机副本。

import * as Y from "yjs";
import type { HocuspocusProvider } from "@hocuspocus/provider";

const KEY = (id: string) => `docs-offline:${id}`;
const RESTORE = "offline-restore";

const toB64 = (u8: Uint8Array) => {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** 有本机暂存的离线改动时合并进文档，返回是否恢复了内容。 */
export function restoreOffline(docId: string, ydoc: Y.Doc): boolean {
  try {
    const saved = localStorage.getItem(KEY(docId));
    if (!saved) return false;
    Y.applyUpdate(ydoc, fromB64(JSON.parse(saved).update), RESTORE);
    return true;
  } catch {
    localStorage.removeItem(KEY(docId));
    return false;
  }
}

/** 本地改动未被服务器确认（或浏览器离线）时暂存整份文档状态；确认后删除。 */
export function keepOffline(docId: string, ydoc: Y.Doc, provider: HocuspocusProvider) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const pending = () => provider.unsyncedChanges > 0 || !navigator.onLine;
  const save = () => {
    timer = null;
    if (!pending()) return;
    try {
      localStorage.setItem(KEY(docId), JSON.stringify({ at: new Date().toISOString(), update: toB64(Y.encodeStateAsUpdate(ydoc)) }));
    } catch {
      // 存储满了：只是少了关页面后的保护，编辑本身不受影响
    }
  };
  const onUpdate = (_: Uint8Array, origin: unknown) => {
    if (origin === provider || origin === RESTORE) return;
    if (!timer) timer = setTimeout(save, 600);
  };
  const onSynced = () => {
    if (provider.unsyncedChanges === 0 && navigator.onLine && provider.isSynced) {
      if (timer) clearTimeout(timer);
      timer = null;
      localStorage.removeItem(KEY(docId));
    }
  };
  ydoc.on("update", onUpdate);
  provider.on("unsyncedChanges", onSynced);
  provider.on("synced", onSynced);
  return () => {
    if (timer) {
      clearTimeout(timer);
      save();
    }
    ydoc.off("update", onUpdate);
    provider.off("unsyncedChanges", onSynced);
    provider.off("synced", onSynced);
  };
}
