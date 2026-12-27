/**
 * How far this device's clock is from the runtime's, so run timers count from the runtime's
 * clock (a Mac with blocked NTP ran 36 s fast: "Thinking · 36s" at once). Learned from a send,
 * whose message the runtime stamps about halfway through the request; kept in localStorage.
 */

const STORAGE_KEY = "pac:server-clock-offset:v1";
/** A round trip longer than this says little about when the runtime stamped the message. */
const MAX_ROUND_TRIP_MS = 10_000;

/** runtime time − device time, in ms, from one request: null when the sample is not usable. */
export function offsetFromSample(
  serverIso: string,
  sentAtMs: number,
  receivedAtMs: number,
): number | null {
  const server = Date.parse(serverIso);
  const roundTrip = receivedAtMs - sentAtMs;
  if (Number.isNaN(server) || roundTrip < 0 || roundTrip > MAX_ROUND_TRIP_MS) return null;
  return Math.round(server - (sentAtMs + receivedAtMs) / 2);
}

let offsetMs: number = readStored();

function readStored(): number {
  try {
    const value = Number(globalThis.localStorage?.getItem(STORAGE_KEY));
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

/** Notes one request that created something on the runtime (see offsetFromSample). */
export function noteServerTime(serverIso: string, sentAtMs: number, receivedAtMs: number): void {
  const sample = offsetFromSample(serverIso, sentAtMs, receivedAtMs);
  if (sample === null) return;
  offsetMs = sample;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, String(sample));
  } catch {
    // Private window or blocked storage: the offset still holds for this session.
  }
}

/** The runtime's "now" as this device best knows it. */
export function serverNow(localNowMs: number = Date.now()): Date {
  return new Date(localNowMs + offsetMs);
}
