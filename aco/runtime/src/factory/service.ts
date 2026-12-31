// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Background worker owned by the plain PAC module.
import * as NodePath from "node:path";
import { SPACE } from "@t3tools/pac-contracts";
import type { BotsService } from "../bots/module.ts";
import { json, type PacHttpRoute, type PacRuntimeContext } from "../module.ts";
import type { SpaceService } from "../space/service.ts";
import { PacHttpError, readBoundedJson } from "../util.ts";
import { FactoryStore, type Claim, type Outcome } from "./store.ts";
import { parseMutation, schedulesAgent, type Task } from "./task.ts";

const unavailable = () => new PacHttpError(503, "unavailable", "Factory 执行服务尚未就绪");
const failed = (error: string): Outcome => ({ phase: "failed", error });

// The board belongs to this ACO, like its projects and personal Bots. Space membership still
// applies to every bound project. The renderer never supplies an identity, path or execution ID.
export class FactoryService {
  private readonly store;
  private timer?: ReturnType<typeof setInterval>;
  private readonly pending = new Map<number, Promise<void>>();
  private stopped = false;

  private readonly ctx: PacRuntimeContext;
  private readonly spaces: Pick<
    SpaceService,
    "findProjectSpaceId" | "assertMemberAccess" | "assertEditorAccess"
  >;
  constructor(ctx: PacRuntimeContext, spaces: FactoryService["spaces"]) {
    this.ctx = ctx;
    this.spaces = spaces;
    this.store = new FactoryStore(ctx.dataDir);
  }
  private get bots() {
    return this.ctx.getService<BotsService>("bots")?.factoryTasks;
  }

  private authorize(actor: string, projectId: string | null, write: boolean) {
    if (!projectId) return;
    const spaceId = this.spaces.findProjectSpaceId(projectId);
    if (!spaceId) return;
    if (write) this.spaces.assertEditorAccess(actor, spaceId);
    else this.spaces.assertMemberAccess(actor, spaceId);
  }

  private async project(actor: string, projectId: string | null) {
    if (!projectId) return null;
    this.authorize(actor, projectId, true);
    const project = await this.ctx.getProject?.(projectId);
    if (
      !project ||
      project.id !== projectId ||
      !NodePath.isAbsolute(project.path) ||
      /\/Documents\/PAC\/Bots(\/|$)/.test(project.path.replaceAll("\\", "/"))
    ) {
      throw new PacHttpError(404, "not_found", "项目不可用");
    }
    this.authorize(actor, projectId, true);
    return project;
  }

  snapshot(actor: string, since?: number) {
    return this.store.snapshot((id) => {
      try {
        this.authorize(actor, id, false);
        return true;
      } catch (error) {
        if (error instanceof PacHttpError && (error.status === 403 || error.status === 404))
          return false;
        throw error;
      }
    }, since);
  }

  async mutate(actor: string, data: unknown) {
    const input = parseMutation(data);
    if (this.store.replay(input)) return;
    const { draft } = input;
    const previous = draft.id ? this.store.entry(draft.id)?.task : undefined;
    if (previous) this.authorize(actor, previous.projectId, true);
    if (input.action === "delete") {
      // A card outlives its project, so removing it needs edit access but not the project itself.
      this.store.remove(input, (id) => this.authorize(actor, id, true));
      return;
    }
    const project = await this.project(actor, draft.projectId);
    if (schedulesAgent(input, previous)) {
      if (draft.owner.startsWith("bot:")) {
        if (!this.bots) throw unavailable();
        const state = await this.bots.status(draft.owner.slice(4));
        if (state === "missing" || state === "paused")
          throw new PacHttpError(400, "invalid_argument", "Bot 不可用或已暂停");
      } else {
        if (!this.ctx.t3?.factoryCli) throw unavailable();
        const engines = await this.ctx.t3.listSessionEngines?.(project?.id);
        if (engines && !engines.some((e) => e.instanceId === draft.owner))
          throw new PacHttpError(400, "invalid_argument", "该项目的 CLI 尚未就绪");
      }
    }
    this.store.save(input, actor, project?.title ?? "非项目", project?.path ?? null, (id) =>
      this.authorize(actor, id, true),
    );
  }

  activate() {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref();
    this.tick();
  }
  async drain() {
    this.stopped = true;
    clearInterval(this.timer);
    await Promise.all(this.pending.values());
  }
  async close() {
    await this.drain();
    this.store.close();
  }

  tick() {
    if (this.stopped) return;
    try {
      for (const { id, revision } of this.store.due()) {
        if (this.pending.has(id)) continue;
        const promise = this.process(id, revision)
          .catch(() => this.ctx.log.warn("Factory task check deferred", { id }))
          .finally(() => this.pending.delete(id));
        this.pending.set(id, promise);
      }
    } catch {
      this.ctx.log.warn("Factory queue check deferred");
    }
  }

  private async process(id: number, revision: number) {
    const task = this.store.entry(id)?.task;
    if (!task?.run || task.revision !== revision) return;
    if (task.run.phase === "queued" && task.run.kind === "bot") {
      const state = await this.bots?.status(task.owner.slice(4));
      if (!state || state === "busy" || state === "paused") return;
    }
    if (this.stopped) return;
    const claim = this.store.claim(id, revision);
    if (!claim) return;
    let result: Outcome | undefined;
    try {
      result = await this.execute(claim);
    } catch (error) {
      // Never create a new execution on an ambiguous send. A later lease holder resumes
      // with the same durable requestId. Status reads never fall back to starting a run.
      if (
        error instanceof PacHttpError &&
        error.status < 500 &&
        ![408, 429].includes(error.status)
      ) {
        result = failed(
          error.status === 403 || error.status === 404
            ? "项目、负责人或会话已不可用，请检查权限"
            : task.run.kind === "cli"
              ? error.message.slice(0, 220)
              : "Bot 任务不可用，请检查负责人及会话",
        );
      }
    }
    this.store.settle(claim, result);
  }

  private async execute({
    task,
    actor,
    workspace,
    model,
    upstream,
  }: Claim): Promise<Outcome | undefined> {
    const run = task.run;
    if (run.phase === "starting") {
      const project = await this.project(actor, task.projectId);
      if ((project?.path ?? null) !== workspace) return failed("项目目录已更改，请确认后重试");
      const prompt = taskPrompt(task);
      if (run.kind === "bot") {
        if (!this.bots) return;
        const { session } = await this.bots.send({
          botId: task.owner.slice(4),
          requestId: run.id,
          text: prompt,
          project,
        });
        return { phase: "running", session };
      }
      const reply = await this.ctx.t3?.factoryCli?.start({
        requestId: run.id,
        projectId: task.projectId,
        title: task.title,
        prompt,
        instanceId: task.owner,
        model,
        files: task.files,
      });
      if (!reply) return;
      return { session: reply.sessionId, upstream: reply.runId, ...phase(reply.status) };
    }
    if (!run.session) return failed("缺少执行回执");
    if (run.kind === "bot") {
      const status = await this.bots?.read(task.owner.slice(4), run.session);
      return status && phase(status);
    }
    if (!upstream) return failed("缺少执行编号");
    const reply = await this.ctx.t3?.factoryCli?.progress({
      sessionId: run.session,
      runId: upstream,
    });
    return reply && phase(reply.status);
  }
}

function taskPrompt(task: Task) {
  return [
    task.title,
    task.description.trim(),
    task.returned && task.feedback.trim() ? "修改要求：" + task.feedback.trim() : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
function phase(status: "running" | "waiting" | "done" | "error"): Outcome {
  return status === "error" ? failed("执行失败或已停止，请打开会话查看详情") : { phase: status };
}

export function factoryRoutes(service: () => FactoryService | undefined): PacHttpRoute[] {
  return (["GET", "POST"] as const).map((method) => ({
    method,
    path: SPACE.factory,
    auth: "session",
    async handle(request, { caller, sessionId, url }) {
      if (!sessionId || caller.kind !== "user" || caller.botId || caller.threadId)
        throw new PacHttpError(403, "forbidden", "请使用已登录的客户端");
      const factory = service();
      if (!factory) throw unavailable();
      if (method === "POST")
        await factory.mutate(sessionId, await readBoundedJson(request, 3_000_000));
      const since = method === "GET" ? url.searchParams.get("since") : null;
      return json(factory.snapshot(sessionId, since === null ? undefined : Number(since)), 200, {
        "Cache-Control": "private, no-store",
      });
    },
  }));
}
