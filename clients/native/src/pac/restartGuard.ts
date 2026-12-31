import * as Context from "effect/Context";
import { PAC_PRODUCT } from "./product.ts";
import { PAC_RESTART_REQUEST_CHANNEL } from "./ipcChannels.ts";

type Window = Pick<Electron.WebContents, "id" | "send" | "once">;

interface Attempt {
  readonly id: number;
  readonly pending: Set<number>;
  readonly resolve: (allowed: boolean) => void;
  committed: boolean;
}

/** A menu, device request or renderer can initiate a restart. Ask every PAC
 * window to stop accepting cloud work and wait for a fresh vote from each one.
 * Keeping the reservation until failure closes the check-to-quit race. */
export class PacRestartGuard {
  readonly #windows = new Map<number, Window>();
  #next = 0;
  #attempt: Attempt | null = null;

  track(page: Window) {
    if (!this.#windows.has(page.id)) {
      this.#windows.set(page.id, page);
      page.once("destroyed", () => {
        this.#windows.delete(page.id);
        if (this.#attempt && !this.#attempt.committed) this.release();
      });
    }
    // A renderer reload keeps its webContents id but loses its reservation.
    if (this.#attempt) {
      if (!this.#attempt.committed) this.release();
      else this.#send(page, this.#attempt.id);
    }
  }

  #send(page: Window, request: number | null) {
    try {
      page.send(PAC_RESTART_REQUEST_CHANNEL, request);
    } catch {
      if (request !== null && !this.#attempt?.committed) this.release();
    }
  }

  reply(sender: number, request: number, allowed: boolean) {
    const attempt = this.#attempt;
    if (!attempt || attempt.committed || request !== attempt.id || !this.#windows.has(sender))
      return;
    // Approval can be withdrawn by the same window up to the last synchronous
    // check, including while other windows or the filesystem are responding.
    if (!allowed) this.release();
    else if (attempt.pending.delete(sender) && !attempt.pending.size) attempt.resolve(true);
  }

  commit(): boolean {
    const attempt = this.#attempt;
    if (!attempt || attempt.committed || attempt.pending.size) return false;
    attempt.committed = true;
    return true;
  }

  async acquire(signal: AbortSignal, main?: Window): Promise<boolean> {
    if (this.#attempt || signal.aborted) return false;
    if (main) this.track(main);
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const attempt: Attempt = {
      id: ++this.#next,
      pending: new Set(this.#windows.keys()),
      resolve,
      committed: false,
    };
    this.#attempt = attempt;
    // Startup recovery can run before the first renderer exists.
    if (!attempt.pending.size) return true;
    const cancel = () => {
      if (this.#attempt === attempt) this.release();
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      for (const page of this.#windows.values()) {
        if (this.#attempt !== attempt) break;
        this.#send(page, attempt.id);
      }
      return (await promise) && this.#attempt === attempt;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  release() {
    const attempt = this.#attempt;
    if (!attempt) return;
    this.#attempt = null;
    attempt.resolve(false);
    for (const page of this.#windows.values()) this.#send(page, null);
  }
}

export const pacRestartGuard = new PacRestartGuard();

export const PacInstallGuard = Context.Reference<Pick<
  PacRestartGuard,
  "acquire" | "commit" | "release"
> | null>("@t3tools/desktop/pac/PacInstallGuard", {
  defaultValue: () => (PAC_PRODUCT ? pacRestartGuard : null),
});
