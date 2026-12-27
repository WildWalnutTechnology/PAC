// oxlint-disable effecttsgo/node-builtin-import -- ACO invokes the Docker CLI outside Effect.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import type { FileDockerCleanupTarget } from "@t3tools/pac-contracts";

import { hostPlatform, isRecord, PacHttpError, sha256 } from "../util.ts";

const SIZE_UNITS: Record<string, number> = {
  B: 1,
  KB: 1e3,
  MB: 1e6,
  GB: 1e9,
  TB: 1e12,
  KIB: 1024,
  MIB: 1024 ** 2,
  GIB: 1024 ** 3,
  TIB: 1024 ** 4,
};

function size(text: unknown): number | undefined {
  if (typeof text !== "string") return;
  const match = /(?:^|\s)(\d+(?:\.\d+)?)\s*((?:[kmgt]i?)?b)\b/i.exec(text);
  if (!match) return;
  const bytes = Math.round(Number(match[1]) * (SIZE_UNITS[match[2]!.toUpperCase()] ?? 1));
  return Number.isSafeInteger(bytes) ? bytes : undefined;
}

export const parseDockerSize = (text: string): number => size(text) ?? 0;

type RunDocker = (args: string[], timeout: number) => Promise<string | undefined>;

const runDocker: RunDocker = (args, timeout) =>
  new Promise((resolve) => {
    NodeChildProcess.execFile("docker", args, { timeout, maxBuffer: 8 << 20 }, (error, stdout) =>
      resolve(error ? undefined : stdout),
    );
  });

/** Automatic cleanup must never inherit a remote context or prune the VM host's mounted socket. */
export const localDocker: RunDocker = async (args, timeout) => {
  if (
    hostPlatform() !== "linux" ||
    NodeFS.existsSync("/.dockerenv") ||
    NodeFS.existsSync("/run/.containerenv") ||
    !NodeFS.existsSync("/var/run/docker.sock")
  )
    return;
  return runDocker(["--host=unix:///var/run/docker.sock", ...args], timeout);
};

function summary(text: string) {
  let images = 0;
  let buildCache = 0;
  let imageBytes: number | undefined;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row: unknown = JSON.parse(line);
      if (!isRecord(row)) continue;
      if (row.Type === "Images") {
        images += size(row.Reclaimable) ?? 0;
        imageBytes = size(row.Size);
      }
      if (row.Type === "Build Cache") buildCache += size(row.Reclaimable) ?? 0;
    } catch {
      // Ignore non-JSON output from older clients.
    }
  }
  return { images, buildCache, imageBytes };
}

export function parseDockerDf(text: string) {
  const { images, buildCache } = summary(text);
  return { images, buildCache };
}

async function totals(run: RunDocker) {
  const text = await run(["system", "df", "--format", "{{json .}}"], 10_000);
  return text === undefined ? undefined : summary(text);
}

const pendingTotals = new WeakMap<RunDocker, ReturnType<typeof totals>>();

export async function dockerSpace(run = runDocker) {
  let current = pendingTotals.get(run);
  if (!current) {
    current = totals(run).finally(() => {
      if (pendingTotals.get(run) === current) pendingTotals.delete(run);
    });
    pendingTotals.set(run, current);
  }
  const df = await current;
  return df && { reclaimable: df.buildCache, unusedImages: df.images };
}

// Never reuse a capacity read across a cleanup. Verification uses totals() directly.
async function mutate(run: RunDocker, args: string[], timeout: number) {
  pendingTotals.delete(run);
  try {
    return await run(args, timeout);
  } finally {
    pendingTotals.delete(run);
  }
}

// Buildx can emit rounded sizes and relative ages even with --format=json.
// Treat the size as a preview only. Never use "du --filter until" as proof of age.
function previewBytes(value: unknown) {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return;
  if (/^\d+$/.test(value)) return Number(value);
  if (/^\d+(?:\.\d+)?\s*(?:[kmgt]i?)?b$/i.test(value)) return size(value);
  return;
}

function coldBuildLayer(row: Record<string, unknown>) {
  if (
    row.Mutable !== false ||
    (row.Type !== "regular" && row.Type !== "source.local") ||
    typeof row.LastUsedAt !== "string" ||
    !Number.isSafeInteger(row.UsageCount)
  )
    return false;
  // Keep the most recent week, including the rounding boundary. Unknown formats stay put.
  const match = /^(\d+) (days|weeks|months|years) ago$/.exec(row.LastUsedAt);
  if (!match) return false;
  const amount = Number(match[1]);
  return Number.isSafeInteger(amount) && amount >= (match[2] === "days" ? 8 : 2);
}

async function buildCache(run: RunDocker, coldOnly = false) {
  // Use the local engine's builder even when the user has selected another Buildx builder.
  const text = await run(["buildx", "du", "--builder", "default", "--format=json"], 15_000);
  if (text === undefined) return;
  const entries: string[] = [];
  const ids: string[] = [];
  let bytes = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const row: unknown = JSON.parse(line);
    // Shared records don't release their layers. BuildKit also protects internal/frontend records.
    if (
      !isRecord(row) ||
      row.Reclaimable !== true ||
      row.Shared !== false ||
      row.Type === "internal" ||
      row.Type === "frontend" ||
      (coldOnly && !coldBuildLayer(row))
    )
      continue;
    const length = previewBytes(row.Size);
    if (
      typeof row.ID !== "string" ||
      !/^[a-zA-Z0-9_-]+$/.test(row.ID) ||
      length === undefined ||
      !Number.isSafeInteger(length) ||
      length < 0
    )
      return;
    ids.push(row.ID);
    entries.push(
      JSON.stringify([row.ID, length, row.LastUsedAt, row.UsageCount, row.Type, row.Mutable]),
    );
    bytes += length;
    if (!Number.isSafeInteger(bytes)) return;
  }
  return { ids, bytes, key: sha256(entries.sort().join("\n")) };
}

async function imageList(run: RunDocker) {
  // Verbose df includes stopped containers in the use count and gives full IDs for custom formats.
  const text = await run(["system", "df", "--verbose", "--format", "{{json .Images}}"], 15_000);
  if (!text) return;
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows)) return;
  const unused: string[] = [];
  const other: string[] = [];
  const entries: string[] = [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.ID !== "string" || !/^sha256:[0-9a-f]{64}$/.test(row.ID))
      return;
    if (row.Containers === 0 || row.Containers === "0") {
      unused.push(row.ID);
      entries.push(JSON.stringify([row.ID, row.Repository, row.Tag]));
    } else {
      other.push(row.ID);
    }
  }
  return { unused, other, key: sha256(entries.sort().join("\n")) };
}

export interface DockerCleanupScan {
  readonly reclaimable: number;
  readonly coldOnly?: true;
  readonly unusedImages: number;
  readonly cacheKey?: string;
  readonly imageKey?: string;
}

export async function scanDockerCleanup(
  run = runDocker,
  buildOnly = false,
): Promise<DockerCleanupScan | undefined> {
  const space = await dockerSpace(run);
  if (!space) return;
  const [cache, images] = await Promise.all([
    space.reclaimable ? buildCache(run, buildOnly).catch(() => undefined) : undefined,
    !buildOnly && space.unusedImages ? imageList(run).catch(() => undefined) : undefined,
  ]);
  if (buildOnly && space.reclaimable && !cache) return failed();
  return {
    reclaimable: cache?.bytes ?? 0,
    ...(buildOnly && { coldOnly: true as const }),
    unusedImages: images?.unused.length ? space.unusedImages : 0,
    ...(cache && { cacheKey: cache.key }),
    ...(images && { imageKey: images.key }),
  };
}

function changed(): never {
  throw new PacHttpError(
    409,
    "preview_changed",
    "Docker data changed. Scan again before cleaning.",
  );
}

function failed(freedBytes?: number): never {
  throw new PacHttpError(
    502,
    "docker_failed",
    "Could not confirm Docker cleanup. Scan again to check.",
    freedBytes === undefined ? undefined : { freedBytes },
  );
}

export async function applyDockerCleanup(
  scan: DockerCleanupScan,
  target: FileDockerCleanupTarget,
  run = runDocker,
  stillIdle?: () => Promise<boolean>,
): Promise<number> {
  if (target === "docker") {
    const cache = await buildCache(run, scan.coldOnly).catch(() => undefined);
    if (!cache) return failed();
    if (!cache.ids.length || !scan.reclaimable || cache.key !== scan.cacheKey) return changed();
    if (stillIdle && !(await stillIdle())) return changed();
    // BuildKit ANDs multiple filters. One anchored expression bounds this call to the confirmed IDs.
    const filter = `id~=^(${cache.ids.join("|")})$`;
    const out = await mutate(
      run,
      ["buildx", "prune", "--builder", "default", "--force", "--filter", filter],
      120_000,
    );
    const reclaimed = size(out?.match(/^Total(?: reclaimed space)?:\s*(.+)$/im)?.[1]);
    if (reclaimed === undefined) return failed();
    const remaining = await buildCache(run).catch(() => undefined);
    const confirmed = new Set(cache.ids);
    if (!remaining || remaining.ids.some((id) => confirmed.has(id))) return failed(reclaimed);
    return reclaimed;
  }

  if (target !== "docker-images") {
    throw new PacHttpError(400, "invalid_argument", "Unknown Docker cleanup target.");
  }
  const [before, images] = await Promise.all([totals(run), imageList(run).catch(() => undefined)]);
  if (!images || before?.imageBytes === undefined) return failed();
  if (
    !images.unused.length ||
    !scan.unusedImages ||
    before.images !== scan.unusedImages ||
    images.key !== scan.imageKey
  )
    return changed();
  // Remove only these images. Never force past dependencies or prune additional untagged parents.
  const result = await mutate(run, ["image", "rm", "--no-prune", ...images.unused], 300_000);
  const [after, remaining] = await Promise.all([
    totals(run),
    imageList(run).catch(() => undefined),
  ]);
  if (!remaining || after?.imageBytes === undefined) return failed();
  const pending = new Set(images.unused);
  const keep = new Set(images.other);
  for (const id of [...remaining.unused, ...remaining.other]) {
    if (!keep.delete(id) && !pending.has(id)) return failed();
  }
  if (keep.size || after.imageBytes > before.imageBytes) return failed();
  const freed = before.imageBytes - after.imageBytes;
  if (
    result === undefined ||
    remaining.unused.length ||
    remaining.other.some((id) => pending.has(id))
  )
    return failed(freed);
  return freed;
}
