// Exercise the packaged server with no provider account or live user data.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { MausHttpError, OpenMausHost, request } from "../../runtime/src/bots/openMausHost.ts";
import { checkPrivateNotes } from "./check-private-notes.mjs";
import { checkPrivateRoom } from "./check-private-room.mjs";

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "aco-private-memory-"));
const data = NodePath.join(home, "data");
const host = new OpenMausHost({
  root: NodePath.resolve(process.argv[2]),
  home,
  data,
  personal: true,
  node: process.execPath,
  env: {
    OMB_DISABLE_ANNOUNCEMENTS: "1",
    OMB_UPGRADE_PROMPTS: "off",
  },
});
try {
  const settings = NodePath.join(data, "config.json");
  const memory = { "MEMORY.md": "legacy-default-main", "memory/topic.md": "legacy-default-topic" };
  NodeFS.mkdirSync(data, { recursive: true });
  NodeFS.writeFileSync(
    settings,
    JSON.stringify({
      newBotDefaults: { profile: { title: "Original" }, memory },
      privacy: { dailyCheckin: true, usageData: true },
    }),
  );
  const ep = await host.connect();
  const legacy = "private-profile-fixture";
  const patch = { method: "PATCH" };
  const { defaults } = await request(ep, "bot-defaults");
  NodeAssert.equal(defaults.profile.title, "Original");
  NodeAssert.deepEqual(defaults.memory, {});
  await NodeAssert.rejects(
    request(ep, "config", { newBotDefaults: { memory: { "MEMORY.md": "shared" } } }, patch),
    (error) => error instanceof MausHttpError && error.status === 400,
  );
  await request(
    ep,
    "config",
    { newBotDefaults: { profile: { title: "Updated" }, memory: {} } },
    patch,
  );
  NodeAssert.deepEqual(
    JSON.parse(NodeFS.readFileSync(settings, "utf8")).newBotDefaults.memory,
    memory,
  );
  await request(
    ep,
    "config",
    { profile: { aboutMe: legacy }, features: { roomMemoryCapture: true } },
    patch,
  );
  const config = await request(ep, "config");
  NodeAssert.equal(config.privacy.usageData, false);
  NodeAssert.equal(config.privacy.dailyCheckin, false);
  NodeAssert.equal(config.profile.aboutMe, legacy);
  NodeAssert.equal(config.features.roomMemoryCapture, false);
  await NodeAssert.rejects(
    request(ep, "team-memory?section=", { kind: "place", name: "Home", detail: "team-fixture" }),
    (error) => error instanceof MausHttpError && error.status === 403,
  );
  const create = async (name, note, useDefaults) => {
    const { bot } = await request(ep, "bots", { name, useDefaults });
    NodeAssert.equal(bot.title, useDefaults ? "Updated" : "");
    const route = "bots/" + bot.id;
    const initial = await request(ep, route + "/memory");
    NodeAssert.ok(!initial.text.includes(memory["MEMORY.md"]));
    NodeAssert.deepEqual(initial.topics, []);
    await request(
      ep,
      route,
      { memoryEnabled: true, memoryUpkeep: true, memoryLearnAboutMe: true },
      patch,
    );
    NodeAssert.equal((await request(ep, route + "?messages=0")).bot.memoryLearnAboutMe, false);
    await request(
      ep,
      route + "/memory",
      { text: "# Memory\n\n- " + note + "\n" },
      { method: "PUT" },
    );
    return route;
  };
  const first = await create("One", "private-note-alpha", true);
  const second = await create("Two", "private-note-beta", false);
  for (const [route, own, other] of [
    [first, "private-note-alpha", "private-note-beta"],
    [second, "private-note-beta", "private-note-alpha"],
  ]) {
    const prompt = JSON.stringify(await request(ep, route + "/system-prompt"));
    NodeAssert.ok(prompt.includes(own));
    NodeAssert.ok(!prompt.includes(other) && !prompt.includes(legacy));
    NodeAssert.doesNotMatch(prompt, /propose_team_memory|every bot reads/);
  }
  await checkPrivateRoom(process.argv[2], home);
  await checkPrivateNotes(process.argv[2], home, ep, first, second);
} finally {
  await host.close();
  NodeFS.rmSync(home, { recursive: true, force: true });
}
