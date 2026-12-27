import {
  PORTABILITY,
  PORTABILITY_CHUNK_BYTES as CHUNK,
  type PacPortabilityJob,
  type PacPortabilityStatus,
} from "@t3tools/pac-contracts";
import { msg } from "gt-react";

import { randomUUID } from "~/lib/utils";
import { isPacApiError, type PacApi } from "../api";
import { hashBlob } from "../files/uploadRunner";
import { m } from "../messages";
import { backupFromZip, writeBackupZip } from "./portabilityBundle";

interface Transfer {
  readonly signal: AbortSignal;
  readonly progress: (bytes: number, total: number) => void;
}

const interrupted = () =>
  new Error(m(msg("Transfer interrupted. Select the same file to resume.")));
const timed = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
// Bound both outstanding disk slices and the download reorder buffer. HTTP/1.1
// browsers may queue requests, while multiplexed transports can use all slots.
const cores = globalThis.navigator?.hardwareConcurrency ?? 4;
const parallelism = cores <= 4 ? 4 : cores <= 8 ? 8 : 18;

function acknowledged(job: PacPortabilityJob, offset: number, length: number) {
  return job.bytes >= offset + length || job.received?.includes(offset);
}

// Progress includes every durable part. Only the contiguous prefix may be
// used to advance the upload window or enable restore.
export function transferredBytes(job: PacPortabilityJob) {
  if (job.state !== "uploading" || !job.received || !job.total) return job.bytes;
  const total = job.total;
  return job.received.reduce((sum, offset) => sum + Math.min(CHUNK, total - offset), job.bytes);
}

async function sendChunk(
  api: PacApi,
  file: File,
  upload: PacPortabilityJob,
  offset: number,
  signal: AbortSignal,
) {
  const part = file.slice(offset, offset + CHUNK);
  const put = async () => {
    const result = await api.request("PUT", PORTABILITY.chunk(upload.id, offset), {
      body: part,
      headers: { "content-type": "application/octet-stream" },
      signal: timed(signal),
    });
    return (await result.json()) as PacPortabilityJob;
  };
  const receipt = await put().catch(async (error: unknown) => {
    signal.throwIfAborted();
    if (isPacApiError(error) && error.status && error.status < 500 && error.status !== 409)
      throw error;
    // The write may have been committed even though its response was lost.
    const { job } = await api.get<PacPortabilityStatus>(PORTABILITY.status, {
      signal: timed(signal),
    });
    if (!job || job.id !== upload.id || job.state !== "uploading") throw error;
    if (acknowledged(job, offset, part.size)) return job;
    if (isPacApiError(error) && error.status === 409) throw error;
    return put();
  });
  if (
    receipt.id !== upload.id ||
    !Number.isSafeInteger(receipt.bytes) ||
    receipt.bytes < upload.bytes ||
    receipt.bytes > file.size ||
    !acknowledged(receipt, offset, part.size)
  )
    throw interrupted();
  return { offset, bytes: receipt.bytes, length: part.size };
}

export async function uploadBackup(
  api: PacApi,
  selected: File,
  previous: PacPortabilityJob | null,
  { signal, progress }: Transfer,
): Promise<string> {
  const file = /\.zip$/iu.test(selected.name) ? await backupFromZip(selected, signal) : selected;
  signal.throwIfAborted();
  const fingerprint = await hashBlob(file.slice(0, 64 * 1024), signal);
  const upload =
    previous ??
    (await api.post<PacPortabilityJob>(
      PORTABILITY.status,
      { action: "upload", total: file.size, fileName: file.name, fingerprint },
      { signal: timed(signal) },
    ));
  if (
    upload.kind !== "restore" ||
    upload.state !== "uploading" ||
    upload.total !== file.size ||
    upload.fingerprint !== fingerprint ||
    !Number.isSafeInteger(upload.bytes) ||
    upload.bytes < 0 ||
    upload.bytes > file.size
  ) {
    throw new Error(m(msg("Choose the original backup or cancel the previous upload.")));
  }
  const window = upload.uploadWindow ?? 1;
  if (!Number.isSafeInteger(window) || window < 1) throw interrupted();
  const stop = new AbortController();
  const sending = AbortSignal.any([signal, stop.signal]);
  const pending = new Map<number, ReturnType<typeof sendChunk>>();
  let prefix = upload.bytes;
  let next = prefix;
  let confirmed = transferredBytes(upload);
  progress(confirmed, file.size);
  try {
    while (next < file.size || pending.size) {
      sending.throwIfAborted();
      while (pending.size < parallelism && next < file.size && next - prefix < window * CHUNK) {
        if (!upload.received?.includes(next)) {
          pending.set(next, sendChunk(api, file, upload, next, sending));
        }
        next += CHUNK;
      }
      if (!pending.size) break;
      const { offset, bytes, length } = await Promise.race(pending.values());
      pending.delete(offset);
      prefix = Math.max(prefix, bytes);
      confirmed += length;
      progress(confirmed, file.size);
    }
    signal.throwIfAborted();
    if (prefix !== file.size) throw interrupted();
  } finally {
    stop.abort();
    await Promise.allSettled(pending.values());
  }
  return upload.id;
}

type Picker = Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    startIn: "downloads";
  }) => Promise<FileSystemFileHandle>;
};

async function chooseFile(name: string) {
  const picker = window as Picker;
  if (picker.showSaveFilePicker && !window.__pacExportFile) {
    try {
      return await picker.showSaveFilePicker({ suggestedName: name, startIn: "downloads" });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "SecurityError")) throw error;
    }
  }
  return null;
}

export async function chooseBackupZip(
  name = "ACO-" + new Date().toISOString().slice(0, 19).replaceAll(":", "-") + ".zip",
) {
  const handle = await chooseFile(name);
  if (handle && (!/\.zip$/iu.test(handle.name) || (await handle.getFile()).size > 0))
    throw new Error(m(msg("Choose a new .zip file.")));
  return handle;
}

async function destination(selected: FileSystemFileHandle | null, path: string) {
  if (selected) return { handle: selected, staging: null };
  // WebKit and embedded clients can hand off a disk-backed File, avoiding a full in-memory Blob.
  const root = await navigator.storage.getDirectory();
  const staging = await root.getDirectoryHandle("pac-backups", { create: true });
  const handle = await staging.getFileHandle(path, { create: true });
  return { handle, staging };
}

export function backupName(job: PacPortabilityJob) {
  return job.fileName && /^[a-zA-Z0-9_-]+\.aco$/u.test(job.fileName) ? job.fileName : "backup.aco";
}

export async function downloadBackup(
  api: PacApi,
  job: PacPortabilityJob,
  { signal, progress }: Transfer,
  zip?: { handle?: FileSystemFileHandle | null },
) {
  const name = zip ? backupName(job).replace(/\.aco$/iu, ".zip") : backupName(job);
  if (
    job.state !== "ready" ||
    job.kind !== "export" ||
    !Number.isSafeInteger(job.bytes) ||
    job.bytes <= 0
  )
    throw interrupted();
  const selected = zip
    ? zip.handle === undefined
      ? await chooseBackupZip(name)
      : zip.handle
    : await chooseFile(name);
  signal.throwIfAborted();
  // An earlier browser download may still be reading its object URL. Only
  // resumable .aco transfers should reuse an existing staging file.
  const { handle, staging } = await destination(
    selected,
    zip ? randomUUID() + ".zip" : encodeURIComponent(job.id) + ".aco",
  );
  if (!zip && !handle.name.toLowerCase().endsWith(".aco"))
    throw new Error(m(msg("Choose a nonempty .aco file.")));
  const fetchPart = async (offset: number, requestSignal: AbortSignal) => {
    const response = await api.request("GET", PORTABILITY.download(job.id, offset), {
      signal: timed(requestSignal),
    });
    const part = await response.blob();
    if (part.size !== Math.min(CHUNK, job.bytes - offset)) throw interrupted();
    return part;
  };
  const previous = await handle.getFile();
  if (zip && !staging && previous.size > 0) throw new Error(m(msg("Choose a new .zip file.")));
  let offset = 0;
  if (!zip && previous.size) {
    // A different .aco on disk must never become the prefix of this backup.
    const first = await fetchPart(0, signal);
    if (
      (previous.size % CHUNK !== 0 && previous.size !== job.bytes) ||
      previous.size > job.bytes ||
      (await hashBlob(first, signal)) !== (await hashBlob(previous.slice(0, CHUNK), signal))
    )
      throw new Error(m(msg("That file belongs to another backup. Choose a new file.")));
    offset = previous.size;
  }
  progress(offset, job.bytes);
  if (offset < job.bytes) {
    const options = { keepExistingData: offset > 0, mode: "exclusive" as const };
    const sink = await handle.createWritable(options);
    const stop = new AbortController();
    const reading = AbortSignal.any([signal, stop.signal]);
    const parts = new Map<number, Promise<Blob>>();
    let next = offset;
    let active = 0;
    let failed = false;
    // Refill a free slot even if a slower, earlier request is holding up the
    // writer. At most two windows of disk-backed Blobs can be outstanding.
    const fill = () => {
      if (reading.aborted || failed) return;
      while (next < job.bytes && active < parallelism && parts.size < parallelism * 2) {
        const start = next;
        next += CHUNK;
        active++;
        const part = fetchPart(start, reading);
        parts.set(start, part);
        // Reject at this part's turn, preserving the contiguous .aco prefix.
        void part.then(
          () => {
            active--;
            fill();
          },
          () => {
            failed = true;
          },
        );
      }
    };
    const read = async (position: number) => {
      reading.throwIfAborted();
      fill();
      const part = await parts.get(position);
      if (!part) throw interrupted();
      parts.delete(position);
      return part;
    };
    const commit = async () => {
      const current = await handle.getFile();
      if (current.size !== previous.size || current.lastModified !== previous.lastModified) {
        await sink.abort();
        throw interrupted();
      }
      await sink.close();
    };
    try {
      if (zip) {
        try {
          const response = await api.request("GET", PORTABILITY.unpack, { signal: timed(signal) });
          const tool = await response.blob();
          if (
            !tool.size ||
            tool.size > CHUNK ||
            !(await tool.slice(0, 32).text()).startsWith("#!/usr/bin/env node")
          )
            throw interrupted();
          await writeBackupZip(sink, job, tool, read, signal, progress);
          signal.throwIfAborted();
          await commit();
        } catch (error) {
          // A ZIP needs its central directory. Never publish a partial file.
          await sink.abort().catch(() => undefined);
          await staging?.removeEntry(handle.name).catch(() => undefined);
          throw error;
        }
      } else {
        try {
          if (offset > 0) await sink.seek(offset);
          while (offset < job.bytes) {
            const part = await read(offset);
            signal.throwIfAborted();
            await sink.write(part);
            offset += part.size;
            progress(offset, job.bytes);
          }
        } catch (error) {
          // Only complete acknowledged blocks have been written. Keep them for resume.
          await commit().catch(() => undefined);
          throw error;
        }
        await commit();
      }
    } finally {
      stop.abort();
      await Promise.allSettled(parts.values());
    }
  }
  const blob = await handle.getFile();
  if (zip ? blob.size <= job.bytes : blob.size !== job.bytes) throw interrupted();
  if (!staging) return { name: handle.name, bytes: blob.size };
  const remove = () => staging.removeEntry(handle.name).catch(() => undefined);
  if (window.__pacExportFile) {
    try {
      await window.__pacExportFile(blob, name);
    } finally {
      if (zip) await remove();
    }
    if (!zip) await remove();
  } else {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    window.setTimeout(() => {
      URL.revokeObjectURL(link.href);
      void remove();
    }, 60_000);
  }
  return { name, bytes: blob.size };
}
