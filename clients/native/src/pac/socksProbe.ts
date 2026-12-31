// oxlint-disable effecttsgo/global-timers -- a raw socket round trip in the main process.
/**
 * Round trip to a gateway computer, which has no pac-node peer to ping: a SOCKS5 CONNECT through
 * the tunnel's dynamic forward to the computer's loopback sshd. The first byte back (banner or
 * refused channel) has crossed device → gateway hop → computer and back once.
 */
import * as NodeNet from "node:net";

/** SOCKS5: greeting (no auth) and the method reply. */
const GREETING = Buffer.from([0x05, 0x01, 0x00]);
const METHOD_REPLY_LENGTH = 2;
/** CONNECT 127.0.0.1:22 on the far side. */
const CONNECT = Buffer.from([0x05, 0x01, 0x00, 0x01, 127, 0, 0, 1, 0x00, 22]);
/** VER REP RSV ATYP(IPv4) ADDR(4) PORT(2). */
const CONNECT_REPLY_LENGTH = 10;

/**
 * Milliseconds from sending CONNECT to the first byte after the CONNECT reply (or to the far
 * side closing the channel); null when the forward is not listening or nothing comes back.
 */
export function socksRoundTrip(
  port: number,
  options: { readonly timeoutMs?: number; readonly now?: () => number } = {},
): Promise<number | null> {
  const now = options.now ?? (() => performance.now());
  const timeoutMs = options.timeoutMs ?? 5_000;
  return new Promise((resolve) => {
    const socket = NodeNet.connect({ host: "127.0.0.1", port });
    let received = 0;
    let sentAt: number | null = null;
    let settled = false;
    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value === null ? null : Math.max(0, value));
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.once("connect", () => socket.write(GREETING));
    socket.on("data", (chunk: Buffer) => {
      const before = received;
      received += chunk.length;
      if (before < METHOD_REPLY_LENGTH) {
        if (received < METHOD_REPLY_LENGTH) return;
        const method = before === 0 ? chunk[1] : chunk[0];
        if (chunk[0] !== 0x05 && before === 0) return finish(null);
        if (method !== 0x00) return finish(null);
        sentAt = now();
        socket.write(CONNECT);
        if (received <= METHOD_REPLY_LENGTH) return;
      }
      if (sentAt !== null && received > METHOD_REPLY_LENGTH + CONNECT_REPLY_LENGTH) {
        finish(now() - sentAt);
      }
    });
    // The far side refusing the channel also ends one full round trip.
    socket.once("end", () => finish(sentAt === null ? null : now() - sentAt));
    socket.once("error", () => finish(null));
  });
}
