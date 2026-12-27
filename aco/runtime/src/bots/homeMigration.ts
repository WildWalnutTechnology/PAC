// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- one-off local import outside the Effect runtime.
/**
 * Brings the Bots and conversations PAC kept in its own database into the home OpenMausBot
 * instance, once. It uses OpenMausBot's backup format, which writes history without starting a
 * model turn. PAC's database is left as it was.
 */
import * as NodeFS from "node:fs";

import type { PacLogger } from "../module.ts";
import { mausApprovalMode, object, request, type MausEndpoint } from "./openMausHost.ts";
import { HOME_MAP as MAP, HOME_REVERSE as REVERSE } from "./homeIdentity.ts";
import type { BotStore } from "./store.ts";
import type { Bot, Channel, ChannelMessage } from "@t3tools/pac-contracts";

const DONE = "omb-home:migrated";
const COLORS = ["blue", "green", "orange", "purple", "cyan", "pink", "teal", "coral"] as const;
const SOUL_BYTES = 24_000;

const clip = (text: string, bytes: number) => {
  let out = text;
  while (new TextEncoder().encode(out).byteLength > bytes)
    out = out.slice(0, Math.floor(out.length * 0.9));
  return out;
};

function history(store: BotStore, channelId: string) {
  const all: ChannelMessage[] = [];
  for (;;) {
    const page = store.legacyMessages(channelId, all.at(-1)?.messageId, 1000);
    all.push(...page);
    if (page.length < 1000) break;
  }
  // Progress, approval and other cards describe runs that are over. The words are the history.
  return all.filter(
    (message) => !message.card && message.sender.kind !== "system" && message.body.trim(),
  );
}

function task(
  messages: ChannelMessage[],
  createdAt: string,
  bots: Map<string, Bot>,
  room: boolean,
) {
  const lines = messages.map((message, index) => {
    const author = message.sender.kind === "bot" ? bots.get(message.sender.id) : undefined;
    return {
      id: message.messageId,
      role: message.sender.kind === "user" ? ("user" as const) : ("bot" as const),
      text: message.body.slice(0, 1_000_000),
      at: Date.parse(message.createdAt) || 0,
      parentId: index ? messages[index - 1]!.messageId : null,
      ...(room && author
        ? { from: { botId: author.botId, name: author.name.slice(0, 200), color: "blue" } }
        : {}),
    };
  });
  return {
    key: "main",
    title: "",
    createdAt: Date.parse(createdAt) || 0,
    activeLeafId: lines.at(-1)?.id ?? null,
    messages: lines,
  };
}

export async function migrateToHome(
  ep: MausEndpoint,
  store: BotStore,
  homeDir: string,
  log: PacLogger,
) {
  if (store.getSetting(DONE)) return;
  // Records that already belong to a home Bot are not PAC's own Bots.
  const bots = store.listBots().filter((bot) => !store.getSetting(REVERSE + bot.botId));
  if (!bots.length) {
    store.setSetting(DONE, new Date().toISOString());
    return;
  }
  const known = new Map(bots.map((bot) => [bot.botId, bot]));
  const channels = store.legacyChannels().filter((channel) => channel.kind !== "im");
  const direct = new Map<string, Channel>();
  for (const channel of channels)
    if (channel.kind === "direct" && channel.botIds.length === 1 && known.has(channel.botIds[0]!))
      direct.set(channel.botIds[0]!, channel);
  const rooms = channels.filter(
    (channel) =>
      channel.kind === "group" &&
      // A room needs two members. One whose other Bots were deleted has nobody left to talk to.
      channel.botIds.length > 1 &&
      channel.botIds.every((id) => known.has(id)),
  );
  const backup = {
    format: "openmaus.backup",
    version: 1,
    name: "PAC",
    exportedAt: Date.now(),
    warnings: [],
    bots: bots.map((bot, index) => {
      const channel = direct.get(bot.botId);
      const persona = store.legacyInstructions(bot, homeDir).trim();
      const soul = clip([bot.role.trim(), persona].filter(Boolean).join("\n\n"), SOUL_BYTES);
      return {
        key: bot.botId,
        name: bot.name.trim().slice(0, 200) || "Bot",
        title: "",
        description: bot.role.trim().slice(0, 2000),
        ...(soul ? { soul } : {}),
        color: COLORS[index % COLORS.length]!,
        chiefOfStaff: false,
        hidden: false,
        playbooks: [],
        activeTask: "main",
        tasks: [
          task(channel ? history(store, channel.channelId) : [], bot.createdAt, known, false),
        ],
      };
    }),
    groups: rooms.map((channel) => ({
      key: channel.channelId,
      name: channel.title.trim().slice(0, 200) || "群聊",
      activeTask: "main",
      tasks: [task(history(store, channel.channelId), channel.createdAt, known, true)],
      memberIds: channel.botIds,
      dm: false,
      bulletin: "",
      defaultResponder: { kind: "member", botId: channel.botIds[0]! },
    })),
    routines: [],
  };
  const sections = async () => {
    const listed = (await request(ep, "sidebar-sections")).sections;
    return Array.isArray(listed) ? listed.filter((name) => typeof name === "string") : [];
  };
  const sectionsBefore = new Set(await sections().catch(() => []));
  const imported = await request(ep, "teams/import?mode=add", backup);
  const created = Array.isArray(imported.bots) ? imported.bots.map(object) : [];
  if (created.length !== bots.length) throw new Error("OpenMausBot 导入的 Bot 数量不符");
  // The import keeps the file's order. Record ownership before anything else can fail.
  bots.forEach((bot, index) => {
    const id = String(created[index]!.id);
    store.setSetting(MAP + id, bot.botId);
    store.setSetting(REVERSE + bot.botId, id);
  });
  store.setSetting(DONE, new Date().toISOString());
  log.info("pac.omb: moved PAC bots into the home instance", {
    bots: bots.length,
    rooms: rooms.length,
  });
  for (const [index, bot] of bots.entries()) {
    const driver =
      bot.harness === "claudeAgent" ? "claudeAgent" : bot.harness === "codex" ? "codex" : undefined;
    const cwd = bot.defaultProjectPath;
    const patch = {
      // Imported Bots land in a section of their own. PAC had none.
      section: null,
      approvalMode: mausApprovalMode(bot.permissionMode, driver ?? "codex"),
      ...(cwd && NodeFS.existsSync(cwd) ? { cwd } : {}),
      // Other engines keep the instance's default model until the person picks one.
      ...(driver && bot.model
        ? {
            modelSelection: {
              instanceId: driver === "claudeAgent" ? "claude" : "codex",
              model: bot.model,
              ...(bot.effort ? { effort: bot.effort } : {}),
            },
          }
        : {}),
      applyToAllThreads: true,
    };
    await request(ep, "bots/" + String(created[index]!.id), patch, { method: "PATCH" }).catch(
      (error: unknown) =>
        log.warn("pac.omb: imported bot kept default settings", {
          bot: bot.name,
          error: String(error),
        }),
    );
  }
  // The import files everything under a section of its own. PAC had none, so it goes again.
  for (const name of await sections().catch(() => [])) {
    if (sectionsBefore.has(name)) continue;
    await request(ep, "sidebar-sections?section=" + encodeURIComponent(name), undefined, {
      method: "DELETE",
    }).catch((error: unknown) =>
      log.warn("pac.omb: import section kept", { section: name, error: String(error) }),
    );
  }
}
