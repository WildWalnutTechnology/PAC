// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Plain bookkeeping next to the file service.
/**
 * For writes outside the file service (5.6 / 5.7), thread events give
 * 来源 per changed file and, at the end of a run, 会话产出 with a version for
 * files outside code repositories. Also feeds the session search index.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { FileSource } from "@t3tools/pac-contracts";

import type { PacLogger, PacProject, PacThreadEvent } from "../module.ts";
import { PacHttpError } from "../util.ts";
import type { ArtifactDetails } from "./artifactMetadata.ts";
import { insideGitRepo, type FilesService } from "./service.ts";
import { inToolCache } from "./toolCache.ts";
import type { UploadsFolder } from "./uploads.ts";

interface ThreadInfo {
  title?: string;
  projectId?: string;
  worktreePath?: string | null;
}

export interface ThreadTrackerOptions {
  files: FilesService;
  log?: PacLogger;
  projects?: () => Promise<PacProject[]>;
  /** Bot that owns a thread (bots module), if any. */
  botForThread?: (threadId: string) => Promise<{ botId: string; name?: string } | undefined>;
  /** Thread title when we never saw it in an event (workspace thread bridge). */
  readTitle?: (threadId: string) => Promise<string | undefined>;
  /** Where files attached to a workspace message are copied (上传). */
  uploads?: UploadsFolder;
}

const THREAD_MIGRATION = `
  CREATE TABLE IF NOT EXISTS threads (
    thread_id TEXT PRIMARY KEY, title TEXT, project_id TEXT, worktree_path TEXT, updated_ms INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS turn_changes (
    thread_id TEXT NOT NULL, path TEXT NOT NULL, run_id TEXT, at_ms INTEGER NOT NULL,
    PRIMARY KEY (thread_id, path)
  );
`;

export class ThreadTracker {
  private readonly files: FilesService;
  private projectCache: { at: number; projects: PacProject[] } | undefined;
  private finishing = new Map<string, Promise<void>>();
  private readonly activeRuns = new Map<string, string>();

  private readonly options: ThreadTrackerOptions;

  constructor(options: ThreadTrackerOptions) {
    this.options = options;
    this.files = options.files;
    this.files.db.db.exec(THREAD_MIGRATION);
  }

  /** Entry point for PacThreadEvents. Never throws. */
  handle(event: PacThreadEvent): Promise<void> {
    return this.dispatch(event).catch((error: unknown) =>
      this.options.log?.warn("PAC files: thread event failed", {
        type: event.type,
        error: String(error),
      }),
    );
  }

  private async dispatch(event: PacThreadEvent) {
    switch (event.type) {
      case "thread":
        if (event.deleted) {
          this.activeRuns.delete(event.threadId);
          this.files.index.dropSession(event.threadId);
          return;
        }
        this.files.db.run(
          "INSERT INTO threads (thread_id, title, project_id, worktree_path, updated_ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT(thread_id) DO UPDATE SET title = excluded.title, project_id = COALESCE(excluded.project_id, project_id), worktree_path = excluded.worktree_path, updated_ms = excluded.updated_ms",
          event.threadId,
          event.title,
          event.projectId ?? null,
          event.worktreePath ?? null,
          Date.now(),
        );
        this.files.index.sessionTitle(event.threadId, event.title);
        return;
      case "message":
        this.files.index.sessionMessage(event.threadId, event.messageId, event.text);
        return;
      case "file-change":
        await this.fileChanged(event.threadId, event.runId, event.changes);
        return;
      case "run-active":
        this.activeRuns.set(event.threadId, event.runId);
        return;
      case "run-finished":
        if (this.activeRuns.get(event.threadId) === event.runId)
          this.activeRuns.delete(event.threadId);
        await this.runFinished(event.threadId, event);
        return;
      case "uploads":
        await this.options.uploads?.collect(event.files, () => this.sourceFor(event.threadId));
        return;
    }
  }

  /** What thread events recorded for a thread (project, worktree, title); {} when unknown. */
  info(threadId: string): ThreadInfo {
    return this.thread(threadId);
  }

  async artifactContext(
    threadId?: string,
    spaceProjectId?: string,
  ): Promise<ArtifactDetails & { runId?: string }> {
    const info = threadId ? this.thread(threadId) : {};
    const projectId = spaceProjectId ?? info.projectId;
    const project = projectId
      ? (await this.projects()).find((item) => item.id === projectId)
      : undefined;
    const runId = threadId ? this.activeRuns.get(threadId) : undefined;
    return {
      ...(info.title && { purpose: info.title }),
      ...(projectId && { projectId }),
      ...(project?.title && { projectTitle: project.title }),
      ...(runId && { runId }),
    };
  }

  private thread(threadId: string): ThreadInfo {
    const row = this.files.db.get<{
      title: string | null;
      project_id: string | null;
      worktree_path: string | null;
    }>("SELECT title, project_id, worktree_path FROM threads WHERE thread_id = ?", threadId);
    return row
      ? {
          ...(row.title ? { title: row.title } : {}),
          ...(row.project_id ? { projectId: row.project_id } : {}),
          worktreePath: row.worktree_path,
        }
      : {};
  }

  private async projects(): Promise<PacProject[]> {
    if (!this.options.projects) return [];
    if (this.projectCache && Date.now() - this.projectCache.at < 30_000)
      return this.projectCache.projects;
    try {
      const projects = await this.options.projects();
      this.projectCache = { at: Date.now(), projects };
      return projects;
    } catch {
      return this.projectCache?.projects ?? [];
    }
  }

  /** The thread's working directory: its worktree, else its project's root. */
  private async cwd(threadId: string): Promise<string | undefined> {
    const info = this.thread(threadId);
    if (info.worktreePath) return info.worktreePath;
    if (info.projectId)
      return (await this.projects()).find((project) => project.id === info.projectId)?.path;
    return undefined;
  }

  /** The source label: Bot name (and the task title), else the thread title. */
  async sourceFor(threadId: string): Promise<FileSource> {
    const info = this.thread(threadId);
    let title = info.title;
    if (!title && this.options.readTitle) {
      title = await this.options.readTitle(threadId).catch(() => undefined);
      if (title) {
        this.files.db.run(
          "INSERT INTO threads (thread_id, title, updated_ms) VALUES (?, ?, ?) ON CONFLICT(thread_id) DO UPDATE SET title = excluded.title",
          threadId,
          title,
          Date.now(),
        );
      }
    }
    const bot = await this.options.botForThread?.(threadId).catch(() => undefined);
    const at = new Date().toISOString();
    if (bot) {
      const name = bot.name ?? bot.botId;
      return {
        kind: "bot",
        label: title ? `${name} · ${title}` : name,
        botId: bot.botId,
        threadId,
        at,
      };
    }
    return {
      kind: "thread",
      label: title ?? "会话",
      defaultLabel: title === undefined,
      threadId,
      at,
    };
  }

  private async fileChanged(
    threadId: string,
    runId: string | undefined,
    changes: { path: string; operation: string; oldPath?: string }[],
  ) {
    const cwd = await this.cwd(threadId);
    const source = await this.sourceFor(threadId);
    for (const change of changes) {
      const abs = NodePath.isAbsolute(change.path)
        ? change.path
        : cwd
          ? NodePath.resolve(cwd, change.path)
          : undefined;
      if (!abs) continue;
      const rel = this.files.paths.toRel(abs);
      if (rel === undefined || rel === "") continue;
      if (/^(delete|remove|deleted|removed)$/i.test(change.operation)) {
        this.files.db.run(
          "DELETE FROM turn_changes WHERE thread_id = ? AND path = ?",
          threadId,
          rel,
        );
        this.files.db.run("DELETE FROM sources WHERE path = ?", rel);
        this.files.changes.changed(rel);
        this.files.index.touch(rel);
        continue;
      }
      if (!NodeFS.existsSync(abs)) continue;
      this.files.recordSource(rel, source);
      this.files.db.run(
        "INSERT INTO turn_changes (thread_id, path, run_id, at_ms) VALUES (?, ?, ?, ?) ON CONFLICT(thread_id, path) DO UPDATE SET run_id = excluded.run_id, at_ms = excluded.at_ms",
        threadId,
        rel,
        runId ?? null,
        Date.now(),
      );
    }
  }

  /** End of a run (回合结束): version + 会话产出 for files outside code repositories. */
  runFinished(threadId: string, run?: { runId: string; model?: string }): Promise<void> {
    const previous = this.finishing.get(threadId) ?? Promise.resolve();
    const next = previous.then(() => this.finish(threadId, run));
    this.finishing.set(threadId, next);
    void next.finally(() => {
      if (this.finishing.get(threadId) === next) this.finishing.delete(threadId);
    });
    return next;
  }

  private async finish(threadId: string, run?: { runId: string; model?: string }) {
    const rows = this.files.db.all<{ path: string; run_id: string | null }>(
      "SELECT path, run_id FROM turn_changes WHERE thread_id = ?",
      threadId,
    );
    this.files.db.run("DELETE FROM turn_changes WHERE thread_id = ?", threadId);
    if (rows.length === 0) return;
    const source = await this.sourceFor(threadId);
    const context = await this.artifactContext(threadId);
    const cacheTags = new Map<string, boolean>();
    for (const { path: rel, run_id: recorded } of rows) {
      const runId = recorded ?? run?.runId;
      let abs: string;
      try {
        const caller = source.botId ? { kind: "bot" as const, botId: source.botId } : undefined;
        abs = (await this.files.resolveForCaller(rel, caller, "read")).abs;
        if (!(await NodeFS.promises.lstat(abs)).isFile()) continue;
      } catch {
        continue;
      }
      // Code repositories have Git and workspace checkpoints. Only explicitly registered files count as outputs.
      if (await insideGitRepo(abs, this.files.paths.home)) continue;
      // Hidden runtime folders (.claude, .t3, ...) are not outputs either.
      if (rel.split("/").some((part) => part.startsWith("."))) continue;
      if (await inToolCache(this.files.paths.home, rel, cacheTags)) continue;
      try {
        await this.files.registerArtifactInternal(
          rel,
          { ...context, title: NodePath.posix.basename(rel) },
          {
            ...source,
            ...(runId && { runId }),
            ...(run?.model && run.runId === runId && { model: run.model }),
          },
          true,
        );
      } catch (error) {
        // A still-changing output must not prevent later, settled files from being delivered.
        if (!(error instanceof PacHttpError && error.code === "file_changed")) throw error;
      }
    }
  }
}
