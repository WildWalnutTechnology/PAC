/**
 * Progress of a download for 一键更新 and App Center: bytes so far, the total when known, and the
 * speed over the last few seconds. Reports at most a few times a second.
 */
import type { PacProgress } from "@t3tools/pac-contracts";

export interface TransferMeter {
  /** Counts bytes just received. */
  add(bytes: number): void;
  /** Reports where the download stands now, however soon after the last report. */
  flush(): void;
}

export function createTransferMeter(input: {
  readonly total?: number;
  readonly report: (progress: PacProgress) => void;
  readonly now?: () => number;
  /** Least time between two reports. */
  readonly intervalMs?: number;
  /** How far back the speed looks. */
  readonly windowMs?: number;
}): TransferMeter {
  const now = input.now ?? Date.now;
  const intervalMs = input.intervalMs ?? 250;
  const windowMs = input.windowMs ?? 3_000;
  const samples: Array<{ readonly at: number; readonly bytes: number }> = [];
  let transferred = 0;
  let reportedAt = Number.NEGATIVE_INFINITY;

  const speed = (at: number): number | undefined => {
    const first = samples[0];
    if (!first || at - first.at < 250) return undefined;
    return Math.max(0, Math.round(((transferred - first.bytes) * 1000) / (at - first.at)));
  };
  const report = (at: number) => {
    reportedAt = at;
    const bytesPerSecond = speed(at);
    input.report({
      phase: "downloading",
      transferred,
      ...(input.total ? { total: input.total } : {}),
      ...(bytesPerSecond !== undefined ? { bytesPerSecond } : {}),
    });
  };

  samples.push({ at: now(), bytes: 0 });
  return {
    add(bytes) {
      transferred += bytes;
      const at = now();
      samples.push({ at, bytes: transferred });
      // Keep one sample at or before the window's start, so the speed covers the whole window.
      while (samples.length > 2 && at - samples[1]!.at >= windowMs) samples.shift();
      if (at - reportedAt >= intervalMs) report(at);
    },
    flush() {
      report(now());
    },
  };
}
