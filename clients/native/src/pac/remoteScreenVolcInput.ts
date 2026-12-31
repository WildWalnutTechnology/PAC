// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Main-only, per-session encryption and SDK pacing.
import * as NodeCrypto from "node:crypto";

import { encodeScreenFrame, SCREEN_FRAME } from "./remoteScreenFrames.ts";

const DOMAIN = Buffer.from("PAC/screen/input/v1");
// A press or release may borrow one slot. Even a continuous burst is
// limited to 2 + floor(1000 / 21) packets/s (at most 25,088 bytes).
const PACKET_INTERVAL = 21;
const IMMEDIATE = new Set(["down", "up", "keydown", "keyup", "reset"]);
const MAX_PLAINTEXT = 512 - 12 - 16;

/**
 * Every input is written to PAC first, including the ones we cannot fit in a
 * room message. Sending a copy never delays the reliable copy for a timer or
 * an SDK acknowledgement. Keys stay in main and the authenticated PAC host.
 */
export function createVolcInput(value: unknown, deliver: (packet: Buffer) => void) {
  if (typeof value !== "string" || value.length !== 44) return null;
  const key = Buffer.from(value, "base64");
  if (key.length !== 32 || key.toString("base64") !== value) return null;

  let sequence = 0;
  let nextSend = 0;
  let immediate = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Buffer[] = [];
  let size = 2;
  let barrier = false;
  let closed = false;
  const flush = () => {
    timer = undefined;
    if (closed || !pending.length) return;
    const now = performance.now();
    const wait = nextSend - now - (immediate ? PACKET_INTERVAL : 0);
    if (wait > 0) {
      timer = setTimeout(flush, Math.ceil(wait));
      timer.unref();
      return;
    }
    const batch = pending;
    pending = [];
    size = 2;
    immediate = false;
    nextSend = Math.max(now, nextSend) + PACKET_INTERVAL;
    try {
      const nonce = NodeCrypto.randomBytes(12);
      const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(DOMAIN);
      const body = "[" + batch.map((b) => b.toString("utf8")).join(",") + "]";
      deliver(
        Buffer.concat([nonce, cipher.update(body, "utf8"), cipher.final(), cipher.getAuthTag()]),
      );
    } catch {
      // The ordered copies are already on PAC. Never retry a press or click.
    }
  };

  return {
    send(control: Record<string, unknown>, reliable: (frame: Buffer) => void) {
      // Go's JSON field lookup is case-insensitive. Never trust a page's sequence.
      const clean = Object.fromEntries(
        Object.entries(control).filter(([field]) => field.toLowerCase() !== "inputseq"),
      );
      const body = Buffer.from(JSON.stringify({ ...clean, inputSeq: ++sequence }));
      reliable(encodeScreenFrame(SCREEN_FRAME.control, body));
      if (closed || barrier) {
        barrier = false;
        return;
      }
      const added = body.length + (pending.length ? 1 : 0);
      if (pending.length >= 16 || added + size > MAX_PLAINTEXT) return;
      size += added;
      pending.push(body);
      // Do not wait behind a move, and never reorder events within a batch.
      if (!immediate && typeof control.kind === "string" && IMMEDIATE.has(control.kind)) {
        immediate = true;
        if (timer) clearTimeout(timer);
        timer = undefined;
      }
      if (!timer) flush();
    },
    // A paste, a display change or a revocation must not be overtaken. Keep
    // the next input on PAC only. The receiver will see a gap until it arrives.
    fence() {
      barrier = true;
    },
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      pending = [];
      key.fill(0);
    },
  };
}
