// Run against a staged package on a host with the same kernel support as ACO.
// The fixture drives both the normal and pre-warmed provider launch paths.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pac-memory-files-"));
try {
  const home = NodeFS.realpathSync(temp);
  const root = NodePath.join(home, "pac");
  const data = NodePath.join(root, "openmausbot", "home");
  const make = (...parts) => {
    const dir = NodePath.join(...parts);
    NodeFS.mkdirSync(dir, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(dir, "marker"), "fixture");
    return dir;
  };
  const a = make(data, "workspaces", "alice");
  const b = make(data, "workspaces", "bob");
  const task = make(data, "task-workspaces", "alice", "direct");
  const room = make(data, "task-workspaces", "alice", "room");
  const everos = make(root, "everos-v2");
  const project = make(home, "project");
  make(data);
  NodeFS.symlinkSync(b, NodePath.join(project, "alias"));
  Object.assign(process.env, { HOME: home, PAC_OMB_VAULT_DIR: root, OMB_DATA_DIR: data });
  const dist = NodePath.resolve(process.argv[2], "dist-server");
  const entry = NodeFS.readFileSync(NodePath.join(dist, "index.js"), "utf8");
  const file = entry.match(/import\{[^}]*\bspawnCli\b[^}]*\}from"(\.\/chunk-[A-Z0-9]+\.js)"/)?.[1];
  NodeAssert.ok(file);
  const { spawnCli, withTurnScope } = await import(
    NodeURL.pathToFileURL(NodePath.join(dist, file)).href
  );
  const policy = NodePath.join(dist, "pac-memory-files.mjs");
  const { configureMemoryFiles } = await import(NodeURL.pathToFileURL(policy).href);
  configureMemoryFiles(data, (bot, thread) => bot === "alice" && thread === "direct");
  const run = async ({ allowed, denied, cwd }) => {
    const code = `
      const NodeFS = require("node:fs");
      const NodeAssert = require("node:assert/strict");
      const NodeChildProcess = require("node:child_process");
      NodeFS.writeFileSync("/dev/null", "discarded");
      NodeAssert.equal(NodeFS.readFileSync("/dev/null", "utf8"), "");
      NodeAssert.equal(
        NodeChildProcess.execFileSync("/bin/sh", ["-c", "echo hidden >/dev/null && echo ok </dev/null"], {
          encoding: "utf8",
        }),
        "ok\\n",
      );
      for (const dir of ${JSON.stringify(allowed)}) {
        NodeAssert.equal(NodeFS.readFileSync(dir + "/marker", "utf8"), "fixture");
        NodeFS.writeFileSync(dir + "/allowed", "ok");
      }
      for (const dir of ${JSON.stringify(denied)}) {
        NodeAssert.throws(() => NodeFS.readFileSync(dir + "/marker"));
        NodeAssert.throws(() => NodeFS.writeFileSync(dir + "/marker", "changed"));
      }
    `;
    const child = spawnCli(
      process.execPath,
      ["-e", code],
      { cwd, stdio: ["pipe", "pipe", "pipe"] },
      "bot",
    );
    let errors = "";
    child.stderr.on("data", (chunk) => {
      errors += chunk;
    });
    const exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    NodeAssert.equal(exitCode, 0, errors);
  };
  const { adapter } = withTurnScope({ adapter: { sendTurn: run, prestart: { start: run } } });
  const denied = [data, everos, b, NodePath.join(project, "alias")];
  await adapter.sendTurn({
    botId: "alice",
    threadId: "direct",
    cwd: task,
    allowed: [a, task, project],
    denied: [...denied, room],
  });
  await adapter.prestart.start({
    botId: "alice",
    threadId: "room",
    cwd: project,
    allowed: [room, project],
    denied: [...denied, a, task],
  });
  await run({ cwd: project, allowed: [project], denied: [...denied, a, task, room] });
  NodeFS.renameSync(a, a + "-old");
  NodeFS.symlinkSync(b, a);
  await NodeAssert.rejects(
    adapter.sendTurn({ botId: "alice", threadId: "direct", cwd: task, allowed: [], denied: [] }),
    /Invalid Bot workspace/,
  );
  NodeAssert.equal(NodeFS.readFileSync(NodePath.join(b, "marker"), "utf8"), "fixture");
} finally {
  NodeFS.rmSync(temp, { recursive: true, force: true });
}
