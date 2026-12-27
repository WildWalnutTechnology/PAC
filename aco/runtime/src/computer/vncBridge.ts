// oxlint-disable effecttsgo/node-builtin-import -- The bridge connects a loopback WebSocket to a Unix socket.
/**
 * 7.4 画面路由. Loopback WebSocket (random path secret) in front of the VNC server's Unix socket; auth happens
 * on the /pac route that hands out its URL. Shared noVNC sessions can answer the local greeting
 * immediately. The update pump lets x11vnc send more than one update per round trip.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeTimers from "node:timers";

import { RfbUpdatePump } from "./rfbPump.ts";
import { RfbViewOnly } from "./rfbViewOnly.ts";
import type { DesktopSessionInfo } from "./service.ts";

type VncEndpoint = Pick<DesktopSessionInfo, "socket" | "displayBackend" | "viewerSocket">;

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/**
 * Updates that may be on their way to one viewer. Three took noVNC on a 150 ms link from 10 to 15
 * updates a second while a page scrolled, and bounds what queues up on a link slower than the desktop.
 */
const UPDATES_IN_FLIGHT = 3;
// noVNC reports connected on ServerInit, before a single pixel has arrived.
const FIRST_PICTURE_TIMEOUT_MS = 6_000;

export interface VncBridge {
  /** ws://127.0.0.1:<port>/<secret> (default desktop) */
  url: string;
  urlFor(desktopId?: string, shared?: boolean): string;
  close(): Promise<void>;
}

/** Encodes one unmasked server frame. */
export function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  const header =
    length < 126 ? Buffer.alloc(2) : length < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  header[0] = 0x80 | opcode;
  if (length < 126) header[1] = length;
  else if (length < 65536) {
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

/** Parses complete client frames from `buffer`; returns them and the unconsumed rest. */
export function decodeFrames(buffer: Buffer): {
  frames: { opcode: number; payload: Buffer }[];
  rest: Buffer;
} {
  const frames: { opcode: number; payload: Buffer }[] = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const first = buffer[offset]!;
    const second = buffer[offset + 1]!;
    let length = second & 0x7f;
    let cursor = offset + 2;
    if (length === 126) {
      if (buffer.length - cursor < 2) break;
      length = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (length === 127) {
      if (buffer.length - cursor < 8) break;
      length = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }
    const masked = (second & 0x80) !== 0;
    const mask = masked ? buffer.subarray(cursor, cursor + 4) : undefined;
    if (masked) cursor += 4;
    if (buffer.length - cursor < length) break;
    const payload = Buffer.from(buffer.subarray(cursor, cursor + length));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ mask[i % 4]!;
    frames.push({ opcode: first & 0x0f, payload });
    offset = cursor + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

type BrowserWindow = () => Promise<{ session: DesktopSessionInfo; id: string }>;

// One private RFB server per browser viewer. Never fall back to the root display
// if Chrome closes, x11vnc fails, or the controller loses its lease.
async function browserEndpoint(
  client: NodeNet.Socket,
  resolve: BrowserWindow,
  canControl: () => boolean,
): Promise<VncEndpoint> {
  const { session, id } = await resolve();
  if (client.destroyed || !canControl()) throw new Error("Browser viewer disconnected");
  const socket = NodePath.join(
    NodePath.dirname(session.socket),
    "b-" + NodeCrypto.randomBytes(6).toString("hex"),
  );
  const args = [
    "-display",
    session.display,
    "-id",
    id,
    "-unixsock",
    socket,
    // Port 0 leaves IPv6 open on 5900. -no6 and -noipv6 do not close it.
    "-rfbport",
    "0",
    "-rfbportv6",
    "-1",
    "-nopw",
    "-once",
    "-shared",
    "-rfbversion",
    "3.3",
    // A viewer can be killed on disconnect. Do not leave SysV shared memory behind.
    "-noshm",
    "-noxdamage",
    "-sb",
    "0",
    "-wait",
    "5",
    "-defer",
    "5",
    // Same local socket as the full-screen bridge. x11vnc's bandwidth probe can
    // otherwise hold the first browser click for three 2s sampling intervals.
    "-speeds",
    "100,100000,1",
    "-quiet",
  ];
  const [file, argv] = session.scope?.wrap("x11vnc", args) ?? ["x11vnc", args];
  const child = NodeChildProcess.spawn(file, argv, { env: session.env, stdio: "ignore" });
  const stop = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  };
  client.once("close", stop);
  child.once("error", () => client.destroy());
  child.once("close", () => {
    client.off("close", stop);
    NodeFS.rmSync(socket, { force: true });
    client.destroy();
  });
  const deadline = AbortSignal.timeout(5000);
  while (!NodeFS.existsSync(socket)) {
    if (client.destroyed || !canControl() || deadline.aborted) {
      stop();
      throw new Error("Chrome VNC unavailable");
    }
    await NodeTimersPromises.setTimeout(20);
  }
  return { socket };
}

/** Starts the bridge; `endpointFor(desktopId)` is asked on every connection (the desktop may have restarted). */
export async function startVncBridge(
  endpointFor: (desktopId: string) => Promise<VncEndpoint>,
  authorize?: (url: URL) => (() => boolean) | undefined,
  browserWindow?: BrowserWindow,
): Promise<VncBridge> {
  const secret = NodeCrypto.randomBytes(18).toString("base64url");
  let browserClient: NodeNet.Socket | undefined;
  const clients = new Map<NodeNet.Socket, () => void>();
  const server = NodeHttp.createServer((_request, response) => {
    response.writeHead(426).end();
  });
  server.on("upgrade", (request: NodeHttp.IncomingMessage, client: NodeNet.Socket) => {
    const key = request.headers["sec-websocket-key"];
    const parsed = new URL(request.url ?? "/", "http://127.0.0.1");
    if (parsed.pathname !== `/${secret}` || typeof key !== "string") {
      client.destroy();
      return;
    }
    // Scope a writable socket to the grant it had on upgrade, before any desktop startup.
    let canControl: (() => boolean) | undefined;
    try {
      canControl = authorize?.(parsed);
    } catch {
      client.destroy();
      return;
    }
    clients.set(client, () => client.destroy());
    client.once("close", () => clients.delete(client));
    client.once("error", () => client.destroy());
    client.once("end", () => client.destroy());
    const desktopId = parsed.searchParams.get("desktopId") || "default";
    const shared = parsed.searchParams.get("shared") === "1";
    let endpoint: Promise<VncEndpoint>;
    if (parsed.searchParams.get("browser") === "1") {
      if (!browserWindow || desktopId !== "default" || !canControl?.()) {
        client.destroy();
        return;
      }
      // Only one connection holds the personal desktop's input grant.
      browserClient?.destroy();
      browserClient = client;
      client.once("close", () => {
        if (browserClient === client) browserClient = undefined;
      });
      endpoint = browserEndpoint(client, browserWindow, canControl);
    } else {
      endpoint = endpointFor(desktopId);
    }
    void endpoint.then(
      (endpoint) => {
        if (!client.destroyed)
          clients.set(client, pipe(request, client, key, endpoint, shared, canControl));
      },
      () => client.destroy(),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as NodeNet.AddressInfo;
  const base = `ws://127.0.0.1:${address.port}/${secret}`;
  return {
    url: base,
    urlFor: (desktopId, shared) => {
      const url = new URL(base);
      if (desktopId && desktopId !== "default") url.searchParams.set("desktopId", desktopId);
      if (shared) url.searchParams.set("shared", "1");
      return url.href;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const disconnect of clients.values()) disconnect();
        server.closeAllConnections();
      }),
  };
}

function pipe(
  request: NodeHttp.IncomingMessage,
  client: NodeNet.Socket,
  key: string,
  endpoint: VncEndpoint,
  shared: boolean,
  canControl: (() => boolean) | undefined,
) {
  client.setNoDelay(true);
  // A viewer may arrive while x11vnc is starting. The display's own socket
  // is already ready and has the same grant and view-only filter.
  const viaX11 = endpoint.viewerSocket && NodeFS.existsSync(endpoint.viewerSocket);
  const vnc = NodeNet.createConnection(viaX11 ? endpoint.viewerSocket! : endpoint.socket);
  const accept = NodeCrypto.createHash("sha1")
    .update(key + GUID)
    .digest("base64");
  const protocol = String(request.headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((value) => value.trim())
    .find((value) => value === "binary");
  let firstPicture: NodeJS.Timeout | undefined;
  let upgraded = false;
  let closing = false;
  const close = (code = 1011) => {
    if (closing) return;
    closing = true;
    NodeTimers.clearTimeout(firstPicture);
    vnc.destroy();
    if (!upgraded || !client.writable) {
      client.destroy();
      return;
    }
    // Let the viewer distinguish an orderly shutdown from an interrupted network.
    // A paused viewer must not hold up shutdown indefinitely.
    const status = Buffer.alloc(2);
    status.writeUInt16BE(code);
    // oxlint-disable-next-line effecttsgo/global-timers -- Bound the WebSocket closing handshake to this socket's lifetime.
    const expiry = NodeTimers.setTimeout(() => client.destroy(), 500).unref();
    client.once("close", () => NodeTimers.clearTimeout(expiry));
    client.resume();
    client.end(encodeFrame(0x8, status));
  };
  vnc.on("error", () => close());
  vnc.on("close", () => close());
  client.on("close", () => close());
  const viewer = canControl ? undefined : new RfbViewOnly();
  const current = () => {
    if (closing) return false;
    if (!canControl || canControl()) return true;
    close(1008);
    return false;
  };
  vnc.once("connect", () => {
    if (!current()) return;
    upgraded = true;
    client.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        ...(protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : []),
        "",
        "",
      ].join("\r\n"),
    );
    const writeToServer = (data: Buffer) => {
      if (current() && !vnc.write(data)) client.pause();
    };
    vnc.on("drain", () => client.resume());
    const native = endpoint.displayBackend === "Xtigervnc" && !viaX11;
    const pump =
      native && !shared
        ? undefined
        : new RfbUpdatePump({
            window: native ? 0 : UPDATES_IN_FLIGHT,
            shared,
            writeToServer,
          });
    // Only time the local desktop. Do not time out a slow viewer, a static
    // screen, an unknown protocol, or a desktop still starting up.
    const watchFirstPicture = () => {
      if (shared && pump?.waitingForPicture && !vnc.isPaused()) {
        // oxlint-disable-next-line effecttsgo/global-timers -- The socket owns and clears the unrefed first-picture timeout.
        firstPicture ??= NodeTimers.setTimeout(close, FIRST_PICTURE_TIMEOUT_MS).unref();
      } else if (firstPicture) {
        NodeTimers.clearTimeout(firstPicture);
        firstPicture = undefined;
      }
    };
    vnc.on("data", (chunk: Buffer) => {
      if (!current()) return;
      viewer?.fromServer(chunk);
      if (!client.write(encodeFrame(0x2, chunk))) vnc.pause();
      pump?.fromServer(chunk);
      if (firstPicture) watchFirstPicture();
    });
    client.on("drain", () => {
      if (closing) return;
      vnc.resume();
      watchFirstPicture();
    });
    let pending: Buffer = Buffer.alloc(0);
    client.on("data", (chunk: Buffer) => {
      if (!current()) return;
      const { frames, rest } = decodeFrames(
        pending.length ? Buffer.concat([pending, chunk]) : chunk,
      );
      pending = rest;
      // Bound partial frames as well as the partial RFB message held by the filter.
      if (viewer && pending.length > 64 * 1024) return close(1009);
      for (const frame of frames) {
        if (frame.opcode === 0x8) return close(1000);
        if (frame.opcode === 0x9) client.write(encodeFrame(0xa, frame.payload));
        else if (frame.opcode === 0x1 || frame.opcode === 0x2 || frame.opcode === 0x0) {
          const safe = viewer ? viewer.clientPayload(frame.payload) : frame.payload;
          if (safe === null) return close(1008);
          const body = pump ? pump.clientPayload(safe) : safe;
          if (body === null) return close(1002);
          if (body.length) writeToServer(body);
          pump?.fromClient(safe);
          watchFirstPicture();
        }
      }
    });
  });
  return () => close(1001);
}
