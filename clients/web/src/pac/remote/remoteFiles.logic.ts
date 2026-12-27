// oxlint-disable effecttsgo/extends-native-error -- UploadCancelError is a rejection from the browser File API, outside Effect.
import type { PacLinkedDevice } from "@t3tools/pac-contracts";
import type { PacRemoteDownload } from "@t3tools/pac-bridge";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { isPacApiError, PacApiError, type PacApi, type PacProgress } from "../api";

/** Maximum bytes sent per chunked `PUT files` piece (screen-protocol-v2.md 8). */
export const UPLOAD_CHUNK_BYTES = 32 * 1024 * 1024;
const MAX_CONFLICT_RESUMES = 8;
const MAX_TRANSIENT_RETRIES = 4;
const MAX_CANCEL_RETRIES = 5;
const DEFAULT_RETRY_DELAY_MS = 200;

/** `name` inside the device folder `dir`, with that system's separator. */
export function devicePath(dir: string, name: string, os: PacLinkedDevice["os"]): string {
  const separator = os === "windows" ? "\\" : "/";
  return /[\\/]$/u.test(dir) ? `${dir}${name}` : `${dir}${separator}${name}`;
}

/** The last segment of a device path, for the downloaded file's name. */
export function deviceFileName(path: string): string {
  return path.split(/[\\/]/u).findLast((segment) => segment !== "") ?? "download";
}

export interface Transfer {
  readonly id: number;
  readonly direction: "upload" | "download";
  readonly name: string;
  /** Bytes confirmed written (upload) or received (download). */
  readonly loaded: number;
  /** Unconfirmed bytes sent over the wire for the in-flight upload chunk. */
  readonly sending?: number;
  readonly total: number | null;
  /** Bytes a second since it started. */
  readonly rate: number;
  readonly state: "running" | "done" | "failed" | "cancelled";
  /** Where it landed on the device (upload) once done. */
  readonly path: string | null;
  readonly error: string | null;
  /** True when a failed upload retained recovery state and can be retried/resumed. */
  readonly resumable?: boolean;
}

export interface UploadProgress {
  /** Bytes confirmed written by the server's response (monotonic primary progress). */
  readonly loaded: number;
  readonly total: number;
  /** Unconfirmed bytes currently sent over the network for the in-flight chunk. */
  readonly sending: number;
}

export interface UploadCheckpoint {
  readonly path: string;
  readonly offset: number;
}

/** A new selection is a different File, even for the same local path. Compare
 * the whole snapshot, including a chunk whose acknowledgement may have been lost.
 * File handles can expire, so an unreadable original is never a match. */
export async function sameUploadContents(
  previous: UploadSource,
  next: UploadSource,
  signal: AbortSignal,
) {
  if (signal.aborted || previous.name !== next.name || previous.size !== next.size) return false;
  if (previous === next) return true;
  const block = 1024 * 1024;
  try {
    for (let start = 0; start < next.size; start += block) {
      const end = Math.min(start + block, next.size);
      const [a, b] = await Promise.all([
        Promise.resolve(previous.slice(start, end)).then((blob) => blob.arrayBuffer()),
        Promise.resolve(next.slice(start, end)).then((blob) => blob.arrayBuffer()),
      ]);
      if (signal.aborted || a.byteLength !== end - start || b.byteLength !== a.byteLength)
        return false;
      const words = Math.floor(a.byteLength / 4);
      const left = new Uint32Array(a, 0, words);
      const right = new Uint32Array(b, 0, words);
      for (let i = 0; i < words; i++) if (left[i] !== right[i]) return false;
      const tail = new Uint8Array(b, words * 4);
      if (new Uint8Array(a, words * 4).some((byte, index) => byte !== tail[index])) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export type UploadCancelOutcome =
  | "cancelled"
  | "cleanup-failed"
  | "maybe-committed"
  | "unconfirmed-first-chunk";

export class UploadCancelError extends Error {
  readonly outcome: UploadCancelOutcome;
  readonly remotePath: string | null;

  constructor(
    outcome: UploadCancelOutcome,
    message: string,
    remotePath: string | null = null,
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "UploadCancelError";
    this.outcome = outcome;
    this.remotePath = remotePath;
  }
}

export const isUploadCancelError = (value: unknown): value is UploadCancelError =>
  value instanceof UploadCancelError;

export function transferRate(loaded: number, startedMs: number, nowMs: number): number {
  const seconds = (nowMs - startedMs) / 1000;
  return seconds > 0 ? loaded / seconds : 0;
}

/** Whole percent based on confirmed bytes, or null while the size is unknown. */
export function transferPercent(transfer: Pick<Transfer, "loaded" | "total">): number | null {
  if (transfer.total === null || transfer.total <= 0) return null;
  return Math.min(100, Math.floor((transfer.loaded / transfer.total) * 100));
}

/** Compatible with `PacDeviceFileUploadResult` before and after `received` is added to contracts. */
export interface ChunkedUploadResult {
  readonly path: string;
  readonly size: number;
  readonly received?: number;
}

function errorStatusAndCode(error: unknown): {
  readonly status: number | null;
  readonly code: string | null;
  readonly details: unknown;
} {
  if (isPacApiError(error)) {
    return { status: error.status, code: error.code, details: error.details };
  }
  if (typeof error !== "object" || error === null) {
    return { status: null, code: null, details: null };
  }
  const record = error as Record<string, unknown>;
  return {
    status: typeof record.status === "number" ? record.status : null,
    code: typeof record.code === "string" ? record.code : null,
    details: record.details,
  };
}

function readByteCount(value: unknown, total: number): number | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  for (const key of ["received", "size", "offset", "currentSize"] as const) {
    const candidate = record[key];
    if (
      typeof candidate === "number" &&
      Number.isSafeInteger(candidate) &&
      candidate >= 0 &&
      candidate <= total
    ) {
      return candidate;
    }
  }
  return null;
}

/** Current byte offset carried on a 409 `offset_mismatch` error, or null when not resumable. */
export function uploadConflictOffset(error: unknown, total: number): number | null {
  const { status, code, details } = errorStatusAndCode(error);
  if (status !== 409 || code !== "offset_mismatch") return null;
  return readByteCount(details, total) ?? readByteCount(error, total);
}

function isUploadBusyError(error: unknown): boolean {
  const { status, code } = errorStatusAndCode(error);
  return status === 409 && code === "upload_busy";
}

function isUploadNotFoundError(error: unknown): boolean {
  const { status, code } = errorStatusAndCode(error);
  return status === 404 && code === "upload_not_found";
}

function isRecoverableTransportError(error: unknown): boolean {
  if (isUploadBusyError(error)) return true;
  if (isPacApiError(error)) {
    if (error.kind === "network") return true;
    return error.status === 502 || error.status === 503 || error.status === 504;
  }
  const { status } = errorStatusAndCode(error);
  return status === 502 || status === 503 || status === 504;
}

function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Confirmed byte count after one chunk succeeds (`received`, or offset + chunk length on older ACO). */
export function confirmedUploadOffset(
  result: ChunkedUploadResult,
  chunkStart: number,
  chunkLength: number,
  total: number,
): number {
  if (
    typeof result.received === "number" &&
    Number.isSafeInteger(result.received) &&
    result.received >= 0
  ) {
    return Math.min(total, result.received);
  }
  return Math.min(total, chunkStart + chunkLength);
}

/** A desktop paste reads bounded pieces of an already sealed archive, never a local path. */
export interface UploadSource {
  readonly name: string;
  readonly size: number;
  readonly ephemeral?: boolean;
  slice(start: number, end: number): Blob | Promise<Blob>;
}

export interface UploadDeviceFileOptions {
  readonly api: Pick<PacApi, "upload" | "delete">;
  readonly filesPath: string;
  /** Required on device-bound endpoints, stable across retries and cancellation. */
  readonly uploadId?: string;
  /** Verify the original connection before each request, including deferred cleanup. */
  readonly checkCurrent?: () => void;
  readonly initialPath: string;
  readonly file: Pick<UploadSource, "slice" | "size">;
  readonly overwrite?: 0 | 1;
  readonly chunkSize?: number;
  /** Optional saved recovery checkpoint from an earlier interrupted upload of the same file. */
  readonly resume?: UploadCheckpoint | null;
  readonly signal?: AbortSignal;
  /** Called with server-confirmed bytes as `loaded` and in-flight chunk bytes as `sending`. */
  readonly onProgress?: (progress: UploadProgress) => void;
  /** Called whenever the server confirms a remote path and written offset. */
  readonly onCheckpoint?: (checkpoint: UploadCheckpoint) => void;
  /** Base backoff delay between retries; tests pass 0 for immediate retries. */
  readonly retryDelayMs?: number;
}

/**
 * Reuse the path chosen for chunk zero. A resumed upload still requires a 2xx commit, and
 * cancellation retries DELETE while the last write is settling.
 */
export async function uploadDeviceFile(options: UploadDeviceFileOptions): Promise<string> {
  const total = options.file.size;
  const transfer = options.uploadId ? { uploadId: options.uploadId } : {};
  const chunkSize = Math.max(1, options.chunkSize ?? UPLOAD_CHUNK_BYTES);
  const overwrite = options.overwrite ?? 0;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const resumed =
    options.resume != null &&
    options.resume.path !== "" &&
    Number.isSafeInteger(options.resume.offset) &&
    options.resume.offset > 0 &&
    options.resume.offset <= total;
  let offset = resumed ? options.resume!.offset : 0;
  let remotePath: string | null = resumed ? options.resume!.path : null;
  let completed = false;
  let conflictResumes = 0;
  let transientRetries = 0;
  let finalizeAttempted = false;
  let currentChunkSent = 0;
  let currentChunkSize = 0;
  let inFinalChunk = false;

  if (resumed) {
    options.onProgress?.({ loaded: offset, total, sending: 0 });
  }

  try {
    for (;;) {
      if (options.signal?.aborted) {
        throw new PacApiError({ kind: "aborted", message: m(msg("The upload was cancelled.")) });
      }
      const end = Math.min(total, offset + chunkSize);
      const part = options.file.slice(offset, end);
      const chunk = part instanceof Promise ? await part : part;
      if (chunk.size !== end - offset) throw new Error("Incomplete upload source");
      options.signal?.throwIfAborted();
      const targetPath: string = remotePath ?? options.initialPath;
      const confirmed = offset;
      currentChunkSent = 0;
      currentChunkSize = chunk.size;
      inFinalChunk = end >= total;

      try {
        options.checkCurrent?.();
        const result: ChunkedUploadResult = await options.api.upload<ChunkedUploadResult>(
          options.filesPath,
          chunk,
          {
            method: "PUT",
            query: { path: targetPath, overwrite, offset, total, ...transfer },
            ...(options.signal ? { signal: options.signal } : {}),
            onProgress: ({ loaded }) => {
              currentChunkSent = Math.min(chunk.size, loaded);
              options.onProgress?.({
                loaded: confirmed,
                total,
                sending: currentChunkSent,
              });
            },
          },
        );
        transientRetries = 0;
        const chosenPath: string = result.path || targetPath;
        remotePath = chosenPath;
        const nextOffset = confirmedUploadOffset(result, offset, chunk.size, total);
        if (total === 0 || nextOffset >= total) {
          completed = true;
          options.onCheckpoint?.({ path: chosenPath, offset: total });
          options.onProgress?.({ loaded: total, total, sending: 0 });
          return chosenPath;
        }
        if (nextOffset <= offset) {
          throw new PacApiError({
            kind: "invalid-response",
            message: m(msg("The upload made no progress.")),
          });
        }
        offset = nextOffset;
        finalizeAttempted = false;
        options.onCheckpoint?.({ path: chosenPath, offset });
        options.onProgress?.({ loaded: offset, total, sending: 0 });
      } catch (error) {
        if (options.signal?.aborted) throw error;

        const resumeAt = uploadConflictOffset(error, total);
        if (resumeAt !== null) {
          if (remotePath === null || conflictResumes >= MAX_CONFLICT_RESUMES) throw error;
          if (resumeAt >= total) {
            // ACO reports SFTP stat bytes before committing the temp file; send a 0-byte final PUT
            // so the server commits and confirms with a 2xx reply.
            if (finalizeAttempted) throw error;
            finalizeAttempted = true;
            conflictResumes += 1;
            transientRetries = 0;
            offset = total;
            options.onCheckpoint?.({ path: remotePath, offset: total });
            options.onProgress?.({ loaded: offset, total, sending: 0 });
            continue;
          }
          conflictResumes += 1;
          transientRetries = 0;
          finalizeAttempted = false;
          offset = resumeAt;
          options.onCheckpoint?.({ path: remotePath, offset });
          options.onProgress?.({ loaded: offset, total, sending: 0 });
          continue;
        }

        const safeToRetry =
          remotePath !== null ||
          (offset === 0 && (currentChunkSent < currentChunkSize || isUploadBusyError(error)));
        if (
          safeToRetry &&
          isRecoverableTransportError(error) &&
          transientRetries < MAX_TRANSIENT_RETRIES
        ) {
          transientRetries += 1;
          options.onProgress?.({ loaded: offset, total, sending: 0 });
          await waitMs(retryDelayMs * transientRetries, options.signal);
          if (options.signal?.aborted) {
            throw new PacApiError({
              kind: "aborted",
              message: m(msg("The upload was cancelled.")),
            });
          }
          continue;
        }

        throw error;
      }
    }
  } catch (error) {
    if (!options.signal?.aborted) throw error;
    if (completed && remotePath !== null) return remotePath;

    if (remotePath === null) {
      if (total === 0 || (currentChunkSize > 0 && currentChunkSent >= currentChunkSize)) {
        throw new UploadCancelError(
          "unconfirmed-first-chunk",
          "The first chunk was already sent; could not confirm whether the partial file was removed on the device.",
          null,
          error,
        );
      }
      throw new UploadCancelError("cancelled", m(msg("The upload was cancelled.")), null, error);
    }

    let lastDeleteError: unknown = null;
    for (let attempt = 1; attempt <= MAX_CANCEL_RETRIES; attempt += 1) {
      try {
        options.checkCurrent?.();
        await options.api.delete(options.filesPath, { query: { path: remotePath, ...transfer } });
        throw new UploadCancelError(
          "cancelled",
          m(msg("The upload was cancelled.")),
          remotePath,
          error,
        );
      } catch (deleteError) {
        if (isUploadCancelError(deleteError)) throw deleteError;
        if (isUploadNotFoundError(deleteError)) {
          if (inFinalChunk && currentChunkSent >= currentChunkSize) {
            throw new UploadCancelError(
              "maybe-committed",
              "The upload may have already finished on the device before cancellation.",
              remotePath,
              deleteError,
            );
          }
          throw new UploadCancelError(
            "cancelled",
            m(msg("The upload was cancelled.")),
            remotePath,
            error,
          );
        }
        lastDeleteError = deleteError;
        if (attempt < MAX_CANCEL_RETRIES && isRecoverableTransportError(deleteError)) {
          await waitMs(retryDelayMs * attempt);
          continue;
        }
        break;
      }
    }
    throw new UploadCancelError(
      "cleanup-failed",
      "The upload stopped, but the partial file on the device could not be removed.",
      remotePath,
      lastDeleteError,
    );
  }
}

/** Bound memory independently of file size, even if the browser delivers short network reads. */
export const DOWNLOAD_BLOCK_BYTES = 1024 * 1024;

interface DeviceDownload {
  readonly api: Pick<PacApi, "request">;
  readonly filesPath: string;
  readonly path: string;
  readonly signal: AbortSignal;
  readonly progress: (progress: PacProgress) => void;
  readonly current: () => boolean;
  readonly retryDelayMs?: number;
  readonly failure: string;
  readonly desktop?: { save: PacRemoteDownload; ticket: string; index: number };
}

function contentLength(response: Response) {
  const header = response.headers.get("content-length");
  if (!header || !/^\d+$/u.test(header)) return null;
  const bytes = Number(header);
  return Number.isSafeInteger(bytes) ? bytes : null;
}

/** Chromium can back a Response blob with disk. Never retain an array of every network chunk in JS. */
async function browserDownload(input: DeviceDownload, check: () => void) {
  const response = await input.api.request("GET", input.filesPath, {
    query: { path: input.path },
    signal: input.signal,
  });
  const total = contentLength(response);
  let loaded = 0;
  const body = response.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        check();
        loaded += chunk.byteLength;
        input.progress({ loaded, total });
        controller.enqueue(chunk);
      },
    }),
    { signal: input.signal },
  );
  const blob = await new Response(body).blob();
  check();
  if (response.status !== 200 || (total !== null && loaded !== total))
    throw new Error(input.failure);
  return blob;
}

/** Persist only acknowledged bytes. A dropped response resumes with a verified range, never a blind append. */
export async function downloadDeviceFile(input: DeviceDownload): Promise<Blob | string> {
  const { signal, desktop, failure } = input;
  const check = () => {
    signal.throwIfAborted();
    if (!input.current()) throw new Error(failure);
  };
  check();
  if (!desktop) return browserDownload(input, check);
  const { save, ticket, index } = desktop;
  let loaded = 0;
  let total: number | null = null;
  let prefix = "";
  const networkError = () => new PacApiError({ kind: "network", message: failure });
  let skipped: Promise<string | null> | undefined;
  const skip = () => {
    skipped ??= save({ action: "skip", ticket, index }).catch(() => null);
  };
  signal.addEventListener("abort", skip, { once: true });
  try {
    for (let attempt = 0; ; attempt++) {
      check();
      try {
        const response = await input.api.request("GET", input.filesPath, {
          query: { path: input.path, ...(loaded ? { total, prefix } : {}) },
          ...(loaded ? { headers: { Range: `bytes=${loaded}-` } } : {}),
          signal,
        });
        const reader = response.body?.getReader();
        const cancel = () => {
          void reader?.cancel().catch(() => undefined);
        };
        signal.addEventListener("abort", cancel, { once: true });
        try {
          check();
          const remaining = contentLength(response);
          if (
            remaining === null ||
            response.status !== (loaded ? 206 : 200) ||
            (total !== null && total !== loaded + remaining)
          )
            throw new Error(failure);
          const length = loaded + remaining;
          const range = response.headers.get("content-range");
          if (loaded && range !== null && range !== `bytes ${loaded}-${length - 1}/${length}`)
            throw new Error(failure);
          total = length;
          input.progress({ loaded, total });
          const block = new Uint8Array(Math.min(DOWNLOAD_BLOCK_BYTES, remaining));
          let buffered = 0;
          const flush = async () => {
            check();
            const digest = await save({
              action: "write",
              ticket,
              index,
              offset: loaded,
              total: length,
              bytes: buffered === block.length ? block.buffer : block.slice(0, buffered).buffer,
            });
            if (!digest || !/^[a-f0-9]{64}$/u.test(digest)) throw new Error(failure);
            prefix = digest;
            loaded += buffered;
            buffered = 0;
            input.progress({ loaded, total: length });
          };
          for (;;) {
            check();
            const next = await reader?.read().catch(() => {
              throw networkError();
            });
            if (!next || next.done) break;
            if (loaded + buffered + next.value.length > length) throw new Error(failure);
            let at = 0;
            while (at < next.value.length) {
              const count = Math.min(block.length - buffered, next.value.length - at);
              block.set(next.value.subarray(at, at + count), buffered);
              at += count;
              buffered += count;
              // Keep the final block uncommitted until EOF confirms there are no extra bytes.
              if (buffered === block.length && loaded + buffered < length) await flush();
            }
          }
          if (loaded + buffered !== length) throw networkError();
          if (buffered) await flush();
          check();
          const name = await save({ action: "finish", ticket, index, total: length });
          if (!name) throw new Error(failure);
          return name;
        } finally {
          signal.removeEventListener("abort", cancel);
          await reader?.cancel().catch(() => undefined);
          reader?.releaseLock();
        }
      } catch (error) {
        if (
          signal.aborted ||
          attempt >= MAX_TRANSIENT_RETRIES ||
          !isRecoverableTransportError(error)
        )
          throw error;
        await waitMs((input.retryDelayMs ?? 750) * 2 ** attempt, signal);
      }
    }
  } catch (error) {
    skip();
    await skipped;
    throw error;
  } finally {
    signal.removeEventListener("abort", skip);
  }
}
