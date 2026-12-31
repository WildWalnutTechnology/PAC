/**
 * The account picture as a data URL. The App's pages send external requests through a
 * connected computer's tunnel (networkPolicy), so a picture URL does not load before a
 * computer is connected, or while the tunnel is down. The main process reads the picture with
 * the account client's fetch and hands the pages its bytes.
 */
const MAX_BYTES = 1_000_000;
const TIMEOUT_MS = 15_000;
const RETRY_AFTER_MS = 60_000;

export interface PacAvatarCacheOptions {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** The picture of the current URL was read; the snapshot changed. */
  readonly onReady: () => void;
  readonly now: () => number;
}

export class PacAvatarCache {
  readonly #options: PacAvatarCacheOptions;
  #url: string | null = null;
  #data: string | null = null;
  #pending: Promise<void> | null = null;
  #failedAt: number | null = null;

  constructor(options: PacAvatarCacheOptions) {
    this.#options = options;
  }

  /** What the pages show for the account's picture URL: its bytes once read, the URL before. */
  resolve(url: string | null): string | null {
    if (url === null || !/^https?:\/\//iu.test(url)) {
      this.#url = null;
      this.#data = null;
      return url;
    }
    if (url !== this.#url) {
      this.#url = url;
      this.#data = null;
      this.#failedAt = null;
    }
    if (this.#data !== null) return this.#data;
    const failedAt = this.#failedAt;
    if (
      this.#pending === null &&
      (failedAt === null || this.#options.now() - failedAt >= RETRY_AFTER_MS)
    ) {
      this.#pending = this.#load(url);
    }
    return url;
  }

  /** The read in flight, if any, has ended. */
  async settled(): Promise<void> {
    await this.#pending;
  }

  async #load(url: string): Promise<void> {
    let data: string | null = null;
    try {
      const response = await this.#options.fetch(url, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        referrerPolicy: "no-referrer",
      });
      const type = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (response.ok && /^image\/(png|jpeg|webp|gif)$/u.test(type)) {
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.byteLength > 0 && bytes.byteLength <= MAX_BYTES) {
          data = `data:${type};base64,${bytes.toString("base64")}`;
        }
      }
    } catch {
      data = null;
    }
    this.#pending = null;
    if (this.#url !== url) return;
    if (data === null) {
      this.#failedAt = this.#options.now();
      return;
    }
    this.#data = data;
    this.#options.onReady();
  }
}
