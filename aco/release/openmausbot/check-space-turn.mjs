// Check the staged service with the upstream offline CLI. No provider account.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import { OpenMausHost, request, botPolicy } from "../../runtime/src/bots/openMausHost.ts";

import { activeBotConversation, createSpaceTasks } from "../../runtime/src/bots/spaceTasks.ts";
const settings = new Map();
const store = {
  getSetting: (key) => settings.get(key),
  setSetting: (key, value) => settings.set(key, value),
  getBot: () => ({ paused: false }),
};
const cli = NodePath.resolve(
  import.meta.dirname,
  "../../../clients/openmausbot/upstream/server/testing/fake-claude-cli.ts",
);
NodeFS.accessSync(cli, NodeFS.constants.X_OK);
const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "aco-space-turn-"));
const data = NodePath.join(home, "data"),
  dump = NodePath.join(home, "dump");
let target,
  count = 0;
const host = new OpenMausHost({
  root: NodePath.resolve(process.argv[2]),
  home,
  data,
  personal: true,
  node: process.execPath,
  env: {
    OMB_DISABLE_ANNOUNCEMENTS: "1",
    OMB_UPGRADE_PROMPTS: "off",
    OMB_DISABLE_MODEL_MANIFEST_FETCH: "1",
    OMB_TEST_SEALED_PATH: "1",
    FAKE_CLAUDE_MODE: "happy",
    FAKE_CLAUDE_DUMP: dump,
    PATH: NodePath.dirname(process.execPath),
  },
  async spaceTurn(id, thread, ep) {
    const { bot } = await request(ep, "bots/" + id + "?messages=0");
    NodeAssert.ok(bot.tasks.some((t) => t.threadId === thread && t.busy));
    const active = await activeBotConversation(store, ep, id);
    NodeAssert.equal(active?.threadId, thread);
    NodeAssert.equal(active.spaceProjectId, thread === target ? "workspace" : undefined);
    return thread === target
      ? { text: "SPACE_SYSTEM_SENTINEL_" + ++count, supervisor: true }
      : { text: "", supervisor: false };
  },
});
try {
  NodeFS.mkdirSync(data);
  NodeFS.writeFileSync(
    NodePath.join(data, "config.json"),
    JSON.stringify({
      features: { smartSetupChoices: false },
      instances: {
        claude: { driver: "claudeAgent", displayName: "Verification fixture", config: { cli } },
      },
    }),
  );
  const ep = await host.connect();
  const { bot } = await request(ep, "bots", { name: "Lead", useDefaults: false });
  NodeAssert.equal(bot.modelSelection.instanceId, "claude");
  const route = "bots/" + bot.id;
  const name = "pac_fixture";
  await request(ep, "mcp/servers", { name, type: "http", url: "http://127.0.0.1:1/mcp" });
  await request(ep, "mcp/servers/" + name, { enabled: true }, { method: "PATCH" });
  await request(ep, route, botPolicy(name, ["mcp:agents:*"]), { method: "PATCH" });
  const service = createSpaceTasks(
    () => store,
    async () => ep,
    () => bot.id,
  );
  const input = { cwd: home, projectId: "workspace", botId: "lead", requestId: "create" };
  target = (await service.open(input)).thread;
  for (const [idx, threadId] of [target, target, bot.threadId].entries()) {
    const text = "hello_" + idx;
    if (threadId === target)
      await service.send({ ...input, taskId: target, text, requestId: "message_" + idx });
    else
      await request(ep, route + "/messages", {
        threadId,
        text,
        answer: "never",
        followUp: "queue",
        sendId: "turn-check-123456789" + idx,
      });
    let finished = false;
    for (let i = 0; i < 100; i++) {
      await NodeTimersPromises.setTimeout(150);
      const { messages } = await request(ep, "threads/" + threadId + "/messages?limit=20");
      const start = messages.findIndex((m) => m.role === "user" && m.text === text);
      if (start < 0 || !messages.slice(start + 1).some((m) => m.turnTerminal && m.turnSucceeded))
        continue;
      NodeAssert.ok(!JSON.stringify(messages).includes("SPACE_SYSTEM_SENTINEL"));
      if (
        threadId === target &&
        (await service.read("lead", target, { id: "workspace", path: home })).status !== "completed"
      )
        continue;
      finished = true;
      break;
    }
    NodeAssert.ok(finished, "No successful reply for " + text);
    const log = JSON.parse(NodeFS.readFileSync(dump, "utf8"));
    NodeAssert.ok(log.mcpConfig.mcpServers[name], "PAC MCP missing");
    NodeAssert.equal(Boolean(log.mcpConfig.mcpServers.agents), idx === 2);
    if (idx === 2) NodeAssert.ok(!JSON.stringify(log).includes("SPACE_SYSTEM_SENTINEL"));
    else NodeAssert.ok(JSON.stringify(log).includes("SPACE_SYSTEM_SENTINEL_" + (idx + 1)));
  }
  NodeAssert.equal(count, 2);
} finally {
  await host.close();
  NodeFS.rmSync(home, { recursive: true, force: true });
}
