// 飞书「使用画板社区模板」「在画板中评论与协作」：社区模板接口、画板图形评论的 elementId 持久化。

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startLocalApp, stop } from "../../../app-sdk/test/local-app.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let child, base, dataDir;

const ALICE = { kind: "user", id: "alice", label: "Alice" };
const BOB = { kind: "user", id: "bob", label: "Bob" };
const call = async (path, { method = "GET", body, who = ALICE } = {}) => {
  const res = await fetch(`${base}/${path}`, {
    method,
    headers: { "content-type": "application/json", "x-pac-visitor": JSON.stringify(who) },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};
const ok = async (path, opts) => {
  const r = await call(path, opts);
  assert.ok(r.status < 300, `${path} → ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};

const shape = (id, x, y, text, fill = "#E1EAFF") => ({
  id, type: "geometry", shape: "rectangle", points: [[x, y], [x + 120, y + 60]], fill,
  text: { children: [{ text }] }, strokeWidth: 2,
});

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pac-docs-board-community-"));
  ({ child, base } = await startLocalApp(root, dataDir));
});
after(async () => {
  await stop(child);
  await rm(dataDir, { recursive: true, force: true });
});

test("社区模板：发布、列表（不带数据、带缩略）、取用、只能删自己的", async () => {
  assert.deepEqual((await ok("api/board-templates")).templates, []);
  const children = [shape("a1", 0, 0, "开始"), shape("a2", 200, 100, "结束", "#FFF1B8")];
  const pub = await ok("api/board-templates", { method: "POST", body: { name: "  我的流程  ", description: "两步", data: { children } } });
  assert.equal(pub.name, "我的流程");
  assert.equal(pub.description, "两步");
  assert.equal(pub.count, 2);
  assert.equal(pub.createdBy.id, "alice");
  assert.equal(pub.data, undefined);
  assert.equal(pub.preview.length, 2);
  assert.ok(pub.preview.every((b) => b.x >= 0 && b.x <= 1 && b.w > 0));

  const list = (await ok("api/board-templates", { who: BOB })).templates;
  assert.equal(list.length, 1);
  assert.equal(list[0].id, pub.id);
  assert.equal(list[0].data, undefined, "列表不带画板数据");

  const full = await ok(`api/board-templates/${pub.id}`, { who: BOB });
  assert.deepEqual(full.data.children, children);

  // 校验：名称、空画板、超过 2MB
  assert.equal((await call("api/board-templates", { method: "POST", body: { name: "", data: { children } } })).status, 400);
  assert.equal((await call("api/board-templates", { method: "POST", body: { name: "空", data: { children: [] } } })).status, 400);
  assert.equal((await call("api/board-templates", { method: "POST", body: { name: "坏", data: { children: [{ x: 1 }] } } })).status, 400);
  const big = [{ ...shape("b1", 0, 0, "x".repeat(2 * 1024 * 1024 + 10)) }];
  const tooBig = await call("api/board-templates", { method: "POST", body: { name: "大", data: { children: big } } });
  assert.equal(tooBig.status, 413);
  assert.match(tooBig.data.message, /2MB/);

  // 只能删除自己发布的
  const denied = await call(`api/board-templates/${pub.id}`, { method: "DELETE", who: BOB });
  assert.equal(denied.status, 403);
  assert.equal((await ok("api/board-templates")).templates.length, 1);
  assert.deepEqual(await ok(`api/board-templates/${pub.id}`, { method: "DELETE" }), { id: pub.id, removed: true });
  assert.deepEqual((await ok("api/board-templates")).templates, []);
  assert.equal((await call(`api/board-templates/${pub.id}`)).status, 404);
  assert.equal((await call(`api/board-templates/${pub.id}`, { method: "DELETE" })).status, 404);
});

test("画板图形评论：elementId 存在线程上，列表 / 解决都保留，不能用在非画板块", async () => {
  const board = { mode: "whiteboard", height: 460, data: { children: [shape("s1", 0, 0, "需求评审")] } };
  const md = `第一段\n\n:::board\n${Buffer.from(JSON.stringify(board)).toString("base64")}\n:::\n`;
  const meta = await ok("api/docs", { method: "POST", body: { title: "画板评论", markdown: md } });
  const { blocks } = await ok(`api/docs/${meta.id}/blocks`);
  const boardBlock = blocks.find((b) => b.type === "boardBlock");
  const para = blocks.find((b) => b.type === "paragraph");
  assert.ok(boardBlock, JSON.stringify(blocks));

  const added = await ok(`api/docs/${meta.id}/comments`, {
    method: "POST",
    body: { blockId: boardBlock.id, elementId: "s1", quote: "需求评审", text: "这里要补充验收标准" },
  });
  assert.equal(added.elementId, "s1");
  assert.equal(added.blockId, boardBlock.id);
  assert.equal(added.quote, "需求评审");

  const noQuote = await ok(`api/docs/${meta.id}/comments`, { method: "POST", body: { blockId: boardBlock.id, elementId: "s1", text: "再看看" } });
  assert.equal(noQuote.quote, "图形");

  let { threads } = await ok(`api/docs/${meta.id}/comments`);
  const t = threads.find((x) => x.id === added.id);
  assert.equal(t.elementId, "s1");
  assert.equal(t.messages[0].text, "这里要补充验收标准");

  await ok(`api/docs/${meta.id}/comments/${added.id}/resolve`, { method: "POST", body: { resolved: true } });
  ({ threads } = await ok(`api/docs/${meta.id}/comments`));
  const resolved = threads.find((x) => x.id === added.id);
  assert.equal(resolved.resolved, true);
  assert.equal(resolved.elementId, "s1");

  // 画板块没有被加上评论 mark，正文没变
  const md2 = (await ok(`api/docs/${meta.id}/markdown`)).markdown;
  assert.ok(md2.includes(":::board"));

  const wrong = await call(`api/docs/${meta.id}/comments`, { method: "POST", body: { blockId: para.id, elementId: "s1", text: "x" } });
  assert.equal(wrong.status, 400);
});

test("思维笔记 MCP 预览与局部修改保留块、主题、评论，描述可搜索，版本冲突和错误批次不落盘", async () => {
  const mcp = async (name, args) => (await ok("mcp", {
    method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  })).result;
  const tool = async (name, args) => {
    const response = await mcp(name, args);
    assert.ok(!response.isError, JSON.stringify(response.structuredContent));
    return response.structuredContent;
  };
  const { id } = await tool("doc.create", { title: "产品复盘", markdown: ":::mindnote\n# 复盘\n- 反馈\n  - [x] 可用性测试\n- 访谈\n:::\n" });
  const reader = () => tool("doc.read", { id });
  const doc = await reader();
  const block = doc.blocks.find((b) => b.type === "boardBlock");
  const [a, b] = block.mindmap.outline.children;
  assert.equal(block.mindmap.view, "outline");
  assert.equal(a.children[0].note.done, true);
  const slice = await tool("doc.read", { id, mindmap: { blockId: block.id, topicId: a.id, depth: 0 } });
  assert.equal(slice.blocks.length, 1);
  assert.equal(slice.blocks[0].revision, block.revision);
  assert.equal(slice.blocks[0].mindmap.outline.id, a.id);
  assert.equal(slice.blocks[0].mindmap.outline.childCount, 1);
  assert.ok(!("markdown" in slice.blocks[0]));
  assert.ok(!JSON.stringify(slice).includes("可用性测试"));
  assert.ok((await mcp("doc.read", { id, mindmap: { topicId: a.id } })).isError);
  assert.ok((await mcp("doc.read", { id, mindmap: { depth: -1 } })).isError);
  assert.ok((await mcp("doc.read", { id, mindmap: {}, tasksOnly: true })).isError);
  const comment = await ok(`api/docs/${id}/comments`, { method: "POST", body: {
    blockId: block.id, elementId: a.id, quote: a.text, text: "还有哪些建议？",
  } });
  const request = {
    docId: id, blockId: block.id, expectedRevision: doc.revision, expectedBlockRevision: block.revision,
    mindmapOps: [
      { op: "update", id: a.id, patch: { text: "建议", note: { description: "新增反馈流水线", bold: true } } },
      { op: "moveTopic", id: a.children[0].id, parentId: b.id },
      { op: "addChild", parentId: a.id, text: "观察" },
      { op: "relate", id: a.id, targetId: b.id, label: "访谈建议", arrow: "both" },
    ],
  };
  const preview = await tool("block.preview", request);
  assert.equal(preview.status, "ready");
  assert.ok(!("markdown" in preview.current));
  assert.equal(preview.proposedMindmap.outline.children[0].text, "建议");
  assert.deepEqual(preview.proposedMindmap.relations, [{ from: a.id, to: b.id, label: "访谈建议", arrow: "both" }]);
  assert.equal((await reader()).revision, doc.revision);
  const result = await tool("block.update", request);
  assert.equal(result.results.length, 4);
  const current = await reader();
  assert.deepEqual(current.blocks.find((x) => x.id === block.id).mindmap.relations, preview.proposedMindmap.relations);
  const updated = current.blocks.find((x) => x.id === block.id).mindmap.outline;
  assert.equal(updated.children[0].id, a.id);
  assert.equal(updated.children[0].children[0].id, result.results[2].id);
  assert.equal(updated.children[1].children[0].id, a.children[0].id);
  assert.equal(updated.children[1].children[0].note.done, true);
  const { threads } = await ok(`api/docs/${id}/comments`);
  assert.ok(threads.some((thread) => thread.id === comment.id && thread.elementId === a.id));
  const resultHit = (await tool("doc.search", { query: "反馈流水线" })).hits.find((hit) => hit.blockId === block.id);
  assert.equal(resultHit.topicId, a.id);
  assert.equal(resultHit.snippet, "建议\n新增反馈流水线");
  const search = await ok("api/search?q=" + encodeURIComponent("可用性测试"));
  assert.equal(search.hits.find((hit) => hit.docId === id).topicId, a.children[0].id);
  const stale = await mcp("block.update", request);
  assert.equal(stale.structuredContent.error, "version_conflict");
  const failed = await mcp("block.update", {
    ...request, expectedRevision: current.revision, expectedBlockRevision: undefined,
    mindmapOps: [{ op: "delete", id: a.id }, { op: "moveTopic", id: b.id, parentId: b.id }],
  });
  assert.ok(failed.isError);
  assert.equal((await reader()).revision, current.revision);
});
