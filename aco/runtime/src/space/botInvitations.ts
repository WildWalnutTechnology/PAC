// oxlint-disable effecttsgo/node-builtin-import -- standalone PAC runtime lifecycle.
import * as NodeTimers from "node:timers";
import type { PacProject, PacRuntimeContext } from "../module.ts";
import type { BotsService } from "../bots/module.ts";
import { PacHttpError, sha256 } from "../util.ts";
import { deliveryKey } from "./collaboration.ts";
import type { WorkMap } from "./workMap.ts";
import type { SpaceService } from "./service.ts";

type Entry = {
  project: string;
  thread: string;
  message: string;
  bot: string;
  member: string | null;
  status: string;
  request: string | null;
  failures: number;
};
const invalid = () => new PacHttpError(409, "conflict", "Bot invitation unavailable");
const key = " WHERE project=? AND message=? AND bot=?";
const args = (row: Entry) => [row.project, row.message, row.bot] as const;

// The authenticated client registers intent only. Resolve message contents again at execution,
// and let the server collect replies even after the inviting tab has closed.
export class BotInvitations {
  private timer?: ReturnType<typeof NodeTimers.setInterval>;
  private pending?: Promise<void>;
  private readonly retries = new Map<string, { at: number; missing: number }>();
  private readonly ctx: PacRuntimeContext;
  private readonly map: WorkMap;
  private readonly space: SpaceService;
  constructor(ctx: PacRuntimeContext, map: WorkMap, space: SpaceService) {
    this.ctx = ctx;
    this.map = map;
    this.space = space;
  }
  start() {
    if (
      this.timer ||
      !this.map.db.get(
        "SELECT 1 FROM invitations WHERE status IN ('queued','running','waiting') LIMIT 1",
      )
    )
      return;
    // oxlint-disable-next-line effecttsgo/global-timers -- stopped during module drain.
    this.timer = NodeTimers.setInterval(() => void this.tick(), 2000);
    this.timer.unref();
  }
  async stop() {
    NodeTimers.clearInterval(this.timer);
    await this.pending;
  }
  async register(project: PacProject, data: Record<string, unknown>, member: string | null) {
    const { threadId, messageId, botId } = data;
    if (
      typeof threadId !== "string" ||
      typeof messageId !== "string" ||
      typeof botId !== "string" ||
      !this.map.collaboration.team(project).members.includes(botId)
    )
      throw invalid();
    const source = await this.ctx.t3?.botInvitationSource?.(threadId, messageId);
    if (source?.projectId !== project.id || !source.botIds.includes(botId)) throw invalid();
    this.map.db.run(
      "INSERT INTO invitations(project,thread,message,bot,member,status) VALUES(?,?,?,?,?,'queued') ON CONFLICT(project,message,bot) DO UPDATE SET status='queued',member=excluded.member,failures=0 WHERE invitations.status='cancelled' AND invitations.thread=excluded.thread",
      project.id,
      threadId,
      messageId,
      botId,
      member,
    );
    this.start();
    void this.tick();
    return { ok: true };
  }
  read(project: PacProject, message: string, bot: string) {
    if (!this.map.collaboration.team(project).members.includes(bot)) throw invalid();
    return (
      this.map.db.get(
        "SELECT status,reply AS text FROM invitations" + key,
        project.id,
        message,
        bot,
      ) ?? null
    );
  }
  tick() {
    return (this.pending ??= this.process()
      .catch(() => this.ctx.log.warn("Bot invitation processing failed"))
      .finally(() => {
        delete this.pending;
      }));
  }
  private async process() {
    const work = this.map.db.all<Entry>(
      "SELECT * FROM invitations WHERE status IN ('queued','running','waiting')",
    );
    if (!work.length) {
      NodeTimers.clearInterval(this.timer);
      delete this.timer;
      this.retries.clear();
    }
    for (const row of work) {
      const id = JSON.stringify(args(row));
      const retry = this.retries.get(id);
      if (row.status !== "queued" && retry && retry.at > performance.now()) continue;
      this.retries.delete(id);
      try {
        await this.step(row);
      } catch (error) {
        // After delivery a polling failure says nothing about the task's outcome. The same
        // step may already have persisted "running", so consult the stored status here.
        const missing =
          error instanceof PacHttpError && error.code === "not_found"
            ? (retry?.missing ?? 0) + 1
            : 0;
        if (missing && missing < 10) {
          this.retries.set(id, { at: 0, missing });
        } else if (!missing && row.status !== "queued" && row.failures >= 9) {
          this.retries.set(id, { at: performance.now() + 60_000, missing: 0 });
        }
        this.map.db.run(
          "UPDATE invitations SET failures=failures+1,status=CASE WHEN (status='queued' AND failures>=9) OR ?=1 THEN 'failed' ELSE status END" +
            key,
          missing >= 10 ? 1 : 0,
          ...args(row),
        );
      }
    }
  }
  private async step(row: Entry) {
    const project = await this.ctx.getProject?.(row.project);
    const team = this.map.collaboration;
    const done = (status: string, reply = "") => {
      this.map.db.run("UPDATE invitations SET status=?,reply=?" + key, status, reply, ...args(row));
    };
    if (
      !project ||
      !this.space.hasInvitationAccess(row.project, row.member) ||
      !team.team(project).members.includes(row.bot)
    )
      return done("cancelled");
    const requestId = "mention_" + sha256(JSON.stringify(args(row)));
    if (row.status === "queued") {
      const source = await this.ctx.t3?.botInvitationSource?.(row.thread, row.message);
      if (!source || source.projectId !== row.project || !source.botIds.includes(row.bot))
        return done("cancelled");
      if (["queued", "starting", "preparing"].includes(source.status)) return;
      if (!["running", "waiting", "completed"].includes(source.status)) return done("cancelled");
      if (source.text.length > 16000) return done("failed");
      await team.deliver(project, { requestId, botId: row.bot, text: source.text });
      done("running");
    }
    const task = team.task(project, row.bot);
    const tasks = this.ctx.getService<BotsService>("bots")?.spaceTasks;
    if (!task) return done("cancelled");
    if (!tasks) throw invalid();
    const delivery = deliveryKey(project.id, requestId);
    const result = await tasks.reply(row.bot, task, project, delivery, row.request ?? undefined);
    this.map.db.run(
      "UPDATE invitations SET status=?,reply=?,request=?,failures=0" + key,
      result.status,
      result.text,
      result.request ?? null,
      ...args(row),
    );
  }
}
