// 飞书对齐：扩展块 markdown、文档外观字段、打开/点赞、回收站、副本、附件。

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startLocalApp, stop } from "../../../app-sdk/test/local-app.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { schema } from "../src/shared/schema.js";
import { markdownToJson, jsonToMarkdown } from "../src/shared/markdown.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let child, base, dataDir;

const startServer = (dir) => startLocalApp(root, dir);

const json = (body, method = "POST") => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
const rest = async (path, init) => {
  const res = await fetch(`${base}/${path}`, init);
  assert.ok(res.ok, `${path} → ${res.status}`);
  return res.json();
};

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pac-docs-feishu-"));
  const s = await startServer(dataDir);
  child = s.child;
  base = s.base;
});
after(async () => {
  await stop(child);
  await rm(dataDir, { recursive: true, force: true });
});

// ---------- 飞书式扩展块：markdown 往返 ----------

test("公式 / 附件 / 分栏 / 日期 / @人 的 markdown", () => {
  const md = "行内 $E=mc^2$ 公式，价格 $5 和 $6 不是公式\n\n$$\n\\int_0^1 x\\,dx\n$$\n\n[📎 报告.pdf](api/assets/0123456789abcdef0123456789abcdef.pdf)\n";
  const json = markdownToJson(md);
  const types = json.content.map((n) => n.type);
  assert.deepEqual(types, ["paragraph", "mathBlock", "fileBlock"]);
  const inline = json.content[0].content.filter((n) => n.type === "mathInline");
  assert.equal(inline.length, 1);
  assert.equal(inline[0].attrs.latex, "E=mc^2");
  assert.ok(json.content[0].content.some((n) => n.type === "text" && n.text.includes("$5 和 $6")));
  assert.equal(json.content[1].attrs.latex, "\\int_0^1 x\\,dx");
  assert.equal(json.content[2].attrs.name, "报告.pdf");
  const back = jsonToMarkdown(json);
  assert.match(back, /\$E=mc\^2\$/);
  assert.match(back, /\$\$\n\\int_0\^1 x\\,dx\n\$\$/);
  assert.match(back, /\[📎 报告\.pdf\]\(api\/assets\//);

  const cols = {
    type: "doc",
    content: [
      {
        type: "columns",
        content: [
          { type: "column", content: [{ type: "paragraph", content: [{ type: "text", text: "左栏" }] }] },
          { type: "column", content: [{ type: "paragraph", content: [{ type: "text", text: "右栏" }] }] },
        ],
      },
      {
        type: "paragraph",
        attrs: { textAlign: "center", indent: 2 },
        content: [
          { type: "dateChip", attrs: { date: "2026-12-01" } },
          { type: "text", text: " " },
          { type: "userMention", attrs: { id: "u1", label: "小王" } },
        ],
      },
    ],
  };
  // schema 接受这些节点和属性
  const node = schema().nodeFromJSON(cols);
  assert.equal(node.child(1).attrs.textAlign, "center");
  assert.equal(node.child(1).attrs.indent, 2);
  const out = jsonToMarkdown(cols);
  // 分栏无损往返：每栏各自的内容和宽度都保留
  assert.match(out, /^:::columns\n::::column\{width="1"\}\n左栏\n::::\/column\n::::column\{width="1"\}\n右栏\n::::\/column\n:::\/columns$/m);
  const backCols = markdownToJson(out).content[0];
  assert.equal(backCols.type, "columns");
  assert.deepEqual(backCols.content.map((c) => c.content[0].content[0].text), ["左栏", "右栏"]);
  assert.match(out, /2026-12-01 @小王/);
});

test("画板 / 思维导图块的 markdown 无损往返", () => {
  const data = {
    children: [
      {
        id: "root",
        type: "mindmap",
        isRoot: true,
        layout: "right",
        data: { topic: { type: "paragraph", children: [{ text: "中心主题" }] } },
        children: [],
        points: [[80, 120]],
        width: 112,
        height: 47,
      },
    ],
    viewport: { zoom: 1, x: 0, y: 0 },
  };
  const doc = {
    type: "doc",
    content: [{ type: "boardBlock", attrs: { mode: "mindmap", height: 460, data } }],
  };
  const node = schema().nodeFromJSON(doc);
  assert.equal(node.child(0).type.name, "boardBlock");
  assert.equal(node.child(0).attrs.mode, "mindmap");
  const md = jsonToMarkdown(doc);
  assert.match(md, /^:::board\n[A-Za-z0-9+/=]+\n:::/);
  const round = markdownToJson(md);
  assert.equal(round.content[0].type, "boardBlock");
  assert.equal(round.content[0].attrs.mode, "mindmap");
  assert.deepEqual(round.content[0].attrs.data, data);
});

// ---------- 文档元数据：图标、封面、收藏、页面宽度 ----------

test("PATCH 图标、封面、收藏、宽版；null 清除；收藏不改修改时间", async () => {
  const meta = await rest("api/docs", json({ title: "外观" }));
  const a = await rest(`api/docs/${meta.id}`, json({ icon: "🚀", cover: "gradient:3", coverY: 40, width: "full" }, "PATCH"));
  assert.equal(a.icon, "🚀");
  assert.equal(a.cover, "gradient:3");
  assert.equal(a.coverY, 40);
  assert.equal(a.width, "full");
  const before = a.updatedAt;
  await new Promise((r) => setTimeout(r, 20));
  const b = await rest(`api/docs/${meta.id}`, json({ starred: true }, "PATCH"));
  assert.equal(b.starred, true);
  assert.equal(b.updatedAt, before, "收藏不算修改");
  const c = await rest(`api/docs/${meta.id}`, json({ icon: null, cover: null, width: null, starred: false }, "PATCH"));
  assert.equal(c.icon, undefined);
  assert.equal(c.cover, undefined);
  assert.equal(c.width, undefined);
  assert.equal(c.starred, undefined);
  const list = await rest("api/docs");
  assert.ok(list.docs.find((d) => d.id === meta.id));
});

test("打开记录与点赞", async () => {
  const meta = await rest("api/docs", json({ title: "点赞" }));
  const v = await rest(`api/docs/${meta.id}/visit`, json({}));
  assert.ok(v.viewedAt);
  const liked = await rest(`api/docs/${meta.id}/like`, json({ liked: true }));
  assert.equal(liked.likes.length, 1);
  const again = await rest(`api/docs/${meta.id}/like`, json({ liked: true }));
  assert.equal(again.likes.length, 1, "同一个人点两次只算一次");
  const un = await rest(`api/docs/${meta.id}/like`, json({ liked: false }));
  assert.equal(un.likes, undefined);
});

// ---------- 回收站 ----------

test("移到回收站：整组隐藏、可恢复；彻底删除", async () => {
  const parent = await rest("api/docs", json({ title: "回收父", markdown: "独一无二的柚子" }));
  const kid = await rest("api/docs", json({ title: "回收子", parentId: parent.id }));
  const t = await rest(`api/docs/${parent.id}/trash`, json({}));
  assert.deepEqual(t.trashed.sort(), [parent.id, kid.id].sort());

  const list = await rest("api/docs");
  assert.ok(!list.docs.some((d) => d.id === parent.id || d.id === kid.id), "树里看不到");
  const trash = await rest("api/trash");
  const row = trash.docs.find((d) => d.id === parent.id);
  assert.ok(row, "回收站里有父文档");
  assert.equal(row.descendants, 1);
  assert.ok(!trash.docs.some((d) => d.id === kid.id), "子文档不单独列出");
  const hits = await rest(`api/search?q=${encodeURIComponent("柚子")}`);
  assert.equal(hits.hits.length, 0, "搜索不到回收站里的文档");

  const r = await rest(`api/docs/${parent.id}/restore`, json({}));
  assert.deepEqual(r.restored.sort(), [parent.id, kid.id].sort());
  const list2 = await rest("api/docs");
  assert.equal(list2.docs.find((d) => d.id === kid.id).parentId, parent.id);

  // 子文档单独删 → 父文档再删 → 恢复子文档时父已不在树里，放回根目录
  await rest(`api/docs/${kid.id}/trash`, json({}));
  await rest(`api/docs/${parent.id}/trash`, json({}));
  await rest(`api/docs/${kid.id}/restore`, json({}));
  const list3 = await rest("api/docs");
  assert.equal(list3.docs.find((d) => d.id === kid.id).parentId, null);

  // 彻底删除
  await rest(`api/docs/${parent.id}`, { method: "DELETE" });
  const trash2 = await rest("api/trash");
  assert.ok(!trash2.docs.some((d) => d.id === parent.id));
});

// ---------- 创建副本 ----------

test("创建副本：内容、图标跟着走，评论不跟", async () => {
  const meta = await rest("api/docs", json({ title: "原文", markdown: "# 标题\n\n正文段落" }));
  await rest(`api/docs/${meta.id}`, json({ icon: "📌" }, "PATCH"));
  const read = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "doc.read", arguments: { id: meta.id } } }),
  }).then((r) => r.json());
  const blockId = read.result.structuredContent.blocks[1].id;
  await rest(`api/docs/${meta.id}/comments`, json({ blockId, text: "评论不复制", quote: "正文" }));

  const copy = await rest(`api/docs/${meta.id}/duplicate`, json({}));
  assert.equal(copy.title, "原文 副本");
  assert.equal(copy.icon, "📌");
  const md = await rest(`api/docs/${copy.id}/markdown`);
  assert.match(md.markdown, /# 标题/);
  assert.match(md.markdown, /正文段落/);
  const threads = await rest(`api/docs/${copy.id}/comments`);
  assert.equal(threads.threads.length, 0);
  // 块 id 重新分配
  const orig = read.result.structuredContent.blocks.map((b) => b.id);
  const copyRead = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "doc.read", arguments: { id: copy.id } } }),
  }).then((r) => r.json());
  for (const b of copyRead.result.structuredContent.blocks) assert.ok(!orig.includes(b.id));
});

// ---------- 附件上传 ----------

test("附件上传按原文件名的扩展名保存，可带下载名取回", async () => {
  const res = await fetch(`${base}/api/assets?name=${encodeURIComponent("季度报告.pdf")}`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: Buffer.from("%PDF-1.4 fake"),
  });
  const up = await res.json();
  assert.match(up.url, /\.pdf$/);
  assert.equal(up.size, 13);
  const got = await fetch(`${base}/${up.url}?download=${encodeURIComponent("季度报告.pdf")}`);
  assert.equal(got.headers.get("content-type"), "application/pdf");
  assert.match(got.headers.get("content-disposition"), /attachment/);
  assert.match(got.headers.get("content-security-policy"), /sandbox/);
});

test("会话通过 MCP 建文档：createdBy 记下 Harness（Claude Code）", async () => {
  const visitor = {
    kind: "thread",
    id: "t-claude",
    label: "会话",
    threadId: "t-claude",
    agent: { driver: "claudeAgent", instanceId: "claudeAgent" },
  };
  const header = JSON.stringify(visitor).replace(/[\u0080-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  const mcp = async (name, args) => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pac-visitor": header },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const out = await res.json();
    assert.ok(!out.error && !out.result?.isError, JSON.stringify(out));
    return out.result.structuredContent ?? JSON.parse(out.result.content[0].text);
  };
  const created = await mcp("doc.create", { title: "Agent 写的", markdown: "第一段" });
  const id = created.id ?? created.doc?.id;
  const meta = (await rest("api/docs")).docs?.find?.((d) => d.id === id) ?? (await rest(`api/docs/${id}`));
  assert.deepEqual(meta.createdBy?.agent, { driver: "claudeAgent", instanceId: "claudeAgent" });
  const { blocks, revision, commentsRevision } = await mcp("doc.read", { id });
  await mcp("comment.add", { docId: id, blockId: blocks[0].id, text: "看一下", expectedRevision: revision, expectedCommentsRevision: commentsRevision });
  const { threads } = await rest(`api/docs/${id}/comments`);
  assert.equal(threads[0].messages[0].author.agent.driver, "claudeAgent");
});

test("文件夹支持嵌套、移入移出与重命名，图标不改变文档类型", async () => {
  const root = await rest("api/docs", json({ title: "设计", isFolder: true }));
  const sub = await rest("api/docs", json({ title: "访谈", isFolder: true, parentId: root.id }));
  const doc = await rest("api/docs", json({ title: "客户笔记", markdown: "正文" }));
  const patch = (id, data) => rest(`api/docs/${id}`, json(data, "PATCH"));
  assert.equal(sub.parentId, root.id);
  assert.equal((await patch(sub.id, { title: "用户访谈" })).isFolder, true);
  await patch(doc.id, { parentId: sub.id, icon: "📁", isFolder: true });
  const list = (await rest("api/docs")).docs;
  assert.ok(list.find((d) => d.id === root.id).isFolder);
  const moved = list.find((d) => d.id === doc.id);
  assert.equal(moved.parentId, sub.id);
  assert.ok(!moved.isFolder);
  assert.equal((await patch(doc.id, { parentId: null })).parentId, null);
  for (const data of [{ title: " " }, { title: "目录", markdown: "正文" }, { title: "目录", content: [] }]) {
    const res = await fetch(`${base}/api/docs`, json({ ...data, isFolder: true }));
    assert.equal(res.status, 400);
  }
});
