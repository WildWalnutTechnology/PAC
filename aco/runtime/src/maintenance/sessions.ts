// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- Files, child processes and timers outside Effect.
/**
 * 隐私与安全 · 会话数据: how long sessions are kept (older ones are archived on a timer, through
 * the server's thread tools on /mcp) and an export of every session as Markdown and JSON.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import {
  PAC_RETENTION_DAYS,
  SESSIONS,
  type PacRetentionDays,
  type PacSessionRetention,
} from "@t3tools/pac-contracts";

import { json, type PacModule, type PacRuntimeContext } from "../module.ts";
import { McpHttpClient } from "../toolkit/mcpHttpClient.ts";
import { PacHttpError, readJson } from "../util.ts";

/** The subset of MCP tools used for session retention and export. */
export type ThreadTools = (tool: string, args: Record<string, unknown>) => Promise<unknown>;

interface ListedThread {
  threadId: string;
  title: string;
  status: string;
  pinned?: boolean;
  parentThreadId: string | null;
  updatedAt: string;
  createdAt: string;
  projectId: string;
}

interface TimelineItem {
  itemId?: string;
  textTruncated?: boolean;
  nextTextOffset?: number;
  position: number;
  type: string;
  title: string | null;
  text: string | null;
  updatedAt: string;
  createdBy: { kind?: string } | null;
}

const SETTLED = new Set(["idle", "completed", "interrupted", "failed", "cancelled", "rolled_back"]);
const DAY_MS = 86_400_000;

function incomplete(): never {
  throw new PacHttpError(502, "incomplete_export", "Could not read the entire session history.");
}

export async function listAllThreads(call: ThreadTools, archived = false): Promise<ListedThread[]> {
  const threads: ListedThread[] = [];
  let cursor = 0;
  for (;;) {
    const result = (await call("t3_thread_list", {
      allProjects: true,
      limit: 100,
      ...(archived ? { archived: true } : {}),
      ...(cursor > 0 ? { cursor } : {}),
    })) as { threads?: ListedThread[]; nextCursor?: number | null };
    if (!Array.isArray(result.threads)) incomplete();
    threads.push(...result.threads);
    if (result.nextCursor == null) return threads;
    if (!Number.isSafeInteger(result.nextCursor) || result.nextCursor <= cursor) incomplete();
    cursor = result.nextCursor;
  }
}

/** Threads past the retention period that are safe to archive: settled, unpinned, top level. */
export function threadsToArchive(
  threads: ReadonlyArray<ListedThread>,
  days: PacRetentionDays,
  now: number,
): ListedThread[] {
  if (days === 0) return [];
  const cutoff = now - days * DAY_MS;
  return threads.filter(
    (thread) =>
      thread.parentThreadId === null &&
      thread.pinned !== true &&
      SETTLED.has(thread.status) &&
      Date.parse(thread.updatedAt) < cutoff,
  );
}

export function threadMarkdown(thread: ListedThread, items: ReadonlyArray<TimelineItem>): string {
  const lines = [`# ${thread.title || thread.threadId}`, "", `- id: ${thread.threadId}`];
  lines.push(`- created: ${thread.createdAt}`, `- updated: ${thread.updatedAt}`, "");
  for (const item of items) {
    if (!item.text) continue;
    const who = item.type.includes("user")
      ? "User"
      : item.type.includes("assistant")
        ? "Agent"
        : item.type;
    lines.push(`## ${who} · ${item.updatedAt}`, "", item.text, "");
  }
  return lines.join("\n");
}

async function readAllItems(call: ThreadTools, threadId: string): Promise<TimelineItem[]> {
  const items: TimelineItem[] = [];
  let after = -1;
  for (;;) {
    const result = (await call("t3_thread_read", {
      threadId,
      view: "messages",
      afterPosition: after,
      limit: 100,
      maxCharsPerItem: 20_000,
    })) as { items?: TimelineItem[]; nextPosition?: number | null; hasMore?: boolean };
    if (!Array.isArray(result.items)) incomplete();
    for (const item of result.items) {
      let part = item;
      const parts = [item.text];
      let offset = 0;
      while (part.textTruncated) {
        const next = part.nextTextOffset;
        if (!item.itemId || !next || !Number.isSafeInteger(next) || next <= offset) incomplete();
        offset = next;
        const more = (await call("t3_thread_read", {
          threadId,
          itemId: item.itemId,
          textOffset: offset,
          maxCharsPerItem: 20_000,
        })) as { items?: TimelineItem[] };
        const continuation = more.items?.[0];
        if (
          !continuation?.text ||
          continuation.itemId !== item.itemId ||
          continuation.updatedAt !== item.updatedAt
        )
          incomplete();
        parts.push(continuation.text);
        part = continuation;
      }
      if (parts.length > 1) {
        item.text = parts.join("");
        item.textTruncated = false;
        delete item.nextTextOffset;
      }
      items.push(item);
    }
    if (!result.hasMore) break;
    if (
      result.nextPosition == null ||
      !Number.isSafeInteger(result.nextPosition) ||
      result.nextPosition <= after
    )
      incomplete();
    after = result.nextPosition;
  }
  return items.sort((a, b) => a.position - b.position);
}

const safeName = (text: string) =>
  text
    .replace(/[^\p{L}\p{N}._ -]+/gu, "-")
    .slice(0, 60)
    .trim() || "session";

export class SessionData {
  private readonly file: string;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly call: () => Promise<ThreadTools>;
  private readonly now: () => number;

  constructor(options: { dataDir: string; call: () => Promise<ThreadTools>; now?: () => number }) {
    this.file = NodePath.join(options.dataDir, "sessions.json");
    this.call = options.call;
    this.now = options.now ?? Date.now;
  }

  retention(): PacSessionRetention {
    try {
      const raw = JSON.parse(
        NodeFS.readFileSync(this.file, "utf8"),
      ) as Partial<PacSessionRetention>;
      const days = PAC_RETENTION_DAYS.find((value) => value === raw.days) ?? 0;
      return {
        days,
        lastRunAt: typeof raw.lastRunAt === "string" ? raw.lastRunAt : null,
        lastArchived: typeof raw.lastArchived === "number" ? raw.lastArchived : 0,
      };
    } catch {
      return { days: 0, lastRunAt: null, lastArchived: 0 };
    }
  }

  private save(next: PacSessionRetention) {
    NodeFS.mkdirSync(NodePath.dirname(this.file), { recursive: true });
    NodeFS.writeFileSync(this.file, `${JSON.stringify(next, null, 2)}\n`);
  }

  setRetention(days: unknown): PacSessionRetention {
    const value = PAC_RETENTION_DAYS.find((entry) => entry === days);
    if (value === undefined) {
      throw new PacHttpError(400, "invalid_argument", "days must be 0, 30, 90, 180 or 365.");
    }
    const next = { ...this.retention(), days: value };
    this.save(next);
    return next;
  }

  /** Archives every session older than the retention period. */
  async sweep(): Promise<number> {
    const current = this.retention();
    if (current.days === 0) return 0;
    const call = await this.call();
    const due = threadsToArchive(await listAllThreads(call), current.days, this.now());
    let archived = 0;
    for (const thread of due) {
      await call("t3_thread_organize", { threadId: thread.threadId, action: "archive" })
        .then(() => archived++)
        .catch(() => undefined);
    }
    this.save({
      ...this.retention(),
      lastRunAt: new Date(this.now()).toISOString(),
      lastArchived: archived,
    });
    return archived;
  }

  start(everyMs = 6 * 3_600_000) {
    const run = () => void this.sweep().catch(() => undefined);
    setTimeout(run, 60_000).unref?.();
    this.timer = setInterval(run, everyMs);
    this.timer.unref?.();
  }

  close() {
    if (this.timer) clearInterval(this.timer);
  }

  /** A .tar.gz with sessions.json and one Markdown file per session, streamed to the caller. */
  async exportAll(): Promise<{ path: string; name: string }> {
    const call = await this.call();
    const threads = new Map(
      (await listAllThreads(call)).map((thread) => [thread.threadId, thread]),
    );
    for (const thread of await listAllThreads(call, true)) threads.set(thread.threadId, thread);
    const work = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pac-sessions-"));
    const root = NodePath.join(work, "sessions");
    const name = `sessions-${new Date(this.now()).toISOString().slice(0, 10)}.tar.gz`;
    const out = NodePath.join(work, name);
    try {
      NodeFS.mkdirSync(NodePath.join(root, "markdown"), { recursive: true });
      const index = NodePath.join(root, "sessions.json");
      NodeFS.writeFileSync(index, "[");
      let count = 0;
      for (const thread of threads.values()) {
        const items = await readAllItems(call, thread.threadId);
        NodeFS.appendFileSync(index, (count++ ? ",\n" : "") + JSON.stringify({ ...thread, items }));
        const prefix = `${safeName(thread.title)}-${safeName(thread.threadId.slice(0, 8))}`;
        let path = NodePath.join(root, "markdown", prefix + ".md");
        for (let i = 2; NodeFS.existsSync(path); i++)
          path = NodePath.join(root, "markdown", `${prefix}-${i}.md`);
        NodeFS.writeFileSync(path, threadMarkdown(thread, items), { flag: "wx" });
      }
      NodeFS.appendFileSync(index, "]");
      await new Promise<void>((resolve, reject) => {
        const tar = NodeChildProcess.spawn("tar", ["-czf", out, "-C", work, "sessions"], {
          stdio: "ignore",
        });
        tar.once("error", reject);
        tar.once("close", (code) =>
          code === 0 ? resolve() : reject(new Error(`tar exited ${code}`)),
        );
      });
      NodeFS.rmSync(root, { recursive: true, force: true });
      return { path: out, name };
    } catch (error) {
      NodeFS.rmSync(work, { recursive: true, force: true });
      throw error;
    }
  }
}

function threadTools(ctx: PacRuntimeContext): () => Promise<ThreadTools> {
  let client: McpHttpClient | undefined;
  return async () => {
    if (!ctx.t3) throw new PacHttpError(503, "unavailable", "Cannot reach the ACO server.");
    client ??= new McpHttpClient(
      `${ctx.t3.origin}/mcp`,
      {
        authorization: await ctx.t3.mcpAuthorization("pac-sessions"),
      },
      fetch,
      120_000,
    );
    const mcp = client;
    return async (tool, args) => {
      const result = await mcp.callTool(tool, args);
      if (result.isError) throw new Error(result.content?.[0]?.text ?? `${tool} failed`);
      return result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? "null");
    };
  };
}

export function createSessionsModule(
  options: { call?: () => Promise<ThreadTools>; sweepEveryMs?: number | null } = {},
): PacModule {
  let data: SessionData | undefined;
  const service = () => {
    if (!data) throw new PacHttpError(503, "unavailable", "Session data is not running.");
    return data;
  };
  return {
    name: "sessions",
    async start(ctx) {
      data = new SessionData({ dataDir: ctx.dataDir, call: options.call ?? threadTools(ctx) });
      if (options.sweepEveryMs !== null && ctx.t3) data.start(options.sweepEveryMs ?? undefined);
    },
    async stop() {
      data?.close();
      data = undefined;
    },
    routes: () => [
      { method: "GET", path: SESSIONS.retention, handle: async () => json(service().retention()) },
      {
        method: "PUT",
        path: SESSIONS.retention,
        handle: async (request) => {
          const body = await readJson<{ days?: unknown }>(request);
          const saved = service().setRetention(body.days);
          void service()
            .sweep()
            .catch(() => undefined);
          return json(saved);
        },
      },
      {
        method: "GET",
        path: SESSIONS.export,
        handle: async () => {
          const { path, name } = await service().exportAll();
          const stream = NodeFS.createReadStream(path);
          stream.once("close", () =>
            NodeFS.rmSync(NodePath.dirname(path), { recursive: true, force: true }),
          );
          return new Response(NodeStream.Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
            headers: {
              "content-type": "application/gzip",
              "content-disposition": `attachment; filename="${name}"`,
            },
          });
        },
      },
    ],
  };
}

export const sessionsModule = createSessionsModule();
