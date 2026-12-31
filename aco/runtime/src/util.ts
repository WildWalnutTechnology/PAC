// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/extends-native-error -- Plain helpers shared by PAC modules outside Effect.
/** Small helpers shared by PAC modules. No Effect, no server imports. */
import * as NodeCrypto from "node:crypto";

import { errorLines, errorText, type ErrorTemplate } from "./locale/routeErrors.ts";
import { json, pacError } from "./module.ts";

/** Thrown inside handlers; the runtime turns it into a PacError response. */
export class PacHttpError extends Error {
  static readonly text = errorText;
  static readonly lines = errorLines;
  readonly #template?: ErrorTemplate;
  get text() {
    return this.#template ?? this.message;
  }
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  constructor(status: number, code: string, message: string | ErrorTemplate, details?: unknown) {
    super(typeof message === "string" ? message : message.original);
    if (typeof message !== "string") this.#template = message;
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const errorResponse = (error: unknown): Response => {
  if (error instanceof PacHttpError)
    return pacError(error.status, error.code, error.text, error.details);
  const candidate = error as { status?: unknown; code?: unknown; details?: unknown } | null;
  if (typeof candidate?.status === "number" && typeof candidate.code === "string") {
    const typed = candidate as { status: number; code: string; details?: unknown };
    return json(
      {
        error: typed.code,
        message: error instanceof Error ? error.message : String(error),
        ...(typed.details === undefined ? {} : { details: typed.details }),
      },
      typed.status,
    );
  }
  return json(
    { error: "internal_error", message: error instanceof Error ? error.message : String(error) },
    500,
  );
};

export async function readBoundedJson(req: Request, maxBytes: number): Promise<unknown> {
  const reader = req.body?.getReader();
  if (!reader) throw new PacHttpError(400, "invalid_json", "Request body required.");
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new PacHttpError(413, "too_large", "Request body too large.");
    }
    parts.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    throw new PacHttpError(400, "invalid_json", "Request body is not valid JSON.");
  }
}

export async function readJson<T = Record<string, unknown>>(request: Request): Promise<T> {
  const text = await request.text();
  if (text.trim().length === 0) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new PacHttpError(400, "invalid_json", "Request body is not valid JSON.");
  }
}

/** JSON with sorted keys, for hashing definitions. */
export const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
};

export const sha256 = (text: string): string =>
  NodeCrypto.createHash("sha256").update(text).digest("hex");

// oxlint-disable-next-line t3code/no-global-process-runtime -- PAC modules run outside Effect; they read the host here.
export const hostPlatform = (): NodeJS.Platform => process.platform;

// oxlint-disable-next-line t3code/no-global-process-runtime -- PAC modules run outside Effect; they read the host here.
export const hostArch = (): string => process.arch;

export const nowIso = (): string => new Date().toISOString();

export const randomId = (bytes = 12): string => NodeCrypto.randomBytes(bytes).toString("base64url");

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      PacHttpError.text`${key} must be a non-empty string.`,
    );
  }
  return value;
}

export function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string")
    throw new PacHttpError(400, "invalid_argument", PacHttpError.text`${key} must be a string.`);
  return value;
}

/**
 * Command output for a model: over `headBytes + tailBytes` only the two ends are kept, since the
 * start names the command's context and the end carries the errors.
 */
export function clipOutput(
  text: string,
  headBytes = 8 * 1024,
  tailBytes = 40 * 1024,
): { text: string; omittedBytes: number } {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= headBytes + tailBytes) return { text, omittedBytes: 0 };
  // Cut between characters: a UTF-8 continuation byte is 0b10xxxxxx.
  const isContinuation = (at: number) => (buf[at]! & 0xc0) === 0x80;
  let headEnd = headBytes;
  while (headEnd > 0 && isContinuation(headEnd)) headEnd--;
  let tailStart = buf.length - tailBytes;
  while (tailStart < buf.length && isContinuation(tailStart)) tailStart++;
  const omittedBytes = tailStart - headEnd;
  return {
    text: `${buf.subarray(0, headEnd).toString("utf8")}\n… [${omittedBytes} bytes omitted] …\n${buf.subarray(tailStart).toString("utf8")}`,
    omittedBytes,
  };
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Parses "30m", "2h", "45s", "1d" or a number of seconds. */
export function parseDurationMs(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?\s*$/i.exec(value);
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = (match[2] ?? "s").toLowerCase();
  const factor =
    unit === "ms"
      ? 1
      : unit === "s"
        ? 1000
        : unit === "m"
          ? 60_000
          : unit === "h"
            ? 3_600_000
            : 86_400_000;
  return amount * factor;
}

/** Serialises async work per key (e.g. per upload id). */
export class KeyedMutex {
  private tails = new Map<string, Promise<unknown>>();
  isBusy(key: string): boolean {
    return this.tails.has(key);
  }

  run<A>(key: string, task: () => Promise<A>): Promise<A> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    const tail = next.catch(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return next;
  }
}
