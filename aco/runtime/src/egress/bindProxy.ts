// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/extends-native-error -- A loopback socket proxy outside Effect.
/**
 * 出口 IP: SOCKS5 + HTTP proxy on 127.0.0.1 whose connections leave from `localAddress`. Hosts
 * resolve here, IPv4 only, so DNS answers or IPv6 cannot pick another way out. On Linux only this
 * user's processes may use it (client socket owner in /proc/net/tcp), not other local users.
 */
import * as NodeDns from "node:dns";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";

import { isPublicIpv4 } from "@t3tools/pac-contracts";

import { hostPlatform } from "../util.ts";

const HANDSHAKE_TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 20_000;
const MAX_HEAD_BYTES = 64 * 1024;

export interface BindProxy {
  /** The address every outbound connection leaves from. */
  readonly localAddress: string;
  /** The port on 127.0.0.1. */
  readonly port: number;
  close(): Promise<void>;
}

export interface BindProxyOptions {
  localAddress: string;
  /** Who may use the proxy; default: processes of this user (see `sameUserClient`). */
  allowClient?: (socket: NodeNet.Socket) => boolean;
  /** A host name to one IPv4 address; default: the system resolver. */
  lookup?: (host: string) => Promise<string>;
  /**
   * Whether a destination leaves from `localAddress`; default: public IPv4 only. Tailnet
   * (100.64/10), the private network and loopback keep their own interface's source address.
   */
  bindsDestination?: (address: string) => boolean;
}

/** `ip:port` the way /proc/net/tcp writes it: the address's bytes reversed, both in hex. */
const procAddress = (ip: string, port: number) =>
  ip
    .split(".")
    .map((octet) => Number(octet).toString(16).padStart(2, "0"))
    .reverse()
    .join("")
    .toUpperCase() +
  ":" +
  port.toString(16).toUpperCase().padStart(4, "0");

/** The uid owning the client end of a TCP connection, from a /proc/net/tcp table. */
export function tcpSocketOwner(
  table: string,
  client: { address: string; port: number },
  server: { address: string; port: number },
): number | undefined {
  const local = procAddress(client.address, client.port);
  const remote = procAddress(server.address, server.port);
  for (const line of table.split("\n").slice(1)) {
    const columns = line.trim().split(/\s+/);
    if (columns[1] !== local || columns[2] !== remote) continue;
    const uid = Number(columns[7]);
    return Number.isInteger(uid) ? uid : undefined;
  }
  return undefined;
}

/** On Linux, whether the client socket belongs to this process's user; elsewhere loopback is enough. */
export function sameUserClient(socket: NodeNet.Socket): boolean {
  if (hostPlatform() !== "linux" || typeof process.getuid !== "function") return true;
  const { remoteAddress, remotePort, localAddress, localPort } = socket;
  if (!remoteAddress || !remotePort || !localAddress || !localPort) return false;
  let table: string;
  try {
    table = NodeFS.readFileSync("/proc/net/tcp", "utf8");
  } catch {
    return false;
  }
  const owner = tcpSocketOwner(
    table,
    { address: remoteAddress, port: remotePort },
    { address: localAddress, port: localPort },
  );
  return owner === process.getuid();
}

const systemLookup = async (host: string) =>
  (await NodeDns.promises.lookup(host, { family: 4 })).address;

class ProxyError extends Error {
  /** SOCKS5 reply code. */
  readonly socks: number;
  constructor(message: string, socks: number) {
    super(message);
    this.socks = socks;
  }
}

/** Bytes of a client socket read on demand during the handshake. */
class Intake {
  private buffer = Buffer.alloc(0);
  private wake: (() => void) | undefined;
  private closed = false;
  private readonly socket: NodeNet.Socket;

  constructor(socket: NodeNet.Socket) {
    this.socket = socket;
    socket.on("data", this.onData);
    socket.once("close", this.onClose);
  }

  private readonly onData = (chunk: Buffer) => {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (this.buffer.length > MAX_HEAD_BYTES) this.socket.destroy();
    this.wake?.();
  };

  private readonly onClose = () => {
    this.closed = true;
    this.wake?.();
  };

  private async more(): Promise<void> {
    if (this.closed) throw new Error("client closed");
    await new Promise<void>((resolve) => {
      this.wake = resolve;
    });
    this.wake = undefined;
  }

  async peek(): Promise<number> {
    while (this.buffer.length < 1) await this.more();
    return this.buffer[0]!;
  }

  async bytes(count: number): Promise<Buffer> {
    while (this.buffer.length < count) await this.more();
    const taken = this.buffer.subarray(0, count);
    this.buffer = this.buffer.subarray(count);
    return taken;
  }

  /** An HTTP request head, through the blank line. */
  async head(): Promise<string> {
    let end = this.buffer.indexOf("\r\n\r\n");
    while (end < 0) {
      await this.more();
      end = this.buffer.indexOf("\r\n\r\n");
    }
    return (await this.bytes(end + 4)).toString("latin1");
  }

  /** Stops reading; returns what came after the handshake. */
  release(): Buffer {
    this.socket.off("data", this.onData);
    this.socket.off("close", this.onClose);
    this.socket.pause();
    const rest = this.buffer;
    this.buffer = Buffer.alloc(0);
    return rest;
  }
}

function splitHostPort(target: string): { host: string; port: number } | undefined {
  const at = target.lastIndexOf(":");
  if (at <= 0) return undefined;
  const port = Number(target.slice(at + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return undefined;
  return { host: target.slice(0, at), port };
}

const HOP_BY_HOP = /^(proxy-connection|proxy-authorization|connection|keep-alive)\s*:/i;

export async function startBindProxy(options: BindProxyOptions): Promise<BindProxy> {
  const { localAddress } = options;
  const allowClient = options.allowClient ?? sameUserClient;
  const lookup = options.lookup ?? systemLookup;
  const bindsDestination = options.bindsDestination ?? isPublicIpv4;
  const sockets = new Set<NodeNet.Socket>();
  let ownPort = 0;

  const track = (socket: NodeNet.Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
  };

  /** A connection to host:port that leaves from `localAddress`. */
  const open = async (rawHost: string, port: number): Promise<NodeNet.Socket> => {
    const host = rawHost.replace(/^\[(.*)\]$/, "$1");
    if (NodeNet.isIPv6(host)) throw new ProxyError("IPv6 destinations are not served", 8);
    let address: string;
    try {
      address = NodeNet.isIPv4(host) ? host : await lookup(host);
    } catch {
      throw new ProxyError(`cannot resolve ${host}`, 4);
    }
    if (address.startsWith("127.") && port === ownPort) {
      throw new ProxyError("refusing to connect to itself", 2);
    }
    return new Promise((resolve, reject) => {
      const upstream = NodeNet.connect({
        host: address,
        port,
        family: 4,
        ...(bindsDestination(address) ? { localAddress } : {}),
      });
      track(upstream);
      upstream.setTimeout(CONNECT_TIMEOUT_MS, () =>
        upstream.destroy(new ProxyError("connect timed out", 4)),
      );
      upstream.once("connect", () => {
        upstream.setTimeout(0);
        resolve(upstream);
      });
      upstream.once("error", (error) =>
        reject(
          error instanceof ProxyError
            ? error
            : new ProxyError(
                error.message,
                (error as NodeJS.ErrnoException).code === "ECONNREFUSED" ? 5 : 1,
              ),
        ),
      );
    });
  };

  const splice = (client: NodeNet.Socket, intake: Intake, upstream: NodeNet.Socket) => {
    if (client.destroyed) {
      upstream.destroy();
      return;
    }
    const rest = intake.release();
    if (rest.length > 0) upstream.write(rest);
    client.setTimeout(0);
    client.once("close", () => upstream.destroy());
    upstream.once("close", () => client.destroy());
    client.pipe(upstream);
    upstream.pipe(client);
  };

  const socks = async (client: NodeNet.Socket, intake: Intake) => {
    const [, count] = await intake.bytes(2);
    const methods = await intake.bytes(count!);
    if (!methods.includes(0)) {
      client.end(Buffer.from([5, 0xff]));
      return;
    }
    client.write(Buffer.from([5, 0]));
    const reply = (code: number) => client.end(Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]));
    const [version, command, , type] = await intake.bytes(4);
    if (version !== 5) return reply(1);
    let host: string;
    if (type === 1) host = [...(await intake.bytes(4))].join(".");
    else if (type === 3) host = (await intake.bytes((await intake.bytes(1))[0]!)).toString("utf8");
    else return reply(8);
    const port = (await intake.bytes(2)).readUInt16BE(0);
    if (command !== 1) return reply(7);
    let upstream: NodeNet.Socket;
    try {
      upstream = await open(host, port);
    } catch (error) {
      return reply(error instanceof ProxyError ? error.socks : 1);
    }
    const bound = Buffer.alloc(10);
    bound.set([5, 0, 0, 1]);
    (upstream.localAddress ?? "0.0.0.0").split(".").forEach((octet, index) => {
      bound[4 + index] = Number(octet) & 0xff;
    });
    bound.writeUInt16BE(upstream.localPort ?? 0, 8);
    client.write(bound);
    splice(client, intake, upstream);
  };

  const http = async (client: NodeNet.Socket, intake: Intake) => {
    const respond = (status: string) =>
      client.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    const [requestLine = "", ...headerLines] = (await intake.head()).split("\r\n");
    const [method, target, version] = requestLine.split(" ");
    if (!method || !target || !version?.startsWith("HTTP/")) return respond("400 Bad Request");
    if (method === "CONNECT") {
      const destination = splitHostPort(target);
      if (!destination) return respond("400 Bad Request");
      let upstream: NodeNet.Socket;
      try {
        upstream = await open(destination.host, destination.port);
      } catch {
        return respond("502 Bad Gateway");
      }
      client.write("HTTP/1.1 200 Connection established\r\n\r\n");
      return splice(client, intake, upstream);
    }
    let url: URL;
    try {
      url = new URL(target);
    } catch {
      return respond("400 Bad Request");
    }
    if (url.protocol !== "http:") return respond("400 Bad Request");
    let upstream: NodeNet.Socket;
    try {
      upstream = await open(url.hostname, Number(url.port || 80));
    } catch {
      return respond("502 Bad Gateway");
    }
    // One request per connection: the next one may be for another host.
    const headers = headerLines.filter((line) => line.length > 0 && !HOP_BY_HOP.test(line));
    upstream.write(
      `${method} ${url.pathname}${url.search} ${version}\r\n${[...headers, "Connection: close"].join("\r\n")}\r\n\r\n`,
    );
    splice(client, intake, upstream);
  };

  const server = NodeNet.createServer((client) => {
    track(client);
    if (!allowClient(client)) {
      client.destroy();
      return;
    }
    client.setTimeout(HANDSHAKE_TIMEOUT_MS, () => client.destroy());
    const intake = new Intake(client);
    void (async () =>
      (await intake.peek()) === 5 ? socks(client, intake) : http(client, intake))().catch(() =>
      client.destroy(),
    );
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  ownPort = (server.address() as NodeNet.AddressInfo).port;
  server.on("error", () => undefined);

  return {
    localAddress,
    port: ownPort,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
