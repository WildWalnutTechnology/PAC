// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Streams a release to disk with a timeout for stalled transfers.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";

import type { PacProgress } from "@t3tools/pac-contracts";

import { DEFAULT_APP_CATALOG_URL } from "./catalog.ts";
import type { Exec } from "./docker.ts";
import type { readImageRelease } from "./publishedCatalog.ts";
import { createTransferMeter } from "./transferMeter.ts";
import { requireDiskSpace } from "../system/diskBudget.ts";

type ImageRelease = NonNullable<ReturnType<typeof readImageRelease>>;

export async function hasPublishedImage(release: ImageRelease, exec: Exec) {
  const result = await exec(["image", "inspect", "--format", "{{.Id}}", release.image]);
  return result.code === 0 && release.ids.includes(result.stdout.trim());
}

async function downloadArchive(
  release: ImageRelease,
  catalogUrl: string,
  file: string,
  get: typeof fetch,
  onProgress: (progress: PacProgress) => void,
) {
  const { size: total, sha256 } = release;
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Invalid App Center image descriptor");
  const catalog = new URL(catalogUrl);
  const origin = new URL(`${sha256}.tar.gz`, catalog);
  const direct =
    catalog.href === DEFAULT_APP_CATALOG_URL
      ? new URL(`https://dl.pac.computer/app-center/${sha256}.tar.gz`)
      : undefined;
  const deadline = AbortSignal.timeout(40 * 60_000);
  const fresh = () => ({
    hash: NodeCrypto.createHash("sha256"),
    meter: createTransferMeter({ total, report: onProgress }),
    size: 0,
  });
  let transfer = fresh();
  onProgress({ phase: "downloading", transferred: 0, total });
  // The second origin request lets us start clean if a resumed prefix was corrupt.
  const sources = direct ? [direct, origin, origin] : [origin, origin];
  for (const [attempt, url] of sources.entries()) {
    deadline.throwIfAborted();
    const offset = transfer.size;
    const stalled = new AbortController();
    const idle = setTimeout(() => stalled.abort(), 60_000);
    try {
      let response: Response;
      try {
        response = await get(url, {
          signal: AbortSignal.any([deadline, stalled.signal]),
          redirect: "error",
          headers: {
            "Accept-Encoding": "identity",
            ...(offset ? { Range: `bytes=${offset}-` } : {}),
          },
        });
      } catch (error) {
        if (!deadline.aborted && attempt + 1 < sources.length) continue;
        throw error;
      }
      const length = response.headers.get("content-length");
      const range = response.headers.get("content-range");
      const resume =
        offset > 0 && response.status === 206 && range === `bytes ${offset}-${total - 1}/${total}`;
      const full = response.status === 200 && range === null;
      if (
        response.redirected ||
        !response.body ||
        (!full && !resume) ||
        (length !== null && length !== String(resume ? total - offset : total))
      ) {
        await response.body?.cancel().catch(() => {});
        if ((response.status === 429 || response.status >= 500) && attempt + 1 < sources.length)
          continue;
        if (url !== direct && (!offset || response.status === 429 || response.status >= 500))
          throw new Error(`App Center image download failed (HTTP ${response.status})`);
        transfer = fresh();
        continue;
      }
      if (offset && full) transfer = fresh();
      const reader = response.body.getReader();
      async function* chunks() {
        let checkAt = 0;
        try {
          for (;;) {
            // Drain already accepted writes on a network error. Disk errors must stop the job.
            const chunk = await reader.read().catch(() => undefined);
            if (!chunk || chunk.done) return;
            idle.refresh();
            const { value } = chunk;
            if (transfer.size + value.length > total) {
              transfer = fresh();
              return;
            }
            if (transfer.size >= checkAt) {
              requireDiskSpace(NodePath.dirname(file), total - transfer.size);
              checkAt = transfer.size + 8 * 1024 ** 2;
            }
            transfer.size += value.length;
            transfer.meter.add(value.length);
            transfer.hash.update(value);
            yield value;
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
      }
      await NodeStreamPromises.pipeline(
        chunks(),
        NodeFS.createWriteStream(file, { flags: resume ? "a" : "w", mode: 0o600 }),
      );
      if (transfer.size < total) continue;
      transfer.meter.flush();
      onProgress({ phase: "verifying" });
      if (transfer.hash.digest("hex") === sha256) return;
      if (url !== direct && !resume) break;
      transfer = fresh();
    } finally {
      clearTimeout(idle);
    }
  }
  throw new Error("App Center image checksum mismatch");
}

export async function loadPublishedImage(
  release: ImageRelease,
  catalogUrl: string,
  exec: Exec,
  get = fetch,
  onProgress: (progress: PacProgress) => void = () => {},
) {
  let staging = NodeOS.tmpdir();
  // On ACO /tmp may be a memory-backed mount. Keep multi-GB archives on disk.
  if (process.platform === "linux" && NodeFS.statfsSync(staging).type === 0x01021994) {
    try {
      NodeFS.accessSync("/var/tmp", NodeFS.constants.W_OK | NodeFS.constants.X_OK);
      if (NodeFS.statfsSync("/var/tmp").type !== 0x01021994) staging = "/var/tmp";
    } catch {
      // Minimal images may only have the default temporary directory.
    }
  }
  requireDiskSpace(staging, release.size);
  const work = NodeFS.mkdtempSync(NodePath.join(staging, "pac-app-image-"));
  const file = NodePath.join(work, "image.tar.gz");
  try {
    await downloadArchive(release, catalogUrl, file, get, onProgress);
    onProgress({ phase: "installing" });
    const loaded = await exec(["load", "--input", file], { timeoutMs: 20 * 60_000 });
    if (loaded.code !== 0)
      throw new Error(`Docker image import failed: ${loaded.stderr.slice(0, 500)}`);
    if (!(await hasPublishedImage(release, exec))) throw new Error("App Center image ID mismatch");
  } finally {
    NodeFS.rmSync(work, { recursive: true, force: true });
  }
}
