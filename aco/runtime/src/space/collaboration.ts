import type { SpaceConversation, SpaceTeam } from "@t3tools/pac-contracts";
import type { BotsService } from "../bots/module.ts";
import type { PacProject, PacRuntimeContext } from "../module.ts";
import type { PacDb } from "../store/sqlite.ts";
import { PacHttpError, sha256 } from "../util.ts";

export function deliveryKey(projectId: string, requestId: string, supervisor?: string) {
  return sha256(JSON.stringify([projectId, supervisor, requestId]));
}

function invalid(): never {
  throw new PacHttpError(400, "invalid_argument", "Invalid Space team or task.");
}
function conflict(): never {
  throw new PacHttpError(409, "conflict", "Space changed or busy. Refresh before retrying.");
}
function unavailable(): never {
  throw new PacHttpError(503, "unavailable", "Bot service unavailable.");
}

export function projectHasThread(ctx: PacRuntimeContext, project: string, thread: string) {
  if (ctx.t3?.projectHasThread) return ctx.t3.projectHasThread(project, thread);
  return ctx.t3?.projectThreadFacts?.(project).some((t) => t.threadId === thread) ?? false;
}

export class Collaboration {
  private readonly busy = new Map<string, Set<string>>();
  private readonly ctx: PacRuntimeContext;
  private readonly db: PacDb;
  constructor(ctx: PacRuntimeContext, db: PacDb) {
    this.ctx = ctx;
    this.db = db;
  }

  private bots() {
    return this.ctx.getService<BotsService>("bots") ?? unavailable();
  }

  saved(id: string): SpaceTeam | undefined {
    const row = this.db.get<{ data: string }>("SELECT data FROM teams WHERE project=?", id);
    return row ? JSON.parse(row.data) : undefined;
  }

  team(project: PacProject): SpaceTeam {
    const saved = this.saved(project.id);
    if (saved) {
      const store = this.bots().store;
      const members = saved.members.filter((id) => store.getBot(id));
      if (members.length === saved.members.length) return saved;
      return {
        ...saved,
        members,
        leadId: saved.leadId && members.includes(saved.leadId) ? saved.leadId : null,
        assignments: Object.fromEntries(
          Object.entries(saved.assignments).filter(([, id]) => members.includes(id)),
        ),
      };
    }
    const members = this.bots()
      .store.listBots()
      .filter(
        (bot) =>
          bot.defaultProjectPath &&
          bot.defaultProjectPath.replace(/\/+$/u, "") === project.path.replace(/\/+$/u, ""),
      )
      .map((bot) => bot.botId);
    const lead = this.db.get<{ bot: string }>(
      "SELECT bot FROM leads WHERE project=?",
      project.id,
    )?.bot;
    return {
      members,
      leadId: lead && members.includes(lead) ? lead : null,
      revision: 0,
      assignments: {},
    };
  }

  private save(id: string, team: SpaceTeam) {
    const next = { ...team, revision: team.revision + 1 };
    this.db.run("INSERT OR REPLACE INTO teams VALUES(?,?)", id, JSON.stringify(next));
    return next;
  }

  /** Associates a Bot-launched project Session with its owning Bot when that Bot is in the Space team. */
  assignSession(project: PacProject, threadId: string, botId: string): boolean {
    if (!threadId || !botId) return false;
    return this.db.transaction(() => {
      const current = this.team(project);
      if (!current.members.includes(botId)) return false;
      const bot = this.bots().store.getBot(botId);
      if (!bot || bot.paused) return false;
      if (current.assignments[threadId] === botId) return true;
      if (current.assignments[threadId]) return false;
      this.save(project.id, {
        ...current,
        assignments: { ...current.assignments, [threadId]: botId },
      });
      return true;
    });
  }

  edit(project: PacProject, data: Record<string, unknown>) {
    return this.db.transaction(() => {
      const current = this.team(project);
      if (data.revision !== current.revision || this.busy.has(project.id)) conflict();
      if (data.kind === "unassign") {
        if (typeof data.threadId !== "string") invalid();
        delete current.assignments[data.threadId];
        return this.save(project.id, current);
      }
      const { members, leadId } = data;
      if (
        !Array.isArray(members) ||
        members.length > 256 ||
        new Set(members).size !== members.length
      )
        invalid();
      const store = this.bots().store;
      for (const id of members) {
        if (typeof id !== "string" || !store.getBot(id)) invalid();
      }
      if (
        leadId !== null &&
        (typeof leadId !== "string" || !members.includes(leadId) || store.getBot(leadId)?.paused)
      )
        invalid();
      const assignments = Object.fromEntries(
        Object.entries(current.assignments).filter(([, bot]) => members.includes(bot)),
      );
      return this.save(project.id, { members, leadId, assignments, revision: current.revision });
    });
  }

  task(project: PacProject, botId: string) {
    return this.db.get<{ task: string }>(
      "SELECT task FROM conversations WHERE project=? AND bot=?",
      project.id,
      botId,
    )?.task;
  }

  forgetSupervisorThread(projectId: string, botId: string, thread: string) {
    if (this.saved(projectId)?.leadId !== botId) return;
    this.db.run(
      "DELETE FROM conversations WHERE project=? AND bot=? AND task=?",
      projectId,
      botId,
      thread,
    );
  }

  async openSupervisor(project: PacProject, botId: string) {
    if (this.team(project).leadId !== botId || !project.path) invalid();
    const service = this.bots().spaceTasks ?? unavailable();
    const taskId = this.task(project, botId);
    const active = this.busy.get(project.id) ?? new Set<string>();
    const lock = "bot:" + botId;
    if (active.has(lock)) conflict();
    active.add(lock);
    this.busy.set(project.id, active);
    try {
      const opened = await service.open({
        projectId: project.id,
        botId,
        cwd: project.path,
        requestId: sha256(JSON.stringify(["open-supervisor", project.id, botId])),
        ...(taskId && { taskId }),
      });
      if (this.team(project).leadId !== botId) conflict();
      if (!taskId)
        this.db.run("INSERT INTO conversations VALUES(?,?,?)", project.id, botId, opened.thread);
      else if (taskId !== opened.thread) {
        this.db.run(
          "UPDATE conversations SET task=? WHERE project=? AND bot=? AND task=?",
          opened.thread,
          project.id,
          botId,
          taskId,
        );
        if (this.task(project, botId) !== opened.thread) conflict();
      }
      return opened;
    } finally {
      active.delete(lock);
      if (!active.size) this.busy.delete(project.id);
    }
  }

  async read(project: PacProject, botId: string): Promise<SpaceConversation> {
    if (!this.team(project).members.includes(botId)) invalid();
    const task = this.task(project, botId);
    if (!task) return { status: "idle", messages: [] };
    const service = this.bots().spaceTasks ?? unavailable();
    const result = await service.read(botId, task, project);
    return {
      ...result,
      messages: result.messages.map((message) => {
        if (message.role !== "user" || !message.text.startsWith("[PAC Space] ")) return message;
        const split = message.text.indexOf("\n\n");
        return split < 0 ? message : { ...message, text: message.text.slice(split + 2) };
      }),
    };
  }

  async send(
    project: PacProject,
    data: Record<string, unknown>,
    supervisor?: string,
  ): Promise<SpaceConversation> {
    const botId = await this.deliver(project, data, supervisor);
    return this.read(project, botId);
  }

  async deliver(project: PacProject, data: Record<string, unknown>, supervisor?: string) {
    const { botId, requestId, text, threadId } = data;
    const team = this.team(project);
    if (
      typeof botId !== "string" ||
      !team.members.includes(botId) ||
      typeof requestId !== "string" ||
      !/^[\w-]{1,128}$/u.test(requestId) ||
      typeof text !== "string" ||
      !text.trim() ||
      text.length > 16000 ||
      !project.path ||
      (threadId !== undefined &&
        (typeof threadId !== "string" || !projectHasThread(this.ctx, project.id, threadId)))
    )
      invalid();
    if (supervisor && (team.leadId !== supervisor || botId === supervisor)) invalid();
    const bots = this.bots();
    const bot = bots.store.getBot(botId);
    if (!bot || bot.paused) invalid();
    const service = bots.spaceTasks ?? unavailable();
    const key = deliveryKey(project.id, requestId, supervisor);
    const digest = sha256(JSON.stringify([botId, text, threadId]));
    const prior = this.db.get<{ digest: string }>(
      "SELECT digest FROM deliveries WHERE project=? AND request=?",
      project.id,
      key,
    );
    if (prior) {
      if (prior.digest !== digest) conflict();
      return botId;
    }
    if (threadId && data.revision !== undefined && team.revision !== data.revision) conflict();
    const active = this.busy.get(project.id) ?? new Set<string>();
    const locks = ["bot:" + botId, "request:" + key];
    if (threadId) locks.push("assignment");
    if (locks.some((lock) => active.has(lock))) conflict();
    for (const lock of locks) active.add(lock);
    this.busy.set(project.id, active);
    try {
      const taskId = this.task(project, botId);
      const sent = await service.send({
        projectId: project.id,
        botId,
        cwd: project.path,
        requestId: key,
        text,
        ...(taskId && { taskId }),
      });
      this.db.transaction(() => {
        this.db.run(
          "INSERT OR REPLACE INTO conversations VALUES(?,?,?)",
          project.id,
          botId,
          sent.taskId,
        );
        this.db.run("INSERT INTO deliveries VALUES(?,?,?)", project.id, key, digest);
        if (threadId) {
          // A Bot may have launched and assigned a Session while delivery was in flight.
          const current = this.team(project);
          this.save(project.id, {
            ...current,
            assignments: { ...current.assignments, [threadId]: botId },
          });
        }
      });
    } finally {
      for (const lock of locks) active.delete(lock);
      if (!active.size) this.busy.delete(project.id);
    }
    return botId;
  }
}
