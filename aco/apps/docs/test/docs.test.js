// 端到端：起真服务（临时数据目录+随机端口），覆盖 MCP 工具、块操作、
// 并发协同、持久化、旧数据迁移、资源上传、markdown 往返。

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startLocalApp, stop } from "../../../app-sdk/test/local-app.js";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { HocuspocusProvider } from "@hocuspocus/provider";
import mammoth from "mammoth";
import WebSocket from "ws";
import * as Y from "yjs";
import { yXmlFragmentToProseMirrorRootNode } from "y-prosemirror";

import { documentSelection } from "../src/client/agentSelection.js";
import { Collab } from "../src/server/collab.js";
import { DocsService } from "../src/server/docs.js";
import { DocStore } from "../src/server/store.js";
import { schema } from "../src/shared/schema.js";
import { findText, replaceText, sectionRange } from "../src/shared/blocks.js";
import { listTasks } from "../src/shared/tasks.js";
import { markdownToJson, jsonToMarkdown } from "../src/shared/markdown.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let child, base, dataDir, port;

const startServer = (dir) => startLocalApp(root, dir);

const owner = { kind: "user", id: "owner" };
async function call(name, args, visitor = owner) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(visitor ? { "x-pac-visitor": JSON.stringify(visitor) } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  return (await res.json()).result;
}
const ok = (r) => {
  assert.ok(!r.isError, JSON.stringify(r.structuredContent));
  return r.structuredContent;
};

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pac-docs-"));
  const s = await startServer(dataDir);
  child = s.child;
  base = s.base;
  port = new URL(base).port;
});
after(async () => {
  await stop(child);
  await rm(dataDir, { recursive: true, force: true });
});

// ---------- markdown 往返（共享层单测）----------

test("markdown 往返：所有语法结构", () => {
  const md = `# 标题一
## 标题二
### 标题三

正文 **粗体** *斜体* <u>下划线</u> ~~删除线~~ \`行内代码\` [链接](https://example.com) ==高亮==

- 无序
  - 嵌套
1. 有序
- [ ] 待办
- [x] 完成

> 引用

:::callout{emoji="💡" color="blue"}
提示内容
:::

---

\`\`\`js
const a = 1;
\`\`\`

| 列A | 列B |
|-----|-----|
| 1 | 2 |

![alt](api/assets/x.png)

[[doc:abc123|另一篇]]
`;
  const json = markdownToJson(md);
  const types = json.content.map((n) => n.type);
  for (const t of [
    "heading", "paragraph", "bulletList", "orderedList", "taskList",
    "blockquote", "callout", "horizontalRule", "codeBlock", "table",
    "image", "paragraph",
  ]) {
    assert.ok(types.includes(t), `缺少 ${t}`);
  }
  const back = jsonToMarkdown(json);
  for (const frag of [
    "# 标题一", "**粗体**", "*斜体*", "<u>下划线</u>", "~~删除线~~",
    "`行内代码`", "(https://example.com)", "==高亮==", "- [ ] 待办",
    "- [x] 完成", "> 引用", ":::callout", "💡", "---", "```js",
    "const a = 1;", "| 列A", "![alt](api/assets/x.png)", "[[doc:abc123",
  ]) {
    assert.ok(back.includes(frag), `往返丢失: ${frag}\n---\n${back}`);
  }
});

test("markdown 往返：合并单元格表格保留原始 HTML", () => {
  const md = `<table><tr><td colspan="2">合并</td></tr><tr><td>1</td><td>2</td></tr></table>`;
  const json = markdownToJson(md);
  assert.equal(json.content[0].type, "htmlBlock");
  const back = jsonToMarkdown(json);
  assert.ok(back.includes('colspan="2"'));
});

// ---------- MCP 基础 ----------

test("mcp initialize + tools/list", async () => {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {} },
    }),
  });
  const init = (await res.json()).result;
  assert.equal(init.serverInfo.name, "pac.docs");
  const list = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  });
  const tools = (await list.json()).result.tools;
  const names = tools.map((t) => t.name);
  const update = tools.find((t) => t.name === "block.update");
  assert.deepEqual(update._meta["pac/action"], {
    object: "document.block", effect: "write", version: "agent-required",
    versionFields: ["expectedRevision"], preview: "block.preview",
    receipt: ["docId", "revision", "blockIds"], undo: false,
  });
  assert.equal(tools.find((t) => t.name === "block.preview").annotations.readOnlyHint, true);
  for (const t of [
    "doc.list", "doc.search", "doc.outline", "doc.read", "doc.create",
    "doc.update", "doc.delete", "block.insert", "block.update",
    "block.delete", "block.move", "doc.replace_text", "doc.suggest_text", "doc.set_task",
  ]) {
    assert.ok(names.includes(t), `缺工具 ${t}`);
  }
});

test("doc.create + doc.read 分块", async () => {
  const meta = ok(await call("doc.create", { title: "测试文档", markdown: "# 你好\n\n第一段\n\n第二段" }));
  const read = ok(await call("doc.read", { id: meta.id }));
  assert.equal(read.title, "测试文档");
  assert.equal(read.total, 3);
  assert.equal(read.blocks[0].type, "heading");
  assert.ok(read.blocks.every((b) => b.id));
  const page = ok(await call("doc.read", { id: meta.id, offset: 1, limit: 1 }));
  assert.equal(page.blocks.length, 1);
  assert.equal(page.blocks[0].markdown, "第一段");
});

test("body revisions guard paginated reads, concurrent edits and stale restores", async () => {
  const { id } = ok(await call("doc.create", { title: "版本检查", markdown: "一\n\n二" }));
  const read = () => call("doc.read", { id }).then(ok);
  const first = await read();
  assert.match(first.revision, /^[a-f0-9]{64}$/);
  assert.equal(ok(await call("doc.read", { id, limit: 1 })).revision, first.revision);
  const edit = { docId: id, expectedRevision: first.revision };
  const writes = await Promise.all(["甲", "乙"].map((markdown) =>
    call("block.insert", { ...edit, markdown })));
  assert.equal(writes.filter((r) => !r.isError).length, 1);
  const current = await read();
  assert.notEqual(current.revision, first.revision);
  const blockId = first.blocks[0].id;
  for (const [tool, args] of [
    ["block.update", { blockId, markdown: "旧" }],
    ["block.move", { blockIds: [blockId], afterBlockId: "start" }],
    ["block.delete", { blockIds: [blockId] }],
    ["doc.replace_text", { find: "一", replace: "旧" }],
    ["history.restore", { seq: 1 }],
  ]) {
    const stale = await call(tool, { ...edit, ...args });
    assert.equal(stale.structuredContent.error, "version_conflict", tool);
    assert.equal(stale.structuredContent.details.revision, current.revision);
  }
  assert.deepEqual(await read(), current);
});

test("only a user can omit a read revision or delete a document tree", async () => {
  const { id } = ok(await call("doc.create", { title: "保护", markdown: "一\n\n二" }));
  const read = () => call("doc.read", { id }).then(ok);
  const first = await read();
  const blockId = first.blocks[0].id;
  const bot = { kind: "bot", id: "bot" };
  for (const visitor of [
    null, { kind: "invalid", id: "x" }, bot, { kind: "thread", id: "t" },
    { ...owner, agent: { driver: "codex" } }, { ...owner, botId: "bot" },
  ]) {
    const missing = await call("block.update", { docId: id, blockId, markdown: "x", visitor: owner }, visitor);
    assert.equal(missing.structuredContent.error, "version_required");
    assert.equal(missing.structuredContent.details.fallback, "draft");
  }
  for (const [name, args] of [
    ["block.insert", { markdown: "x" }],
    ["block.move", { blockIds: [blockId], afterBlockId: "start" }],
    ["block.delete", { blockIds: [blockId] }],
    ["doc.replace_text", { find: "一", replace: "x" }],
    ["history.restore", { seq: 1 }],
    ["doc.update", { id, title: "x", expectedRevision: first.revision }],
    ["comment.add", { blockId, text: "x", expectedRevision: first.revision }],
    ["comment.reply", { threadId: "x", text: "x" }],
    ["comment.resolve", { threadId: "x", expectedCommentsRevision: first.commentsRevision }],
  ]) {
    const result = await call(name, { docId: id, ...args }, bot);
    assert.equal(result.structuredContent.error, "version_required", name);
  }
  assert.equal((await call("doc.delete", { id }, bot)).structuredContent.error, "user_required");
  const rest = await fetch(`${base}/api/docs/${id}`, {
    method: "PATCH", headers: { "x-pac-visitor": JSON.stringify(bot) }, body: JSON.stringify({ title: "x" }),
  });
  assert.equal(rest.status, 403);
  assert.deepEqual(await read(), first);
  ok(await call("block.insert", { docId: id, markdown: "原有客户端" }));
  assert.equal((await read()).blocks.at(-1).markdown, "原有客户端");
});

test("metadata, body and comments guard the fields they change and return the committed revision", async () => {
  const bot = { kind: "bot", id: "reporter" };
  const { id } = ok(await call("doc.create", { title: "报告", markdown: "预算" }, bot));
  const read = () => call("doc.read", { id }).then(ok);
  const initial = await read();
  const names = await Promise.all(["甲", "乙"].map((title) => call("doc.update", {
    id, title, expectedMetaRevision: initial.metaRevision,
  }, bot)));
  assert.equal(names.filter((r) => !r.isError).length, 1);
  assert.equal(names.find((r) => r.isError).structuredContent.details.field, "metaRevision");
  const renamed = await read();
  assert.equal(renamed.revision, initial.revision);
  assert.equal(renamed.metaRevision, ok(names.find((r) => !r.isError)).metaRevision);
  const note = { docId: id, blockId: initial.blocks[0].id, text: "请复核",
    expectedRevision: initial.revision, expectedCommentsRevision: initial.commentsRevision };
  const added = ok(await call("comment.add", note, bot));
  assert.equal((await call("comment.add", note, bot)).structuredContent.error, "version_conflict");
  const comments = ok(await call("comment.list", { docId: id }));
  assert.equal(comments.threads.length, 1);
  assert.equal(comments.revision, added.revision);
  assert.equal(comments.commentsRevision, added.commentsRevision);
  const thread = { docId: id, threadId: added.id, expectedCommentsRevision: added.commentsRevision };
  const reply = ok(await call("comment.reply", { ...thread, text: "核对中" }, bot));
  const stale = await call("comment.resolve", { ...thread, expectedRevision: added.revision }, bot);
  assert.equal(stale.structuredContent.details.field, "commentsRevision");
  const resolved = ok(await call("comment.resolve", {
    ...thread, expectedCommentsRevision: reply.commentsRevision, expectedRevision: added.revision,
  }, bot));
  const current = await read();
  assert.equal(current.revision, resolved.revision);
  assert.equal(current.commentsRevision, resolved.commentsRevision);
  assert.equal(current.metaRevision, renamed.metaRevision);
});

test("failed metadata writes keep the original title and do not publish partial drafts", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pac-docs-metadata-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new DocStore(dir);
  await store.init();
  const docs = new DocsService(store, new Collab(store), { publish() {} });
  const initial = await docs.create({ title: "原题", markdown: "原文" }, owner);
  t.mock.method(store, "saveMeta", async () => { throw new Error("simulated disk full"); });
  const rename = { id: initial.id, title: "候选", expectedMetaRevision: initial.metaRevision };
  await assert.rejects(docs.update(rename, { kind: "thread", id: "t" }), /disk full/);
  await assert.rejects(docs.create({ title: "候选草稿", markdown: "未落盘" }, owner), /disk full/);
  const restarted = new DocStore(dir);
  await restarted.init();
  for (const records of [store, restarted]) {
    assert.deepEqual(records.list().map((doc) => doc.title), ["原题"]);
    assert.equal((await new Collab(records).pmDoc(initial.id)).textContent, "原文");
  }
});

test("a failed old-format migration keeps the source available for restart", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pac-docs-legacy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "docs"));
  await writeFile(join(dir, "docs", "prior.json"), JSON.stringify({ id: "prior", title: "历史", content: "保留原稿" }));
  const store = new DocStore(dir);
  await store.init();
  t.mock.method(store, "writeYdoc", async () => { throw new Error("simulated disk full"); });
  await assert.rejects(new Collab(store).runMigrations(), /disk full/);
  const restarted = new DocStore(dir);
  await restarted.init();
  const collab = new Collab(restarted);
  await collab.runMigrations();
  assert.equal((await collab.pmDoc("prior")).textContent, "保留原稿");
});

test("parallel moves cannot leave a circular parent chain", async () => {
  const a = ok(await call("doc.create", { title: "甲" }));
  const b = ok(await call("doc.create", { title: "乙" }));
  const move = (doc, parent) => call("doc.update", {
    id: doc.id, parentId: parent.id, expectedMetaRevision: doc.metaRevision,
  }, { kind: "bot", id: "agent" });
  const results = await Promise.all([move(a, b), move(b, a)]);
  assert.equal(results.filter((r) => !r.isError).length, 1);
  assert.equal(results.find((r) => r.isError).structuredContent.error, "cycle");
});

test("a failed persistence hook never acknowledges an in-memory change", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pac-docs-save-failure-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new DocStore(dir);
  await store.init();
  const collab = new Collab(store);
  const docs = new DocsService(store, collab, { publish() {} });
  const { id } = await docs.create({ title: "回执", markdown: "已保存" }, owner);
  const initial = await docs.readDoc(id);
  const writes = t.mock.method(store, "writeYdoc", async () => { throw new Error("simulated disk full"); });
  t.mock.method(console, "error", () => {});
  const edit = { docId: id, blockId: initial.blocks[0].id, markdown: "候选", expectedRevision: initial.revision };
  assert.equal((await docs.blockPreview(edit)).status, "ready");
  assert.equal(writes.mock.callCount(), 0);
  await assert.rejects(docs.blockUpdate(edit, owner), { code: "save_unconfirmed", data: { next: "review" } });
  assert.equal(writes.mock.callCount(), 1);
  const restarted = new Collab(store);
  assert.equal((await restarted.pmDoc(id)).textContent, "已保存");
});

test("block.insert / update / delete / move + block_not_found", async () => {
  const meta = ok(await call("doc.create", { title: "块", markdown: "一\n\n二\n\n三" }));
  const read = ok(await call("doc.read", { id: meta.id }));
  const [b1, b2, b3] = read.blocks.map((b) => b.id);

  const ins = ok(await call("block.insert", { docId: meta.id, markdown: "插入", afterBlockId: b1 }));
  const after = ok(await call("doc.read", { id: meta.id }));
  assert.equal(after.blocks[1].markdown, "插入");

  const up = ok(await call("block.update", { docId: meta.id, blockId: b2, markdown: "## 改成标题\n\n带段落" }));
  assert.equal(up.blockIds.length, 2);

  const mv = ok(await call("block.move", { docId: meta.id, blockIds: [b3], afterBlockId: "start" }));
  const read2 = ok(await call("doc.read", { id: meta.id }));
  assert.equal(read2.blocks[0].markdown, "三");

  const del = ok(await call("block.delete", { docId: meta.id, blockIds: [b3] }));
  const read3 = ok(await call("doc.read", { id: meta.id }));
  assert.ok(!read3.blocks.some((b) => b.id === b3));

  const missing = await call("block.update", { docId: meta.id, blockId: "nope", markdown: "x" });
  assert.equal(missing.isError, true);
  assert.equal(missing.structuredContent.error, "block_not_found");
});

test("Agent 划词修订只读指定范围，同句重复、跨格式、版本变化和批量部分失败都不会改错原文", async () => {
  const agent = { kind: "thread", id: "reviewer", label: "Review", agent: { driver: "codex", name: "Codex" } };
  const { id } = ok(await call("doc.create", { markdown: "申请试用，**申请试用**。\n\n第二段" }));
  const { revision: expectedRevision, blocks } = ok(await call("doc.read", { id }));
  const range = { from: 6, to: 10 };
  const read = (params) => call("doc.read", { id, range, ...params }, agent);
  assert.equal((await read()).structuredContent.error, "version_required");
  for (const params of [{ limit: 1 }, { offset: 0 }, { tasksOnly: true }]) {
    assert.equal((await read({ expectedRevision, ...params })).structuredContent.error, "invalid_args");
  }
  const selected = ok(await read({ expectedRevision }));
  assert.equal(selected.selection.text, "申请试用");
  assert.deepEqual(selected.selection.spans, [{ ...range, blockId: blocks[0].id, text: "申请试用", canSuggest: true }]);
  assert.equal(selected.blocks.length, 1);
  assert.equal(selected.blocks[0].markdown, undefined);
  const edit = { ...range, original: "申请试用", replace: "确认名额" };
  const submit = (edits, revision = expectedRevision) =>
    call("doc.suggest_text", { docId: id, expectedRevision: revision, edits }, agent);
  assert.equal((await submit([edit], "")).structuredContent.error, "version_required");
  for (const bad of [
    [edit, { from: 1, to: 3, original: "错误", replace: "修改" }],
    [edit, edit],
    [{ from: 5, to: 7, original: "，申", replace: "。" }],
    [{ ...edit, to: 9999 }],
  ]) assert.equal((await submit(bad)).structuredContent.error, "invalid_args");
  assert.equal(ok(await read({ expectedRevision })).revision, expectedRevision);
  const saved = ok(await submit([edit]));
  assert.deepEqual(saved.blockIds, [blocks[0].id]);
  assert.equal(saved.suggestionIds.length, 1);
  assert.equal((await submit([edit])).structuredContent.error, "version_conflict");
  assert.equal((await read({ expectedRevision })).structuredContent.error, "version_conflict");
  assert.equal((await submit([edit], saved.revision)).structuredContent.error, "invalid_args");
  const overwrite = await call("doc.replace_text", { docId: id, find: "申请试用", replace: "覆盖", all: true, expectedRevision: saved.revision }, agent);
  assert.equal(overwrite.structuredContent.error, "invalid_args");
  const pending = ok(await call("doc.read", { id }));
  assert.equal(pending.revision, saved.revision);
  assert.equal(pending.blocks[0].pendingTextSuggestions, true);
  assert.equal(pending.blocks[0].markdown, blocks[0].markdown);
  const exported = ok(await call("doc.export", { docId: id, format: "markdown" }));
  const word = ok(await call("doc.export", { docId: id, format: "docx" }));
  const { value } = await mammoth.extractRawText({ buffer: Buffer.from(word.base64, "base64") });
  const download = await fetch(`${base}/api/docs/${id}/export?format=markdown`, {
    headers: { "x-pac-visitor": JSON.stringify(owner) },
  });
  assert.equal(download.status, 200);
  for (const text of [exported.markdown, await download.text(), value]) {
    assert.doesNotMatch(text, /确认名额/);
    assert.equal(text.match(/申请试用/g)?.length, 2);
  }
  const res = await fetch(`${base}/api/docs/${id}/blocks/${blocks[0].id}`);
  const { node } = await res.json();
  assert.deepEqual(node.content.map((n) => n.text), ["申请试用，", "申请试用", "确认名额", "。"]);
  for (const [index, kind] of [[1, "suggestDelete"], [2, "suggestInsert"]]) {
    const marks = node.content[index].marks;
    assert.ok(marks.some((m) => m.type === "bold"));
    const mark = marks.find((m) => m.type === kind);
    assert.equal(mark.attrs.id, saved.suggestionIds[0]);
    assert.equal(mark.attrs.by, "Codex");
  }
});

test("分享前分别检查待审文字的原文和建议，连续的号码不会拼在一起漏检", async () => {
  const { id } = ok(await call("doc.create", { markdown: "联系 13800138000。" }));
  const { revision } = ok(await call("doc.read", { id }));
  ok(await call("doc.suggest_text", {
    docId: id, expectedRevision: revision,
    edits: [{ from: 4, to: 15, original: "13800138000", replace: "13900139000" }],
  }));
  const res = await fetch(`${base}/api/docs/${id}/sensitive`, { headers: { "x-pac-visitor": JSON.stringify(owner) } });
  assert.equal(res.status, 200);
  const { items } = await res.json();
  assert.deepEqual(items, [{ kind: "phone", label: "手机号", count: 2, samples: ["138****8000", "139****9000"] }]);
  const current = ok(await call("doc.read", { id }));
  assert.equal(current.blocks[0].markdown, "联系 13800138000。");
});

test("选区不截断 emoji，不跨行内代码写入，可以按原始位置一次建议多处不等长的修订", async () => {
  const { id } = ok(await call("doc.create", { markdown: "甲😃乙 `代码` 丙" }));
  const { revision: expectedRevision } = ok(await call("doc.read", { id }));
  const read = (from, to) => call("doc.read", { id, range: { from, to }, expectedRevision });
  assert.equal((await read(2, 3)).structuredContent.error, "invalid_args");
  assert.equal((await read(3, 4)).structuredContent.error, "invalid_args");
  const { spans, text } = ok(await read(1, 10)).selection;
  assert.equal(text, "甲😃乙 代码 丙");
  assert.deepEqual(spans.map((s) => s.canSuggest), [true, false, true]);
  const submit = (edits) => call("doc.suggest_text", { docId: id, edits, expectedRevision });
  assert.equal((await submit([{ from: 6, to: 8, original: "代码", replace: "禁止" }])).structuredContent.error, "invalid_args");
  const result = ok(await submit([
    { from: 1, to: 2, original: "甲", replace: "开始" },
    { from: 9, to: 10, original: "丙", replace: "" },
  ]));
  assert.equal(new Set(result.suggestionIds).size, 2);
  const revised = ok(await call("doc.read", { id, expectedRevision: result.revision, range: { from: 1, to: 12 } }));
  assert.equal(revised.selection.text, "甲开始😃乙 代码 丙");
  assert.ok(revised.selection.spans.filter((s) => ["甲", "开始", "丙"].includes(s.text)).every((s) => !s.canSuggest));
});

test("章节复制和提问共享标题边界，包含子章节，排除前言、同级标题和跨节选区", () => {
  const doc = schema().nodeFromJSON(markdownToJson("前言\n\n# 甲\n\n引言\n\n### 乙\n\n内文\n\n## 丙\n\n# 丁"));
  const offsets = [];
  doc.forEach((_, pos) => offsets.push(pos));
  assert.equal(sectionRange(doc, 1), null);
  assert.deepEqual(sectionRange(doc, offsets[1]), { from: offsets[1], to: offsets[6] });
  assert.deepEqual(sectionRange(doc, offsets[4] + 1), { from: offsets[3], to: offsets[5] });
  assert.equal(sectionRange(doc, offsets[4] + 1, offsets[5] + 1), null);
  assert.deepEqual(sectionRange(doc, offsets[6]), { from: offsets[6], to: doc.content.size });
});

test("查找和替换跨行内格式，遵守选区、段落、表格与胶囊边界，使用字面文字", () => {
  const pm = schema();
  const doc = pm.nodeFromJSON(markdownToJson("**Ab**cd Abcd\n\n下段\n\n| 左 | 右 |\n| --- | --- |\n| 东 | 西 |"));
  assert.deepEqual(findText(doc, "abcd", false), [{ from: 1, to: 5 }, { from: 6, to: 10 }]);
  assert.deepEqual(findText(doc, "Abcd", true, { from: 2, to: 10 }), [{ from: 6, to: 10 }]);
  for (const query of ["cd下", "左右", "东西", "ab.*", "a[b"]) {
    assert.equal(findText(doc, query, false).length, 0);
  }
  const out = replaceText(doc, "Abcd", "<b>$1</b>", { all: true });
  assert.equal(out.count, 2);
  assert.equal(out.doc.firstChild.textContent, "<b>$1</b> <b>$1</b>");
  assert.equal(out.doc.firstChild.firstChild.marks[0].type.name, "bold");
  assert.ok(out.doc.lastChild.eq(doc.lastChild));
  const chip = pm.node("doc", null, [pm.node("paragraph", null, [
    pm.text("İa"), pm.node("dateChip", { date: "2030-03-04" }), pm.text("aX"),
  ])]);
  assert.deepEqual(findText(chip, "a", false), [{ from: 2, to: 3 }, { from: 4, to: 5 }]);
  assert.equal(replaceText(chip, "aa", "X").count, 0);
});

test("文档任务按 ID 区分重名、嵌套和跨章节任务，只改指定任务的状态并校验版本", async () => {
  const agent = { kind: "thread", id: "checklist" };
  const { id } = ok(await call("doc.create", {
    markdown: "# 本周\n\n无关内容\n\n- [ ] 起草**方案**\n  - [x] 核对\n- [ ] 核对\n\n## 下周\n\n- [ ] 核对",
  }));
  const read = () => call("doc.read", { id, tasksOnly: true }, agent).then(ok);
  const { tasks, blocks, revision } = await read();
  assert.equal(blocks.length, 2);
  assert.ok(blocks.every((b) => !("markdown" in b)));
  assert.deepEqual(tasks.map((t) => [t.title, t.done, t.section]), [
    ["起草方案", false, "本周"], ["核对", true, "本周"], ["核对", false, "本周"], ["核对", false, "下周"],
  ]);
  assert.equal(new Set(tasks.map((t) => t.taskId)).size, 4);
  assert.equal(tasks[0].blockId, tasks[1].blockId);
  const set = (taskId, done, expectedRevision) => call("doc.set_task", { docId: id, taskId, done, expectedRevision }, agent);
  assert.equal((await set(tasks[2].taskId, true, "")).structuredContent.error, "version_required");
  assert.equal((await set(blocks[0].id, true, revision)).structuredContent.error, "invalid_args");
  const changed = ok(await set(tasks[2].taskId, true, revision));
  assert.equal(changed.blockId, blocks[0].id);
  assert.equal(changed.done, true);
  assert.equal((await set(tasks[1].taskId, false, revision)).structuredContent.error, "version_conflict");
  const after = await read();
  assert.deepEqual(after.tasks, tasks.map((task, i) => i === 2 ? { ...task, done: true } : task));
  assert.equal(after.revision, changed.revision);
  assert.equal(ok(await set(tasks[2].taskId, true, changed.revision)).revision, changed.revision);
  assert.equal(ok(await set(tasks[2].taskId, false, changed.revision)).revision, revision);
});

test("待审任务在 Agent 读取时保留原名，不能直接标为完成", async () => {
  const { id } = ok(await call("doc.create", { markdown: "- [ ] 更新计划" }));
  const read = () => call("doc.read", { id, tasksOnly: true }).then(ok);
  const { revision, tasks: [task] } = await read();
  const saved = ok(await call("doc.suggest_text", {
    docId: id, expectedRevision: revision, edits: [{ from: 3, to: 7, original: "更新计划", replace: "确认新计划" }],
  }));
  const result = await call("doc.set_task", {
    docId: id, taskId: task.taskId, done: true, expectedRevision: saved.revision,
  });
  assert.equal(result.structuredContent.error, "invalid_args");
  const pending = await read();
  assert.equal(pending.revision, saved.revision);
  assert.deepEqual(pending.tasks, [{ ...task, pending: true }]);
});

test("任务首段只取第一个负责人和最后一个日期，保留其余提及、日期与待审原文", () => {
  const pm = schema();
  const item = pm.node("taskItem", null, [pm.node("paragraph", null, [
    pm.text("原文", [pm.mark("suggestDelete", { id: "s1" })]),
    pm.text("改写", [pm.mark("suggestInsert", { id: "s1" })]),
    pm.node("userMention", { id: "owner", label: "小林" }),
    pm.text(" 请"), pm.node("userMention", { id: "other", label: "小吴" }),
    pm.text("对照"), pm.node("dateChip", { date: "2030-04-01" }), pm.text("的记录"),
    pm.node("dateChip", { date: "2030-05-06" }),
  ])]);
  const [{ task }] = listTasks(pm.node("doc", null, [pm.node("taskList", null, [item])]));
  assert.deepEqual(task.owner, { id: "owner", label: "小林" });
  assert.equal(task.due, "2030-05-06");
  assert.equal(task.pending, true);
  assert.equal(task.title, "原文 请@小吴对照2030-04-01的记录");
});

test("doc.replace_text", async () => {
  const meta = ok(await call("doc.create", { title: "替换", markdown: "苹果和苹果\n\n**苹果**加粗" }));
  const one = ok(await call("doc.replace_text", { docId: meta.id, find: "苹果", replace: "梨" }));
  assert.equal(one.count, 1);
  const all = ok(await call("doc.replace_text", { docId: meta.id, find: "苹果", replace: "梨", all: true }));
  assert.equal(all.count, 2);
  const read = ok(await call("doc.read", { id: meta.id }));
  assert.match(read.blocks[0].markdown, /梨和梨/);
  assert.match(read.blocks[1].markdown, /\*\*梨\*\*/);
});

test("doc.update：改名、移动、拒绝成环", async () => {
  const parent = ok(await call("doc.create", { title: "父" }));
  const child = ok(await call("doc.create", { title: "子", parentId: parent.id }));
  const count = async () => ok(await call("doc.list", {})).docs.find((d) => d.id === parent.id).children;
  assert.equal(await count(), 1);
  assert.deepEqual(ok(await call("doc.list", { parentId: parent.id })).docs.map((d) => d.id), [child.id]);
  const bad = await call("doc.update", { id: parent.id, parentId: child.id });
  assert.equal(bad.isError, true);
  const renamed = ok(await call("doc.update", { id: child.id, title: "子改名" }));
  assert.equal(renamed.title, "子改名");
  const moved = ok(await call("doc.update", { id: child.id, parentId: null }));
  assert.equal(moved.parentId, null);
  assert.equal(await count(), 0);
  const notFound = await call("doc.update", { id: "nope", title: "x" });
  assert.equal(notFound.structuredContent.error, "not_found");
});

test("doc.delete 级联删除", async () => {
  const parent = ok(await call("doc.create", { title: "要删的父" }));
  const child = ok(await call("doc.create", { title: "要删的子", parentId: parent.id }));
  const res = ok(await call("doc.delete", { id: parent.id }));
  assert.ok(res.removed.includes(child.id));
  const gone = await call("doc.read", { id: child.id });
  assert.equal(gone.structuredContent.error, "not_found");
});

test("doc.search + doc.outline", async () => {
  const meta = ok(await call("doc.create", { title: "搜索目标", markdown: "# 章节A\n\n独特的词葡萄\n\n# 章节B\n\n别的" }));
  const hits = ok(await call("doc.search", { query: "葡萄" }));
  assert.ok(hits.hits.length >= 1);
  assert.equal(hits.hits[0].docId, meta.id);
  assert.ok(hits.hits[0].blockId);
  const byTitle = ok(await call("doc.search", { query: "搜索目标" }));
  assert.ok(byTitle.hits.some((h) => h.docId === meta.id));
  const outline = ok(await call("doc.outline", { id: meta.id }));
  assert.deepEqual(outline.outline.map((o) => o.text), ["章节A", "章节B"]);
});

// ---------- 并发协同 ----------

test("并发：Yjs 客户端在线时 MCP 写入两边都在", async () => {
  const meta = ok(await call("doc.create", { title: "并发", markdown: "服务端初始" }));
  const provider = new HocuspocusProvider({
    url: `ws://127.0.0.1:${port}/collab`,
    name: meta.id,
    WebSocketPolyfill: WebSocket,
  });
  try {
    await new Promise((res, rej) => {
      provider.on("synced", res);
      setTimeout(() => rej(new Error("sync 超时")), 8000);
    });
    const frag = provider.document.getXmlFragment("default");
    const text = () => yXmlFragmentToProseMirrorRootNode(frag, schema()).textContent;

    const original = ok(await call("doc.read", { id: meta.id }));
    assert.deepEqual(await documentSelection(provider, 1, 1), {
      kind: "document-blocks", ids: [original.blocks[0].id], revision: original.revision,
    });
    assert.equal(await documentSelection({ isSynced: true, unsyncedChanges: 1 }, 1, 1), null);
    assert.equal(await documentSelection({ isSynced: false }, 1, 1), null);

    // 客户端本地改
    frag.doc.transact(() => {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("data-block-id", "client-block");
      p.insert(0, [new Y.XmlText("客户端输入")]);
      frag.insert(frag.length, [p]);
    });
    await new Promise((r) => setTimeout(r, 300));

    // MCP 同时写
    await call("block.insert", { docId: meta.id, markdown: "agent 插入" });
    await new Promise((r) => setTimeout(r, 800));

    const merged = text();
    assert.match(merged, /客户端输入/);
    assert.match(merged, /agent 插入/);
    // 服务端也读到两边
    const read = ok(await call("doc.read", { id: meta.id }));
    const all = read.blocks.map((b) => b.markdown).join("\n");
    assert.match(all, /客户端输入/);
    assert.match(all, /agent 插入/);
  } finally {
    provider.destroy();
  }
});

// ---------- 持久化 + 迁移 ----------

test("重启后文档还在", async () => {
  const meta = ok(await call("doc.create", { title: "持久", markdown: "重启前的内容" }));
  await stop(child);
  const s = await startServer(dataDir);
  child = s.child;
  base = s.base;
  port = new URL(base).port;
  const read = ok(await call("doc.read", { id: meta.id }));
  assert.match(read.blocks[0].markdown, /重启前的内容/);
});

test("旧版 mock 数据迁移成 Yjs 文档", async () => {
  await stop(child);
  const dir = await mkdtemp(join(tmpdir(), "pac-docs-legacy-"));
  await mkdir(join(dir, "docs"), { recursive: true });
  await writeFile(
    join(dir, "docs", "legacy1.json"),
    JSON.stringify({ id: "legacy1", title: "旧文档", content: "# 旧标题\n\n旧内容 **粗体**", version: 3 }),
  );
  const s = await startServer(dir);
  try {
    const oldBase = base;
    base = s.base;
    const read = ok(await call("doc.read", { id: "legacy1" }));
    assert.equal(read.title, "旧文档");
    assert.match(read.blocks.map((b) => b.markdown).join("\n"), /旧内容 \*\*粗体\*\*/);
    // 元数据不再含 content
    const list = ok(await call("doc.list", {}));
    const meta = list.docs.find((d) => d.id === "legacy1");
    assert.ok(!("content" in meta));
    base = oldBase;
    await stop(s.child);
  } finally {
    await rm(dir, { recursive: true, force: true });
    // 重启主服务供后续用例
    const s2 = await startServer(dataDir);
    child = s2.child;
    base = s2.base;
    port = new URL(base).port;
  }
});

// ---------- REST + 资源 ----------

test("REST 文档接口 + SSE", async () => {
  const res = await fetch(`${base}/api/docs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "REST 建的" }) });
  const meta = await res.json();
  assert.ok(meta.id);
  const list = await (await fetch(`${base}/api/docs`)).json();
  assert.ok(list.docs.some((d) => d.id === meta.id));
  const patched = await fetch(`${base}/api/docs/${meta.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "改名" }) });
  assert.equal((await patched.json()).title, "改名");
});

test("图片上传 + GET", async () => {
  const png = Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001080600000000000000", "hex");
  const res = await fetch(`${base}/api/assets`, {
    method: "POST",
    headers: { "content-type": "image/png" },
    body: png,
  });
  const { url } = await res.json();
  assert.match(url, /^api\/assets\/[a-f0-9]{32}\.png$/);
  const got = await fetch(`${base}/${url}`);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), png);
});
