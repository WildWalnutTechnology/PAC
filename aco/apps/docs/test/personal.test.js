// 第二批飞书文档功能：同步块的块读写、局部模板、日程/OKR/信息收集/同步块的 markdown 往返、
// 修订标记、私有评论、关注与通知。

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startLocalApp, stop } from "../../../app-sdk/test/local-app.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { schema } from "../src/shared/schema.js";
import { markdownToJson, jsonToMarkdown } from "../src/shared/markdown.js";
import { Personal } from "../src/server/personal.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let child, base, dataDir;

const A = { kind: "user", id: "alice", label: "Alice" };
const B = { kind: "user", id: "bob", label: "Bob" };
const C = { kind: "user", id: "carol", label: "Carol" };

const call = async (path, { method = "GET", body, as = A } = {}) => {
  const res = await fetch(`${base}/${path}`, {
    method,
    headers: { "content-type": "application/json", "x-pac-visitor": JSON.stringify(as) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
};
const ok = async (path, opts) => {
  const r = await call(path, opts);
  assert.ok(r.status < 300, `${path} → ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pac-docs-personal-"));
  const s = await startLocalApp(root, dataDir);
  child = s.child;
  base = s.base;
});
after(async () => {
  await stop(child);
  await rm(dataDir, { recursive: true, force: true });
});

const strip = ({ "block-id": _, ...rest } = {}) => rest;

test("日程 / OKR / 信息收集 / 同步块 markdown 无损往返", () => {
  const doc = {
    type: "doc",
    content: [
      { type: "eventBlock", attrs: { title: "周会", start: "2026-12-14T02:00:00.000Z", end: "2026-12-14T03:00:00.000Z", allDay: false, location: "3F \"大\"会议室", attendees: [{ id: "u1", label: "小王" }], note: "带电脑\n准备周报" } },
      { type: "okrBlock", attrs: { period: "2026 Q4", owner: "小王", objectives: [{ id: "o1", text: "提升留存", krs: [{ id: "k1", text: "次留 40%", progress: 60 }] }] } },
      { type: "formBlock", attrs: { title: "报名", description: "", questions: [{ id: "q1", type: "radio", title: "口味", required: true, options: ["辣", "不辣"] }], responses: [{ id: "r1", by: { id: "u1", label: "小王" }, at: "2026-12-01T00:00:00.000Z", values: { q1: "辣" } }], closed: false, anonymous: true } },
      { type: "syncedBlock", attrs: { docId: "abc", blockId: "b-1", title: "源文档" } },
    ],
  };
  schema().nodeFromJSON(doc);
  const md = jsonToMarkdown(doc);
  for (const d of ["event", "okr", "form", "synced"]) assert.match(md, new RegExp(`^::${d}\\{`, "m"));
  const back = markdownToJson(md);
  assert.deepEqual(back.content.map((n) => n.type), doc.content.map((n) => n.type));
  for (let i = 0; i < doc.content.length; i++) {
    const want = Object.fromEntries(Object.entries(doc.content[i].attrs).filter(([, v]) => v !== "" && v !== null));
    assert.deepEqual(strip(back.content[i].attrs), want, doc.content[i].type);
  }
  assert.equal(jsonToMarkdown(back), md);
});

test("修订标记在 markdown 里只留文字", () => {
  const mark = (type) => ({ type, attrs: { id: "s1", byId: "bob", by: "Bob", at: "2026-12-01T00:00:00.000Z" } });
  const doc = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "今天" },
          { type: "text", text: "下雨", marks: [mark("suggestDelete")] },
          { type: "text", text: "晴天", marks: [mark("suggestInsert")] },
        ],
      },
    ],
  };
  const node = schema().nodeFromJSON(doc);
  // 增删两种修订能同时出现在一段里（excludes 为空）
  assert.equal(node.firstChild.childCount, 3);
  assert.equal(jsonToMarkdown(doc).trim(), "今天下雨晴天");
});

test("同步块：列出块、读取、按版本写回", async () => {
  const meta = await ok("api/docs", { method: "POST", body: { title: "源", markdown: "第一段\n\n第二段" } });
  const { blocks } = await ok(`api/docs/${meta.id}/blocks`);
  assert.equal(blocks.length, 2);
  const target = blocks[1];
  const got = await ok(`api/docs/${meta.id}/blocks/${target.id}`);
  assert.equal(got.node.type, "paragraph");
  assert.ok(got.blockRevision);
  const node = { ...got.node, content: [{ type: "text", text: "改过的第二段" }] };
  const put = await ok(`api/docs/${meta.id}/blocks/${target.id}`, { method: "PUT", body: { node, expectedBlockRevision: got.blockRevision } });
  assert.notEqual(put.blockRevision, got.blockRevision);
  const md = await ok(`api/docs/${meta.id}/markdown`);
  assert.match(md.markdown, /改过的第二段/);
  // 旧版本写回被拒绝
  const stale = await call(`api/docs/${meta.id}/blocks/${target.id}`, { method: "PUT", body: { node, expectedBlockRevision: got.blockRevision } });
  assert.ok(stale.status >= 400, `stale write → ${stale.status}`);
  assert.equal((await call(`api/docs/${meta.id}/blocks/nope`)).status, 404);
});

test("局部模板：保存、列出、删除，块 id 和评论被清掉", async () => {
  const content = [
    { type: "heading", attrs: { level: 2, "block-id": "h1" }, content: [{ type: "text", text: "周报" }] },
    { type: "paragraph", attrs: { "block-id": "p1" }, content: [{ type: "text", text: "本周", marks: [{ type: "comment", attrs: { threadId: "t1" } }] }] },
  ];
  const saved = await ok("api/snippets", { method: "POST", body: { name: "周报模板", content } });
  const { snippets } = await ok("api/snippets");
  const s = snippets.find((x) => x.id === saved.id);
  assert.equal(s.name, "周报模板");
  assert.equal(s.content[0].attrs["block-id"], null);
  assert.equal(s.content[1].content[0].marks, undefined);
  assert.equal((await call("api/snippets", { method: "POST", body: { name: "", content } })).status, 400);
  await ok(`api/snippets/${saved.id}`, { method: "DELETE" });
  assert.ok(!(await ok("api/snippets")).snippets.some((x) => x.id === saved.id));
});

test("私有评论只有自己看得到", async () => {
  const meta = await ok("api/docs", { method: "POST", body: { title: "私评", markdown: "需要斟酌的一句话" } });
  const { blocks } = await ok(`api/docs/${meta.id}/blocks`);
  const t = await ok(`api/docs/${meta.id}/private-comments`, { method: "POST", body: { blockId: blocks[0].id, quote: "斟酌", text: "回头再改" } });
  assert.ok(t.id.startsWith("p-"));
  assert.equal(t.private, true);
  assert.equal((await ok(`api/docs/${meta.id}/private-comments`)).threads.length, 1);
  assert.equal((await ok(`api/docs/${meta.id}/private-comments`, { as: B })).threads.length, 0);
  // 不进协同文档的评论列表
  assert.equal((await ok(`api/docs/${meta.id}/comments`)).threads.length, 0);
  // 别人改不了
  assert.equal((await call(`api/docs/${meta.id}/private-comments/${t.id}`, { method: "PATCH", body: { resolved: true }, as: B })).status, 404);
  const replied = await ok(`api/docs/${meta.id}/private-comments/${t.id}`, { method: "PATCH", body: { reply: "改好了" } });
  assert.equal(replied.messages.length, 2);
  const resolved = await ok(`api/docs/${meta.id}/private-comments/${t.id}`, { method: "PATCH", body: { resolved: true } });
  assert.equal(resolved.resolved, true);
  await ok(`api/docs/${meta.id}/private-comments/${t.id}`, { method: "DELETE" });
  assert.equal((await ok(`api/docs/${meta.id}/private-comments`)).threads.length, 0);
});

test("关注与通知：创建者默认关注，评论通知关注者和被 @ 的人，不通知自己", async () => {
  const meta = await ok("api/docs", { method: "POST", body: { title: "周报", markdown: "内容" } });
  assert.equal((await ok(`api/docs/${meta.id}/follow`)).following, true);
  assert.equal((await ok(`api/docs/${meta.id}/follow`, { as: B })).following, false);
  await ok(`api/docs/${meta.id}/follow`, { method: "PUT", body: { following: true }, as: B });
  assert.equal((await ok(`api/docs/${meta.id}/follow`, { as: B })).following, true);

  const before = (await ok("api/notifications", { as: C })).unread;
  await ok(`api/docs/${meta.id}/notify`, { method: "POST", body: { text: "@Carol 看下数据", quote: "内容", mentions: ["carol"] }, as: B });
  const a = await ok("api/notifications");
  assert.equal(a.items[0].type, "comment");
  assert.equal(a.items[0].docId, meta.id);
  assert.equal(a.items[0].by.id, "bob");
  const c = await ok("api/notifications", { as: C });
  assert.equal(c.unread, before + 1);
  assert.equal(c.items[0].type, "mention");
  // 评论人自己不收
  assert.ok(!(await ok("api/notifications", { as: B })).items.some((n) => n.docId === meta.id));
  // 按文档过滤、标记已读
  assert.ok((await ok(`api/notifications?docId=${meta.id}`)).items.every((n) => n.docId === meta.id));
  assert.equal((await ok("api/notifications/read", { method: "POST", body: {} })).unread, 0);

  // 取消关注后不再收到
  await ok(`api/docs/${meta.id}/follow`, { method: "PUT", body: { following: false } });
  assert.equal((await ok(`api/docs/${meta.id}/follow`)).following, false);
  await ok(`api/docs/${meta.id}/notify`, { method: "POST", body: { text: "再看看" }, as: B });
  assert.equal((await ok("api/notifications")).unread, 0);
  assert.equal((await call("api/docs/nope/follow")).status, 404);
});

test("文档更新通知：连续编辑合成一条", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pac-docs-personal-unit-"));
  try {
    let now = Date.parse("2026-12-01T00:00:00Z");
    const p = new Personal(dir, { now: () => now });
    const meta = { id: "d1", title: "周报", createdBy: A };
    await p.docUpdated("d1", meta, B);
    now += 60_000;
    await p.docUpdated("d1", meta, C);
    let a = await p.notes(A);
    assert.equal(a.items.length, 1);
    assert.equal(a.items[0].count, 2);
    assert.equal(a.items[0].by.id, "carol");
    // 自己改的不通知自己
    await p.docUpdated("d1", meta, A);
    assert.equal((await p.notes(A)).items[0].count, 2);
    // 超过合并窗口另起一条
    now += 31 * 60_000;
    await p.docUpdated("d1", meta, B);
    a = await p.notes(A);
    assert.equal(a.items.length, 2);
    // 落盘后重新读取
    const p2 = new Personal(dir);
    assert.equal((await p2.notes(A)).items.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
