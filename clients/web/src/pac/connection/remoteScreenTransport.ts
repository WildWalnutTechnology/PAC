import type { PacScreenPathReport } from "@t3tools/pac-contracts";

/**
 * How a remote screen session's frames travel: the cloud computer's WebSocket (relay) or a
 * `MessagePort` the desktop App opened straight to the device (direct). Both carry JSON control
 * messages as strings and `type u8 | payload` binary frames.
 */
export interface ScreenTransport {
  send(data: string | Uint8Array<ArrayBuffer>): void;
  /** Bytes queued and not yet sent. */
  readonly buffered: number;
  readonly open: boolean;
  close(): void;
}

export interface ScreenTransportHandlers {
  readonly opened: () => void;
  readonly devicePath?: (path: PacScreenPathReport["screenPath"]) => void;
  readonly message: (data: string | Uint8Array<ArrayBuffer>) => void;
  /** `clean` is a normal close; `reason` is what the other side said, if anything. */
  readonly closed: (clean: boolean, reason: string) => void;
}

/**
 * Minimal `MessagePort` surface `portTransport` uses: matches both DOM `MessagePort` and
 * `PacMessagePortLike` from `@t3tools/pac-contracts`.
 */
export interface ScreenMessagePort {
  onmessage: { bivarianceHack(event: { readonly data: unknown }): void }["bivarianceHack"] | null;
  postMessage(message: unknown): void;
  start(): void;
  close(): void;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

function bytesOf(data: unknown): Uint8Array<ArrayBuffer> | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data) && data.buffer instanceof ArrayBuffer)
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

export function relayTransport(url: string, handlers: ScreenTransportHandlers): ScreenTransport {
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  let done = false;
  let cleaned = false;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN) {
      socket.close();
    }
  };
  const finish = (clean: boolean, reason: string) => {
    if (done) return;
    done = true;
    cleanup();
    handlers.closed(clean, reason);
  };
  socket.onopen = () => {
    if (!done) handlers.opened();
  };
  socket.onmessage = (event: MessageEvent<unknown>) => {
    if (done) return;
    if (typeof event.data === "string") return handlers.message(event.data);
    const bytes = bytesOf(event.data);
    if (bytes) handlers.message(bytes);
    else finish(false, "");
  };
  socket.onerror = () => finish(false, "");
  socket.onclose = (event) => finish(event.code === 1000, event.reason);
  return {
    send: (data) => {
      if (!done && socket.readyState === WebSocket.OPEN) socket.send(data);
    },
    get buffered() {
      return socket.bufferedAmount;
    },
    get open() {
      return !done && socket.readyState === WebSocket.OPEN;
    },
    close() {
      done = true;
      cleanup();
    },
  };
}

export function portTransport(
  port: ScreenMessagePort,
  handlers: ScreenTransportHandlers,
): ScreenTransport {
  let open = true;
  let cleaned = false;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    port.onmessage = null;
    port.removeEventListener?.("close", onPortClose);
    port.close();
  };
  const finish = (clean: boolean) => {
    if (!open) return;
    open = false;
    cleanup();
    handlers.closed(clean, "");
  };
  const onPortClose = () => finish(true);

  port.onmessage = (event: { readonly data: unknown }) => {
    if (!open) return;
    if (typeof event.data === "string") return handlers.message(event.data);
    // Only the desktop process can send a structured report. In particular,
    // never interpret a device's JSON string as a local path observation.
    const data = event.data;
    if (
      typeof data === "object" &&
      data !== null &&
      "screenPath" in data &&
      (data.screenPath === "p2p" || data.screenPath === "turn")
    ) {
      handlers.devicePath?.(data.screenPath);
      return;
    }
    const bytes = bytesOf(event.data);
    if (bytes) handlers.message(bytes);
    else finish(false);
  };
  // Chromium fires `close` on an entangled port when the other end goes away.
  port.addEventListener?.("close", onPortClose);
  port.start();
  queueMicrotask(() => {
    if (open) handlers.opened();
  });
  return {
    send(data) {
      if (!open) return;
      if (typeof data === "string") return port.postMessage(data);
      const whole = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength;
      const buffer = whole ? data.buffer : data.slice().buffer;
      port.postMessage(buffer);
    },
    buffered: 0,
    get open() {
      return open;
    },
    close() {
      open = false;
      cleanup();
    },
  };
}
