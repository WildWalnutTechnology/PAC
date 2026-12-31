// oxlint-disable effecttsgo/node-builtin-import -- plain ACO service outside Effect.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import { PacHttpError } from "../util.ts";
import { createSandboxCheck } from "./botSandbox.ts";
import { activePrivateTask, privateTask } from "./homeMemory.ts";
import { object, request, type MausEndpoint } from "./openMausHost.ts";
import type { BotStore } from "./store.ts";

export function spaceSendId(
  projectId: string,
  botId: string,
  requestId: string,
  replacedTaskId?: string,
) {
  const key = ["pac-space", projectId, botId, requestId];
  if (replacedTaskId !== undefined) key.push(replacedTaskId);
  return NodeCrypto.createHash("sha256").update(JSON.stringify(key)).digest("base64url");
}

export function invitationReply(
  history: Record<string, unknown>[],
  sendId: string,
  known?: string,
) {
  const user = history.find((m) => m.role === "user" && m.sendId === sendId);
  const request = known ?? (typeof user?.id === "string" ? user.id : undefined);
  const terminal =
    request &&
    history.findLast(
      (m) => m.role === "bot" && m.requestMessageId === request && m.turnTerminal === true,
    );
  if (
    terminal &&
    terminal.turnSucceeded === true &&
    terminal.kind === "text" &&
    typeof terminal.text === "string"
  )
    return { status: "completed", text: terminal.text, request };
  return { status: user?.requestCancelled || terminal ? "failed" : "running", text: "", request };
}

// Recover a turn even when Home finished while ACO was offline. Only keep candidate
// terminal messages across pages, never correlate by position or message text.
export async function findInvitationReply(
  fetchPage: (before?: string) => Promise<Record<string, unknown>>,
  sendId: string,
  known?: string,
) {
  const terminal: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let before: string | undefined;
  for (;;) {
    const page = await fetchPage(before);
    const history = rows(page.messages);
    const result = invitationReply([...history, ...terminal], sendId, known);
    if (
      result.status !== "running" ||
      page.hasMore !== true ||
      history.some((m) => m.role === "user" && (m.sendId === sendId || (known && m.id === known)))
    )
      return result;
    const cursor = history[0]?.id;
    if (typeof cursor !== "string" || seen.has(cursor)) return result;
    seen.add(cursor);
    before = cursor;
    terminal.push(...history.filter((m) => m.turnTerminal === true && m.role === "bot"));
  }
}

interface SpaceSend {
  botId: string;
  projectId: string;
  cwd: string;
  text: string;
  requestId: string;
  taskId?: string;
}

const rows = (data: unknown) => (Array.isArray(data) ? data.map(object) : []);
const missing = () => new PacHttpError(404, "not_found", "Space Bot conversation unavailable");
const binding = (bot: string, task: string) => "space-task:" + JSON.stringify([bot, task]);

export function isSpaceTask(db: BotStore, id: string, thread: string) {
  return !!db.getSetting(binding(id, thread));
}

export function spaceBinding(db: BotStore, id: string, thread: string) {
  const saved = db.getSetting(binding(id, thread));
  if (!saved) return;
  const owner: unknown = JSON.parse(saved);
  if (
    !Array.isArray(owner) ||
    typeof owner[0] !== "string" ||
    !owner[0] ||
    typeof owner[1] !== "string"
  )
    throw missing();
  return { projectId: owner[0], cwd: owner[1] };
}

function conversationApproval(task: Record<string, unknown>, bot: Record<string, unknown>) {
  const approvalMode =
    task.approvalMode ??
    (task.autoApprove === undefined
      ? bot.approvalMode
      : task.autoApprove === true
        ? "auto"
        : "ask");
  return typeof approvalMode === "string" ? approvalMode : "ask";
}

/** Resolves both the active private conversation thread and (when applicable) its bound Space project. */
export async function activeBotConversation(db: BotStore, ep: MausEndpoint, id: string) {
  const active = await activePrivateTask(ep, id);
  if (
    !active ||
    active.bot.hidden ||
    active.bot.archived ||
    active.bot.movedTo ||
    active.bot.paused ||
    active.task.routineRunId
  )
    return undefined;
  const owner = spaceBinding(db, id, active.thread);
  if (owner && owner.cwd !== active.task.cwd) return undefined;
  const spaceProjectId = owner?.projectId;
  return {
    threadId: active.thread,
    spaceProjectId,
    approvalMode: conversationApproval(active.task, active.bot),
    cwd: active.task.cwd,
  };
}

/** MCP credentials identify a Bot only. Refuse ambiguous calls, including
 * simultaneous conversations and any active group containing this Bot. */
export async function activeSpaceProject(db: BotStore, ep: MausEndpoint, id: string) {
  return (await activeBotConversation(db, ep, id))?.spaceProjectId;
}

/** The Space service authorizes membership and owns the project-to-conversation index.
 * Keep the upstream identity and working folder pinned, including on retries. */
export function createSpaceTasks(
  store: () => BotStore,
  endpoint: () => Promise<MausEndpoint>,
  homeIdForBot: (botId: string) => string | undefined,
  prepare?: (ep: MausEndpoint, bot: Record<string, unknown>) => Promise<void>,
  turnContext = false,
) {
  async function resolve(botId: string) {
    const id = homeIdForBot(botId);
    if (!id) throw missing();
    const ep = await endpoint();
    const snapshot = await request(ep, "bots?messages=0");
    const bot = rows(snapshot.bots).find((row) => row.id === id);
    if (!bot || bot.hidden || bot.archived || bot.movedTo || homeIdForBot(botId) !== id)
      throw missing();
    return {
      ep,
      bot,
      queued: object(snapshot.botQueuedMessages),
      path: "bots/" + encodeURIComponent(id),
      id,
    };
  }
  function lookup(bot: Record<string, unknown>, taskId: string) {
    const task = rows(bot.tasks).find((row) => row.threadId === taskId);
    if (!task || !privateTask(bot, taskId) || task.routineRunId) throw missing();
    return task;
  }
  async function prepareTask(input: Omit<SpaceSend, "text">, recoverMissing = false) {
    const { botId, projectId, requestId } = input;
    const { ep, bot, path, id } = await resolve(botId);
    if (bot.paused || store().getBot(botId)?.paused)
      throw new PacHttpError(409, "paused", "Bot paused");
    if (!NodePath.isAbsolute(input.cwd) || !requestId || !projectId)
      throw new PacHttpError(400, "invalid", "Invalid Space task");
    await prepare?.(ep, bot);
    if (homeIdForBot(botId) !== id) throw missing();
    const cwd = NodePath.resolve(input.cwd);
    const owner = JSON.stringify([projectId, cwd]);
    // Only an explicit supervisor open may replace a deleted, previously owned task.
    // Never redirect sends, or treat a present but inaccessible task as deleted.
    const previous = input.taskId;
    const replace =
      recoverMissing &&
      previous !== undefined &&
      Array.isArray(bot.tasks) &&
      bot.tasks.every((task) => {
        const thread = object(task).threadId;
        return typeof thread === "string" && thread !== previous;
      }) &&
      store().getSetting(binding(id, previous)) === owner;
    const sendId = spaceSendId(projectId, botId, requestId, replace ? previous : undefined);
    // OpenMausBot deduplicates both creation and message delivery by sendId.
    // Do not change the Bot's default folder or switch its active conversation.
    const task =
      previous !== undefined && !replace
        ? lookup(bot, previous)
        : object(
            (
              await request(ep, path + "/tasks", {
                sendId,
                select: false,
                cwd,
                title: "Space · " + NodePath.basename(cwd),
              })
            ).task,
          );
    const taskId = task.threadId;
    if (homeIdForBot(botId) !== id) throw missing();
    if (typeof taskId !== "string" || !privateTask({ tasks: [task] }, taskId) || task.routineRunId)
      throw missing();
    const key = binding(id, taskId);
    const saved = store().getSetting(key);
    if (
      task.cwd !== cwd ||
      (saved !== owner && (saved !== undefined || (previous !== undefined && !replace)))
    )
      throw new PacHttpError(409, "task_mismatch", "Space task or working folder changed");
    if (!saved) store().setSetting(key, owner);
    return { ep, path, id, taskId, sendId };
  }
  async function boundTask(botId: string, taskId: string, project: { id: string; path: string }) {
    const { ep, bot, id, queued } = await resolve(botId);
    const task = lookup(bot, taskId);
    const cwd = NodePath.resolve(project.path);
    if (
      task.cwd !== cwd ||
      store().getSetting(binding(id, taskId)) !== JSON.stringify([project.id, cwd])
    )
      throw missing();
    return { ep, bot, id, queued, task };
  }
  return {
    turnContext,
    async approvalMode(
      botId: string,
      taskId: string,
      project: { id: string; path: string },
      homeBot: string,
    ) {
      const { bot, id, task } = await boundTask(botId, taskId, project);
      if (id !== homeBot || bot.paused) throw missing();
      return conversationApproval(task, bot);
    },
    sandboxCheck: createSandboxCheck(),
    async open(input: Omit<SpaceSend, "text">) {
      const { id, taskId } = await prepareTask(input, true);
      return { bot: id, thread: taskId };
    },
    async send(input: SpaceSend) {
      if (!input.text.trim()) throw new PacHttpError(400, "invalid", "Empty Space task");
      const { ep, path, taskId, sendId } = await prepareTask(input);
      const { text } = input;
      // Space messages (including delegated work) must never answer an approval card.
      await request(ep, path + "/messages", {
        threadId: taskId,
        sendId,
        text,
        followUp: "queue",
        answer: "never",
      });
      return { taskId };
    },
    async reply(
      botId: string,
      taskId: string,
      project: { id: string; path: string },
      requestId: string,
      known?: string,
    ) {
      const { ep, id, task, queued } = await boundTask(botId, taskId, project);
      const url = "threads/" + taskId + "/messages?limit=100";
      const sendId = spaceSendId(project.id, botId, requestId);
      const active = !!(
        task.busy ||
        task.waitingForTeammates ||
        rows(queued[taskId]).length ||
        task.activity === "waiting-on-you"
      );
      const result = await findInvitationReply(
        (before) => request(ep, before ? url + "&before=" + encodeURIComponent(before) : url),
        sendId,
        known,
      );
      if (!active && result.status === "running") throw missing();
      if (homeIdForBot(botId) !== id) throw missing();
      if (result.status === "running" && task.activity === "waiting-on-you")
        result.status = "waiting";
      return result;
    },
    async read(botId: string, taskId: string, project: { id: string; path: string }) {
      const { ep, id, queued, task } = await boundTask(botId, taskId, project);
      const page = await request(ep, "threads/" + taskId + "/messages?limit=100");
      if (homeIdForBot(botId) !== id) throw missing();
      const history = rows(page.messages);
      const messages = history.flatMap((m) =>
        m.kind === "text" &&
        (m.role === "bot" || m.role === "user") &&
        typeof m.id === "string" &&
        typeof m.text === "string"
          ? [{ id: m.id, role: m.role, text: m.text }]
          : [],
      );
      const last = history.findLast((m) => m.role === "user" || m.turnTerminal === true);
      const status =
        task.activity === "waiting-on-you"
          ? "waiting"
          : task.busy ||
              task.waitingForTeammates ||
              last?.requestPending ||
              rows(queued[taskId]).length
            ? "running"
            : task.activity === "dead" || last?.requestCancelled || last?.turnSucceeded === false
              ? "failed"
              : last?.turnSucceeded === true
                ? "completed"
                : "idle";
      return { status, messages };
    },
  };
}
export type SpaceTasks = ReturnType<typeof createSpaceTasks>;
