import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import * as Y from "yjs";

import { wsUrl } from "./api.js";
import { saveBody } from "./cache.js";

let pending: { socket: HocuspocusProviderWebsocket; timer: number } | undefined;

// Hover only opens the transport. Never join a document or announce presence before a click.
export function prepareSocket() {
  if (pending || !navigator.onLine) return;
  const socket = new HocuspocusProviderWebsocket({ url: wsUrl("collab") });
  const discard = () => {
    if (pending?.socket !== socket) return;
    window.clearTimeout(pending.timer);
    pending = undefined;
    socket.destroy();
  };
  pending = { socket, timer: window.setTimeout(discard, 5000) };
  socket.on("close", discard);
}

export function connectDoc(id: string, onReady: (provider: HocuspocusProvider | null) => void) {
  const document = new Y.Doc();
  const socket = pending?.socket;
  if (pending) {
    window.clearTimeout(pending.timer);
    pending = undefined;
  }
  const provider = socket
    ? new HocuspocusProvider({ websocketProvider: socket, name: id, document })
    : new HocuspocusProvider({ url: wsUrl("collab"), name: id, document });
  if (socket) provider.attach();

  let timer: number | undefined;
  const save = () => {
    timer = undefined;
    if (provider.isSynced) void saveBody(id, Y.encodeStateAsUpdate(document));
  };
  const schedule = () => {
    if (timer === undefined) timer = window.setTimeout(save, 1500);
  };
  const synced = () => {
    onReady(provider);
    schedule();
  };
  const disconnected = () => onReady(null);
  provider.on("close", disconnected);
  provider.on("synced", synced);
  document.on("update", schedule);
  if (provider.isSynced) synced();
  return () => {
    if (timer !== undefined) {
      window.clearTimeout(timer);
      save();
    }
    provider.off("close", disconnected);
    provider.off("synced", synced);
    document.off("update", schedule);
    provider.destroy();
    socket?.destroy();
    document.destroy();
  };
}

export { openingBlocks } from "./openingBlocks.js";
