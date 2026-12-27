// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/extends-native-error -- The SSH client manages subprocesses and request deadlines outside Effect.
/**
 * Persistent JSON-RPC 2.0 (NDJSON) client over a single multiplexed SSH channel to `pac-node ws-rpc`.
 * One pooled process per device slug; automatically probes capability and gracefully falls back
 * when the remote device runs an older pac-node without `ws-rpc`.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";

export interface WsRpcPingResult {
  version: string;
  os: string;
  arch: string;
  capabilities: string[];
  hasRipgrep: boolean;
  shell?: string;
  tools?: string[];
}

export class WsRpcUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WsRpcUnsupportedError";
  }
}

/** The ssh transport died mid-call (close/write failure); idempotent calls may retry once. */
export class WsRpcTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WsRpcTransportError";
  }
}

export class WsRpcRemoteError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "WsRpcRemoteError";
    this.code = code;
  }
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface DeviceSession {
  slug: string;
  proc: NodeChildProcess.ChildProcessWithoutNullStreams;
  pending: Map<string, PendingCall>;
  nextId: number;
  lastUsedAt: number;
  ping?: WsRpcPingResult;
  closed: boolean;
}

export interface WsRpcPoolOptions {
  idleTimeoutMs?: number;
  defaultCallTimeoutMs?: number;
  /** Optional override command on the remote device. */
  remoteCommand?: string;
}

// Only older SSH servers omit PAC_NODE_BIN. A missing App helper during an update must
// never hand workspace access to a different executable on PATH.
export const WS_RPC_REMOTE_COMMAND = 'exec "${PAC_NODE_BIN-pac-node}" ws-rpc';

/** Methods safe to retry once after a transport failure (read-only / idempotent). */
const IDEMPOTENT_METHODS = new Set([
  "ws.ping",
  "ws.read",
  "ws.read_many",
  "ws.search",
  "ws.glob",
  "ws.sync_state",
  "ws.exec_status",
]);

export class WsRpcClientPool {
  private readonly sessions = new Map<string, DeviceSession>();
  private readonly connecting = new Map<string, Promise<DeviceSession>>();
  private readonly unsupportedUntil = new Map<string, number>();
  private readonly idleTimeoutMs: number;
  private readonly defaultCallTimeoutMs: number;
  private readonly remoteCommand: string | undefined;
  private readonly windows = new Set<string>();
  private stopped = false;
  private readonly reaper: ReturnType<typeof setInterval>;

  constructor(options: WsRpcPoolOptions = {}) {
    this.idleTimeoutMs = options.idleTimeoutMs ?? 30 * 60_000;
    this.defaultCallTimeoutMs = options.defaultCallTimeoutMs ?? 35_000;
    this.remoteCommand = options.remoteCommand;
    this.reaper = setInterval(() => this.reapIdle(), 60_000);
    this.reaper.unref?.();
  }

  setPlatform(slug: string, os: string): void {
    if (os === "windows") this.windows.add(slug);
    else this.windows.delete(slug);
  }

  /** Only an explicit protocol rejection is evidence of an old helper. */
  isLikelySupported(slug: string): boolean {
    const until = this.unsupportedUntil.get(slug);
    if (!until) return true;
    if (Date.now() > until) {
      this.unsupportedUntil.delete(slug);
      return true;
    }
    return false;
  }

  clearUnsupported(slug?: string): void {
    if (slug) this.unsupportedUntil.delete(slug);
    else this.unsupportedUntil.clear();
  }

  async call<T = unknown>(
    slug: string,
    method: string,
    params: unknown,
    timeoutMs = this.defaultCallTimeoutMs,
    prepare?: (ping: WsRpcPingResult) => unknown,
  ): Promise<T> {
    if (!this.isLikelySupported(slug)) {
      throw new WsRpcUnsupportedError(`ws-rpc unsupported on ${slug} (cached)`);
    }
    const session = await this.getOrConnect(slug);
    const payload = session.ping && prepare ? prepare(session.ping) : params;
    try {
      return await this.sendRequest<T>(session, method, payload, timeoutMs);
    } catch (err) {
      if (err instanceof WsRpcTransportError && IDEMPOTENT_METHODS.has(method)) {
        const reconnected = await this.getOrConnect(slug, true);
        return await this.sendRequest<T>(reconnected, method, params, timeoutMs);
      }
      throw err;
    }
  }

  private async getOrConnect(slug: string, fresh = false): Promise<DeviceSession> {
    if (this.stopped) throw new WsRpcTransportError("Workspace closed");
    const existing = this.sessions.get(slug);
    if (existing && !existing.closed) {
      existing.lastUsedAt = Date.now();
      return existing;
    }
    const inflight = this.connecting.get(slug);
    if (inflight) return inflight;

    // Only ping has been sent. A stale ControlMaster can still accept local
    // connections while its remote leg is down, so bypass it on the single retry.
    const promise = this.connect(slug, fresh)
      .catch((err: unknown) => {
        if (fresh || this.stopped || !(err instanceof WsRpcTransportError)) throw err;
        return this.connect(slug, true);
      })
      .finally(() => {
        this.connecting.delete(slug);
      });
    this.connecting.set(slug, promise);
    return promise;
  }

  private async connect(slug: string, fresh: boolean): Promise<DeviceSession> {
    const command =
      this.remoteCommand ??
      (this.windows.has(slug) ? '"%PAC_NODE_BIN%" ws-rpc' : WS_RPC_REMOTE_COMMAND);
    const proc = NodeChildProcess.spawn(
      "ssh",
      [
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=8",
        ...(fresh ? ["-S", "none"] : []),
        "--",
        slug,
        command,
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );

    const session: DeviceSession = {
      slug,
      proc,
      pending: new Map(),
      nextId: 1,
      lastUsedAt: Date.now(),
      closed: false,
    };

    let stderrBuf = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      if (stderrBuf.length < 4096) stderrBuf += chunk.toString("utf8");
    });

    const rl = NodeReadline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: { id?: string; result?: unknown; error?: { code?: string; message?: string } };
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (!msg.id) return;
      const pending = session.pending.get(msg.id);
      if (!pending) return;
      session.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(
          new WsRpcRemoteError(msg.error.code ?? "rpc_error", msg.error.message ?? "RPC error"),
        );
      } else if (msg.result == null) {
        pending.reject(new WsRpcTransportError(`Missing ws-rpc result on ${slug}`));
        this.closeSession(session);
      } else {
        pending.resolve(msg.result);
      }
    });

    const failAll = (reason: string) => {
      rl.close();
      this.closeSession(session, reason);
    };

    proc.on("error", (err) => failAll(`ws-rpc spawn error on ${slug}: ${err.message}`));
    proc.stdin.on("error", (err) => failAll(`ws-rpc stdin error on ${slug}: ${err.message}`));
    rl.on("error", (err) => failAll(`ws-rpc stdout error on ${slug}: ${err.message}`));
    proc.on("close", (code) =>
      failAll(`ws-rpc closed on ${slug} (code=${code}): ${stderrBuf.trim()}`),
    );

    try {
      const ping = await this.sendRequest<WsRpcPingResult>(session, "ws.ping", {}, 8_000);
      if (this.stopped || session.closed || !Array.isArray(ping?.capabilities)) {
        throw new WsRpcTransportError(`Invalid or closed ws-rpc session on ${slug}`);
      }
      session.ping = ping;
      this.sessions.set(slug, session);
      return session;
    } catch (err) {
      this.closeSession(session);
      if (
        (proc.exitCode === 2 && /^unknown command "ws-rpc"\s*$/mu.test(stderrBuf)) ||
        (err instanceof WsRpcRemoteError && err.code === "method_not_found")
      ) {
        this.unsupportedUntil.set(slug, Date.now() + 30 * 60_000);
        throw new WsRpcUnsupportedError(`ws-rpc unsupported on ${slug}`);
      }
      throw err;
    }
  }

  private sendRequest<T>(
    session: DeviceSession,
    method: string,
    params: unknown,
    timeoutMs: number,
  ): Promise<T> {
    if (session.closed) {
      return Promise.reject(new WsRpcTransportError(`ws-rpc session closed for ${session.slug}`));
    }
    session.lastUsedAt = Date.now();
    const id = String(session.nextId++);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.closeSession(
          session,
          `ws-rpc timeout (${timeoutMs}ms) calling ${method} on ${session.slug}`,
        );
      }, timeoutMs);
      session.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      const payload = JSON.stringify({ id, method, params }) + "\n";
      session.proc.stdin.write(payload, (writeErr) => {
        if (writeErr) {
          this.closeSession(session, `ws-rpc write failed on ${session.slug}: ${writeErr.message}`);
        }
      });
    });
  }

  private closeSession(session: DeviceSession, reason = "Workspace session closed"): void {
    if (session.closed) return;
    session.closed = true;
    for (const pending of session.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new WsRpcTransportError(reason));
    }
    session.pending.clear();
    if (this.sessions.get(session.slug) === session) {
      this.sessions.delete(session.slug);
    }
    try {
      session.proc.stdin.end();
      session.proc.kill();
    } catch {
      // ignore
    }
  }

  private reapIdle(): void {
    const now = Date.now();
    for (const session of this.sessions.values()) {
      if (session.pending.size === 0 && now - session.lastUsedAt > this.idleTimeoutMs) {
        this.closeSession(session);
      }
    }
  }

  closeAll(): void {
    this.stopped = true;
    clearInterval(this.reaper);
    for (const session of this.sessions.values()) {
      this.closeSession(session);
    }
    this.sessions.clear();
  }
}
