import { ui } from "./i18n.js";
import digests from "./engine/asset-hashes.js";

function cacheKey(digest) {
  return new URL(
    "/.pac-slides-static/" + encodeURIComponent("sha256-" + digest),
    location.origin,
  );
}

async function readAsset(url, digest, signal) {
  const response = await fetch(url, {
    signal,
    ...(globalThis.isSecureContext &&
      digest && { integrity: "sha256-" + digest }),
  });
  if (!response.ok)
    throw Object.assign(new Error(ui("编辑器资源暂时无法下载。")), {
      status: response.status,
    });
  return response;
}

// Keep individually verified pieces so an interrupted cloud connection resumes at the missing piece.
async function readParts(url, parts, cache, signal, progress) {
  const bytes = new Array(parts.length);
  let next = 0,
    done = 0,
    failure;
  async function worker() {
    while (!failure && next < parts.length) {
      const i = next++;
      try {
        signal?.throwIfAborted();
        const partKey = cacheKey(parts[i]);
        let part = await cache?.match(partKey).catch(() => null);
        if (!part) {
          const path = url.href + ".part" + i + ".bin";
          for (let attempt = 0; ; attempt++) {
            try {
              part = await readAsset(path, parts[i], signal);
              bytes[i] = await part.arrayBuffer();
              break;
            } catch (error) {
              if (attempt || error.status === 404 || signal?.aborted)
                throw error;
            }
          }
          await cache?.put(partKey, new Response(bytes[i])).catch(() => {});
        } else {
          bytes[i] = await part.arrayBuffer();
        }
        progress?.(++done, parts.length);
      } catch (error) {
        failure = error;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, parts.length) }, worker));
  if (failure) throw failure;
  return new Response(new Blob(bytes));
}

// PAC gives each window a different session path. Only public engine assets are cached across them.
export async function engineAsset(name, type, signal, progress) {
  const url = new URL("./engine/" + name, import.meta.url);
  const raw = () => readAsset(url, digests[name + ":raw"], signal);
  if (!globalThis.DecompressionStream) return raw();
  const digest = digests[name],
    key = cacheKey(digest);
  let cache;
  try {
    cache = await globalThis.caches?.open("pac-slides-static-v1");
  } catch {}
  let compressed = await cache?.match(key).catch(() => null);
  const parts = digests[name + ":parts"];
  if (!compressed && parts) {
    try {
      compressed = await readParts(url, parts, cache, signal, progress);
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  if (!compressed) {
    try {
      compressed = await readAsset(url.href + ".gz", digest, signal);
      // Consume and validate the compressed body here. A truncated transfer can still use the raw asset.
      const content = await compressed.blob();
      compressed = new Response(content);
      void cache?.put(key, new Response(content)).catch(() => {});
    } catch (error) {
      if (signal?.aborted) throw error;
      return raw();
    }
  }
  return new Response(
    compressed.body.pipeThrough(new DecompressionStream("gzip")),
    {
      headers: { "Content-Type": type },
    },
  );
}
