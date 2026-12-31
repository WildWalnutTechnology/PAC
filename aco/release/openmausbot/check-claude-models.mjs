// The packaged server must offer the Claude models ACO's manifest lists, also after it changes.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { OpenMausHost, request } from "../../runtime/src/bots/openMausHost.ts";

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "aco-claude-models-"));
const state = NodePath.join(home, ".t3", "userdata");
const source = "https://models.example.test/manifest.json";
const publish = (...slugs) => {
  NodeFS.mkdirSync(state, { recursive: true });
  const models = slugs.map((slug) => ({ slug, name: slug, status: "current" }));
  const manifest = { updatedAt: "2099-01-01T00:00:00Z", providers: { claudeAgent: { models } } };
  NodeFS.writeFileSync(
    NodePath.join(state, "model-manifest.json"),
    JSON.stringify({ source, fetchedAtMs: 1, manifest }),
  );
};
const host = new OpenMausHost({
  root: NodePath.resolve(process.argv[2]),
  home,
  data: NodePath.join(home, "data"),
  t3StateDir: state,
  personal: true,
  node: process.execPath,
  env: {
    PAC_MODEL_MANIFEST_URL: source,
    OMB_DISABLE_MODEL_MANIFEST_FETCH: "1",
    OMB_TELEMETRY: "0",
    DO_NOT_TRACK: "1",
    OMB_DISABLE_ANNOUNCEMENTS: "1",
    OMB_UPGRADE_PROMPTS: "off",
  },
});
try {
  publish("claude-pac-check-1");
  const ep = await host.connect();
  const claude = async () => {
    const { instances } = await request(ep, "instances");
    return instances.find((item) => item.instanceId === "claude").models;
  };
  const first = await claude();
  const has = (models, id) => models.options.some((option) => option.id === id);
  NodeAssert.ok(has(first, "claude-pac-check-1"), "ACO's model is missing");
  NodeAssert.ok(has(first, first.default), "The default model is missing");
  NodeAssert.notEqual(first.default, "claude-pac-check-1");
  publish("claude-pac-check-1", "claude-pac-check-2");
  const deadline = Date.now() + 20_000;
  let models = await claude();
  while (!has(models, "claude-pac-check-2") && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    models = await claude();
  }
  NodeAssert.ok(has(models, "claude-pac-check-2"), "A new model did not appear without a restart");
  NodeAssert.equal(models.default, first.default);
  console.log("Claude models follow ACO's manifest");
} finally {
  await host.close();
  NodeFS.rmSync(home, { recursive: true, force: true });
}
