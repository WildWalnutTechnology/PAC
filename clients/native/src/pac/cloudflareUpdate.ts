// oxlint-disable effecttsgo/node-builtin-import -- electron-updater operates on files in its own cache.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeTimersPromises from "node:timers/promises";
import {
  DifferentialDownloader,
  type DifferentialDownloaderOptions,
} from "electron-updater/out/differentialDownloader/DifferentialDownloader.js";
import {
  OperationKind,
  type Operation,
} from "electron-updater/out/differentialDownloader/downloadPlanBuilder.js";
import { getNetSession } from "electron-updater/out/electronHttpExecutor.js";

// A 500-range header on the PAC CDN returned HTTP 200 with the entire ZIP. Bound
// both header and response size, including when one changed block is very large.
const PART_BYTES = 3 * 1024 * 1024;
const BATCH_BYTES = 4 * 1024 * 1024;
const PARALLEL_REQUESTS = 5;
const PAC_ARCHIVE =
  /^https:\/\/dl\.pac\.computer\/pac-app-(?:mac|win|linux)-(?:arm64|x64)\/Pac-\d+\.\d+\.\d+-(?:arm64|x64|x86_64)\.(?:zip|exe|AppImage)$/u;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Range = Pick<Operation, "start" | "end">;
type Batch = { ranges: Range[]; bytes: number };
interface Downloader {
  readonly options: DifferentialDownloaderOptions;
  readonly blockAwareFileInfo: { readonly size: number; readonly sha512: string };
  readonly fileMetadataBuffer: Buffer | null;
  downloadFile(tasks: Operation[]): Promise<void>;
}

function batchesFor(tasks: Operation[]): Batch[] {
  const batches: Batch[] = [];
  for (const task of tasks) {
    if (task.kind !== OperationKind.DOWNLOAD) continue;
    for (let start = task.start; start < task.end; start += PART_BYTES) {
      const end = Math.min(start + PART_BYTES, task.end);
      let batch = batches.at(-1);
      if (!batch || batch.ranges.length === 32 || batch.bytes + end - start > BATCH_BYTES) {
        batch = { ranges: [], bytes: 0 };
        batches.push(batch);
      }
      batch.ranges.push({ start, end });
      batch.bytes += end - start;
    }
  }
  return batches;
}

const rangeText = (range: Range) => `${range.start}-${range.end - 1}`;

// Parse using the requested lengths instead of splitting on a boundary that
// might also occur in binary data. Never trust a response to choose file offsets.
async function readRanges(response: Response, batch: Batch, size: number) {
  const length = Number(response.headers.get("content-length"));
  if (response.status !== 206 || !(length >= batch.bytes && length <= batch.bytes + 65536)) {
    await response.body?.cancel();
    if (response.status >= 500) throw new Error(`HTTP ${response.status}`);
    throw new RangeError("Expected a bounded HTTP 206 response");
  }
  const data = Buffer.from(await response.arrayBuffer());
  const type = response.headers.get("content-type") ?? "";
  const boundary = /^multipart\/byteranges;\s*boundary="?([\w-]+)"?$/iu.exec(type)?.[1];
  let offset = 0;
  const parts = batch.ranges.map((range) => {
    let header = response.headers.get("content-range");
    if (batch.ranges.length > 1) {
      const end = data.indexOf("\r\n\r\n", offset);
      const prefix = data.toString("latin1", offset, end);
      if (!boundary || end < 0 || prefix.trimStart().split("\r\n", 1)[0] !== `--${boundary}`) {
        throw new RangeError("Missing multipart range");
      }
      header = /^content-range:\s*([^\r\n]+)/imu.exec(prefix)?.[1] ?? null;
      offset = end + 4;
    }
    if (header !== `bytes ${rangeText(range)}/${size}`) {
      throw new RangeError("Unexpected Content-Range");
    }
    const start = offset;
    offset += range.end - range.start;
    return { position: range.start, bytes: data.subarray(start, offset) };
  });
  if (
    data.length !== length ||
    offset > length ||
    (batch.ranges.length === 1 && offset !== length) ||
    data.toString("latin1", offset).trim() !== (batch.ranges.length > 1 ? `--${boundary}--` : "")
  ) {
    throw new RangeError("Incomplete range response");
  }
  return parts;
}

async function downloadBatch(
  fetch: Fetch,
  url: string,
  batch: Batch,
  size: number,
  signal: AbortSignal,
) {
  const range = `bytes=${batch.ranges.map(rangeText).join(",")}`;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const response = await fetch(url, {
        headers: { Range: range },
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
      });
      return await readRanges(response, batch, size);
    } catch (error) {
      if (error instanceof RangeError || attempt >= 3) throw error;
      await NodeTimersPromises.setTimeout(500 * 2 ** attempt, undefined, { signal });
    }
  }
}

async function download(downloader: Downloader, tasks: Operation[], fetch: Fetch) {
  const { options, blockAwareFileInfo: info, fileMetadataBuffer } = downloader;
  const { cancellationToken, newUrl, onProgress } = options;
  const batches = batchesFor(tasks);
  const total = batches.reduce((sum, batch) => sum + batch.bytes, 0);
  const controller = new AbortController();
  const signal = controller.signal;
  const cancel = () => controller.abort();
  const started = performance.now();
  let transferred = 0;
  if (cancellationToken.cancelled) cancel();
  else cancellationToken.once("cancel", cancel);
  try {
    signal.throwIfAborted();
    await using source = await NodeFSP.open(options.oldFile, "r");
    await using output = await NodeFSP.open(options.newFile, "w+");
    const write = async (bytes: Buffer, position: number) => {
      signal.throwIfAborted();
      const { bytesWritten } = await output.write(bytes, 0, bytes.length, position);
      if (bytesWritten !== bytes.length) throw new Error("Incomplete update write");
    };
    let position = 0;
    const buffer = Buffer.allocUnsafe(PART_BYTES);
    for (const task of tasks) {
      if (task.kind === OperationKind.COPY) {
        for (let start = task.start; start < task.end; start += PART_BYTES) {
          const length = Math.min(PART_BYTES, task.end - start);
          const { bytesRead } = await source.read(buffer, 0, length, start);
          if (bytesRead !== length) throw new Error("Incomplete cached update");
          await write(buffer.subarray(0, length), position + start - task.start);
        }
      } else if (position !== task.start) {
        throw new Error("Unexpected download offset");
      }
      position += task.end - task.start;
    }
    if (fileMetadataBuffer) await write(fileMetadataBuffer, position);

    const worker = async () => {
      for (let batch = batches.shift(); batch; batch = batches.shift()) {
        const parts = await downloadBatch(fetch, newUrl.href, batch, info.size, signal);
        for (const part of parts) await write(part.bytes, part.position);
        transferred += batch.bytes;
        onProgress?.({
          total,
          transferred,
          delta: batch.bytes,
          percent: (transferred / total) * 100,
          bytesPerSecond: Math.round(
            (transferred * 1000) / Math.max(1, performance.now() - started),
          ),
        });
      }
    };
    const workers = Array.from({ length: Math.min(PARALLEL_REQUESTS, batches.length) }, worker);
    try {
      await Promise.all(workers);
    } catch (error) {
      // The upstream full-download fallback reuses this path. Drain every writer first.
      controller.abort();
      await Promise.allSettled(workers);
      throw error;
    }
    const hash = NodeCrypto.createHash("sha512");
    for await (const chunk of output.createReadStream({ start: 0, autoClose: false, signal })) {
      hash.update(chunk);
    }
    signal.throwIfAborted();
    if (hash.digest("base64") !== info.sha512) throw new Error("PAC update SHA-512 mismatch");
  } finally {
    cancellationToken.removeListener("cancel", cancel);
  }
}

// electron-updater 6.8.9 exposes no range scheduler. Keep its blockmap planning,
// size checks, full-download fallback, cache promotion and installer signature checks.
export function installCloudflareUpdateRanges(
  fetch: Fetch = (url, init) => getNetSession().fetch(url, init),
) {
  const prototype = DifferentialDownloader.prototype as unknown as Downloader;
  const original = prototype.downloadFile;
  if (typeof original !== "function") return () => {};
  prototype.downloadFile = function (tasks) {
    const { options, blockAwareFileInfo: info } = this;
    if (
      !PAC_ARCHIVE.test(options.newUrl.href) ||
      !info?.sha512 ||
      !Number.isSafeInteger(info.size)
    ) {
      return original.call(this, tasks);
    }
    return download(this, tasks, fetch);
  };
  return () => {
    prototype.downloadFile = original;
  };
}
