import { isPacApiError } from "../api";

const partSize = 2 * 1024 * 1024;

// Keep at most three parts in flight, including completed parts waiting for the writer.
export async function rangeDownload(
  request: (signal: AbortSignal, headers?: Record<string, string>) => Promise<Response>,
  signal: AbortSignal,
  size: number,
  onBytes?: (count: number) => void,
): Promise<Response> {
  if (!Number.isSafeInteger(size) || size < 8 * partSize) return request(signal);

  const stop = new AbortController();
  const combined = AbortSignal.any([signal, stop.signal]);
  const firstSize = 512 * 1024;
  let first: Response;
  try {
    first = await request(combined, { Range: `bytes=0-${firstSize - 1}` });
  } catch (error) {
    // An empty file no longer satisfies even the first range. No bytes have been written yet.
    if (isPacApiError(error) && error.status === 416 && !signal.aborted) return request(signal);
    throw error;
  }
  if (first.status === 200) return first;
  const tag = first.headers.get("etag");
  function matches(response: Response, start: number, end: number) {
    return (
      response.status === 206 &&
      !response.headers.has("content-encoding") &&
      response.headers.get("etag") === tag &&
      response.headers.get("content-range") === `bytes ${start}-${end}/${size}` &&
      Number(response.headers.get("content-length")) === end - start + 1
    );
  }
  if (!tag?.startsWith('"') || !matches(first, 0, firstSize - 1)) {
    stop.abort();
    return request(signal);
  }

  async function read(start: number, validator: string) {
    const end = start === 0 ? firstSize - 1 : Math.min(size, start + partSize) - 1;
    const response =
      start === 0
        ? first
        : await request(combined, {
            Range: `bytes=${start}-${end}`,
            "If-Range": validator,
          });
    if (!matches(response, start, end)) throw new Error("Download range or file version changed");
    const bytes = new Uint8Array(end - start + 1);
    let offset = 0;
    if (!response.body) throw new Error("Missing download body");
    await response.body.pipeTo(
      new WritableStream<Uint8Array>({
        write(chunk) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
          onBytes?.(chunk.byteLength);
        },
      }),
      { signal: combined },
    );
    if (offset !== bytes.length) throw new Error("Incomplete download range");
    return bytes;
  }

  let next = 0;
  const queue: Promise<Uint8Array>[] = [];
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (next < size && queue.length < 3) {
        const pending = read(next, tag);
        // A later part may fail before the reader reaches it.
        void pending.catch((error: unknown) => stop.abort(error));
        queue.push(pending);
        next += next === 0 ? firstSize : partSize;
      }
      const bytes = await queue.shift()!;
      combined.throwIfAborted();
      controller.enqueue(bytes);
      if (queue.length === 0) controller.close();
    },
    cancel() {
      stop.abort();
    },
  });
  return new Response(body, {
    headers: {
      "content-type": first.headers.get("content-type") ?? "application/octet-stream",
      "content-length": String(size),
    },
  });
}
