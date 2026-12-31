// oxlint-disable effecttsgo/global-timers -- wait briefly for the renderer's saved consent at startup.
import type { PacComputer } from "@t3tools/pac-account/model";

/** Local privacy intent survives a lost HTTP reply and an App restart. A saved
 * SSH registration by itself is never permission to reveal this device's IP. */
interface PrivacyMarkers {
  readonly has: (id: string) => boolean;
  readonly set: (id: string, blocked: boolean) => void;
}

export class ConnectionGuard {
  readonly #accepted = new Set<string>();
  readonly #waiting = new Map<string, () => void>();
  readonly #blocked = new Set<string>();
  readonly #markers: PrivacyMarkers;

  constructor(markers: PrivacyMarkers) {
    this.#markers = markers;
  }

  accepted(id: string) {
    return this.#accepted.has(id);
  }

  acknowledge(id: string) {
    this.#accepted.add(id);
    this.#waiting.get(id)?.();
  }

  block(id: string) {
    this.#blocked.add(id);
    this.#waiting.get(id)?.();
    this.#markers.set(id, true);
  }

  allow(id: string) {
    if (!this.#accepted.has(id)) throw new Error("Direct connection requires confirmation.");
    this.confirmed(id);
  }

  confirmed(id: string) {
    if (this.blocked(id)) this.#markers.set(id, false);
    this.#blocked.delete(id);
  }

  blocked(id: string) {
    return this.#blocked.has(id) || this.#markers.has(id);
  }

  clear() {
    this.#accepted.clear();
    for (const finish of this.#waiting.values()) finish();
  }

  async authorize(computer: PacComputer) {
    const id = computer.id;
    if (
      computer.connectionMode !== "direct" ||
      this.blocked(id) ||
      (computer.connectionRevision !== undefined && computer.connectionState !== "ready")
    ) {
      throw new Error("Waiting for a confirmed connection policy.");
    }
    if (!this.#accepted.has(id)) {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          this.#waiting.delete(id);
          resolve();
        };
        const timer = setTimeout(finish, 5000);
        this.#waiting.set(id, finish);
      });
    }
    if (!this.#accepted.has(id) || this.blocked(id))
      throw new Error("Direct connection requires confirmation.");
  }
}
