const INITIAL_DELAY_MS = 500;
const MAX_DELAY_MS = 15_000;
const STABLE_MS = 10_000;
const HANDSHAKE_MS = 12_000;

/** One pending retry per operation. An OS network hint never breaks a working stream. */
export function computerConnectionRetry(connect: () => void | Promise<void>) {
  const controller = new AbortController();
  let delay = INITIAL_DELAY_MS;
  let connectedAt: number | null = null;
  let pending = false;
  let timer: number | undefined;

  const cancel = () => {
    pending = false;
    window.clearTimeout(timer);
  };
  const wake = () => {
    if (!pending || controller.signal.aborted || navigator.onLine === false) return;
    cancel();
    void connect();
  };
  window.addEventListener("online", wake, { signal: controller.signal });
  const resume = () => {
    if (document.visibilityState === "visible") wake();
  };
  document.addEventListener("visibilitychange", resume, { signal: controller.signal });
  window.addEventListener("pageshow", resume, { signal: controller.signal });
  return {
    signal: controller.signal,
    cancel,
    // Neither an open WebSocket nor a TCP connection guarantees a usable picture.
    connecting(expire: () => void, timeoutMs = HANDSHAKE_MS) {
      cancel();
      timer = window.setTimeout(expire, timeoutMs);
    },
    connected() {
      cancel();
      connectedAt = performance.now();
    },
    schedule(pollMs?: number) {
      if (pending || controller.signal.aborted) return;
      window.clearTimeout(timer);
      if (connectedAt !== null && performance.now() - connectedAt >= STABLE_MS)
        delay = INITIAL_DELAY_MS;
      connectedAt = null;
      pending = true;
      if (navigator.onLine === false) return;
      timer = window.setTimeout(
        wake,
        pollMs ?? Math.min(MAX_DELAY_MS, delay * (0.8 + 0.4 * Math.random())),
      );
      if (pollMs === undefined) delay = Math.min(MAX_DELAY_MS, delay * 2);
    },
    dispose() {
      controller.abort();
      cancel();
    },
  };
}
