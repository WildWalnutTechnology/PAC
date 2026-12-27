// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date, effecttsgo/extends-native-error -- Plain TypeScript PAC module: it owns ssh processes, sockets and timers outside the Effect runtime.
/**
 * 同账号云电脑互联: the source opens ssh with a pinned host key, so the relay sees ciphertext. The
 * target's forced command joins that session to `CloudLinkGate`, and HTTP/2 carries every request
 * over it. The key allows no forwarding: sshd cannot limit remote Unix sockets per key, and one
 * could replace any file of the target's user. See docs/cloudflare-network.md.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttp2 from "node:http2";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeSea from "node:sea";
import * as NodeStream from "node:stream";

import {
  PEER_LINK_THREAD_HISTORY_ROUTE,
  PEER_LINK_THREAD_ITEM_ROUTE,
  PEER_LINK_THREAD_STREAM_ROUTE,
} from "@t3tools/contracts";
import { pacCloudLinkUrl, type PacAccountCloudComputer } from "@t3tools/pac-contracts";

import type { PacLogger } from "../module.ts";
import { replaceManagedKeys } from "../nodes/authorizedKeys.ts";
import { isRecord } from "../util.ts";
import { publicKeyOf } from "./render.ts";

/** Loopback port of the gate; the only thing a linked computer's key can talk to. */
export const CLOUD_LINK_GATE_PORT = 17471;
const KEY_COMMENT = "pac-cloud-link:";
const KNOWN_HOSTS = "pac_cloud_known_hosts";
const CONNECT_TIMEOUT_MS = 20_000;
const IDLE_MS = 10 * 60_000;

const COMPUTER_ID = /^server-[A-Za-z0-9-]{1,64}$/u;
const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const SSH_USER = /^[a-z_][a-z0-9_-]{0,31}$/u;
const HOST_KEY =
  /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)) [A-Za-z0-9+/]{43,}={0,3}$/u;

export interface CloudComputer extends PacAccountCloudComputer {
  /** Names this authorization, so giving it up later cannot end a newer one. */
  grant: string | null;
  /** Where and how to connect; null until it is authorized and can take part. */
  target: { hostname: string; user: string; hostKeys: string[] } | null;
}

export interface CloudLinkSnapshot {
  computers: CloudComputer[];
  inbound: { id: string; publicKey: string }[];
}

/** `cloudLinks` of `POST /api/runtime/device-access`, validated; undefined from an older control plane. */
export function parseCloudLinks(body: unknown): CloudLinkSnapshot | undefined {
  const value = isRecord(body) ? body.cloudLinks : undefined;
  if (!isRecord(value)) return undefined;
  const list = (raw: unknown) => (Array.isArray(raw) ? raw.filter(isRecord) : []);
  return {
    computers: list(value.computers).flatMap((raw): CloudComputer[] => {
      if (typeof raw.id !== "string" || !COMPUTER_ID.test(raw.id)) return [];
      const { unavailable } = raw;
      const authorized = raw.authorized === true;
      const hostKeys = (Array.isArray(raw.hostKeys) ? raw.hostKeys : []).flatMap((key) => {
        const bare = typeof key === "string" ? key.trim().split(/\s+/u).slice(0, 2).join(" ") : "";
        return HOST_KEY.test(bare) ? [bare] : [];
      });
      const usable =
        authorized &&
        typeof raw.hostname === "string" &&
        HOSTNAME.test(raw.hostname) &&
        typeof raw.sshUser === "string" &&
        SSH_USER.test(raw.sshUser) &&
        hostKeys.length > 0;
      return [
        {
          id: raw.id,
          name:
            (typeof raw.name === "string" ? raw.name : "")
              .replace(/[\u0000-\u001f\u007f`]+/gu, " ")
              .trim()
              .slice(0, 80) || raw.id,
          online: raw.online === true,
          authorized,
          unavailable:
            unavailable === "unsupported" ||
            unavailable === "relay-only" ||
            unavailable === "self-relay-only"
              ? unavailable
              : null,
          grant: typeof raw.grant === "string" ? raw.grant : null,
          target: usable
            ? { hostname: raw.hostname as string, user: raw.sshUser as string, hostKeys }
            : null,
        },
      ];
    }),
    inbound: list(value.inbound).flatMap(({ id, publicKey }) => {
      const key = typeof publicKey === "string" ? publicKeyOf(publicKey) : null;
      return typeof id === "string" && COMPUTER_ID.test(id) && key ? [{ id, publicKey: key }] : [];
    }),
  };
}

/** What sshd runs for a linked computer, whatever it asked for: its session, joined to the gate. */
export function gateCommand(
  gatePort: number,
  node = process.execPath,
  packaged = NodeSea.isSea(),
): string {
  const script = `const s=require(\`net\`).connect(${gatePort},\`127.0.0.1\`);s.setNoDelay();process.stdin.pipe(s).pipe(process.stdout);for(const e of [s,process.stdin,process.stdout])e.on(\`error\`,()=>process.exit(1));s.on(\`close\`,()=>process.exit(0))`;
  // It lands inside a double-quoted authorized_keys option, then in single quotes for the shell.
  if (!/^[A-Za-z0-9_./@+-]+$/u.test(node)) throw new Error(`Unsupported Node.js path: ${node}`);
  // The packaged ACO is one executable that hands every argument to its CLI, `-e` included.
  if (packaged) return `'${node}' __cloud-link-gate ${gatePort}`;
  return `'${node}' -e '${script}'`;
}

/** The keys of the computers that may connect here, and no other `pac-cloud-link:` line. */
export function writeInboundKeys(
  homeDir: string,
  inbound: CloudLinkSnapshot["inbound"],
  gatePort = CLOUD_LINK_GATE_PORT,
): void {
  replaceManagedKeys(
    homeDir,
    KEY_COMMENT,
    inbound.map(
      ({ id, publicKey }) =>
        `restrict,command="${gateCommand(gatePort)}" ${publicKey} ${KEY_COMMENT}${id}`,
    ),
  );
}

/** What a linked environment calls on its peer (aco/server/src/peer). */
const GATE_PATHS = new Set([
  "GET /.well-known/t3/environment",
  "POST /oauth/mcp/register",
  "POST /oauth/mcp/decision",
  "POST /oauth/mcp/token",
  "POST /oauth/mcp/revoke",
  "GET /mcp",
  "POST /mcp",
  "DELETE /mcp",
  "POST /api/peer-link/client-pairing",
  `GET ${PEER_LINK_THREAD_STREAM_ROUTE}`,
  `GET ${PEER_LINK_THREAD_HISTORY_ROUTE}`,
  `GET ${PEER_LINK_THREAD_ITEM_ROUTE}`,
]);
const UPLOAD_PATH = /^\/api\/attachments\/upload\/[A-Za-z0-9_.-]+$/u;

export function gateAllows(method: string, url: string): boolean {
  const path = url.split("?", 1)[0]!;
  return GATE_PATHS.has(`${method} ${path}`) || (method === "POST" && UPLOAD_PATH.test(path));
}

/** Connection-level headers, and those by which a caller could claim to be someone else. */
const DROPPED_HEADER =
  /^(?::.*|connection|keep-alive|upgrade|te|trailer|transfer-encoding|http2-settings|proxy-.*|forwarded|x-forwarded-.*|x-real-ip|x-pac-.*|host)$/u;

/** HTTP/2 frames bodies itself and refuses the headers that describe an HTTP/1 connection. */
const CONNECTION_HEADER =
  /^(?::.*|connection|keep-alive|upgrade|te|trailer|transfer-encoding|http2-settings|proxy-connection|host)$/u;

function headersWithout<T>(headers: Record<string, T | undefined>, dropped: RegExp) {
  const kept: Record<string, T> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && !dropped.test(name)) kept[name] = value;
  }
  return kept;
}

/** HTTP/2 lets 64 KiB travel unconfirmed by default, which makes a far computer slow at any bandwidth. */
const HTTP2_WINDOW_BYTES = 4 * 1024 * 1024;
const HTTP2_SETTINGS = { initialWindowSize: HTTP2_WINDOW_BYTES };

export class CloudLinkGate {
  private server: NodeHttp2.Http2Server | undefined;
  private readonly sessions = new Set<NodeHttp2.ServerHttp2Session>();
  private readonly options: {
    /** The address linked computers know this one by; the ACO names itself so in its sign-in. */
    computerId: string;
    upstreamPort: number;
    port?: number;
    log: PacLogger;
  };

  constructor(options: CloudLinkGate["options"]) {
    this.options = options;
  }

  get port(): number | undefined {
    const address = this.server?.address();
    return typeof address === "object" ? address?.port : undefined;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const server = NodeHttp2.createServer({ settings: HTTP2_SETTINGS }, (request, response) =>
      this.handle(request, response),
    );
    server.on("session", (session) => {
      this.sessions.add(session);
      session.on("error", () => undefined);
      session.setLocalWindowSize(HTTP2_WINDOW_BYTES);
      session.once("close", () => this.sessions.delete(session));
    });
    this.server = server;
    await new Promise<void>((resolve) => {
      server.once("error", (error) => {
        this.options.log.warn("pac.computer-link: cloud link gate did not start", {
          message: error.message,
        });
        if (this.server === server) this.server = undefined;
        resolve();
      });
      server.listen(this.options.port ?? CLOUD_LINK_GATE_PORT, "127.0.0.1", () => resolve());
    });
  }

  stop(): void {
    const server = this.server;
    this.server = undefined;
    server?.close();
    for (const session of this.sessions) session.destroy();
  }

  private handle(
    request: NodeHttp2.Http2ServerRequest,
    response: NodeHttp2.Http2ServerResponse,
  ): void {
    response.on("error", () => undefined);
    request.on("error", () => undefined);
    const { method, url, headers } = request;
    // A browser page on this machine can reach loopback too; no linked computer sends these.
    if (!gateAllows(method, url) || headers.origin !== undefined || headers.cookie !== undefined) {
      response.writeHead(403, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "not available over a cloud computer link" }));
      request.resume();
      return;
    }
    const forwarded: NodeHttp.OutgoingHttpHeaders = headersWithout(headers, DROPPED_HEADER);
    forwarded.host = new URL(pacCloudLinkUrl(this.options.computerId)).host;
    const upstream = NodeHttp.request(
      { host: "127.0.0.1", port: this.options.upstreamPort, method, path: url, headers: forwarded },
      (answer) => {
        response.writeHead(
          answer.statusCode ?? 502,
          headersWithout(answer.headers, CONNECTION_HEADER),
        );
        answer.pipe(response);
        answer.once("error", () => response.stream.close(NodeHttp2.constants.NGHTTP2_CANCEL));
      },
    );
    upstream.once("error", () => {
      if (response.headersSent) response.stream.close(NodeHttp2.constants.NGHTTP2_CANCEL);
      else if (!response.stream.destroyed) response.writeHead(502).end();
    });
    response.once("close", () => upstream.destroy());
    request.pipe(upstream);
  }
}

/** Why a linked computer cannot be reached, in words for the user. */
export class CloudLinkError extends Error {}

interface Tunnel {
  /** What the connection was opened for; anything else needs a new one. */
  readonly key: string;
  readonly child: NodeChildProcess.ChildProcess;
  readonly wire: NodeStream.Duplex;
  readonly session: NodeHttp2.ClientHttp2Session;
  readonly ready: Promise<void>;
}

/** One loopback address per linked computer. The ssh connection behind it opens on use and closes when idle. */
interface Route {
  readonly server: NodeHttp.Server;
  readonly origin: string;
  /** Requests in progress; the connection is idle without any. */
  readonly active: Set<NodeHttp.ServerResponse>;
  tunnel: Tunnel | undefined;
  idle: ReturnType<typeof setTimeout> | undefined;
}

export interface CloudLinkTunnelOptions {
  sshDir: string;
  identityFile: string;
  /** ssh ProxyCommand into the account network. */
  proxyCommand: string;
  log: PacLogger;
  spawn?: typeof NodeChildProcess.spawn;
  connectTimeoutMs?: number;
  idleMs?: number;
}

const tunnelKey = ({ grant, target }: CloudComputer) => JSON.stringify([grant, target]);

/** ssh's own words are for the log; the user hears what to do. */
function failureText(name: string, stderr: string): string {
  if (/Permission denied/u.test(stderr))
    return `「${name}」还没有收到授权。它在线时一分钟内会自动更新，请稍后再试。`;
  if (/Host key verification failed|IDENTIFICATION HAS CHANGED/u.test(stderr))
    return `「${name}」的主机指纹和账户登记的不一致，已停止连接。`;
  return `连不上「${name}」。请确认它在线，稍后再试。`;
}

export class CloudLinkTunnels {
  private readonly options: CloudLinkTunnelOptions;
  private readonly routes = new Map<string, Promise<Route>>();
  private computers = new Map<string, CloudComputer>();
  private knownHosts: string | undefined;

  constructor(options: CloudLinkTunnelOptions) {
    this.options = options;
  }

  /** Takes the latest answer of the control plane and drops connections it no longer allows. */
  update(computers: readonly CloudComputer[]): void {
    this.computers = new Map(computers.map((computer) => [computer.id.toLowerCase(), computer]));
    NodeFS.mkdirSync(this.options.sshDir, { recursive: true, mode: 0o700 });
    const knownHosts = computers
      .flatMap(({ id, target }) => (target?.hostKeys ?? []).map((key) => `pac-${id} ${key}\n`))
      .join("");
    if (knownHosts !== this.knownHosts) {
      NodeFS.writeFileSync(NodePath.join(this.options.sshDir, KNOWN_HOSTS), knownHosts, {
        mode: 0o600,
      });
      this.knownHosts = knownHosts;
    }
    for (const [id, pending] of this.routes) {
      void pending.then((route) => {
        const computer = this.computers.get(id);
        if (route.tunnel && (!computer?.target || tunnelKey(computer) !== route.tunnel.key))
          this.drop(route);
      });
    }
  }

  /** A loopback origin that reaches the computer's gate, with the connection already open. */
  async open(id: string): Promise<string> {
    const route = await this.route(id);
    await this.connect(id, route);
    return route.origin;
  }

  close(id: string): void {
    const pending = this.routes.get(id);
    this.routes.delete(id);
    void pending?.then((route) => {
      route.server.close();
      this.drop(route);
      route.server.closeAllConnections();
    });
  }

  stop(): void {
    for (const id of this.routes.keys()) this.close(id);
  }

  private route(id: string): Promise<Route> {
    const existing = this.routes.get(id);
    if (existing) return existing;
    const made = new Promise<Route>((resolve, reject) => {
      const server = NodeHttp.createServer((request, response) => {
        void made.then((route) => this.carry(id, route, request, response));
      });
      // Thread streams stay open for as long as someone watches them.
      server.requestTimeout = 0;
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.unref();
        const { port } = server.address() as NodeNet.AddressInfo;
        resolve({
          server,
          origin: `http://127.0.0.1:${port}`,
          active: new Set(),
          tunnel: undefined,
          idle: undefined,
        });
      });
    });
    this.routes.set(id, made);
    made.catch(() => this.routes.delete(id));
    return made;
  }

  private async carry(
    id: string,
    route: Route,
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
  ): Promise<void> {
    route.active.add(response);
    clearTimeout(route.idle);
    request.on("error", () => undefined);
    response.on("error", () => undefined);
    response.once("close", () => {
      route.active.delete(response);
      this.armIdle(route);
    });
    try {
      const { session } = await this.connect(id, route);
      if (response.destroyed) return;
      const bodiless = request.method === "GET" || request.method === "HEAD";
      const remote = session.request(
        {
          ...headersWithout(request.headers, CONNECTION_HEADER),
          ":method": request.method ?? "GET",
          ":path": request.url ?? "/",
        },
        { endStream: bodiless },
      );
      remote.once("response", (headers) => {
        response.writeHead(headers[":status"] ?? 502, headersWithout(headers, CONNECTION_HEADER));
        response.flushHeaders();
        remote.pipe(response);
      });
      // A stream that was cut short must not look like a complete answer.
      remote.on("error", () => response.destroy());
      remote.once("close", () => {
        if (remote.rstCode !== NodeHttp2.constants.NGHTTP2_NO_ERROR || !response.headersSent)
          response.destroy();
      });
      response.once("close", () => remote.close(NodeHttp2.constants.NGHTTP2_CANCEL));
      if (bodiless) request.resume();
      else request.pipe(remote);
    } catch {
      response.destroy();
    }
  }

  private armIdle(route: Route): void {
    clearTimeout(route.idle);
    if (route.active.size > 0) return;
    route.idle = setTimeout(() => this.drop(route), this.options.idleMs ?? IDLE_MS);
    route.idle.unref?.();
  }

  private drop(route: Route): void {
    clearTimeout(route.idle);
    const { tunnel } = route;
    route.tunnel = undefined;
    for (const response of route.active) response.destroy();
    // The session closes with its wire. Destroying it directly writes a last frame, and when ssh has
    // just died with a write pending, Node throws an internal assertion nobody can catch.
    tunnel?.wire.destroy();
    tunnel?.child.kill();
  }

  private async connect(id: string, route: Route): Promise<Tunnel> {
    const computer = this.computers.get(id);
    if (!computer?.target) throw new CloudLinkError(`还没有授权连接「${computer?.name ?? id}」。`);
    const key = tunnelKey(computer);
    if (route.tunnel && route.tunnel.key !== key) this.drop(route);
    const tunnel = (route.tunnel ??= this.spawnTunnel(computer, computer.target, key, route));
    await tunnel.ready;
    this.armIdle(route);
    return tunnel;
  }

  private spawnTunnel(
    { name, id: computerId }: CloudComputer,
    target: NonNullable<CloudComputer["target"]>,
    key: string,
    route: Route,
  ): Tunnel {
    const { sshDir, identityFile, proxyCommand, log } = this.options;
    const options = [
      "BatchMode=yes",
      "ConnectTimeout=15",
      "ClearAllForwardings=yes",
      "RequestTTY=no",
      "StrictHostKeyChecking=yes",
      "GlobalKnownHostsFile=/dev/null",
      `UserKnownHostsFile=${NodePath.join(sshDir, KNOWN_HOSTS)}`,
      `HostKeyAlias=pac-${computerId}`,
      "IdentitiesOnly=yes",
      "IdentityAgent=none",
      "ServerAliveInterval=15",
      "ServerAliveCountMax=2",
      `ProxyCommand=${proxyCommand}`,
    ].flatMap((option) => ["-o", option]);
    const child = (this.options.spawn ?? NodeChildProcess.spawn)(
      "ssh",
      [
        "-F",
        "none",
        ...options,
        "-i",
        identityFile,
        "-l",
        target.user,
        target.hostname,
        // The target runs its forced command instead; naming one keeps ssh from asking for a shell.
        "pac-cloud-link",
      ],
      { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
    );
    let stderr = "";
    let ended = false;
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-4_000);
    });
    const finish = () => {
      ended = true;
      if (route.tunnel?.child === child) this.drop(route);
    };
    child.once("error", (error) => {
      stderr += error.message;
      finish();
    });
    child.once("exit", finish);
    child.stdin.on("error", () => undefined);
    const wire = NodeStream.Duplex.from({ readable: child.stdout, writable: child.stdin });
    wire.on("error", () => undefined);
    const session = NodeHttp2.connect(pacCloudLinkUrl(computerId), {
      createConnection: () => wire,
      settings: HTTP2_SETTINGS,
    });
    session.once("connect", () => session.setLocalWindowSize(HTTP2_WINDOW_BYTES));
    let answered = false;
    // The gate's first frame: signed in, let through, and the gate is listening.
    session.once("remoteSettings", () => (answered = true));
    session.on("error", (error) => {
      stderr ||= error.message;
    });
    // Before that, ssh exits by itself and its words say why.
    session.once("close", () => answered && finish());
    const ready = (async () => {
      const deadline = Date.now() + (this.options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS);
      while (!ended && Date.now() < deadline) {
        if (answered) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      log.warn("pac.computer-link: cloud link did not open", {
        computer: computerId,
        ssh: stderr.trim().split("\n").at(-1) ?? "",
      });
      finish();
      child.kill();
      throw new CloudLinkError(failureText(name, stderr));
    })();
    ready.catch(() => undefined);
    return { key, child, wire, session, ready };
  }
}
