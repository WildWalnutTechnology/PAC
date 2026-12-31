// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Samples allocated disk blocks on the host.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { PacStorageCategory, PacStorageReport } from "@t3tools/pac-contracts";

import { hostPlatform } from "../util.ts";

const CACHE_MS = 60_000;
const HOST_FOLDERS = {
  aco: ["/opt/pac", "/var/lib/pac-agent", "/var/lib/pac-node"],
  containers: ["/var/lib/docker", "/var/lib/containerd"],
  cache: ["/var/cache"],
  system: ["/usr", "/etc", "/var/log", "/boot", "/Applications", "/Library"],
} satisfies Partial<Record<PacStorageCategory, string[]>>;

function homeCategory(name: string): PacStorageCategory {
  if (/^\.(t3|pac)$/.test(name)) return "aco";
  if (/^\.(cache|npm|pnpm-store)$/.test(name)) return "cache";
  if (/^\.(local|codex|claude|cursor|grok|cargo|rustup|bun|nvm|sdkman|vscode-server)$/.test(name))
    return "development";
  return "files";
}

const inside = (child: string, parent: string) =>
  child === parent ||
  child.startsWith(parent.endsWith(NodePath.sep) ? parent : parent + NodePath.sep);

async function sampleStorage(options: {
  homeDir: string;
  dataDir: string;
}): Promise<PacStorageReport> {
  const home = await NodeFS.promises.realpath(options.homeDir);
  const data = await NodeFS.promises
    .realpath(options.dataDir)
    .catch(() => NodePath.resolve(options.dataDir));
  const device = await NodeFS.promises.stat(home);
  if (hostPlatform() === "linux") {
    try {
      const snapshot = JSON.parse(
        await NodeFS.promises.readFile("/var/lib/pac-agent/storage-inventory.json", "utf8"),
      ) as PacStorageReport & {
        device: string;
        sampledAt: number;
        skipped: number;
        wholeVolume: boolean;
      };
      if (
        snapshot.device === String(device.dev) &&
        Number.isFinite(snapshot.sampledAt) &&
        Date.now() - snapshot.sampledAt < 3_600_000 &&
        Array.isArray(snapshot.groups)
      ) {
        return {
          totalBytes: snapshot.totalBytes,
          usedBytes: snapshot.usedBytes,
          availableBytes: snapshot.availableBytes,
          groups: snapshot.groups,
          inventory: {
            sampledAt: snapshot.sampledAt,
            skipped: snapshot.skipped,
            wholeVolume: snapshot.wholeVolume,
          },
        };
      }
    } catch {
      // The runtime can update before the updater installs and runs its first inventory.
    }
  }
  const entries = await NodeFS.promises.readdir(home).catch(() => []);
  const candidates = new Map<string, PacStorageCategory>();
  for (const entry of entries) {
    const folder = NodePath.join(home, entry);
    candidates.set(folder, inside(data, folder) ? "aco" : homeCategory(entry));
  }
  if (!inside(data, home) && !inside(home, data)) candidates.set(data, "aco");
  for (const [category, paths] of Object.entries(HOST_FOLDERS)) {
    for (const folder of paths) {
      if (!inside(home, folder) && !inside(folder, home) && !candidates.has(folder)) {
        candidates.set(folder, category as PacStorageCategory);
      }
    }
  }

  // Each path is scanned once, on the same filesystem as the reported capacity.
  const roots = new Map<string, PacStorageCategory>();
  for (const [folder, category] of candidates) {
    if (folder.includes("\n")) continue;
    const stat = await NodeFS.promises.lstat(folder).catch(() => null);
    if (stat?.dev !== device.dev || stat.isSymbolicLink()) continue;
    if ([...roots.keys()].some((root) => inside(folder, root))) continue;
    for (const root of roots.keys()) {
      if (inside(root, folder)) roots.delete(root);
    }
    roots.set(folder, category);
  }

  // A single du invocation deduplicates hard links across the scanned folders.
  const scan = (folders: string[], timeout: number) =>
    folders.length === 0
      ? Promise.resolve("")
      : new Promise<string>((resolve) => {
          NodeChildProcess.execFile(
            "du",
            ["-skx", ...folders],
            { timeout, maxBuffer: 4 << 20 },
            (_error, stdout) => resolve(stdout),
          );
        });
  const folders = [...roots.keys()];
  let output = await scan(folders, 10_000);
  // Some du implementations buffer all rows when a slow system folder times out.
  if (!output && folders.some((folder) => !inside(folder, home))) {
    output = await scan(
      folders.filter((folder) => inside(folder, home)),
      5_000,
    );
  }
  const stats = await NodeFS.promises.statfs(home);
  const totalBytes = stats.blocks * stats.bsize;
  const usedBytes = Math.max(0, totalBytes - stats.bfree * stats.bsize);
  const availableBytes = stats.bavail * stats.bsize;
  const groups = new Map<PacStorageCategory, PacStorageReport["groups"][number]>();
  for (const line of output.split("\n")) {
    const match = /^(\d+)\t(.+)$/.exec(line);
    if (!match) continue;
    const folder = match[2]!;
    const category = roots.get(folder);
    const bytes = Number(match[1]) * 1024;
    if (!category || bytes === 0) continue;
    const group = groups.get(category) ?? { category, bytes: 0, folders: [] };
    group.bytes += bytes;
    group.folders.push({
      path: inside(folder, home) ? "~/" + NodePath.relative(home, folder) : folder,
      bytes,
    });
    groups.set(category, group);
  }
  return {
    totalBytes,
    usedBytes,
    availableBytes,
    groups: [...groups.values()].map((group) => ({
      ...group,
      folders: group.folders.toSorted((a, b) => b.bytes - a.bytes).slice(0, 8),
    })),
  };
}

export function storageReporter(options: { homeDir: string; dataDir: string }) {
  let cached: { at: number; value: PacStorageReport } | undefined;
  let pending: Promise<PacStorageReport> | undefined;
  return (refresh: boolean): Promise<PacStorageReport> => {
    if (pending) return pending;
    if (cached && Date.now() - cached.at < (refresh ? 5_000 : CACHE_MS)) {
      return Promise.resolve(cached.value);
    }
    pending = sampleStorage(options)
      .then((value) => {
        cached = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}
