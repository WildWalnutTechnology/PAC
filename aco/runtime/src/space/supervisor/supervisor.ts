// oxlint-disable effecttsgo/node-builtin-import -- The Space runtime owns this SQLite-backed job queue.
import * as NodeCrypto from "node:crypto";
import * as NodeTimers from "node:timers";
import type {
  SupervisorPlan,
  SupervisorStatus,
  SupervisorTask,
  SupervisorToolCall,
} from "@t3tools/pac-contracts";
import type { PacCaller, PacProject, PacRuntimeContext, PacTool } from "../../module.ts";
import { botApprovalCeiling, clampPermissionMode } from "../../bots/botSessions.ts";
import type { BotsService } from "../../bots/module.ts";
import type { PacDb } from "../../store/sqlite.ts";
import type { ToolkitService } from "../../toolkit/module.ts";
import { isRecord, PacHttpError } from "../../util.ts";
import type { Collaboration } from "../collaboration.ts";

interface TaskCursor {
  previous?: string;
  misses: number;
}

function dispatchTool(task: SupervisorTask) {
  return task.botId
    ? "pac_space_delegate"
    : task.sessionId
      ? "pac_session_send"
      : "pac_session_start";
}

interface Job {
  project: PacProject;
  lead: string;
  thread: string;
  homeBot: string;
  approvalCeiling?: PacCaller["botApprovalCeiling"];
  plan: SupervisorPlan;
  notified?: string;
  // Kept with the job across restarts, never returned to the model or client.
  tracking?: Record<string, TaskCursor>;
  waitSequence?: number;
}

function invalid(): never {
  throw new PacHttpError(400, "invalid_argument", "Invalid supervisor plan or target.");
}
function conflict(): never {
  throw new PacHttpError(409, "conflict", "Supervisor or plan changed. Refresh before retrying.");
}
function field(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max) invalid();
  return value.trim();
}

export class Supervisor {
  private readonly ctx: PacRuntimeContext;
  private readonly db: PacDb;
  private readonly team: Collaboration;
  private readonly timers = new Map<string, ReturnType<typeof NodeTimers.setTimeout>>();
  private readonly active = new Set<string>();
  private closed = false;
  private readonly calls = new Map<
    string,
    { botId: string; thread: string; items: SupervisorToolCall[] }
  >();

  async runTool(
    project: PacProject,
    botId: string,
    thread: string,
    name: string,
    run: () => Promise<unknown>,
  ) {
    if (!this.isLead(project, botId) || this.team.task(project, botId) !== thread) conflict();
    const prior = this.calls.get(project.id);
    const items = prior?.botId === botId && prior.thread === thread ? prior.items : [];
    const call: SupervisorToolCall = { id: NodeCrypto.randomUUID(), name, state: "running" };
    items.unshift(call);
    if (items.length > 8) items.length = 8;
    this.calls.set(project.id, { botId, thread, items });
    try {
      if (["pac_session_start", "pac_session_send", "pac_space_delegate"].includes(name))
        throw new PacHttpError(403, "forbidden", "主管派发须通过 pac_space_plan 让用户确认。");
      const result = await run();
      call.state = "completed";
      if (isRecord(result)) {
        const rows = result.sessions ?? result.messages;
        if (Array.isArray(rows)) call.count = rows.length;
      }
      return result;
    } catch (error) {
      call.state = "failed";
      throw error;
    }
  }
  constructor(ctx: PacRuntimeContext, db: PacDb, team: Collaboration) {
    this.ctx = ctx;
    this.db = db;
    this.team = team;
    for (const { project } of db.all<{ project: string }>(
      "SELECT project FROM supervisor WHERE active=1",
    ))
      this.schedule(project);
  }
  close() {
    this.closed = true;
    for (const timer of this.timers.values()) NodeTimers.clearTimeout(timer);
    this.timers.clear();
  }
  private schedule(id: string, delay = 4000) {
    if (this.closed || this.timers.has(id)) return;
    this.timers.set(
      id,
      // oxlint-disable-next-line effecttsgo/global-timers -- Only unfinished batches are watched, including after a restart.
      NodeTimers.setTimeout(() => {
        this.timers.delete(id);
        void this.advance(id).catch(() => {
          this.ctx.log.warn("Supervisor delivery will retry", { projectId: id });
          this.schedule(id, 15000);
        });
      }, delay).unref(),
    );
  }
  private read(id: string): Job | undefined {
    const row = this.db.get<{ data: string }>("SELECT data FROM supervisor WHERE project=?", id);
    return row ? JSON.parse(row.data) : undefined;
  }
  private save(job: Job, active = true) {
    if (this.closed) return;
    this.db.run(
      "INSERT OR REPLACE INTO supervisor VALUES(?,?,?)",
      job.project.id,
      JSON.stringify(job),
      Number(active),
    );
  }
  private isLead(project: PacProject, id: string) {
    const bot = this.ctx.getService<BotsService>("bots")?.store.getBot(id);
    return !!bot && !bot.paused && this.team.team(project).leadId === id;
  }
  private matches(project: PacProject, job: Job) {
    return (
      project.path === job.project.path &&
      this.isLead(project, job.lead) &&
      this.team.task(project, job.lead) === job.thread
    );
  }
  status(project: PacProject): SupervisorStatus {
    const assigned = this.team.team(project).leadId;
    const leadId = assigned && this.isLead(project, assigned) ? assigned : null;
    const job = this.read(project.id);
    const thread = leadId && this.team.task(project, leadId);
    const calls = this.calls.get(project.id);
    return {
      workspaceConversation: true,
      ...(thread && { thread }),
      ...(thread &&
        calls?.botId === leadId &&
        calls.thread === thread && { calls: calls.items.map((call) => ({ ...call })) }),
      leadId,
      ...(job && this.matches(project, job) && { plan: job.plan }),
    };
  }
  async propose(args: Record<string, unknown>, caller: PacCaller) {
    const { spaceProjectId, homeThreadId, homeBotId, botId } = caller;
    const project = spaceProjectId && (await this.ctx.getProject?.(spaceProjectId));
    if (
      caller.kind !== "bot" ||
      !project ||
      !botId ||
      !homeThreadId ||
      !homeBotId ||
      !this.isLead(project, botId) ||
      this.team.task(project, botId) !== homeThreadId
    )
      throw new PacHttpError(403, "forbidden", "An active supervisor conversation is required.");
    const { mode, tasks } = args;
    if (!Array.isArray(tasks) || tasks.length > 8 || (mode !== "serial" && mode !== "parallel"))
      invalid();
    const targets = new Set<string>();
    const bots = this.ctx.getService<BotsService>("bots");
    const plan: SupervisorPlan = {
      id: NodeCrypto.randomUUID(),
      question: field(args.question, 600),
      mode,
      state: "pending",
      tasks: tasks.map((item): SupervisorTask => {
        if (!isRecord(item)) invalid();
        const member = item.botId === undefined ? undefined : field(item.botId, 200);
        const session = item.sessionId === undefined ? undefined : field(item.sessionId, 200);
        if (
          member &&
          (session ||
            member === botId ||
            bots?.store.getBot(member)?.paused ||
            !this.team.team(project).members.includes(member))
        )
          invalid();
        const owner = session ? bots?.store.getBotSession(session) : undefined;
        if (session) {
          if (
            owner?.botId !== botId ||
            owner.projectId !== project.id ||
            owner.homeThreadId !== homeThreadId
          )
            invalid();
        }
        if (item.createOnly !== undefined && typeof item.createOnly !== "boolean") invalid();
        const createOnly = item.createOnly === true;
        if (createOnly && (member || session || item.prompt !== undefined)) invalid();
        const engine = item.engine === undefined ? undefined : field(item.engine, 120);
        const model = item.model === undefined ? undefined : field(item.model, 200);
        const effort = item.effort === undefined ? undefined : field(item.effort, 60);
        if (member && (engine || model || effort))
          throw new PacHttpError(
            400,
            "invalid_argument",
            "成员 Bot 使用自己的模型设置。要指定引擎、模型或思考程度，请改为新建 Session。",
          );
        if (session && engine)
          throw new PacHttpError(
            400,
            "invalid_argument",
            "已有 Session 不能更换引擎，只能更换模型或思考程度。换引擎请新建 Session。",
          );
        const target = member ?? session;
        if (target && targets.has(target)) invalid();
        if (target) targets.add(target);
        return {
          id: NodeCrypto.randomUUID(),
          title: field(item.title, 120),
          prompt: createOnly
            ? "仅新建空白 Session，不发送消息或启动任务。"
            : field(item.prompt, 4000),
          ...(createOnly && { createOnly: true }),
          ...(engine && { engine }),
          ...(model && { model }),
          ...(effort && { effort }),
          state: "queued",
          ...(member && { botId: member, targetName: bots?.store.getBot(member)?.name ?? member }),
          ...(session && { sessionId: session, targetName: owner?.title ?? session }),
        };
      }),
    };
    if (plan.tasks.length) {
      const allowed = await this.ctx
        .getService<ToolkitService>("toolkit")
        ?.registry.botTools(caller);
      for (const task of plan.tasks) {
        const tool = dispatchTool(task);
        if (!allowed?.some((t) => t.name === tool))
          throw new PacHttpError(
            403,
            "forbidden",
            `当前主管未启用 ${tool}，无法提交这项派发计划。`,
          );
      }
      // Check the choice before the user approves it, and pin the names they see.
      for (const task of plan.tasks) {
        const { engine, model, effort, sessionId } = task;
        if (!engine && !model && !effort) continue;
        if (!this.ctx.t3?.resolveSessionModel)
          throw new PacHttpError(503, "unavailable", "当前 ACO 服务端不支持指定 Session 的模型。");
        const chosen = await this.ctx.t3.resolveSessionModel({
          projectId: project.id,
          ...(sessionId && { sessionId }),
          ...(engine && { engine }),
          ...(model && { model }),
          ...(effort && { effort }),
        });
        if (!sessionId) task.engine = chosen.engine;
        task.model = chosen.model;
        if (chosen.effort) task.effort = chosen.effort;
      }
      if (
        this.closed ||
        !this.isLead(project, botId) ||
        this.team.task(project, botId) !== homeThreadId
      )
        conflict();
    }
    const prior = this.status(project).plan;
    if (
      prior?.state === "pending" &&
      prior.mode === plan.mode &&
      prior.question === plan.question &&
      prior.tasks.length === plan.tasks.length &&
      prior.tasks.every((task, i) => {
        const next = plan.tasks[i]!;
        return (
          task.title === next.title &&
          task.createOnly === next.createOnly &&
          task.prompt === next.prompt &&
          task.botId === next.botId &&
          task.sessionId === next.sessionId &&
          task.engine === next.engine &&
          task.model === next.model &&
          task.effort === next.effort
        );
      })
    )
      return { id: prior.id, state: prior.state };
    if (
      this.active.has(project.id) ||
      prior?.state === "running" ||
      prior?.state === "pending" ||
      this.timers.has(project.id)
    )
      conflict();
    this.save(
      {
        project,
        lead: botId,
        homeBot: homeBotId,
        thread: homeThreadId,
        plan,
        approvalCeiling: caller.botApprovalCeiling ?? "supervised",
      },
      false,
    );
    return { id: plan.id, state: plan.state };
  }
  decide(project: PacProject, data: Record<string, unknown>) {
    const job = this.read(project.id);
    if (
      !job ||
      !this.matches(project, job) ||
      job.plan.id !== data.id ||
      job.plan.state !== "pending" ||
      data.botId !== job.lead ||
      typeof data.accept !== "boolean"
    )
      conflict();
    job.plan.state = data.accept ? "running" : "rejected";
    if (!data.accept) for (const task of job.plan.tasks) task.state = "skipped";
    this.save(job);
    this.schedule(project.id, 0);
    return this.status(project);
  }
  private async dispatch(job: Job, task: SupervisorTask, index: number) {
    const { project, lead, homeBot, thread, plan } = job;
    const name = dispatchTool(task);
    const caller: PacCaller = {
      kind: "bot",
      botId: lead,
      threadId: "ombhome:" + homeBot,
      spaceProjectId: project.id,
      homeBotId: homeBot,
      homeThreadId: thread,
      botApprovalCeiling: "supervised",
      approved: name,
      ...(task.createOnly && { createEmptySession: true }),
    };
    const requestId = plan.id + "_" + index;
    const registry = this.ctx.getService<ToolkitService>("toolkit")?.registry;
    const prompt = task.prompt;
    try {
      if (
        !registry ||
        !(await registry.botTools(caller)).some((t) => t.name === name) ||
        this.closed ||
        !this.matches(project, job)
      )
        conflict();
      // Never widen a pending plan after a permission change or a restart.
      if (!task.botId && job.approvalCeiling && job.approvalCeiling !== "supervised") {
        const tasks = this.ctx.getService<BotsService>("bots")?.spaceTasks;
        if (!tasks) conflict();
        const mode = await tasks.approvalMode(lead, thread, project, homeBot);
        caller.botApprovalCeiling = clampPermissionMode(
          job.approvalCeiling,
          botApprovalCeiling([mode]),
        ).mode;
      }
      const tracking = (job.tracking ??= {});
      const cursor: TaskCursor = (tracking[task.id] = { misses: 0 });
      if (task.botId && this.team.task(project, task.botId)) {
        const previous = await this.team.read(project, task.botId);
        const last = previous.messages.at(-1);
        if (last) cursor.previous = last.id;
      }
      if (task.sessionId) {
        const before = await this.ctx.t3?.readSession?.(task.sessionId, { limit: 1 });
        if (before?.latestRunId) cursor.previous = before.latestRunId;
        if (
          !before ||
          before.projectId !== project.id ||
          before.status === "running" ||
          before.status === "waiting"
        )
          conflict();
      }
      if (this.closed || !this.matches(project, job)) conflict();
      const choice = {
        ...(task.model && { model: task.model }),
        ...(task.effort && { effort: task.effort }),
      };
      const result = await registry.call(
        name,
        task.botId
          ? { botId: task.botId, text: prompt, requestId }
          : task.sessionId
            ? { sessionId: task.sessionId, message: prompt, ...choice }
            : {
                prompt,
                title: task.title,
                requestId,
                notifyOnComplete: false,
                ...(task.engine && { engine: task.engine }),
                ...choice,
              },
        caller,
      );
      if (!task.botId) {
        if (!isRecord(result) || typeof result.sessionId !== "string") invalid();
        task.sessionId = result.sessionId;
        task.targetName =
          typeof result.title === "string" ? result.title : (task.targetName ?? task.title);
      }
      if (task.createOnly) {
        if (!isRecord(result) || result.status !== "idle") invalid();
        task.state = "completed";
        task.result = "已新建空白 Session，未启动任务。";
      } else task.state = "running";
    } catch (error) {
      task.state = "failed";
      task.result =
        error instanceof PacHttpError
          ? error.message
          : "Dispatch failed. Check the workspace before retrying.";
    }
    this.save(job);
  }
  private async collect(job: Job, task: SupervisorTask) {
    const tracking = (job.tracking ??= {});
    const cursor = (tracking[task.id] ??= { misses: 0 });
    try {
      let status: string;
      let result: string | undefined;
      if (task.botId) {
        if (!this.team.team(job.project).members.includes(task.botId)) {
          task.state = "failed";
          return;
        }
        const reply = await this.team.read(job.project, task.botId);
        status = reply.status;
        const last = reply.messages.at(-1);
        if (last?.role === "bot") result = last.text;
        if (cursor.previous && last?.id === cursor.previous && status === "completed")
          status = "idle";
      } else {
        const reply =
          task.sessionId && (await this.ctx.t3?.readSession?.(task.sessionId, { limit: 4 }));
        if (!reply) throw new Error("Session unavailable");
        if (reply.projectId !== job.project.id) {
          task.state = "failed";
          return;
        }
        status = reply.status;
        if (cursor.previous && (!reply.latestRunId || cursor.previous === reply.latestRunId))
          status = "idle";
        const last = reply.messages.at(-1);
        result = reply.latestRunError ?? (last?.role === "assistant" ? last.text : undefined);
      }
      if (status === "idle") throw new Error("No new run");
      cursor.misses = 0;
      if (status === "running" || status === "waiting") task.state = status;
      else {
        task.state = status === "completed" ? "completed" : "failed";
        if (result) task.result = result.slice(0, 1200);
      }
    } catch {
      // An unavailable projection or unchanged previous turn is not a result.
      // Let other tasks progress and stop safely if we cannot verify this one.
      if (++cursor.misses >= 15) {
        task.state = "failed";
        task.result = "无法确认本轮执行结果，请检查原会话。任务可能仍在运行。";
      }
    }
  }
  async advance(id: string) {
    if (this.closed || this.active.has(id)) return;
    const timer = this.timers.get(id);
    if (timer) NodeTimers.clearTimeout(timer);
    this.timers.delete(id);
    this.active.add(id);
    try {
      const job = this.read(id);
      if (!job || job.plan.state === "pending") return;
      const project = await this.ctx.getProject?.(id);
      if (this.closed) return;
      if (!project || !this.matches(project, job)) {
        job.plan.state = "failed";
        this.save(job, false);
        return;
      }
      const { plan } = job;
      const { tasks } = plan;
      if (plan.state === "running") {
        for (const task of tasks) {
          // Delivery of a follow-up cannot be safely repeated after a process crash.
          if (task.state === "dispatching") task.state = "failed";
        }
        await Promise.all(
          tasks
            .filter((t) => t.state === "running" || t.state === "waiting")
            .map((t) => this.collect(job, t)),
        );
        if (this.closed) return;
        const failed = tasks.some((t) => t.state === "failed");
        const ready = tasks.filter((t) => t.state === "queued");
        if (failed) for (const t of ready) t.state = "skipped";
        else {
          const next =
            plan.mode === "parallel"
              ? ready
              : tasks.some((t) => t.state === "running" || t.state === "waiting")
                ? []
                : ready.slice(0, 1);
          for (const t of next) t.state = "dispatching";
          if (next.length) {
            this.save(job);
            await Promise.all(next.map((t) => this.dispatch(job, t, tasks.indexOf(t))));
          }
        }
        if (!tasks.some((t) => ["running", "waiting", "queued"].includes(t.state)))
          plan.state = tasks.every((t) => t.state === "completed") ? "completed" : "failed";
      }
      if (this.closed || !this.matches(project, job)) return;
      const waiting = tasks.flatMap((task, i) => (task.state === "waiting" ? [i] : []));
      const ongoing = plan.state === "running";
      if (ongoing && !waiting.length && job.notified) {
        delete job.notified;
        job.waitSequence = (job.waitSequence ?? 0) + 1;
      }
      const event = ongoing ? (waiting.length ? "waiting_" + waiting.join("_") : "") : plan.state;
      if (event && job.notified !== event) {
        this.save(job);
        const update =
          plan.state === "rejected"
            ? "用户已退回计划。"
            : ongoing
              ? "下游任务等待用户审批。"
              : plan.state === "failed"
                ? "部分任务未完成。"
                : tasks.length
                  ? "任务已返回结果，等待主管验收。"
                  : "用户已确认本次决定。";
        const results = tasks.flatMap((task, i) => {
          if (ongoing && task.state !== "waiting") return [];
          const label = {
            completed: "已完成",
            failed: "失败",
            skipped: "已跳过",
            waiting: "等待审批",
          }[task.state as string];
          return [
            `${i + 1}. ${task.title} · ${label ?? task.state}${task.result ? "\n" + task.result : ""}`,
          ];
        });
        await this.team.send(project, {
          botId: job.lead,
          requestId:
            plan.id + "_" + event + (ongoing && job.waitSequence ? "_" + job.waitSequence : ""),
          text: ["[PAC] " + update, plan.question, ...results].join("\n"),
        });
        job.notified = event;
      }
      this.save(job, ongoing);
      if (ongoing) this.schedule(id);
    } finally {
      this.active.delete(id);
    }
  }
}

export function supervisorPlanTool(get: () => { supervisor: Supervisor }): PacTool {
  return {
    name: "pac_space_plan",
    readOnly: false,
    approval: "by-policy",
    description:
      "仅当前工作区主管可用。提交需要用户确认的计划，等待继续或退回。先用 pac_space_work_list 查上下文。每项默认新建 Session，指定 sessionId 续发自己的 Session，或用 botId 指定成员。Session 可指定 model 和 effort，取值见 pac_session_targets。空数组只请求决策。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["question", "mode", "tasks"],
      properties: {
        question: { type: "string", maxLength: 600 },
        mode: { type: "string", enum: ["serial", "parallel"] },
        tasks: {
          type: "array",
          maxItems: 8,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["title"],
            properties: {
              title: { type: "string", maxLength: 120 },
              createOnly: {
                type: "boolean",
                description: "仅创建空白 Session 时为 true，必须省略 prompt、botId 和 sessionId。",
              },
              prompt: { type: "string", maxLength: 4000, description: "执行任务时必填。" },
              botId: { type: "string" },
              sessionId: { type: "string" },
              engine: {
                type: "string",
                maxLength: 120,
                description: "可选引擎，仅用于新建 Session。省略使用项目默认引擎。",
              },
              model: {
                type: "string",
                maxLength: 200,
                description: "可选模型 ID。续发已有 Session 时从本次起改用它。不能与 botId 同用。",
              },
              effort: {
                type: "string",
                maxLength: 60,
                description: "可选思考程度，取该模型 efforts 的值。不能与 botId 同用。",
              },
            },
          },
        },
      },
    },
    handler: async (args, caller) => {
      return get().supervisor.propose(args, caller);
    },
  };
}
