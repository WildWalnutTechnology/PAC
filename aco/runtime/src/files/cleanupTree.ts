// oxlint-disable effecttsgo/node-builtin-import -- Local cache and log maintenance uses filesystem metadata.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { hostPlatform } from "../util.ts";
import { goBuildCache } from "./toolCache.ts";

export interface Removal {
  freed: number;
  skipped?: boolean;
  error?: string;
}

export interface CleanupTree {
  readonly path: string;
  readonly root: string;
  readonly before?: number;
  readonly skipIncoming?: boolean;
  /** Only trash removal includes the link itself, never its target. */
  readonly trash?: boolean;
  /** Unattended scans. Generic caches must be quiet as a unit. Go can expire individual entries. */
  readonly automatic?: "cache" | "rotated" | "thumbs" | "go-build" | "task";
  /** A task only lends its own temporary files, and can withdraw them mid-scan. */
  readonly task?: {
    readonly current: () => boolean;
    readonly include: (relative: string, directory: boolean) => boolean;
  };
}

type Entry = { path: string; identity: string; bytes: number; ctime: number; links: number };
type Folder = { path: string; dev: number; ino: number };

export interface TreeScan extends CleanupTree {
  readonly digest: string;
  readonly bytes: number;
  readonly files: number;
}

function identity(stat: NodeFS.Stats): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs].join(":");
}

/** Reject links in the path as well as the final component, allowing a platform alias of the root. */
async function isLocal(root: string, path: string) {
  const relative = NodePath.relative(root, path);
  if (!relative || relative.startsWith("..") || NodePath.isAbsolute(relative)) return false;
  const [base, resolved] = await Promise.all([
    NodeFS.promises.realpath(root),
    NodeFS.promises.realpath(path),
  ]);
  return resolved === NodePath.join(base, relative);
}

const absent = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
};

/** A bind mount can have the same device number as the home folder. */
async function crossesMount(root: string, path: string) {
  if (hostPlatform() !== "linux") return false;
  const [base, target, mounts] = await Promise.all([
    NodeFS.promises.realpath(root),
    NodeFS.promises.realpath(path),
    NodeFS.promises.readFile("/proc/self/mountinfo", "utf8"),
  ]);
  return mounts
    .trim()
    .split("\n")
    .some((line) => {
      const mount = line
        .split(" ")[4]
        ?.replace(/\\([0-7]{3})/g, (_, octal: string) =>
          String.fromCharCode(Number.parseInt(octal, 8)),
        );
      if (!mount) return true;
      return (
        mount.startsWith(base + "/") &&
        (mount === target || target.startsWith(mount + "/") || mount.startsWith(target + "/"))
      );
    });
}

/**
 * Save only a digest while a scan is open. On confirmation repeat the walk and retain the
 * verified list just for this operation. Never recursively remove newly-created children.
 */
export async function scanTree(
  tree: CleanupTree,
  collect?: { entries: Entry[]; dirs: Folder[] },
  onIncomplete?: () => void,
): Promise<TreeScan | undefined> {
  const { root, path, before, skipIncoming, automatic } = tree;
  const skip = () => {
    onIncomplete?.();
    return undefined;
  };
  const hash = NodeCrypto.createHash("sha256");
  let files = 0;
  let bytes = 0;
  let remaining = automatic === "task" ? 16_384 : 500_000;
  let scanning = false;
  const linked = new Set<string>();
  try {
    if (!(await isLocal(root, path))) return skip();
    scanning = true;
    if (automatic && (before === undefined || (await crossesMount(root, path)))) return skip();
    if (automatic === "go-build" && !(await goBuildCache(path))) return skip();
    const device = automatic ? (await NodeFS.promises.stat(root)).dev : undefined;
    const stack = [path];
    while (stack.length > 0) {
      if (automatic === "task" && !tree.task?.current()) return skip();
      const dir = stack.pop()!;
      const folder = await NodeFS.promises.lstat(dir);
      if (!folder.isDirectory() || (device !== undefined && folder.dev !== device)) return skip();
      hash.update(JSON.stringify([dir, folder.dev, folder.ino]));
      if (before === undefined) collect?.dirs.push({ path: dir, dev: folder.dev, ino: folder.ino });
      const entries = await NodeFS.promises.readdir(dir, { withFileTypes: true });
      if (entries.length > remaining) return skip();
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        if (remaining-- <= 0) return skip();
        if (skipIncoming && entry.name === ".incoming") continue;
        if (automatic === "task") {
          if (!tree.task?.current() || /^(?:\.keep|\.git|\.hg|\.svn|.*\.lock)$/i.test(entry.name))
            return skip();
          if (!entry.isFile() && !entry.isDirectory()) continue;
          const rel = NodePath.relative(path, NodePath.join(dir, entry.name));
          if (!tree.task.include(rel, entry.isDirectory())) continue;
        }
        if (automatic === "thumbs" && !/^[0-9a-f]{40}\.jpg$/.test(entry.name)) continue;
        if (
          (automatic === "cache" || automatic === "go-build") &&
          /^(?:\.git|\.hg|\.svn|\.venv|pyvenv\.cfg|\.env(?:\..*)?|.*\.lock)$/i.test(entry.name)
        )
          return skip();
        if (automatic === "go-build") {
          // Only Go's own two-level action/data files. Never descend into fuzz corpora or
          // executable subdirectories, or remove metadata, links or unrelated files.
          if (dir === path) {
            if (!entry.isDirectory() || !/^[a-f0-9]{2}$/.test(entry.name)) continue;
          } else if (
            !entry.isFile() ||
            !/^[a-f0-9]{64}-[ad]$/.test(entry.name) ||
            !entry.name.startsWith(NodePath.basename(dir))
          )
            continue;
        }
        const file = NodePath.join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(file);
        } else if (entry.isFile() || (tree.trash && entry.isSymbolicLink())) {
          if (automatic === "rotated" && !/\.(?:log|ndjson)\.\d+$/.test(entry.name)) continue;
          const stat = await NodeFS.promises.lstat(file);
          if (!stat.isFile() && !(tree.trash && stat.isSymbolicLink())) return skip();
          if (device !== undefined && stat.dev !== device) return skip();
          if ((automatic === "go-build" || automatic === "task") && stat.nlink !== 1) continue;
          if (automatic === "task" && before !== undefined && stat.ctimeMs >= before) continue;
          if (before !== undefined && stat.mtimeMs >= before) {
            if (automatic === "cache") return skip();
            continue;
          }
          const key = identity(stat);
          // ctime changes after unlinking another name for the same file. Check it in the
          // full preflight, then track the number of links removed by this operation.
          hash.update(JSON.stringify([file, key, stat.ctimeMs, stat.nlink]));
          collect?.entries.push({
            path: file,
            identity: key,
            bytes: stat.size,
            ctime: stat.ctimeMs,
            links: stat.nlink,
          });
          files++;
          if (stat.nlink === 1 || !linked.has(key)) bytes += stat.size;
          if (stat.nlink > 1) linked.add(key);
        } else if (tree.trash || automatic === "cache") return skip();
      }
    }
    return { ...tree, digest: hash.digest("hex"), bytes, files };
  } catch (error) {
    if (absent(error)) return scanning ? skip() : undefined;
    if ((error as NodeJS.ErrnoException).code === "EACCES") return skip();
    throw error;
  }
}

export async function removeTree(
  scan: TreeScan,
  stillIdle?: () => Promise<boolean>,
): Promise<Removal> {
  const entries: Entry[] = [];
  const dirs: Folder[] = [];
  const unlinked = new Map<string, number>();
  const check = await scanTree(scan, { entries, dirs });
  if (check?.digest !== scan.digest) return { freed: 0, skipped: true };
  const result: Removal = { freed: 0 };
  const batchSize = scan.automatic === "task" || scan.automatic === "go-build" ? 256 : 1024;
  for (const [index, file] of entries.entries()) {
    // Large caches can take long enough for another Agent to start midway through this pass.
    if (stillIdle && index % batchSize === 0 && !(await stillIdle()))
      return { ...result, skipped: true };
    try {
      const stat = await NodeFS.promises.lstat(file.path);
      if (scan.automatic === "task" && !scan.task?.current()) return { ...result, skipped: true };
      const removed = unlinked.get(file.identity) ?? 0;
      if (
        (!stat.isFile() && !(scan.trash && stat.isSymbolicLink())) ||
        identity(stat) !== file.identity ||
        stat.nlink !== file.links - removed ||
        (!removed && stat.ctimeMs !== file.ctime)
      ) {
        result.skipped = true;
        continue;
      }
      await NodeFS.promises.unlink(file.path);
      if (file.links > 1) unlinked.set(file.identity, removed + 1);
      if (stat.nlink === 1) result.freed += file.bytes;
    } catch (error) {
      if (absent(error)) result.skipped = true;
      else result.error ??= String(error);
    }
  }
  // Removing only empty directories leaves concurrent writes, excluded files and links intact.
  for (const dir of dirs.reverse()) {
    try {
      const stat = await NodeFS.promises.lstat(dir.path);
      if (!stat.isDirectory() || stat.ino !== dir.ino || stat.dev !== dir.dev) {
        result.skipped = true;
        continue;
      }
      await NodeFS.promises.rmdir(dir.path);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOTEMPTY" || code === "EEXIST" || absent(error)) {
        if (scan.trash) result.skipped = true;
      } else result.error ??= String(error);
    }
  }
  return result;
}
