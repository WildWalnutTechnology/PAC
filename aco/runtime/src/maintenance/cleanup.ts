// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Filesystem cleanup outside Effect.
/**
 * The 产物与日志 → 清理 preview lists cache folders, project build caches and ACO server logs
 * older than three days, with their sizes. Cleanup removes exactly the entries in the preview.
 * It stays inside the home and server data directories and skips symlinks and project sources.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type {
  PacCleanupCategory,
  PacCleanupItem,
  PacCleanupPreview,
  PacCleanupResult,
} from "@t3tools/pac-contracts";

import type { PacProject } from "../module.ts";
import { hostPlatform, KeyedMutex, PacHttpError, randomId } from "../util.ts";
import { removeTree, scanTree, type Removal, type TreeScan } from "../files/cleanupTree.ts";
import type { FileCleanupScan } from "../files/usage.ts";

/** Only download/build caches qualify for unattended cleanup, never installed tools or shared stores. */
export const HOME_CACHES: { path: string; label: string; automatic?: true }[] = [
  { path: ".npm/_cacache", label: "npm cache", automatic: true },
  { path: ".cache/pnpm", label: "pnpm cache" },
  { path: ".cache/yarn", label: "Yarn cache" },
  { path: ".bun/install/cache", label: "Bun cache" },
  { path: ".cache/pip", label: "pip cache", automatic: true },
  { path: ".cache/uv", label: "uv cache" },
  // Poetry keeps installed virtual environments beside its download caches.
  { path: ".cache/pypoetry/artifacts", label: "Poetry download cache", automatic: true },
  { path: ".cache/pypoetry/cache/repositories", label: "Poetry repository cache", automatic: true },
  { path: ".cache/go-build", label: "Go build cache", automatic: true },
  { path: ".cache/aco-node", label: "Node.js compile cache", automatic: true },
  { path: ".cache/node-gyp", label: "node-gyp cache" },
  { path: ".cache/typescript", label: "TypeScript cache", automatic: true },
  { path: ".local/share/pnpm/store", label: "pnpm store" },
  { path: ".cache/ms-playwright", label: "Playwright browsers" },
  { path: ".cache/puppeteer", label: "Puppeteer browsers" },
  { path: ".cache/Cypress", label: "Cypress cache" },
  { path: ".cache/electron", label: "Electron download cache", automatic: true },
  { path: ".cache/pre-commit", label: "pre-commit cache" },
  { path: ".cache/deno", label: "Deno cache" },
  { path: ".cargo/registry/cache", label: "Cargo download cache", automatic: true },
  { path: ".gradle/caches", label: "Gradle cache" },
  { path: ".cache/mesa_shader_cache", label: "Shader cache" },
  { path: ".cache/thumbnails", label: "Thumbnail cache", automatic: true },
  { path: "Library/Caches/pnpm", label: "pnpm cache" },
  { path: "Library/pnpm/store", label: "pnpm store" },
  { path: "Library/Caches/Yarn", label: "Yarn cache" },
  { path: "Library/Caches/go-build", label: "Go build cache", automatic: true },
  { path: "Library/Caches/pip", label: "pip cache", automatic: true },
  { path: "Library/Caches/pypoetry/artifacts", label: "Poetry download cache", automatic: true },
  {
    path: "Library/Caches/pypoetry/cache/repositories",
    label: "Poetry repository cache",
    automatic: true,
  },
  { path: "Library/Caches/ms-playwright", label: "Playwright browsers" },
  { path: "Library/Caches/Homebrew", label: "Homebrew download cache" },
];

/** Build caches inside a project (not build output that a project may ship or serve). */
export const PROJECT_CACHES = [
  "node_modules/.cache",
  "node_modules/.vite",
  "node_modules/.vitest-cache",
  ".next/cache",
  ".turbo",
  ".parcel-cache",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
];

export const LOG_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const CACHE_QUIET_MS = 60 * 60 * 1000;
const GO_CACHE_AGE_MS = 24 * CACHE_QUIET_MS;
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const MAX_PREVIEWS = 32;

interface PlannedItem extends PacCleanupItem {
  scan: TreeScan;
}

interface Plan {
  at: number;
  items: PlannedItem[];
  files: FileCleanupScan | undefined;
}

interface AutomaticScan {
  readonly idle: boolean;
  readonly skipped: string[];
}

const inside = (path: string, root: string) =>
  path === root || path.startsWith(root + NodePath.sep);

async function processIdentity(base: string) {
  const [status, cgroup] = await Promise.all([
    NodeFS.promises.readFile(NodePath.join(base, "status"), "utf8"),
    NodeFS.promises.readFile(NodePath.join(base, "cgroup"), "utf8"),
  ]);
  return {
    name: /^Name:\s+(.+)$/m.exec(status)?.[1],
    parent: /^PPid:\s+(\d+)$/m.exec(status)?.[1],
    uid: Number(/^Uid:\s+(\d+)\s+\1\b/m.exec(status)?.[1]),
    unit: /^0::(\/.*)$/m.exec(cgroup)?.[1],
  };
}

// Linux denies even same-user cwd reads on non-dumpable login helpers. Only exempt
// the helper itself, never its children or a process identified by its title alone.
async function isLoginHelper(base: string, owner: number): Promise<boolean> {
  const child = await processIdentity(base);
  if (child.uid !== owner || !child.parent || !child.unit) return false;
  const user = `/user.slice/user-${owner}.slice/`;
  const pos = child.unit.lastIndexOf(user);
  if (pos === -1) return false;
  const prefix = child.unit.slice(0, pos + user.length);
  const parentDir = NodePath.join(NodePath.dirname(base), child.parent);
  const parent = await processIdentity(parentDir);
  if (child.name === "sshd" && /^session-\d+\.scope$/.test(child.unit.slice(prefix.length))) {
    return parent.uid === 0 && parent.name === "sshd" && parent.unit === child.unit;
  }
  const manager = `${prefix}user@${owner}.service`;
  if (parent.name !== "systemd" || parent.uid !== owner || parent.unit !== `${manager}/init.scope`)
    return false;
  const exe = await NodeFS.promises.readlink(NodePath.join(parentDir, "exe"));
  if (exe !== "/usr/lib/systemd/systemd" && exe !== "/lib/systemd/systemd") return false;
  if (child.name === "(sd-pam)") return child.unit === parent.unit;
  if (child.name !== "gpg-agent" || child.unit !== `${manager}/app.slice/gpg-agent.service`)
    return false;
  const argv = (await NodeFS.promises.readFile(NodePath.join(base, "cmdline"), "utf8")).split("\0");
  return argv[0] === "/usr/bin/gpg-agent" && argv.includes("--supervised");
}

/** Also protect long-running dev servers started by hand, outside the Agent session manager. */
async function workingDirectories(
  home: string,
  proc?: string,
  skipGoBuilds = false,
): Promise<string[]> {
  if (proc === undefined && hostPlatform() !== "linux") return [];
  const root = proc ?? "/proc";
  const owner = (await NodeFS.promises.stat(home)).uid;
  const directories: string[] = [];
  const pids = (await NodeFS.promises.readdir(root)).filter((name) => /^\d+$/.test(name));
  for (let i = 0; i < pids.length; i += 64) {
    await Promise.all(
      pids.slice(i, i + 64).map(async (pid) => {
        const base = NodePath.join(root, pid);
        try {
          if ((await NodeFS.promises.stat(base)).uid !== owner) return;
          directories.push(await NodeFS.promises.readlink(NodePath.join(base, "cwd")));
          if (skipGoBuilds) {
            const command = await NodeFS.promises.readFile(NodePath.join(base, "comm"), "utf8");
            if (/^(?:go(?:\d[\d.]*)?|compile|asm|link)$/.test(command.trim()))
              throw new Error("Go build in progress");
          }
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "ENOENT" || code === "ESRCH") return;
          if ((code === "EACCES" || code === "EPERM") && (await isLoginHelper(base, owner))) return;
          throw error;
        }
      }),
    );
  }
  return directories;
}

export interface CleanupPlannerOptions {
  homeDir: string;
  t3BaseDir: string;
  proc?: string;
  projects: () => Promise<PacProject[]>;
  now?: () => number;
}

export class CleanupPlanner {
  private readonly options: CleanupPlannerOptions;
  private readonly previews = new Map<string, Plan>();
  private readonly executing = new KeyedMutex();

  constructor(options: CleanupPlannerOptions) {
    this.options = options;
  }

  private now() {
    return this.options.now?.() ?? Date.now();
  }

  private display(path: string) {
    const rel = NodePath.relative(this.options.homeDir, path);
    return rel.startsWith("..") || NodePath.isAbsolute(rel) ? path : `~/${rel}`;
  }

  private async folderItem(
    id: string,
    category: PacCleanupCategory,
    label: string,
    path: string,
    automatic?: AutomaticScan,
  ): Promise<PlannedItem | undefined> {
    const tree = {
      path,
      root: category === "logs" ? this.options.t3BaseDir : this.options.homeDir,
      ...(category === "logs" ? { before: this.now() - LOG_MAX_AGE_MS } : {}),
    };
    const skip = () => {
      automatic?.skipped.push(id);
    };
    const scan = automatic
      ? await scanTree(
          {
            ...tree,
            automatic: category === "logs" ? "rotated" : "cache",
            before: tree.before ?? this.now() - CACHE_QUIET_MS,
          },
          undefined,
          skip,
        ).catch(() => {
          skip();
          return undefined;
        })
      : await scanTree(tree);
    if (!scan?.files) return undefined;
    return {
      id,
      category,
      label,
      path: this.display(path),
      bytes: scan.bytes,
      files: scan.files,
      scan,
    };
  }

  private async folders(automatic?: AutomaticScan) {
    const items: PlannedItem[] = [];
    const seen = new Set<string>();
    const projects =
      !automatic || automatic.idle ? await this.options.projects().catch(() => null) : null;
    const working =
      automatic && projects
        ? await workingDirectories(this.options.homeDir, this.options.proc).catch(() => null)
        : [];
    if (automatic && (!projects || !working)) automatic.skipped.push("developer");
    const inUse = (path: string) =>
      automatic &&
      (projects?.some((project) => inside(project.path, path)) ||
        working?.some((cwd) => inside(cwd, path)));
    for (const cache of HOME_CACHES) {
      if (automatic && (!cache.automatic || !projects || !working)) continue;
      const path = NodePath.join(this.options.homeDir, cache.path);
      if (seen.has(path)) continue;
      seen.add(path);
      const id = `cache:${cache.path}`;
      if (inUse(path)) {
        automatic?.skipped.push(id);
        continue;
      }
      const item = await this.folderItem(id, "cache", cache.label, path, automatic);
      if (item) items.push(item);
    }
    for (const project of projects ?? []) {
      if (!working) continue;
      if (
        automatic &&
        (!NodePath.isAbsolute(project.path) || working.some((cwd) => inside(cwd, project.path)))
      ) {
        automatic.skipped.push(`build:${project.id}`);
        continue;
      }
      for (const sub of PROJECT_CACHES) {
        // Turbo project settings sit alongside the disposable cache.
        const path = NodePath.join(
          project.path,
          automatic && sub === ".turbo" ? ".turbo/cache" : sub,
        );
        if (seen.has(path)) continue;
        seen.add(path);
        if (inUse(path)) {
          automatic?.skipped.push(`build:${project.id}:${sub}`);
          continue;
        }
        const item = await this.folderItem(
          `build:${project.id}:${sub}`,
          "build",
          `${sub} · ${project.title}`,
          path,
          automatic,
        );
        if (item) items.push(item);
      }
    }
    const logs = await this.folderItem(
      "logs:t3",
      "logs",
      "ACO server logs older than 3 days",
      NodePath.join(this.options.t3BaseDir, "userdata", "logs"),
      automatic,
    );
    if (logs) items.push(logs);
    return items;
  }

  /** Disk pressure never authorizes a general cleanup. Only evict cold, reproducible Go objects. */
  async trimColdBuildCache(idle: () => Promise<boolean>): Promise<Removal> {
    const relative = ".cache/go-build";
    const { homeDir, proc, projects } = this.options;
    const path = NodePath.join(homeDir, relative);
    const skipped = { freed: 0, skipped: true };
    const stillIdle = async () => (await idle().catch(() => false)) === true;
    return this.executing.run(`cache:${relative}`, async () => {
      if (!(await stillIdle())) return skipped;
      const scan = await scanTree({
        root: homeDir,
        path,
        automatic: "go-build",
        before: this.now() - GO_CACHE_AGE_MS,
      });
      if (!scan?.files) return skipped;
      const [known, working] = await Promise.all([
        projects().catch(() => null),
        workingDirectories(homeDir, proc, true).catch(() => null),
      ]);
      if (
        !known ||
        !working ||
        known.some((project) => inside(project.path, path)) ||
        working.some((cwd) => inside(cwd, path)) ||
        !(await stillIdle())
      )
        return skipped;
      return removeTree(scan, stillIdle);
    });
  }

  /** No client-supplied ids or paths. An active or unreadable Agent retains all developer caches. */
  async cleanSafe(
    fileScan: Promise<FileCleanupScan> | undefined,
    idle: () => Promise<boolean>,
  ): Promise<PacCleanupResult> {
    const skipped: string[] = [];
    let interrupted = false;
    const stillIdle = async () => {
      if (interrupted) return false;
      try {
        interrupted = (await idle()) !== true;
      } catch {
        interrupted = true;
      }
      return !interrupted;
    };
    const [items, files] = await Promise.all([
      stillIdle().then((available) => this.folders({ idle: available, skipped })),
      fileScan?.catch(() => undefined),
    ]);
    const operations = new Map<string, () => Promise<Removal>>();
    for (const item of items) {
      operations.set(item.id, () =>
        removeTree(item.scan, item.category === "logs" ? undefined : stillIdle),
      );
    }
    if (!files?.automatic) skipped.push("files");
    else {
      skipped.push(...(files.skipped ?? []));
      for (const { target, optIn } of files.items) {
        if (optIn || (target !== "cache" && target !== "docker")) continue;
        operations.set(`files:${target}`, async () => {
          if (target === "cache") return files.apply(target);
          return (await stillIdle()) ? files.apply(target, stillIdle) : { freed: 0, skipped: true };
        });
      }
    }
    return this.execute(operations, new Set(operations.keys()), skipped);
  }

  async preview(fileScan?: Promise<FileCleanupScan>): Promise<PacCleanupPreview> {
    const [items, files] = await Promise.all([this.folders(), fileScan]);
    const now = this.now();
    for (const [id, preview] of this.previews) {
      if (now - preview.at > PREVIEW_TTL_MS) this.previews.delete(id);
    }
    if (this.previews.size >= MAX_PREVIEWS) {
      const oldest = this.previews.keys().next();
      if (!oldest.done) this.previews.delete(oldest.value);
    }
    const previewId = randomId(12);
    this.previews.set(previewId, { at: now, items, files });
    return {
      previewId,
      snapshotBound: true,
      items: items.map(({ scan: _scan, ...item }) => item),
      ...(files ? { fileItems: files.items } : {}),
      totalBytes: [...items, ...(files?.items ?? [])].reduce((sum, item) => sum + item.bytes, 0),
    };
  }

  /** Validate every id and consume the shared preview before doing any irreversible work. */
  async apply(previewId: string, ids?: string[]): Promise<PacCleanupResult> {
    const preview = this.previews.get(previewId);
    this.previews.delete(previewId);
    if (!preview || this.now() - preview.at > PREVIEW_TTL_MS) {
      throw new PacHttpError(410, "preview_expired", "The preview expired. Scan again.");
    }
    const operations = new Map<string, () => Promise<Removal>>();
    const files = preview.files;
    for (const item of preview.items) operations.set(item.id, () => removeTree(item.scan));
    if (files) {
      for (const { target } of files.items)
        operations.set(`files:${target}`, () => files.apply(target));
    }
    if ((files && !ids?.length) || ids?.some((id) => !operations.has(id))) {
      throw new PacHttpError(400, "invalid_argument", "Select items from this cleanup scan.");
    }
    return this.execute(operations, new Set(ids ?? operations.keys()));
  }

  private async execute(
    operations: Map<string, () => Promise<Removal>>,
    wanted: Set<string>,
    skipped: string[] = [],
  ): Promise<PacCleanupResult> {
    const result: PacCleanupResult = { freedBytes: 0, removed: [], failed: [] };
    if (skipped.length) result.skipped = skipped;
    for (const [id, execute] of operations) {
      if (!wanted.has(id)) continue;
      try {
        const outcome = await this.executing.run(id, execute);
        result.freedBytes += outcome.freed;
        if (outcome.skipped) (result.skipped ??= []).push(id);
        if (outcome.error) result.failed.push({ id, error: outcome.error });
        if (!outcome.error && !outcome.skipped) result.removed.push(id);
      } catch (error) {
        result.failed.push({ id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return result;
  }
}
