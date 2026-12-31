import type { BotRequest } from "../memory/botQueue.ts";
import { normalizeToolName, unsafeToolPayload, type IngestRun } from "../memory/messages.ts";
import { looksSecret, turnAllowsMemory } from "../memory/privacy.ts";
import { MausHttpError, object, request, type MausEndpoint } from "./openMausHost.ts";

type Row = Record<string, unknown>;
const rows = (value: unknown) => (Array.isArray(value) ? value.map(object) : []);
const key = (id: unknown): id is string => typeof id === "string" && /^[\w-]{1,128}$/u.test(id);

export function privateTask(bot: Row, conversation: string) {
  return (
    key(conversation) &&
    rows(bot.tasks).some(
      (task) =>
        task.threadId === conversation &&
        !task.shared &&
        !task.sharedChat &&
        !task.sharedWith &&
        !task.openedBy &&
        !task.automation &&
        !task.routineRunId &&
        !task.roomRequest &&
        !task.archivedAt,
    )
  );
}

export type PersonSender =
  | { readonly kind: "paired"; readonly senderId: string }
  | { readonly kind: "legacy" };

export const personSender = (senderId?: string | null): PersonSender =>
  senderId ? { kind: "paired", senderId } : { kind: "legacy" };

export const isPersonSendId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(value);

// Paired composer sends carry the pairing's sender id and a UUID sendId.
// Self-hosted edit/retry branches omit `sender` upstream (CLOUD_HOME is off) but keep
// `parentId` and a UUID sendId; internal notifications never use a UUID sendId.
function fromPerson(row: Row, auth: PersonSender) {
  if (auth.kind === "legacy") return row.sender === undefined;
  if (!isPersonSendId(row.sendId)) return false;
  if (row.sender === undefined) return row.parentId === null || typeof row.parentId === "string";
  return object(row.sender).id === auth.senderId;
}

export function humanPrivateMessage(
  row: Row,
  auth: PersonSender = { kind: "legacy" },
): row is Row & { id: string; text: string; at: number } {
  return (
    row.role === "user" &&
    row.kind === "text" &&
    key(row.id) &&
    typeof row.at === "number" &&
    Number.isSafeInteger(row.at) &&
    row.at > 0 &&
    row.at < 8.64e15 &&
    typeof row.text === "string" &&
    !!row.text.trim() &&
    !row.automated &&
    !row.automation &&
    !row.via &&
    !row.fromApp &&
    !row.from &&
    !row.peerAsk &&
    !row.threadPost &&
    !row.relayed &&
    !row.webhookPost &&
    fromPerson(row, auth) &&
    !row.aside &&
    !row.steered &&
    !row.peopleOnly &&
    !row.roomRequest &&
    !row.requestCancelled &&
    !row.setupRequest
  );
}

export function personalRequest(
  row: Row,
  auth: PersonSender = { kind: "legacy" },
  purpose: "use" | "forget" = "use",
): row is Row & { id: string; text: string; at: number } {
  return humanPrivateMessage(row, auth) && turnAllowsMemory(row.text, purpose);
}

/** The MCP bearer identifies a Bot, not a thread. Never accept a model-supplied thread.
 * Resolve a single active human request from the authenticated server, fail closed if the
 * same Bot might be speaking in a room, or if the source cannot be established. */
export async function activePrivateTask(ep: MausEndpoint, botId: string) {
  const snapshot = await request(ep, "bots?messages=0");
  const bot = rows(snapshot.bots).find((b) => b.id === botId);
  if (
    !bot ||
    !Array.isArray(snapshot.groups) ||
    rows(snapshot.groups).some(
      (group) =>
        group.working !== false &&
        (!Array.isArray(group.memberIds) || group.memberIds.includes(botId)),
    )
  )
    return;
  const busy = rows(bot.tasks).filter((task) => task.busy === true);
  const thread = busy[0]?.threadId;
  if (busy.length !== 1 || !key(thread) || !privateTask(bot, thread)) return;
  return { thread, task: busy[0]!, bot };
}

async function pendingPrivateUserMessage(
  ep: MausEndpoint,
  botId: string,
  excluded?: (thread: string) => boolean,
) {
  const active = await activePrivateTask(ep, botId);
  if (!active || excluded?.(active.thread)) return;
  const { thread } = active;
  const { messages } = await request(ep, "threads/" + thread + "/messages?limit=100");
  const user = rows(messages).findLast((row) => row.role === "user");
  return user?.requestPending === true ? { thread, user } : undefined;
}

export async function privateCaller(
  ep: MausEndpoint,
  botId: string,
  excluded?: (thread: string) => boolean,
  purpose: "use" | "forget" = "use",
) {
  const user = (await pendingPrivateUserMessage(ep, botId, excluded))?.user;
  return user && personalRequest(user, personSender(ep.senderId), purpose) ? user.id : undefined;
}

/** Bind the thread to the same server snapshot as the pending human request. */
export async function privateHumanConversation(
  ep: MausEndpoint,
  botId: string,
  excluded?: (thread: string) => boolean,
) {
  const pending = await pendingPrivateUserMessage(ep, botId, excluded);
  if (!pending || !humanPrivateMessage(pending.user, personSender(ep.senderId))) return;
  return { threadId: pending.thread, requestId: pending.user.id };
}

/** Verifies a live human-sent private request without memory-specific phrase filters. */
export async function privateHumanCaller(
  ep: MausEndpoint,
  botId: string,
  excluded?: (thread: string) => boolean,
) {
  return (await privateHumanConversation(ep, botId, excluded))?.requestId;
}

export function readBotTurn(
  messages: Row[],
  id: string,
  auth: PersonSender = { kind: "legacy" },
): IngestRun | "unfinished" | undefined {
  const index = messages.findIndex((m) => m.id === id);
  const user = messages[index];
  if (!user || !personalRequest(user, auth)) return;
  const rest = messages.slice(index + 1);
  const terminal = rest.findLastIndex(
    (m) =>
      m.role === "bot" && m.kind === "text" && m.turnTerminal === true && m.requestMessageId === id,
  );
  if (user.requestPending === true) return "unfinished";
  const reply = rest[terminal];
  if (!reply || reply.turnSucceeded !== true || !reply.turnId || typeof reply.text !== "string")
    return;
  const turn = rest.slice(0, terminal + 1);
  if (
    turn.some(
      (row) =>
        row.role !== "bot" ||
        row.kind === "secret" ||
        row.kind === "signin" ||
        row.roomRequest ||
        row.peerAsk ||
        row.threadPost ||
        row.webhookPost ||
        row.automation ||
        (row.requestMessageId && row.requestMessageId !== id) ||
        looksSecret(JSON.stringify(row)),
    )
  )
    return;
  const tools = [];
  for (const row of turn) {
    if (row.kind !== "activity") continue;
    const tool = object(row.tool);
    const toolName = normalizeToolName(typeof tool.name === "string" ? tool.name : "");
    // Do not recreate an explicit note as a second, independently deletable episode.
    if (toolName === "pac_memory_save" && tool.ok === true) return;
    // Memory recall returns EverOS content (skipped during ingest) and is routinely clipped past 1,000 chars.
    if (toolName === "pac_memory_recall") continue;
    const payload = JSON.stringify({ ...tool, toolName });
    // Check whole-turn exclusions before dropping a preview. Never teach from incomplete output.
    if (tool.clipped) {
      if (unsafeToolPayload(payload)) return;
      continue;
    }
    tools.push({ type: "dynamic_tool", payload });
  }
  return {
    provider: "openmausbot",
    // oxlint-disable-next-line effecttsgo/global-date -- Convert the upstream epoch milliseconds at the protocol boundary.
    requestedAt: new Date(user.at).toISOString(),
    prompt: user.text,
    reply: reply.text,
    tools,
  };
}

export async function fetchBotTurn(ep: MausEndpoint, botId: string, entry: BotRequest) {
  const { conversation, request: id } = entry;
  if (!key(id) || !key(conversation)) return;
  const snapshot = await request(ep, "bots?messages=0");
  const bot = rows(snapshot.bots).find((b) => b.id === botId);
  if (!bot || !privateTask(bot, conversation)) return;
  try {
    const page = await request(
      ep,
      "threads/" + conversation + "/messages?around=" + id + "&limit=200",
    );
    return readBotTurn(rows(page.messages), id, personSender(entry.senderId));
  } catch (error) {
    if (error instanceof MausHttpError && error.status === 404) return;
    throw error;
  }
}
