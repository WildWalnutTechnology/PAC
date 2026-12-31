// oxlint-disable effecttsgo/global-timers -- a raw socket handshake in the main process.
/**
 * A SOCKS5 CONNECT (RFC 1928, no authentication) through the device node's loopback proxy. The
 * socket it resolves with carries the tunnelled connection, paused: bytes the far side sent right
 * after the reply are pushed back, and the caller reads them first once it resumes the socket.
 */
import * as NodeNet from "node:net";

import * as Schema from "effect/Schema";

const REPLY_ERRORS: Readonly<Record<number, string>> = {
  1: "general failure",
  2: "not allowed by the proxy",
  3: "network unreachable",
  4: "host unreachable",
  5: "connection refused",
  6: "TTL expired",
  7: "command not supported",
  8: "address type not supported",
};

export class Socks5Error extends Schema.TaggedError<Socks5Error>()("Socks5Error", {
  message: Schema.String,
}) {}

export function socks5ConnectRequest(host: string, port: number): Buffer {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Socks5Error({ message: `Invalid port ${port}.` });
  }
  let address: Buffer;
  if (NodeNet.isIPv4(host)) {
    address = Buffer.from([0x01, ...host.split(".").map(Number)]);
  } else if (NodeNet.isIPv6(host)) {
    throw new Socks5Error({ message: "IPv6 destinations are not supported." });
  } else {
    const name = Buffer.from(host, "utf8");
    if (name.length === 0 || name.length > 255)
      throw new Socks5Error({ message: `Invalid host ${host}.` });
    address = Buffer.concat([Buffer.from([0x03, name.length]), name]);
  }
  const portBytes = Buffer.alloc(2);
  portBytes.writeUInt16BE(port);
  return Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), address, portBytes]);
}

/** Bytes in a CONNECT reply, or null while the reply is still incomplete. */
export function socks5ReplyLength(reply: Buffer): number | null {
  if (reply.length < 5) return null;
  const atyp = reply[3];
  const addressLength = atyp === 0x01 ? 4 : atyp === 0x04 ? 16 : atyp === 0x03 ? 1 + reply[4]! : -1;
  if (addressLength < 0)
    throw new Socks5Error({ message: "The proxy answered with an unknown address type." });
  const total = 4 + addressLength + 2;
  return reply.length >= total ? total : null;
}

export interface Socks5ConnectOptions {
  readonly proxy: { readonly host: string; readonly port: number };
  readonly host: string;
  readonly port: number;
  readonly timeoutMs: number;
}

export function socks5Connect(options: Socks5ConnectOptions): Promise<NodeNet.Socket> {
  const request = socks5ConnectRequest(options.host, options.port);
  return new Promise((resolve, reject) => {
    const socket = NodeNet.connect({ host: options.proxy.host, port: options.proxy.port });
    let stage: "greeting" | "connect" = "greeting";
    let buffered = Buffer.alloc(0);
    let settled = false;
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(new Socks5Error({ message }));
    };
    const timer = setTimeout(
      () => fail(`${options.host}:${options.port} did not answer in time.`),
      options.timeoutMs,
    );
    const onData = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      if (stage === "greeting") {
        if (buffered.length < 2) return;
        if (buffered[0] !== 0x05 || buffered[1] !== 0x00) {
          return fail("The proxy refused a connection without authentication.");
        }
        buffered = buffered.subarray(2);
        stage = "connect";
        socket.write(request);
      }
      let length: number | null;
      try {
        length = socks5ReplyLength(buffered);
      } catch (cause) {
        return fail((cause as Error).message);
      }
      if (length === null) return;
      if (buffered[0] !== 0x05) return fail("The proxy did not answer in SOCKS5.");
      if (buffered[1] !== 0x00) {
        const reason = REPLY_ERRORS[buffered[1]!] ?? `error ${buffered[1]}`;
        return fail(`${options.host}:${options.port} could not be reached: ${reason}.`);
      }
      settled = true;
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
      socket.pause();
      const rest = buffered.subarray(length);
      if (rest.length > 0) socket.unshift(rest);
      resolve(socket);
    };
    const onError = (cause: Error) =>
      fail(`The device network could not be reached: ${cause.message}`);
    const onClose = () => fail("The proxy closed the connection.");
    socket.once("connect", () => socket.write(Buffer.from([0x05, 0x01, 0x00])));
    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
  });
}
