// oxlint-disable effecttsgo/node-builtin-import -- A loopback WebSocket endpoint in front of `pac-node agent-screen`.
/**
 * 7.4 画面路由 as video: a loopback WebSocket (random path secret) runs one `pac-node agent-screen`
 * per viewer for the desktop's X display (screen protocol 2) and relays it with the devices'
 * `ScreenShareStream`. Auth happens on the /pac route that proxies here.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import { PAC_SCREEN_MAX_VIEWPORT } from "@t3tools/pac-contracts";

import { ScreenShareStream } from "../computer-link/screenShare.ts";
import type { SessionEnv } from "./x11.ts";
import { decodeFrames, encodeFrame } from "./vncBridge.ts";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/** Bytes queued towards one viewer past which the relay counts the link as congested. */
const CONGESTED_BYTES = 128 * 1024;
const PAC_NODE_CANDIDATES = ["/opt/pac/bin/pac-node", "/usr/local/bin/pac-node"];

export interface ScreenStreamSupport {
  /** Encodings the cloud computer's pac-node can stream, best first. */
  codecs: string[];
}

export interface ScreenBridge {
  urlFor(desktopId?: string, viewport?: string): string;
  /** What `pac-node agent-screen --probe` reported; null when this pac-node cannot stream. */
  support(): Promise<ScreenStreamSupport | null>;
  close(): Promise<void>;
}

/** The cloud computer's own pac-node: PAC_NODE_BIN, else the image's install path. */
export function pacNodeBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = env.PAC_NODE_BIN?.trim();
  if (configured) return configured;
  return PAC_NODE_CANDIDATES.find((path) => NodeFS.existsSync(path)) ?? null;
}

function probe(bin: string): Promise<(ScreenStreamSupport & { initialViewport: boolean }) | null> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      bin,
      ["agent-screen", "--probe"],
      { timeout: 5_000, env: { ...process.env, PAC_NODE_PEER: "", PAC_NODE_SESSION: "" } },
      (error, stdout) => {
        if (error) return resolve(null);
        try {
          const parsed = JSON.parse(stdout) as {
            ok?: unknown;
            codecs?: unknown;
            initialViewport?: unknown;
          };
          const codecs = Array.isArray(parsed.codecs)
            ? parsed.codecs.filter((c): c is string => typeof c === "string")
            : [];
          // Only worth it with H.264: full JPEG frames cost more than noVNC's changed rectangles.
          resolve(
            parsed.ok === true && codecs.includes("h264")
              ? { codecs, initialViewport: parsed.initialViewport === true }
              : null,
          );
        } catch {
          resolve(null);
        }
      },
    );
  });
}

// An optional sizing hint, never a selector or a grant. Old nodes reject unknown CLI flags.
function validViewport(value: string | null | undefined): value is string {
  if (!value || !/^[1-9]\d{0,4}x[1-9]\d{0,4}$/u.test(value)) return false;
  return value.split("x").every((edge) => Number(edge) <= PAC_SCREEN_MAX_VIEWPORT);
}

/** Starts the bridge; `sessionFor(desktopId)` is asked on every connection (the desktop may have restarted). */
export async function startScreenBridge(
  sessionFor: (desktopId: string) => Promise<SessionEnv>,
  options: {
    bin?: string | null;
    /** No grant means a read-only stream. A revoked grant ends that stream. */
    authorize?: (url: URL) => (() => boolean) | undefined;
  } = {},
): Promise<ScreenBridge> {
  const bin = options.bin === undefined ? pacNodeBinary() : options.bin;
  let supported: Promise<ScreenStreamSupport | null> | undefined;
  let acceptsViewport = false;
  const support = () =>
    (supported ??= bin
      ? probe(bin).then((report) => {
          acceptsViewport = report?.initialViewport === true;
          return report ? { codecs: report.codecs } : null;
        })
      : Promise.resolve(null));
  const secret = NodeCrypto.randomBytes(18).toString("base64url");
  const sockets = new Set<NodeNet.Socket>();
  const server = NodeHttp.createServer((_request, response) => {
    response.writeHead(426).end();
  });
  server.on("upgrade", (request: NodeHttp.IncomingMessage, client: NodeNet.Socket) => {
    const key = request.headers["sec-websocket-key"];
    const parsed = new URL(request.url ?? "/", "http://127.0.0.1");
    if (parsed.pathname !== `/${secret}` || typeof key !== "string" || !bin) {
      client.destroy();
      return;
    }
    const desktopId = parsed.searchParams.get("desktopId") || "default";
    let grant: (() => boolean) | undefined;
    try {
      grant = options.authorize?.(parsed);
    } catch {
      client.destroy();
      return;
    }
    if (!streamAllowed(grant)) {
      client.destroy();
      return;
    }
    sockets.add(client);
    client.once("error", () => client.destroy());
    client.on("close", () => sockets.delete(client));
    const hint = parsed.searchParams.get("viewport");
    const viewport = acceptsViewport && validViewport(hint) ? hint : undefined;
    void sessionFor(desktopId).then(
      (session) => relay(client, key, bin, session, grant, viewport),
      () => client.destroy(),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as NodeNet.AddressInfo;
  const base = `ws://127.0.0.1:${address.port}/${secret}`;
  return {
    urlFor: (desktopId, viewport) => {
      const url = new URL(base);
      if (desktopId && desktopId !== "default") url.searchParams.set("desktopId", desktopId);
      if (acceptsViewport && validViewport(viewport)) url.searchParams.set("viewport", viewport);
      return url.href;
    },
    support,
    close: () =>
      new Promise<void>((resolve) => {
        // Upgraded sockets are no longer the HTTP server's: end each viewer's stream here.
        for (const socket of sockets) socket.destroy();
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function streamAllowed(grant: (() => boolean) | undefined): boolean {
  try {
    return grant === undefined || grant() === true;
  } catch {
    return false;
  }
}

function relay(
  client: NodeNet.Socket,
  key: string,
  bin: string,
  session: SessionEnv,
  grant: (() => boolean) | undefined,
  viewport: string | undefined,
) {
  // The viewer may have left while the desktop started: no stream for nobody.
  if (client.destroyed || !client.writable) return;
  if (!streamAllowed(grant)) {
    client.destroy();
    return;
  }
  // Pin both ends to the same mode for the lifetime of this socket.
  const mode = grant ? "control" : "view";
  client.setNoDelay(true);
  const args = [
    "agent-screen",
    "--display",
    session.display,
    "--mode",
    mode,
    ...(viewport ? ["--viewport", viewport] : []),
  ];
  const [file, argv] = session.scope?.wrap(bin, args) ?? [bin, args];
  const child = NodeChildProcess.spawn(file, argv, {
    // Never a pac-node SSH session: agent-screen refuses to run for one.
    env: { ...session.env, DISPLAY: session.display, PAC_NODE_PEER: "", PAC_NODE_SESSION: "" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stream = new ScreenShareStream(child, mode, undefined, {
    protocol: 2,
    displays: [],
    options: {},
  });
  const accept = NodeCrypto.createHash("sha1")
    .update(key + GUID)
    .digest("base64");
  client.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n"),
  );
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    stream.close();
    client.destroy();
  };
  client.on("error", close);
  client.on("close", close);
  // oxlint-disable-next-line effecttsgo/global-timers -- Give the last error frame time to flush before closing the socket.
  child.on("exit", () => setTimeout(close, 50).unref());
  void (async () => {
    try {
      for await (const message of stream.frames(() => client.writableLength > CONGESTED_BYTES)) {
        if (closed || !streamAllowed(grant)) return close();
        const text = typeof message === "string";
        client.write(
          encodeFrame(text ? 0x1 : 0x2, text ? Buffer.from(message) : Buffer.from(message)),
        );
      }
    } finally {
      // Let the last error message reach the viewer before the socket goes.
      if (!closed) client.end(encodeFrame(0x8, Buffer.alloc(0)));
    }
  })();
  let pending: Buffer = Buffer.alloc(0);
  client.on("data", (chunk: Buffer) => {
    const { frames, rest } = decodeFrames(Buffer.concat([pending, chunk]));
    pending = rest;
    for (const frame of frames) {
      if (closed || !streamAllowed(grant)) return close();
      if (frame.opcode === 0x8) return close();
      if (frame.opcode === 0x9) client.write(encodeFrame(0xa, frame.payload));
      else if (frame.opcode === 0x1) {
        if (!stream.fromViewer(frame.payload.toString("utf8"))) return close();
      } else if (frame.opcode === 0x2) {
        if (!stream.fromViewer(new Uint8Array(frame.payload))) return close();
      }
    }
  });
}
