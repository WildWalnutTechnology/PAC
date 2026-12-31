import type { PacDeviceNodeEntry } from "@t3tools/pac-account/model";
import { deviceGatewayKeyLines } from "@t3tools/pac-connection/deviceNode";

type ApplyKeys = (id: string, lines: string, signal: AbortSignal) => Promise<boolean>;

export class GatewayKeySync {
  readonly #devices: () => Promise<readonly PacDeviceNodeEntry[]>;
  readonly #apply: ApplyKeys;
  readonly #applied = new Map<string, { lines: string; at: number }>();
  #cache: { lines: string; headless: boolean; expires: number } | undefined;
  #pending: AbortController | undefined;

  constructor(devices: () => Promise<readonly PacDeviceNodeEntry[]>, apply: ApplyKeys) {
    this.#devices = devices;
    this.#apply = apply;
  }

  reset() {
    this.#pending?.abort();
    this.#pending = undefined;
    this.#cache = undefined;
    this.#applied.clear();
  }

  forget(id: string) {
    this.#applied.delete(id);
  }

  async sync(ids: readonly string[], now: number): Promise<void> {
    if (this.#pending || !ids.length) return;
    const request = new AbortController();
    const { signal } = request;
    this.#pending = request;
    try {
      if (!this.#cache || now >= this.#cache.expires) {
        const devices = await this.#devices();
        if (signal.aborted) return;
        // A disabled server no longer has a gateway key. Keep checking on the 15s
        // watchdog tick while it is enrolled so re-enabling it is noticed promptly.
        const headless = devices.some((device) => device.headless);
        this.#cache = {
          lines: deviceGatewayKeyLines(devices),
          headless,
          expires: now + (headless ? 15_000 : 60_000),
        };
      }
      const { lines, headless } = this.#cache;
      for (const id of ids) {
        const applied = this.#applied.get(id);
        // On restart an opted-out server may still have a key left from a previous run.
        if (!applied && !headless && !lines) continue;
        if (applied?.lines === lines && now - applied.at < 1_800_000) continue;
        const ok = await this.#apply(id, lines, signal);
        if (signal.aborted) return;
        if (ok) this.#applied.set(id, { lines, at: now });
      }
    } catch {
      // The account or computer could not be reached. Retry on the next watchdog tick.
    } finally {
      if (this.#pending === request) this.#pending = undefined;
    }
  }
}
