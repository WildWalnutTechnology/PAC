/**
 * One file through the runtime's upload protocol (05 · 5.5): hash, start, 4 MB chunks that resume
 * from what the computer has after a drop, then commit; a same-name file asks what to do.
 */
import { sha256 } from "@noble/hashes/sha2";
import { FILES, type FileEntry, type UploadState } from "@t3tools/pac-contracts";

import { isPacApiError, type PacApi } from "../api";
import type { ConflictChoice } from "./uploadQueue.logic";

export const CHUNK_BYTES = 4 * 1024 * 1024;
const HASH_SLICE_BYTES = 8 * 1024 * 1024;
const MAX_FAILURES = 6;

export interface UploadHooks {
  readonly onStatus?: (status: "hashing" | "uploading" | "conflict") => void;
  /** Bytes of this file the computer has (or is receiving). */
  readonly onProgress?: (loaded: number) => void;
  /** Asked once when the name is taken; resolve with the user's choice. */
  readonly askConflict: (existing: FileEntry | undefined) => Promise<ConflictChoice>;
  readonly signal?: AbortSignal;
  /** Waits before retrying after a network error (tests pass an immediate one). */
  readonly wait?: (ms: number) => Promise<void>;
}

export interface UploadResult {
  readonly entry: FileEntry;
  readonly skipped: boolean;
}

/** Up to here the browser hashes the file natively in one go; larger ones go slice by slice. */
const NATIVE_HASH_LIMIT_BYTES = 256 * 1024 * 1024;

const hex = (bytes: Uint8Array) =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export async function hashBlob(blob: Blob, signal?: AbortSignal): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle && blob.size <= NATIVE_HASH_LIMIT_BYTES) {
    signal?.throwIfAborted();
    try {
      // Off the page's thread: the list keeps scrolling while a large file is checked.
      return hex(new Uint8Array(await subtle.digest("SHA-256", await blob.arrayBuffer())));
    } catch {
      // No native digest here (an insecure page): hash in slices below.
    }
  }
  const hash = sha256.create();
  for (let offset = 0; offset < blob.size; offset += HASH_SLICE_BYTES) {
    signal?.throwIfAborted();
    const slice = blob.slice(offset, Math.min(blob.size, offset + HASH_SLICE_BYTES));
    hash.update(new Uint8Array(await slice.arrayBuffer()));
  }
  return hex(hash.digest());
}

const defaultWait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const conflictOf = (error: unknown): { existing?: FileEntry } | null =>
  isPacApiError(error) && error.status === 409 && error.code === "conflict"
    ? ((error.details as { existing?: FileEntry } | undefined) ?? {})
    : null;

export async function uploadFile(
  api: PacApi,
  file: Blob,
  targetPath: string,
  hooks: UploadHooks,
): Promise<UploadResult> {
  const wait = hooks.wait ?? defaultWait;
  hooks.onStatus?.("hashing");
  const digest = await hashBlob(file, hooks.signal);
  let state = await api.post<UploadState>(
    FILES.uploads,
    { path: targetPath, size: file.size, sha256: digest },
    hooks.signal ? { signal: hooks.signal } : {},
  );
  hooks.onStatus?.("uploading");
  let failures = 0;
  while (state.received < state.size) {
    const offset = state.received;
    const chunk = file.slice(offset, Math.min(state.size, offset + CHUNK_BYTES));
    try {
      state = await api.upload<UploadState>(FILES.uploadChunk(state.uploadId), chunk, {
        method: "PUT",
        query: { offset },
        onProgress: ({ loaded }) => hooks.onProgress?.(offset + loaded),
        ...(hooks.signal ? { signal: hooks.signal } : {}),
      });
      failures = 0;
    } catch (error) {
      if (isPacApiError(error) && error.kind === "aborted") throw error;
      failures += 1;
      if (failures >= MAX_FAILURES) throw error;
      await wait(Math.min(15_000, 500 * 2 ** failures));
      // Resume from what actually arrived (a cut chunk keeps its written part).
      state = await api.get<UploadState>(FILES.uploadChunk(state.uploadId)).catch(() => state);
    }
    hooks.onProgress?.(state.received);
  }

  const commit = (onConflict: ConflictChoice | "fail") =>
    api.post<FileEntry & { skipped?: boolean }>(FILES.uploadCommit(state.uploadId), {
      onConflict,
    });
  let entry: FileEntry & { skipped?: boolean };
  try {
    entry = await commit("fail");
  } catch (error) {
    const conflict = conflictOf(error);
    if (conflict === null) throw error;
    hooks.onStatus?.("conflict");
    const choice = await hooks.askConflict(conflict.existing);
    entry = await commit(choice);
  }
  const { skipped, ...rest } = entry;
  return { entry: rest, skipped: skipped === true };
}
