// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date -- Local task directories and a cancellable post-turn sweep.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { contributeSessionEnv } from "../harness/sessionContext.ts";
import type { PacRuntimeContext, PacThreadEvent } from "../module.ts";
import { hostPlatform } from "../util.ts";
import { removeTree, scanTree } from "./cleanupTree.ts";
import type { FilesService } from "./service.ts";

interface Task {
  readonly dir: string;
  readonly folder: NodeFS.Stats;
  readonly cache: NodeFS.Stats;
  readonly runs: Set<string>;
  revision: number;
  hold: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

// Sharing a provider does not imply sharing a temp directory. Keep the directory itself
// usable by warm sessions. A regular file in TMPDIR is never disposable just for being there.
function disposable(rel: string, directory: boolean) {
  if (directory) {
    return /^(?:cache|node-compile-cache|go-build[0-9]+)(?:\/[^/]+){0,2}$/.test(rel);
  }
  return (
    /^cache\/[a-zA-Z0-9_-]+\.(?:tmp|cache)$/.test(rel) ||
    /^node-compile-cache\/v[\d.]+-[\w-]+\/[a-f0-9]{8}$/.test(rel) ||
    /^go-build[0-9]+\/b[0-9]+\/(?:_pkg_\.a|importcfg(?:\.link)?|_go_\.o)$/.test(rel)
  );
}

function owned(stat: NodeFS.Stats) {
  return stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0;
}

function unchanged(expected: NodeFS.Stats, actual: NodeFS.Stats) {
  return owned(actual) && actual.dev === expected.dev && actual.ino === expected.ino;
}

function cancel(task: Task) {
  task.revision++;
  if (task.timer) clearTimeout(task.timer);
  delete task.timer;
}

const RETRY_MS = [2_000, 15_000, 60_000, 300_000];

/** No old-directory discovery. Only paths actually issued by this running service can be swept. */
export class TaskTemp {
  private readonly tasks = new Map<string, Task>();
  private readonly pending = new Set<Promise<void>>();
  private readonly root: string;
  private readonly release: () => void;
  private readonly files: FilesService;
  private readonly idle: (threadId: string) => Promise<boolean>;

  constructor(files: FilesService, idle: (threadId: string) => Promise<boolean>) {
    this.files = files;
    this.idle = idle;
    this.root = NodePath.join(NodeFS.realpathSync(files.dataDir), "agent-tmp");
    this.release = contributeSessionEnv("taskTemp", (id) => this.environment(id));
  }

  private environment(id: string) {
    let task = this.tasks.get(id);
    if (!task) {
      if (this.tasks.size >= 4096) return;
      NodeFS.mkdirSync(this.root, { mode: 0o700, recursive: true });
      if (!owned(NodeFS.lstatSync(this.root)) || NodeFS.realpathSync(this.root) !== this.root)
        return;
      const dir = NodeFS.mkdtempSync(NodePath.join(this.root, "t-"));
      const cache = NodePath.join(dir, "cache");
      NodeFS.mkdirSync(cache, { mode: 0o700 });
      task = {
        dir,
        folder: NodeFS.lstatSync(dir),
        cache: NodeFS.lstatSync(cache),
        runs: new Set(),
        revision: 0,
        hold: false,
      };
      this.tasks.set(id, task);
    }
    const { dir } = task;
    const cache = NodePath.join(dir, "cache");
    if (
      NodeFS.realpathSync(dir) !== dir ||
      !unchanged(task.folder, NodeFS.lstatSync(dir)) ||
      !unchanged(task.cache, NodeFS.lstatSync(cache))
    )
      return;
    return { TMPDIR: dir, TMP: dir, TEMP: dir, PAC_TASK_CACHE: cache };
  }

  handle(event: PacThreadEvent) {
    const id = event.threadId;
    const task = this.tasks.get(id);
    if (!task) return;
    if (event.type === "thread" && event.deleted) {
      cancel(task);
      this.tasks.delete(id);
      return;
    }
    if (event.type === "run-active") {
      cancel(task);
      task.runs.add(event.runId);
      return;
    }
    // A reported or linked output in this private directory is enough to retain it.
    if (
      (event.type === "message" &&
        (event.text.includes(NodePath.basename(task.dir)) ||
          /\$(?:\{)?(?:TMPDIR|TEMP|TMP|PAC_TASK_CACHE)\}?\//.test(event.text))) ||
      (event.type === "uploads" &&
        event.files.some((item) => item.path.startsWith(task.dir + "/"))) ||
      (event.type === "file-change" &&
        event.changes.some(({ path, oldPath }) =>
          [path, oldPath].some(
            (p) => p && NodePath.normalize(p).includes(NodePath.basename(task.dir) + "/"),
          ),
        ))
    ) {
      task.hold = true;
      cancel(task);
      return;
    }
    if (event.type !== "run-finished") return;
    task.runs.delete(event.runId);
    cancel(task);
    if (event.status !== "completed") task.hold = true;
    if (task.runs.size || task.hold) return;
    const revision = task.revision;
    const before = Date.now();
    const current = () => task.revision === revision && this.tasks.get(id) === task;
    const schedule = (index: number) => {
      const delay = RETRY_MS[index];
      if (delay === undefined || !current()) return;
      task.timer = setTimeout(() => {
        delete task.timer;
        const work = this.sweep(id, task, current, before)
          .then((done) => {
            if (!done) schedule(index + 1);
          })
          .catch(() => {
            /* On an unreadable or replaced directory retain everything. */
          })
          .finally(() => this.pending.delete(work));
        this.pending.add(work);
      }, delay);
      task.timer.unref?.();
    };
    schedule(0);
  }

  private async sweep(id: string, task: Task, current: () => boolean, before: number) {
    const { dir } = task;
    const intact = async () => {
      const [folder, cache] = await Promise.all([
        NodeFS.promises.lstat(dir),
        NodeFS.promises.lstat(NodePath.join(dir, "cache")),
      ]);
      return current() && unchanged(task.folder, folder) && unchanged(task.cache, cache);
    };
    const ready = async () => {
      if (!current() || !(await this.idle(id)) || !(await intact())) return false;
      const rel = this.files.paths.toRel(dir);
      if (rel) {
        for (const table of ["artifacts", "sources", "tags", "versions", "recent"]) {
          if (
            this.files.db.get(
              `SELECT 1 FROM ${table} WHERE path >= ? AND path < ? LIMIT 1`,
              rel + "/",
              rel + "0",
            )
          )
            return false;
        }
      }
      return current();
    };
    if (!current() || !(await intact())) return true;
    const names = await NodeFS.promises.readdir(dir);
    if (
      names.length === 1 &&
      names[0] === "cache" &&
      !(await NodeFS.promises.readdir(NodePath.join(dir, "cache"))).length
    )
      return true;
    const scan = await scanTree({
      root: this.files.dataDir,
      path: dir,
      automatic: "task",
      before,
      task: { current, include: disposable },
    });
    if (!scan?.files || !current()) return true;
    const result = await removeTree(scan, ready);
    return !result.skipped;
  }

  async settle() {
    await Promise.all(this.pending);
  }

  async close() {
    this.release();
    for (const task of this.tasks.values()) cancel(task);
    this.tasks.clear();
    await this.settle();
  }
}

export function startTaskTemp(ctx: PacRuntimeContext, files: FilesService) {
  const owner = ctx.t3;
  if (
    hostPlatform() !== "linux" ||
    !owner?.agentThreadIdle ||
    !ctx.threadEvents ||
    process.env.PAC_AGENT_TMP === "0"
  )
    return;
  return new TaskTemp(files, (id) => owner.agentThreadIdle!(id));
}
