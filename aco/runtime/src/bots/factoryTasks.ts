// oxlint-disable effecttsgo/node-builtin-import -- plain ACO service outside Effect.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import { PacHttpError } from "../util.ts";
import { privateTask } from "./homeMemory.ts";
import { object, request, type MausEndpoint } from "./openMausHost.ts";
import type { BotStore } from "./store.ts";

interface FactorySend {
  botId: string;
  requestId: string;
  text: string;
  /** The Space service resolves and authorizes this path, never the renderer. */
  project: { id: string; path: string } | null;
}

interface Receipt {
  fingerprint: string;
  thread?: string;
  sent?: boolean;
}

type Progress = "running" | "done" | "error" | "waiting";
type Store = Pick<BotStore, "getSetting" | "setSetting"> & {
  getBot(id: string): { paused: boolean } | undefined;
};
const rows = (data: unknown) => (Array.isArray(data) ? data.map(object) : []);
const digest = (input: unknown) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(input)).digest("base64url");
const missing = () => new PacHttpError(404, "not_found", "Private Bot task unavailable");
const conflict = () => new PacHttpError(409, "task_mismatch", "Factory task or target changed");
const bindingKey = (id: string, thread: string) => "factory-thread:" + JSON.stringify([id, thread]);

// Personal Bot tasks have no shared team conversation or implicit supervisor rights.
// A run owns one private thread. The Bot's home folder and active tab stay unchanged.
export function createFactoryTasks(
  store: () => Store,
  endpoint: () => Promise<MausEndpoint>,
  homeIdForBot: (botId: string) => string | undefined,
  call: typeof request = request,
) {
  const sending = new Map<
    string,
    { id: string; fingerprint: string; result: Promise<{ session: string }> }
  >();

  function check(botId: string, homeId: string, writing: boolean) {
    const bot = store().getBot(botId);
    if (!bot || homeIdForBot(botId) !== homeId) throw missing();
    if (writing && bot.paused) throw new PacHttpError(409, "paused", "Bot paused");
  }

  async function resolve(botId: string, id: string, writing: boolean) {
    const ep = await endpoint();
    const snapshot = await call(ep, "bots?messages=0");
    if (!Array.isArray(snapshot.bots))
      throw new PacHttpError(503, "unavailable", "Bot list unavailable");
    const bot = rows(snapshot.bots).find((b) => b.id === id);
    if (!bot || bot.hidden || bot.archived || bot.movedTo) throw missing();
    check(botId, id, writing);
    if (writing && bot.paused) throw new PacHttpError(409, "paused", "Bot paused");
    return { ep, bot, queued: object(snapshot.botQueuedMessages) };
  }

  async function deliver(
    input: FactorySend,
    id: string,
    sendId: string,
    fingerprint: string,
    cwd?: string,
  ) {
    const { botId, text } = input;
    const { ep, bot } = await resolve(botId, id, true);
    const db = store();
    const key = "factory-request:" + sendId;
    const saved = db.getSetting(key);
    const receipt: Receipt = saved === undefined ? { fingerprint } : JSON.parse(saved);
    if (receipt.fingerprint !== fingerprint) throw conflict();
    if (!saved) db.setSetting(key, JSON.stringify(receipt));

    const path = "bots/" + encodeURIComponent(id);
    // The upstream service deduplicates creation and message delivery separately
    // by sendId, including a retry after an ambiguous timeout or process restart.
    const task = receipt.thread
      ? rows(bot.tasks).find((t) => t.threadId === receipt.thread)
      : object(
          (
            await call(ep, path + "/tasks", {
              select: false,
              sendId,
              title: text.trim().split("\n")[0]!.slice(0, 100),
              ...(cwd && { cwd }),
            })
          ).task,
        );
    check(botId, id, true);
    const thread = task?.threadId;
    if (typeof thread !== "string" || !task || !privateTask({ tasks: [task] }, thread))
      throw missing();
    if (cwd && task.cwd !== cwd) throw conflict();
    const binding = bindingKey(id, thread);
    const owner = JSON.stringify({ botId, sendId, cwd: task.cwd });
    const existing = db.getSetting(binding);
    if (existing !== undefined && existing !== owner) throw conflict();
    if (existing === undefined) db.setSetting(binding, owner);
    if (!receipt.thread) db.setSetting(key, JSON.stringify({ fingerprint, thread }));
    if (!receipt.sent) {
      await call(ep, path + "/messages", {
        threadId: thread,
        sendId,
        text,
        followUp: "queue",
        answer: "never",
      });
      check(botId, id, false);
      db.setSetting(key, JSON.stringify({ fingerprint, thread, sent: true }));
    }
    return { session: "bot:" + id + "/" + thread };
  }

  return {
    async status(botId: string): Promise<"ready" | "busy" | "paused" | "missing"> {
      const id = homeIdForBot(botId);
      if (!id) return "missing";
      try {
        const { bot, queued } = await resolve(botId, id, false);
        if (bot.paused || store().getBot(botId)?.paused) return "paused";
        const busy = (task: Record<string, unknown>) =>
          task.busy ||
          task.waitingForTeammates ||
          task.activity === "working" ||
          task.activity === "waiting-on-you" ||
          (typeof task.threadId === "string" && rows(queued[task.threadId]).length > 0);
        if (
          [...sending.values()].some((run) => run.id === id) ||
          busy(bot) ||
          rows(bot.tasks).some((task) => !task.archivedAt && busy(task))
        )
          return "busy";
        return "ready";
      } catch (error) {
        if (error instanceof PacHttpError && error.status === 404) return "missing";
        throw error;
      }
    },

    async send(input: FactorySend) {
      const { botId, text, project, requestId } = input;
      const id = homeIdForBot(botId);
      if (!id) throw missing();
      if (
        !requestId ||
        !text.trim() ||
        (project && (!project.id || !NodePath.isAbsolute(project.path)))
      )
        throw new PacHttpError(400, "invalid", "Invalid Factory task");
      const cwd = project ? NodePath.resolve(project.path) : undefined;
      const sendId = digest(["pac-factory", requestId]);
      const fingerprint = digest([botId, id, project?.id, cwd, text]);
      const pending = sending.get(sendId);
      if (pending) {
        if (pending.fingerprint !== fingerprint) throw conflict();
        return pending.result;
      }
      const result = deliver(input, id, sendId, fingerprint, cwd);
      sending.set(sendId, { id, fingerprint, result });
      try {
        return await result;
      } finally {
        sending.delete(sendId);
      }
    },

    async read(botId: string, session: string): Promise<Progress | undefined> {
      const id = homeIdForBot(botId);
      if (!id || !session.startsWith("bot:" + id + "/")) throw missing();
      const thread = session.slice(id.length + 5);
      const saved = store().getSetting(bindingKey(id, thread));
      if (!saved) throw missing();
      const owner = object(JSON.parse(saved));
      if (owner.botId !== botId || typeof owner.sendId !== "string") throw missing();
      const { ep, bot, queued } = await resolve(botId, id, false);
      const task = rows(bot.tasks).find((t) => t.threadId === thread);
      if (!task || !privateTask({ tasks: [task] }, thread) || task.cwd !== owner.cwd)
        throw missing();
      if (task.activity === "waiting-on-you") return "waiting";
      if (
        task.busy ||
        task.waitingForTeammates ||
        task.activity === "working" ||
        rows(queued[thread]).length
      )
        return "running";
      if (task.activity === "dead") return "error";

      const page = await call(ep, "threads/" + thread + "/messages?limit=100");
      check(botId, id, false);
      const history = rows(page.messages);
      const users = history.filter((m) => m.role === "user");
      // Older engines omit sendId. Only accept an unambiguous single turn there.
      const user =
        users.find((m) => m.sendId === owner.sendId) ??
        (users.length === 1 && !users[0]?.sendId ? users[0] : undefined);
      if (!user) return;
      if (user.requestCancelled) return "error";
      if (user.requestPending) return "running";
      const reply = history
        .slice(history.indexOf(user) + 1)
        .findLast(
          (m) =>
            m.turnTerminal === true &&
            (m.requestMessageId ? m.requestMessageId === user.id : users.length === 1),
        );
      if (reply?.turnSucceeded === true) return "done";
      if (reply?.turnSucceeded === false) return "error";
      return undefined;
    },
  };
}

export type FactoryTasks = ReturnType<typeof createFactoryTasks>;
