// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date, effecttsgo/global-random -- plain TypeScript PAC module outside the Effect runtime.
/**
 * Outbound WebSocket to the control plane ("pac-ingress/1", platform/control-plane/worker/ingress.js).
 * Only OAuth callbacks, Space member exchanges and shared-file links are reachable; each frame id runs at most once; signatures are
 * checked by the target route. See README.md.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import type { IngressStatus } from "@t3tools/pac-contracts";

import type { PacLogger } from "../module.ts";

export interface IngressConfig {
  /** e.g. https://www.pac.computer */
  controlPlaneUrl: string;
  serverId: string;
  token: string;
}

export interface IngressRequestFrame {
  t: "req";
  id: string;
  method: string;
  path: string;
  query?: string;
  headers?: Record<string, string>;
  body?: string;
  receivedAt?: string;
  attempt?: number;
}

export interface IngressResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/** Minimal WebSocket surface (global WebSocket in Node 22+, fakes in tests). */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}
export type WebSocketFactory = (url: string, headers: Record<string, string>) => WebSocketLike;

export interface IngressClientOptions {
  config: IngressConfig;
  dataDir: string;
  log: PacLogger;
  /** Runs a forwarded request against the runtime (already mapped to /pac/...). */
  dispatch: (request: Request) => Promise<Response>;
  /** Origin used to build the local Request (only for its URL). */
  localOrigin: string;
  connect?: WebSocketFactory;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  pingMs?: number;
  /** Seen frame ids are kept this long (default 7 days). */
  dedupeTtlMs?: number;
}

const OPEN = 1;

/** Public path after /hook/<serverId> -> runtime path. Anything else is refused. */
export function mapIngressPath(path: string): string | undefined {
  const clean = path.split("?")[0] ?? "";
  if (clean.includes("..") || clean.includes("//")) return undefined;
  // OAuth sign-ins of connectors (toolkit/oauth.ts).
  if (/^\/oauth\/callback\/?$/.test(clean)) return "/pac/tools/oauth/callback";
  if (clean === "/space/member") return "/pac/space/member-exchange";
  const share = /^\/share\/([A-Za-z0-9_.-]{1,128})\/([^/]{1,512})$/.exec(clean);
  if (share) return `/pac/share/${share[1]}/${share[2]}`;
  return undefined;
}

function persistResponse(path: string): boolean {
  const route = mapIngressPath(path);
  return !route?.startsWith("/pac/share/") && route !== "/pac/space/member-exchange";
}

const DROP_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "upgrade",
  "cookie",
]);

const defaultConnect: WebSocketFactory = (url, headers) => {
  const Ctor = (globalThis as { WebSocket?: new (url: string, init: unknown) => WebSocketLike })
    .WebSocket;
  if (!Ctor) throw new Error("WebSocket is not available in this Node version");
  // Node's (undici) WebSocket accepts { headers } as a non-standard init.
  return new Ctor(url, { headers });
};

export class IngressClient {
  private readonly options: IngressClientOptions;
  private readonly db: NodeSqlite.DatabaseSync;
  private socket: WebSocketLike | undefined;
  private stopped = true;
  private backoff: number;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private readonly inflight = new Map<string, Promise<IngressResponse>>();
  private state: Omit<IngressStatus, "configured" | "received" | "duplicates"> = {
    connected: false,
  };
  private received = 0;
  private duplicates = 0;

  constructor(options: IngressClientOptions) {
    this.options = options;
    this.backoff = options.minBackoffMs ?? 1000;
    NodeFS.mkdirSync(options.dataDir, { recursive: true });
    this.db = new NodeSqlite.DatabaseSync(NodePath.join(options.dataDir, "ingress.sqlite"));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS seen (
        id TEXT PRIMARY KEY,
        status INTEGER NOT NULL,
        content_type TEXT,
        body BLOB,
        at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS seen_at ON seen(at);
    `);
  }

  get publicBase(): string {
    return (
      this.state.publicBase ??
      `${this.options.config.controlPlaneUrl.replace(/\/+$/, "")}/hook/${this.options.config.serverId}`
    );
  }

  status(): IngressStatus {
    return {
      configured: true,
      ...this.state,
      publicBase: this.publicBase,
      received: this.received,
      duplicates: this.duplicates,
    };
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.purge();
    this.open();
  }

  stop() {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    try {
      this.socket?.close(1000, "runtime stopping");
    } catch {
      // already closed
    }
    this.socket = undefined;
    this.state.connected = false;
    this.db.close();
  }

  private connectUrl(): string {
    const base = new URL(this.options.config.controlPlaneUrl);
    base.protocol = base.protocol === "http:" ? "ws:" : "wss:";
    base.pathname = "/api/runtime/ingress";
    base.search = `?serverId=${encodeURIComponent(this.options.config.serverId)}`;
    return base.href;
  }

  private open() {
    if (this.stopped) return;
    let socket: WebSocketLike;
    try {
      socket = (this.options.connect ?? defaultConnect)(this.connectUrl(), {
        authorization: `Bearer ${this.options.config.token}`,
      });
    } catch (error) {
      this.state.lastError = String((error as Error).message ?? error);
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      this.state.connected = true;
      this.state.lastConnectedAt = new Date().toISOString();
      delete this.state.lastError;
      this.backoff = this.options.minBackoffMs ?? 1000;
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (socket.readyState === OPEN) socket.send('{"t":"ping"}');
      }, this.options.pingMs ?? 30_000);
      this.pingTimer.unref?.();
      this.options.log.info("pac.ingress: connected", { serverId: this.options.config.serverId });
    };
    socket.onmessage = (event) => void this.onMessage(socket, event.data);
    socket.onerror = () => {
      this.state.lastError = "connection error";
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.state.connected = false;
      if (this.pingTimer) clearInterval(this.pingTimer);
      if (event.code === 4000) this.state.lastError = "replaced by another connection";
      else if (event.code && event.code !== 1000)
        this.state.lastError = `closed (${event.code}${event.reason ? ` ${event.reason}` : ""})`;
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect() {
    if (this.stopped) return;
    const max = this.options.maxBackoffMs ?? 60_000;
    const delay = Math.min(this.backoff, max);
    const jittered = delay / 2 + Math.random() * (delay / 2);
    this.backoff = Math.min(this.backoff * 2, max);
    this.reconnectTimer = setTimeout(() => this.open(), jittered);
    this.reconnectTimer.unref?.();
  }

  private async onMessage(socket: WebSocketLike, data: unknown) {
    const text =
      typeof data === "string"
        ? data
        : Buffer.isBuffer(data)
          ? data.toString("utf8")
          : String(data);
    let frame: { t?: string; id?: string; publicBase?: string };
    try {
      frame = JSON.parse(text) as typeof frame;
    } catch {
      return;
    }
    if (frame.t === "hello") {
      if (typeof frame.publicBase === "string") this.state.publicBase = frame.publicBase;
      return;
    }
    if (frame.t !== "req" || typeof frame.id !== "string") return;
    const response = await this.handle(frame as IngressRequestFrame);
    if (socket.readyState !== OPEN) return; // the platform keeps it queued and replays it
    socket.send(
      JSON.stringify({
        t: "res",
        id: frame.id,
        status: response.status,
        headers: response.headers,
        body: response.body.toString("base64"),
      }),
    );
  }

  /** Executes a request frame at most once per id. */
  handle(frame: IngressRequestFrame): Promise<IngressResponse> {
    const running = this.inflight.get(frame.id);
    if (running) {
      this.duplicates++;
      return running;
    }
    const seen = this.db
      .prepare("SELECT status, content_type, body FROM seen WHERE id = ?")
      .get(frame.id) as
      | { status: number; content_type: string | null; body: Uint8Array | null }
      | undefined;
    if (seen) {
      this.duplicates++;
      return Promise.resolve({
        status: seen.status,
        headers: seen.content_type ? { "content-type": seen.content_type } : {},
        body: Buffer.from(seen.body ?? new Uint8Array()),
      });
    }
    this.received++;
    const work = this.execute(frame).then((response) => {
      // Remote reads and peer exchanges can contain shared media or short-lived grants.
      if (response.status < 500 && persistResponse(frame.path ?? "")) {
        this.db
          .prepare(
            "INSERT OR REPLACE INTO seen (id, status, content_type, body, at) VALUES (?, ?, ?, ?, ?)",
          )
          .run(
            frame.id,
            response.status,
            response.headers["content-type"] ?? null,
            response.body,
            Date.now(),
          );
      }
      return response;
    });
    this.inflight.set(frame.id, work);
    void work.finally(() => this.inflight.delete(frame.id));
    return work;
  }

  private async execute(frame: IngressRequestFrame): Promise<IngressResponse> {
    const reply = (status: number, body: unknown): IngressResponse => ({
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
      body: Buffer.from(JSON.stringify(body)),
    });
    const path = mapIngressPath(frame.path ?? "");
    if (!path)
      return reply(404, {
        error: "not_found",
        message: "Only shared files, OAuth sign-ins and Space member exchanges are reachable.",
      });
    // Older hubs may replay a member exchange after reconnect. Control input from it is stale.
    if (path === "/pac/space/member-exchange" && (frame.attempt ?? 1) > 1)
      return reply(410, {
        error: "expired",
        message: "Space member exchanges cannot be replayed.",
      });
    const method = (frame.method ?? "POST").toUpperCase();
    if (method !== "POST" && method !== "GET")
      return reply(405, { error: "method_not_allowed", message: "POST only." });
    if (
      (path.startsWith("/pac/share/") || path === "/pac/tools/oauth/callback") &&
      method !== "GET"
    )
      return reply(405, { error: "method_not_allowed", message: "GET only." });
    const headers = new Headers();
    for (const [key, value] of Object.entries(frame.headers ?? {}))
      if (!DROP_HEADERS.has(key.toLowerCase()) && typeof value === "string")
        headers.set(key, value);
    headers.set("x-pac-via", "ingress");
    const body = frame.body ? Buffer.from(frame.body, "base64") : undefined;
    const query = frame.query && frame.query.startsWith("?") ? frame.query : "";
    try {
      const response = await this.options.dispatch(
        new Request(`${this.options.localOrigin}${path}${query}`, {
          method,
          headers,
          ...(body && method !== "GET" ? { body } : {}),
        }),
      );
      const contentType = response.headers.get("content-type");
      return {
        status: response.status,
        headers: contentType ? { "content-type": contentType } : {},
        body: Buffer.from(await response.arrayBuffer()),
      };
    } catch (error) {
      this.options.log.warn("pac.ingress: dispatch failed", { id: frame.id, error: String(error) });
      return reply(502, {
        error: "runtime_error",
        message: "The runtime could not handle this request.",
      });
    }
  }

  private purge() {
    const ttl = this.options.dedupeTtlMs ?? 7 * 24 * 3600 * 1000;
    this.db.prepare("DELETE FROM seen WHERE at < ?").run(Date.now() - ttl);
  }
}
