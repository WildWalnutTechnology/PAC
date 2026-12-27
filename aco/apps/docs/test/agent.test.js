// 会话 / Bot 写文档时记下它的 Harness（visitor.agent），界面据此显示 Claude、Codex 等。
import { test } from "node:test";
import assert from "node:assert/strict";
import { who } from "../src/shared/who.js";
import { readDocsVisitor } from "../src/server/visitor.js";

test("who() keeps the Harness of thread and bot visitors", () => {
  const thread = { kind: "thread", id: "t1", label: "会话", threadId: "t1", agent: { driver: "claudeAgent", instanceId: "claudeAgent" } };
  assert.deepEqual(who(thread), { kind: "thread", id: "t1", label: "会话", agent: { driver: "claudeAgent", instanceId: "claudeAgent" } });
  const bot = { kind: "bot", id: "b1", label: "日报助手", agent: { driver: "codex", instanceId: "codex-work", name: "工作 Codex" } };
  assert.deepEqual(who(bot).agent, { driver: "codex", instanceId: "codex-work", name: "工作 Codex" });
  assert.deepEqual(who({ kind: "thread", id: "t2", label: "会话" }), { kind: "thread", id: "t2", label: "会话" });
  assert.equal(who({ kind: "user", id: "owner", label: "你", agent: { driver: "codex" } }).agent, undefined);
  assert.equal(who(null), null);
});

test("readDocsVisitor reads agent from the gateway header", () => {
  const header = (v) => ({ headers: { "x-pac-visitor": JSON.stringify(v) } });
  const t = readDocsVisitor(header({ kind: "thread", id: "t1", label: "会话", agent: { driver: "claudeAgent", instanceId: "claudeAgent" } }));
  assert.deepEqual(t.agent, { driver: "claudeAgent", instanceId: "claudeAgent" });
  const b64 = Buffer.from(JSON.stringify({ kind: "bot", id: "b", label: "助手", agent: { driver: "codex" } })).toString("base64");
  assert.deepEqual(readDocsVisitor(b64).agent, { driver: "codex", instanceId: "codex" });
  assert.equal(readDocsVisitor(header({ kind: "thread", id: "t", agent: { name: "x" } })).agent, undefined);
  // A mixed identity must never inherit the legacy human editor's version exemption.
  assert.equal(readDocsVisitor(header({ kind: "user", id: "owner", label: "你", agent: { driver: "codex" } })), null);
  assert.equal(readDocsVisitor({ headers: {} }), null);
});
