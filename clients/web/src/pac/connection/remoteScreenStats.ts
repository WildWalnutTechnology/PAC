/** What the controller measured over the last second; sent to the device as `stats` (protocol 2). */
export interface ScreenStats {
  /** Frames painted. */
  readonly fps: number;
  /** Unique refresh opportunities with new content, not hardware scanout. Local only. */
  readonly refreshFps?: number;
  /** Frames that arrived and were never painted (replaced by a newer one, or undecodable). */
  readonly dropped: number;
  readonly decodeMs: number;
  /** Received from the device, video and clipboard. */
  readonly kbps: number;
  readonly rttMs: number | null;
}

export function createStatsMeter(
  refresh?: Pick<Window, "requestAnimationFrame" | "cancelAnimationFrame">,
) {
  let painted = 0;
  let refreshed = 0;
  let pending: number | null = null;
  const onRefresh = () => {
    pending = null;
    refreshed++;
  };
  let dropped = 0;
  let decodeTotal = 0;
  let bytes = 0;
  let rttMs: number | null = null;
  let latestRttMs: number | null = null;
  return {
    received(byteLength: number) {
      bytes += byteLength;
    },
    painted(decodeMs: number) {
      painted += 1;
      // WebKit can submit multiple draws between screen updates. Schedule
      // at most one callback and do no work while the picture is static.
      if (refresh && pending === null) pending = refresh.requestAnimationFrame(onRefresh);
      decodeTotal += Math.max(0, decodeMs);
    },
    dispose() {
      if (pending !== null) refresh?.cancelAnimationFrame(pending);
      pending = null;
    },
    dropped(count = 1) {
      dropped += count;
    },
    rtt(ms: number) {
      if (!Number.isFinite(ms) || ms < 0) return;
      latestRttMs = Math.round(ms);
      rttMs = rttMs === null ? ms : Math.round(rttMs * 0.7 + ms * 0.3);
    },
    resetRtt() {
      latestRttMs = null;
      rttMs = null;
    },
    get latestRttMs() {
      return latestRttMs;
    },
    /** A WebView timer may be delayed by rendering or app suspension.
     * Count actual drops, but report frame and bit rates per second. */
    tick(elapsedMs = 1000): ScreenStats {
      const elapsed = Number.isFinite(elapsedMs) && elapsedMs >= 500 ? elapsedMs : 1000;
      const stats = {
        fps: Math.round((painted * 1000) / elapsed),
        ...(refresh ? { refreshFps: Math.round((refreshed * 1000) / elapsed) } : {}),
        dropped,
        decodeMs: painted === 0 ? 0 : Math.round((decodeTotal / painted) * 10) / 10,
        kbps: Math.round((bytes * 8) / elapsed),
        rttMs: rttMs === null ? null : Math.round(rttMs),
      };
      painted = 0;
      refreshed = 0;
      dropped = 0;
      decodeTotal = 0;
      bytes = 0;
      return stats;
    },
  };
}
