import type { PacAccountClientOptions } from "./client.ts";

// A stalled DNS/TLS path has delivered nothing. Start the anonymous alternate
// check earlier there; give a response already in progress more time per chunk.
const FIRST_BYTE_MS = 600;
const SLOW_READ_MS = 1_200;
const PROBE_TIMEOUT_MS = 1_500;
type Entry = "api" | "email" | "unavailable" | "unknown";

/** Electron reports the error directly. Node's fetch wraps it in a TypeError. */
export function trustError(cause: unknown): boolean {
  for (let depth = 0; depth < 3 && cause; depth++) {
    const code = typeof cause === "object" && "code" in cause ? String(cause.code) : "";
    if (
      /cert_|certificate|redirect|self_signed|unable_to_verify/iu.test(`${String(cause)} ${code}`)
    )
      return true;
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return false;
}

/** Probe only configured origins. No cookies, bearer token, PKCE data or account lookup. */
export class AccountEntry {
  readonly #fetch: PacAccountClientOptions["fetch"];
  readonly #pending = new Map<string, Promise<Entry>>();

  constructor(fetch: PacAccountClientOptions["fetch"]) {
    this.#fetch = fetch;
  }

  #probe(base: string): Promise<Entry> {
    const pending = this.#pending.get(base);
    if (pending) return pending;
    const result = this.#head(base).finally(() => this.#pending.delete(base));
    this.#pending.set(base, result);
    return result;
  }

  async #head(base: string): Promise<Entry> {
    const url = new URL("/api/app/entry", base);
    try {
      const signal = AbortSignal.timeout(PROBE_TIMEOUT_MS);
      const response = await untilAbort(
        signal,
        this.#fetch(url.href, {
          method: "HEAD",
          credentials: "omit",
          cache: "no-store",
          redirect: "error",
          signal,
        }),
      );
      if (response.redirected || (response.url && response.url !== url.href)) return "unknown";
      if (response.status >= 500 && !response.headers.has("Retry-After")) return "unavailable";
      if (response.status !== 204) return "unknown";
      const entry = response.headers.get("PAC-App-Entry");
      return entry === "email" || entry === "api" ? entry : "unknown";
    } catch (error) {
      return trustError(error) ? "unknown" : "unavailable";
    }
  }

  async login(primary: string, alternate: string | null): Promise<string> {
    if (!alternate || (await this.#probe(primary)) !== "unavailable") return primary;
    return (await this.#probe(alternate)) === "email" ? alternate : primary;
  }

  /** A confirmed alternate can shorten a silent GET. Keep the original deadline
   * through the body on every route, including a refusal with a stalled body. */
  async read(
    url: string,
    init: RequestInit & { signal: AbortSignal },
    alternate?: string | null,
  ): Promise<{ response: Response; text: string }> {
    const controller = alternate ? new AbortController() : undefined;
    const signal = controller?.signal ?? init.signal;
    const abort = () => controller?.abort();
    if (controller) init.signal.addEventListener("abort", abort, { once: true });
    let probe: Promise<Entry> | undefined;
    let slow: AbortSignal | undefined;
    const check = () => {
      if (!alternate) return;
      const observed = slow;
      probe ??= this.#probe(alternate);
      void probe.then((entry) => {
        if (slow === observed && (entry === "api" || entry === "email")) abort();
      });
    };
    const disarm = () => {
      slow?.removeEventListener("abort", check);
      slow = undefined;
    };
    const arm = (wait: number) => {
      disarm();
      slow = AbortSignal.timeout(wait);
      slow.addEventListener("abort", check, { once: true });
    };
    const progress = () => arm(SLOW_READ_MS);
    if (alternate) arm(FIRST_BYTE_MS);
    try {
      const response = await untilAbort(signal, this.#fetch(url, { ...init, signal }));
      disarm();
      const watch = alternate && response.ok && !response.headers.has("retry-after");
      if (watch) progress();
      try {
        return { response, text: await readBody(response, signal, watch ? progress : undefined) };
      } catch (cause) {
        if (response.ok) throw cause;
        // Status and Retry-After are authoritative even if the body never finishes.
        return { response, text: "" };
      }
    } finally {
      disarm();
      init.signal.removeEventListener("abort", abort);
    }
  }
}

/** Native fetch and buffered response implementations may ignore abort after headers. */
function untilAbort<T>(signal: AbortSignal, pending: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error("Account request timed out."));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    void pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function readBody(response: Response, signal: AbortSignal, progress?: () => void) {
  if (!response.body?.getReader || typeof TextDecoder === "undefined")
    return untilAbort(signal, response.text());
  const reader = response.body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });
  try {
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw new Error("Account response timed out.");
      if (done) return text + decoder.decode();
      if (value.byteLength === 0) continue;
      progress?.();
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}
