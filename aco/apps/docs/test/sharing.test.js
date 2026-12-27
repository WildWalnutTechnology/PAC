// 协作者与分享：飞书「云文档和文件夹协作者介绍」「添加用户组为协作者」「分享云文档」「链接分享」「分享文件夹」
// 「对外分享」「加密分享」「停止分享」「云文档移动后，协作者、链接分享和权限设置改变」「申请移动云文档」。

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { HocuspocusProvider } from "@hocuspocus/provider";
import WebSocket from "ws";
import * as Y from "yjs";
import { startLocalApp, stop } from "../../../app-sdk/test/local-app.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let child, base, dataDir;

const A = { kind: "user", id: "alice", label: "Alice" };
const B = { kind: "user", id: "bob", label: "Bob" };
const C = { kind: "user", id: "carol", label: "Carol" };

const call = async (path, { method = "GET", body, as = A, raw } = {}) => {
  const res = await fetch(`${base}/${path}`, {
    method,
    headers: { ...domain("ready"), "content-type": raw ? "image/png" : "application/json", "x-pac-visitor": JSON.stringify(as) },
    ...(raw ? { body: raw } : body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data, text };
};
const ok = async (path, opts) => {
  const r = await call(path, opts);
  assert.ok(r.status < 300, `${path} → ${r.status} ${r.text.slice(0, 200)}`);
  return r.data;
};
const newDoc = (title, as = A, extra = {}) => ok("api/docs", { method: "POST", body: { title, markdown: "正文内容", ...extra }, as });

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pac-docs-sharing-"));
  // Exercise HTML bootstrapping even when the production bundle hasn't been built.
  const dist = join(dataDir, "dist");
  await mkdir(dist);
  await copyFile(join(root, "index.html"), join(dist, "index.html"));
  const previous = process.env.PAC_DOCS_DIST;
  try {
    process.env.PAC_DOCS_DIST = dist;
    ({ child, base } = await startLocalApp(root, dataDir));
  } finally {
    if (previous === undefined) delete process.env.PAC_DOCS_DIST;
    else process.env.PAC_DOCS_DIST = previous;
  }
});
after(async () => {
  await stop(child);
  await rm(dataDir, { recursive: true, force: true });
});

const G = { kind: "guest", id: "guest-1", label: "Guest" };
const ids = async (as) => (await ok("api/docs", { as })).docs.map((d) => d.id);

test("首屏只确认可见的目标文档，标题不能跳出 JSON 数据块", async () => {
  const title = "首屏 </script><script>alert(1)</script> $&";
  const doc = await newDoc(title);
  await ok(`api/docs/${doc.id}/share`, { method: "PUT", body: { link: "closed" } });
  const path = `?pac_target=${doc.id}`;
  const page = await call(path);
  const block = page.text.match(/<script type="application\/json" id="pac-opening-doc">(.*?)<\/script>/s);
  assert.equal(JSON.parse(block[1]).doc.title, title);
  assert.ok(!page.text.includes("<script>alert(1)"));
  // PAC 内链接可以指到某一块
  assert.ok((await call(`?pac_target=${encodeURIComponent(`${doc.id}#block-b1`)}`)).text.includes("pac-opening-doc"));
  for (const as of [B, G]) assert.ok(!(await call(path, { as })).text.includes("pac-opening-doc"));
  await ok(`api/docs/${doc.id}/trash`, { method: "POST", body: {} });
  assert.ok(!(await call(path)).text.includes("pac-opening-doc"));
});

test("默认：组织内获得链接的人可编辑；关闭链接后只有协作者能访问，角色逐级生效", async () => {
  const doc = await newDoc("项目计划");
  let v = await ok(`api/docs/${doc.id}/share`, { as: B });
  assert.equal(v.role, "edit");
  assert.equal(v.link.link, "org");
  assert.equal(v.link.default, true);
  // 非管理者不能改分享设置
  assert.equal((await call(`api/docs/${doc.id}/share`, { method: "PUT", body: { link: "closed" }, as: B })).status, 403);
  v = await ok(`api/docs/${doc.id}/share`, { method: "PUT", body: { link: "closed" } });
  assert.equal(v.link.link, "closed");
  assert.equal(v.role, "manage");
  assert.ok(!(await ids(B)).includes(doc.id), "关闭后 Bob 的文档列表里没有");
  assert.equal((await call(`api/docs/${doc.id}`, { as: B })).status, 403);
  assert.equal((await call(`api/docs/${doc.id}/markdown`, { as: B })).status, 403);
  const denied = await ok(`api/docs/${doc.id}/share`, { as: B });
  assert.equal(denied.role, null);
  assert.equal(denied.owner.id, "alice");
  // 搜索也搜不到
  assert.ok(!(await ok(`api/search?q=${encodeURIComponent("项目计划")}`, { as: B })).hits.some((h) => h.docId === doc.id));
  // 加 Bob 为可阅读
  v = await ok(`api/docs/${doc.id}/members`, { method: "POST", body: { add: [{ kind: "user", id: "bob", label: "Bob", role: "view" }] } });
  assert.deepEqual(v.members.map((m) => [m.id, m.role]), [["bob", "view"]]);
  assert.ok((await ids(B)).includes(doc.id));
  assert.equal((await call(`api/docs/${doc.id}/markdown`, { as: B })).status, 200);
  assert.equal((await call(`api/docs/${doc.id}`, { method: "PATCH", body: { title: "改标题" }, as: B })).status, 403, "可阅读不能改");
  // 可阅读的人可以评论（服务端代写）
  const { blocks } = await ok(`api/docs/${doc.id}/blocks`);
  const t = await ok(`api/docs/${doc.id}/comments`, { method: "POST", body: { blockId: blocks[0].id, text: "读者的评论", quote: "正文" }, as: B });
  await ok(`api/docs/${doc.id}/comments`, { method: "POST", body: { blockId: "__doc__", text: "全文评论" }, as: B });
  await ok(`api/docs/${doc.id}/comments/${t.id}/reply`, { method: "POST", body: { text: "回复" }, as: B });
  const threads = (await ok(`api/docs/${doc.id}/comments`)).threads;
  assert.ok(threads.some((x) => x.blockId === "__doc__" && x.messages[0].text === "全文评论"));
  // 升为可编辑
  await ok(`api/docs/${doc.id}/members`, { method: "POST", body: { update: [{ kind: "user", id: "bob", role: "edit" }] } });
  await ok(`api/docs/${doc.id}`, { method: "PATCH", body: { title: "改标题" }, as: B });
  // 可编辑不能删除、不能管理协作者
  assert.equal((await call(`api/docs/${doc.id}/trash`, { method: "POST", body: {}, as: B })).status, 403);
  assert.equal((await call(`api/docs/${doc.id}/members`, { method: "POST", body: { add: [{ id: "carol", role: "view" }] }, as: B })).status, 403);
  // 可管理可以
  await ok(`api/docs/${doc.id}/members`, { method: "POST", body: { update: [{ kind: "user", id: "bob", role: "manage" }] } });
  v = await ok(`api/docs/${doc.id}/members`, { method: "POST", body: { add: [{ id: "carol", label: "Carol", role: "view" }] }, as: B });
  assert.equal(v.members.length, 2);
  // 被加为协作者的人收到通知
  const notes = (await ok("api/notifications", { as: C })).items;
  assert.ok(notes.some((n) => n.type === "share" && n.docId === doc.id && n.role === "view"));
  // 移除
  v = await ok(`api/docs/${doc.id}/members`, { method: "POST", body: { remove: [{ kind: "user", id: "carol" }] } });
  assert.deepEqual(v.members.map((m) => m.id), ["bob"]);
});

test("用户组作为协作者：组员获得权限，组员变化即时生效，删组收回", async () => {
  const doc = await newDoc("组内资料");
  await ok(`api/docs/${doc.id}/share`, { method: "PUT", body: { link: "closed" } });
  const g = await ok("api/groups", { method: "POST", body: { name: "设计组", members: [{ id: "bob", label: "Bob" }] } });
  assert.equal((await call("api/groups", { method: "POST", body: { name: "设计组" } })).status, 409);
  const v = await ok(`api/docs/${doc.id}/members`, { method: "POST", body: { add: [{ kind: "group", id: g.id, role: "edit" }] } });
  assert.equal(v.members[0].label, "设计组");
  assert.equal(v.members[0].groupSize, 1);
  assert.equal((await ok(`api/docs/${doc.id}/share`, { as: B })).role, "edit");
  assert.equal((await ok(`api/docs/${doc.id}/share`, { as: C })).role, null);
  // 只有创建者能改组
  assert.equal((await call(`api/groups/${g.id}`, { method: "PUT", body: { name: "x" }, as: B })).status, 403);
  await ok(`api/groups/${g.id}`, { method: "PUT", body: { name: "设计中心", members: [{ id: "bob", label: "Bob" }, { id: "carol", label: "Carol" }] } });
  assert.equal((await ok(`api/docs/${doc.id}/share`, { as: C })).role, "edit");
  assert.equal((await ok(`api/docs/${doc.id}/share`)).members[0].label, "设计中心", "组名跟着改");
  const cands = await ok("api/share/candidates");
  assert.ok(cands.groups.some((x) => x.id === g.id && x.size === 2 && x.mine));
  await ok(`api/groups/${g.id}`, { method: "DELETE" });
  assert.equal((await ok(`api/docs/${doc.id}/share`, { as: C })).role, null);
  assert.equal((await ok(`api/docs/${doc.id}/share`)).members.length, 0);
});

test("分享文件夹：子文档继承协作者和链接设置；移动后继承关系跟着变；申请移动", async () => {
  const folder = await newDoc("市场部");
  const other = await newDoc("公开区");
  const child = await newDoc("活动方案", A, { parentId: folder.id });
  await ok(`api/docs/${folder.id}/share`, { method: "PUT", body: { link: "closed" } });
  await ok(`api/docs/${folder.id}/members`, { method: "POST", body: { add: [{ id: "bob", label: "Bob", role: "view" }] } });
  let v = await ok(`api/docs/${child.id}/share`);
  assert.equal(v.link.link, "closed");
  assert.equal(v.link.inherited, true);
  assert.equal(v.link.fromTitle, "市场部");
  assert.deepEqual(v.members.map((m) => [m.id, m.inherited, m.fromTitle]), [["bob", true, "市场部"]]);
  assert.equal((await ok(`api/docs/${child.id}/share`, { as: B })).role, "view");
  assert.equal((await ok(`api/docs/${child.id}/share`, { as: C })).role, null);
  // 子文档自己加的协作者取更高角色
  await ok(`api/docs/${child.id}/members`, { method: "POST", body: { add: [{ id: "bob", label: "Bob", role: "edit" }] } });
  assert.equal((await ok(`api/docs/${child.id}/share`, { as: B })).role, "edit");
  // 移动到「公开区」：不再继承市场部的设置（Carol 按默认链接分享可以访问）
  await ok(`api/docs/${child.id}`, { method: "PATCH", body: { parentId: other.id } });
  v = await ok(`api/docs/${child.id}/share`, { as: C });
  assert.equal(v.role, "edit");
  assert.equal(v.link.link, "org");
  // 只有可编辑的人不能移动，可以申请
  const r = await call(`api/docs/${child.id}`, { method: "PATCH", body: { parentId: null }, as: C });
  assert.equal(r.status, 403);
  assert.equal(r.data.details?.move, true);
  const req = await ok(`api/docs/${child.id}/request`, { method: "POST", body: { move: null }, as: C });
  assert.equal(req.sent, true);
  const n = (await ok("api/notifications")).items.find((x) => x.type === "request" && x.perm === "move:root");
  assert.ok(n);
  await ok(`api/requests/${n.id}`, { method: "POST", body: { approve: true } });
  assert.equal((await ok(`api/docs/${child.id}`)).parentId ?? null, null, "所有者同意后已移动");
  assert.ok((await ok("api/notifications", { as: C })).items.some((x) => x.type === "granted" && x.perm === "move:root"));
});

test("对外分享与加密分享：组织外访客要密码，密码错误被拒，解锁后可读；停止分享", async () => {
  const doc = await newDoc("对外公告");
  assert.equal((await ok(`api/docs/${doc.id}/share`, { as: G })).role, null, "默认组织外的人不能访问");
  let v = await ok(`api/docs/${doc.id}/share`, { method: "PUT", body: { link: "anyone", role: "view", password: true } });
  assert.equal(v.link.link, "anyone");
  assert.match(v.link.password, /^[0-9A-F]{6}$/);
  const pw = v.link.password;
  // 密码不进元数据
  const list = (await ok("api/docs")).docs.find((d) => d.id === doc.id);
  assert.deepEqual(list.share, { link: "anyone", role: "view", hasPassword: true });
  assert.ok(!JSON.stringify(await ok("api/docs", { as: B })).includes(pw));
  assert.equal((await ok(`api/docs/${doc.id}/share`, { as: B })).link.password, undefined, "非管理者看不到密码");
  // 组织内的人不用密码
  assert.equal((await ok(`api/docs/${doc.id}/share`, { as: B })).role, "view");
  v = await ok(`api/docs/${doc.id}/share`, { as: G });
  assert.equal(v.role, null);
  assert.equal(v.needsPassword, true);
  assert.equal((await call(`api/docs/${doc.id}/markdown`, { as: G })).status, 403);
  assert.equal((await call(`api/docs/${doc.id}/unlock`, { method: "POST", body: { password: "WRONG1" }, as: G })).status, 403);
  v = await ok(`api/docs/${doc.id}/unlock`, { method: "POST", body: { password: pw.toLowerCase() }, as: G });
  assert.equal(v.role, "view");
  assert.equal((await call(`api/docs/${doc.id}/markdown`, { as: G })).status, 200);
  assert.equal((await call(`api/docs/${doc.id}`, { method: "PATCH", body: { title: "x" }, as: G })).status, 403);
  // 换密码后要重新输入
  v = await ok(`api/docs/${doc.id}/share`, { method: "PUT", body: { password: true } });
  assert.notEqual(v.link.password, pw);
  assert.equal((await ok(`api/docs/${doc.id}/share`, { as: G })).role, null);
  // 关掉密码：任何拿到链接的人可读
  await ok(`api/docs/${doc.id}/share`, { method: "PUT", body: { password: null } });
  assert.equal((await ok(`api/docs/${doc.id}/share`, { as: G })).role, "view");
  // 停止分享
  await ok(`api/docs/${doc.id}/members`, { method: "POST", body: { add: [{ id: "bob", label: "Bob", role: "edit" }] } });
  v = await ok(`api/docs/${doc.id}/share/stop`, { method: "POST", body: {} });
  assert.equal(v.link.link, "closed");
  assert.equal(v.members.length, 0);
  assert.equal((await ok(`api/docs/${doc.id}/share`, { as: G })).role, null);
  assert.equal((await ok(`api/docs/${doc.id}/share`, { as: B })).role, null);
  assert.equal((await ok(`api/docs/${doc.id}/share`)).role, "manage", "所有者仍可访问");
});

test("申请阅读 / 编辑权限：所有者同意后加为协作者", async () => {
  const doc = await newDoc("保密方案");
  await ok(`api/docs/${doc.id}/share`, { method: "PUT", body: { link: "closed" } });
  const r = await ok(`api/docs/${doc.id}/request`, { method: "POST", body: { role: "edit", text: "需要补充数据" }, as: C });
  assert.equal(r.sent, true);
  const n = (await ok("api/notifications")).items.find((x) => x.type === "request" && x.perm === "role:edit" && x.docId === doc.id);
  assert.equal(n.text, "需要补充数据");
  await ok(`api/requests/${n.id}`, { method: "POST", body: { approve: true } });
  assert.equal((await ok(`api/docs/${doc.id}/share`, { as: C })).role, "edit");
  assert.ok((await ids(C)).includes(doc.id));
});

// 以某个访问者的身份连上协同，和浏览器走同一条路。
function connectDoc(id, as) {
  class Socket extends WebSocket {
    constructor(u, p) {
      super(u, p, { headers: { "x-pac-visitor": JSON.stringify(as) } });
    }
  }
  const ydoc = new Y.Doc();
  const provider = new HocuspocusProvider({ url: `${base.replace(/^http/, "ws")}/collab`, name: id, document: ydoc, WebSocketPolyfill: Socket });
  const wait = (events) => new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error("timeout")), 6000);
    for (const [event, value] of Object.entries(events)) provider.on(event, () => { clearTimeout(timer); res(value); });
  });
  return { ydoc, provider, wait, synced: wait({ synced: "synced", authenticationFailed: "denied" }) };
}
// 绕过界面，直接改本地文档。
function forceWrite(ydoc, text) {
  const frag = ydoc.getXmlFragment("default");
  assert.ok(frag.length > 0);
  ydoc.transact(() => {
    const p = new Y.XmlElement("paragraph");
    const t = new Y.XmlText();
    t.insert(0, text);
    p.insert(0, [t]);
    frag.insert(frag.length, [p]);
  });
}

test("历史记录和版本差异仅可编辑者能读，按预览时的正文版本还原", async () => {
  const { id } = await newDoc("历史权限");
  const path = `api/docs/${id}`;
  await ok(path + "/share", { method: "PUT", body: { link: "org", role: "view" } });
  const { seq } = await ok(path + "/history", { method: "POST", body: { name: "公示前" } });
  const diff = `/diff?from=current&against=${seq}`;
  for (const suffix of ["/history", "/history/" + seq, diff]) {
    assert.equal((await call(path + suffix, { as: B })).status, 403);
  }
  await ok(path + "/members", { method: "POST", body: { add: [{ id: "bob", label: "Bob", role: "edit" }] } });
  const { currentRevision } = await ok(path + diff, { as: B });
  assert.match(currentRevision, /^[0-9a-f]{64}$/);
  const { blocks } = await ok(path + "/blocks");
  await ok(path + "/comments", { method: "POST", body: { blockId: blocks[0].id, quote: "正文", text: "新批注" } });
  const restore = (expectedRevision) => call(path + "/history/" + seq + "/restore", {
    method: "POST", body: { expectedRevision }, as: B,
  });
  assert.equal((await restore(currentRevision)).status, 409);
  assert.equal((await restore((await ok(path + diff, { as: B })).currentRevision)).status, 200);
});

test("只读协作者可以回复，但失去评论权限后不能再处理公开讨论", async () => {
  const { id } = await newDoc("评论权限");
  const path = `api/docs/${id}`;
  await ok(path + "/share", { method: "PUT", body: { link: "org", role: "view" } });
  const thread = await ok(path + "/comments", { method: "POST", body: { blockId: "__doc__", text: "问题" } });
  const url = path + "/comments/" + thread.id;
  await ok(url + "/reply", { method: "POST", body: { text: "第一条回复" }, as: B });
  await ok(path + "/settings", { method: "PUT", body: { perms: { comment: "owner" } } });
  for (const action of ["resolve", "reply", "react"]) {
    const r = await call(url + "/" + action, { method: "POST", body: { text: "新内容", resolved: true }, as: B });
    assert.equal(r.status, 403, action);
  }
  const [after] = (await ok(path + "/comments")).threads;
  assert.equal(after.resolved, false);
  assert.equal(after.messages.length, 2);
});

test("讨论并发回复和表情互不覆盖，作者可撤下自己的消息，通知不发给无权阅读的人", async () => {
  const { id } = await newDoc("并发评论");
  const path = `api/docs/${id}`;
  await ok(path + "/share", { method: "PUT", body: { link: "org", role: "view" } });
  const t = await ok(path + "/comments", { method: "POST", body: { blockId: "__doc__", text: "征求意见" }, as: B });
  const act = (op, body, as) => ok(path + "/comments/" + t.id + "/" + op, { method: "POST", body, as });
  const current = async () => (await ok(path + "/comments")).threads[0];
  const messageId = t.messages[0].id;
  const react = (as, active) => act("react", { messageId, emoji: "👍", active }, as);
  const notes = async (as) => (await ok(`api/notifications?docId=${id}`, { as })).items.filter((n) => n.threadId === t.id);
  const [{ message }] = await Promise.all([
    act("reply", { text: "回复一" }, C), act("reply", { text: "@Bob 回复二", mentions: [B.id] }, A),
    react(C, true), react(A, true),
  ]);
  await react(C, true);
  const thread = await current();
  assert.equal(thread.messages.length, 3);
  assert.deepEqual(thread.messages[0].reactions["👍"].map((u) => u.id).sort(), [A.id, C.id]);
  assert.equal((await notes(B)).filter((n) => n.type === "reaction").length, 2);
  assert.equal((await notes(B)).filter((n) => n.type === "mention").length, 1);
  await react(C, false);
  assert.deepEqual((await current()).messages[0].reactions["👍"].map((u) => u.id), [A.id]);
  const remove = (messageId, as) => call(path + "/comments/" + t.id + "/remove", { method: "POST", body: { messageId }, as });
  assert.equal((await remove(messageId, C)).status, 403);
  assert.equal((await remove(message.id, C)).status, 200);
  assert.equal((await current()).messages.length, 2);
  await ok(path + "/share", { method: "PUT", body: { link: "closed" } });
  const count = (await notes(B)).length;
  assert.equal(count, 0, "收回阅读权限后，旧通知也不再返回评论摘录");
  await act("reply", { text: "@Bob 仅限内部", mentions: [B.id] }, A);
  assert.equal((await notes(B)).length, count);
  assert.equal((await remove(messageId, A)).status, 200);
});

test("评论订阅和正文更新可独立设置，回复和表情不会额外触发正文更新通知", async () => {
  const { id } = await newDoc("讨论提醒");
  const path = "api/docs/" + id;
  await ok(path + "/share", { method: "PUT", body: { link: "org", role: "view" } });
  const set = (as, body) => ok(path + "/follow", { method: "PUT", body, as });
  const notes = async (as) => (await ok("api/notifications?docId=" + id, { as })).items;
  const add = (text, as, mentions) => ok(path + "/comments", { method: "POST", body: { blockId: "__doc__", text, mentions }, as });
  const state = await set(B, { comments: "all" });
  assert.equal(state.following, false);
  assert.equal(state.comments, "all");
  await set(C, { following: true });
  assert.equal((await set(C, { comments: "involved" })).following, true);
  const t = await add("请反馈", A);
  assert.deepEqual((await notes(B)).map((n) => n.type), ["comment"]);
  assert.deepEqual(await notes(C), []);
  await ok(path + "/comments/" + t.id + "/reply", { method: "POST", body: { text: "已确认" }, as: B });
  await ok(path + "/comments/" + t.id + "/react", { method: "POST", body: { messageId: t.messages[0].id, emoji: "👍", active: true }, as: B });
  assert.deepEqual((await notes(A)).map((n) => n.type), ["reaction", "comment"]);
  assert.deepEqual(await notes(C), []);
  await add("@Carol 复核", A, [C.id]);
  assert.deepEqual((await notes(C)).map((n) => n.type), ["mention"]);
  await set(B, { comments: "inherit" });
  await add("另一条讨论", C);
  assert.equal((await notes(B)).length, 2);
  assert.equal((await call(path + "/follow", { method: "PUT", body: { comments: "invalid" }, as: B })).status, 400);
});

test("还原正文不复活已删除的评论锚点，也不改变其他讨论当前的解决状态", async () => {
  const { id } = await newDoc("历史评论");
  const path = "api/docs/" + id;
  const { blocks: [block] } = await ok(path + "/blocks");
  const add = (quote) => ok(path + "/comments", { method: "POST", body: { blockId: block.id, quote, text: "复核" } });
  const a = await add("正文");
  const b = await add("内容");
  const snapshot = await ok(path + "/history", { method: "POST", body: { name: "双锚点" } });
  await ok(path + "/comments/" + a.id + "/remove", { method: "POST", body: { messageId: a.messages[0].id } });
  await ok(path + "/comments/" + b.id + "/resolve", { method: "POST", body: { resolved: true } });
  const { revision } = await ok(path + "/comments");
  const restored = await ok(path + "/history/" + snapshot.seq + "/restore", { method: "POST", body: { expectedRevision: revision } });
  const { node } = await ok(path + "/blocks/" + block.id);
  const marks = node.content.flatMap((n) => n.marks || []).filter((m) => m.type === "comment");
  assert.deepEqual(marks.map((m) => [m.attrs.threadId, m.attrs.resolved]), [[b.id, true]]);
  assert.equal(restored.revision, (await ok(path + "/comments")).revision);
});

test("同步块的编辑、转为副本与 Word 导出都遵循源文档的当前权限", async () => {
  const { default: JSZip } = await import("jszip");
  const { id } = await newDoc("报告源", A, { markdown: "本周的试点范围" });
  const source = "api/docs/" + id;
  const { blocks: [block] } = await ok(source + "/blocks");
  const blockPath = source + "/blocks/" + block.id;
  const target = await newDoc("共享的摘录", B);
  const path = "api/docs/" + target.id;
  const { blocks: [ref] } = await ok(path + "/blocks", { as: B });
  const dest = path + "/blocks/" + ref.id;
  const { blockRevision } = await ok(dest, { as: B });
  const node = { type: "syncedBlock", attrs: { docId: id, blockId: block.id } };
  await ok(dest, { method: "PUT", body: { node, expectedBlockRevision: blockRevision }, as: B });
  const word = async (as) => {
    const res = await fetch(base + "/" + path + "/export?format=docx", { headers: { "x-pac-visitor": JSON.stringify(as) } });
    assert.equal(res.status, 200);
    const zip = await JSZip.loadAsync(await res.arrayBuffer());
    return zip.file("word/document.xml").async("string");
  };
  await ok(source + "/share", { method: "PUT", body: { link: "closed" } });
  assert.equal((await call(blockPath, { as: B })).status, 403);
  assert.doesNotMatch(await word(B), /本周的试点范围/);
  await ok(source + "/share", { method: "PUT", body: { link: "org", role: "view" } });
  await ok(source + "/settings", { method: "PUT", body: { perms: { export: "owner", copy: "owner" } } });
  const view = await ok(blockPath, { as: B });
  assert.equal(view.editable, false);
  assert.equal(view.canCopy, false);
  assert.doesNotMatch(await word(B), /本周的试点范围/);
  assert.match(await word(A), /本周的试点范围/);
  await ok(source + "/settings", { method: "PUT", body: { perms: { export: "all", copy: "all" } } });
  await ok(source + "/share", { method: "PUT", body: { link: "org", role: "edit" } });
  const edit = await ok(blockPath, { as: B });
  assert.equal(edit.editable, true);
  assert.equal(edit.canCopy, true);
  assert.match(await word(B), /本周的试点范围/);
  const update = (expectedBlockRevision) => call(blockPath, { method: "PUT", as: B, body: {
    node: { ...edit.node, content: [{ type: "text", text: "缩小试点范围" }] }, expectedBlockRevision,
  } });
  assert.equal((await update()).status, 428);
  const receipt = await update(edit.blockRevision);
  assert.equal(receipt.status, 200);
  assert.equal(receipt.data.editable, true);
  assert.equal((await update(edit.blockRevision)).status, 409);
  assert.match(await word(B), /缩小试点范围/);
});

test("同一浏览器切换用户或访客后，首页缓存与事件频道各自隔离", async () => {
  const channel = async (as) => (await call("", { as })).text.match(/name="pac-docs-viewer" content="([^"]+)"/)?.[1];
  const first = await channel(A);
  assert.ok(first);
  assert.equal(await channel({ ...A, label: "Renamed" }), first);
  assert.notEqual(await channel(B), first);
  assert.notEqual(await channel({ ...G, id: A.id }), first);
});

test("实时事件按当前权限分发，通知只提醒收件人刷新，不通过广播发送评论正文", async () => {
  const { id } = await newDoc("局部刷新");
  const path = "api/docs/" + id;
  await ok(path + "/share", { method: "PUT", body: { link: "closed" } });
  await ok(path + "/members", { method: "POST", body: { add: [{ ...B, role: "edit" }] } });
  const stream = async (as) => {
    const result = await fetch(base + "/api/events", {
      headers: { "x-pac-visitor": JSON.stringify(as) }, signal: AbortSignal.timeout(6000),
    });
    const reader = result.body.getReader();
    return async () => {
      let data = "";
      try {
        // 最后的 tree 事件充当分界，免去按固定时间判断是否收到了通知。
        while (!data.includes("event: tree")) {
          const item = await reader.read();
          if (item.done) break;
          data += Buffer.from(item.value).toString();
        }
        return data;
      } finally {
        await reader.cancel();
      }
    };
  };
  const streams = await Promise.all([A, B, C, G].map(stream));
  const { blocks: [block] } = await ok(path + "/blocks");
  const endpoint = path + "/blocks/" + block.id;
  const { node, blockRevision } = await ok(endpoint);
  node.content[0].text = "更新进度";
  await ok(endpoint, { method: "PUT", body: { node, expectedBlockRevision: blockRevision }, as: B });
  await ok(path + "/comments", { method: "POST", body: { blockId: "__doc__", text: "单独提醒", mentions: [A.id] }, as: B });
  await ok("api/notifications", { as: A });
  await newDoc("事件分界");
  const [owner, editor, other, guest] = await Promise.all(streams.map((read) => read()));
  for (const data of [other, guest]) {
    assert.ok(!data.includes(id), "不能泄露未共享文档的编辑事件");
    assert.doesNotMatch(data, /event: (agent-edit|inbox)/);
  }
  assert.match(owner, /event: inbox/);
  assert.doesNotMatch(owner, /单独提醒/);
  assert.doesNotMatch(editor, /event: inbox/);
  for (const data of [owner, editor]) assert.match(data, /event: agent-edit/);
});

test("私有讨论不会通过同名的组织外身份、通知或公开评论列表返回", async () => {
  const { id } = await newDoc("个人标记");
  const path = "api/docs/" + id;
  await ok(path + "/share", { method: "PUT", body: { link: "anyone", role: "view" } });
  const { blocks: [block] } = await ok(path + "/blocks");
  const note = await ok(path + "/private-comments", { method: "POST", body: { blockId: block.id, text: "仅供自己复核", quote: "正文" } });
  assert.equal((await ok(path + "/private-comments")).threads[0].id, note.id);
  const outsider = { ...G, id: A.id };
  for (const as of [B, G, outsider]) {
    assert.deepEqual((await ok(path + "/private-comments", { as })).threads, []);
    assert.deepEqual((await ok(path + "/comments", { as })).threads, []);
  }
  assert.deepEqual(await ok("api/notifications", { as: outsider }), { items: [], unread: 0 });
});

test("图文评论支持纯图回复与归一化框选，读图按当前文档与公开讨论校验", async () => {
  const { id } = await newDoc("图文讨论");
  const path = "api/docs/" + id;
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const boxes = [{ x: 0.2, y: 0.3, w: 0.4, h: 0.25 }];
  const send = async (body, { thread, as = B, marks = boxes, bytes = png, count = 1 } = {}) => {
    const form = new FormData();
    form.set("comment", JSON.stringify({ ...body, boxes: Array(count).fill(marks) }));
    for (let i = 0; i < count; i++) form.append("image", new Blob([bytes], { type: "image/png" }), "原图.png");
    return fetch(base + "/" + path + "/comments" + (thread ? "/" + thread + "/reply" : ""), {
      method: "POST", body: form, headers: { "x-pac-visitor": JSON.stringify(as) },
    });
  };
  const body = { blockId: "__doc__", text: "请看标注的位置" };
  await ok(path + "/share", { method: "PUT", body: { link: "org", role: "view" } });
  assert.equal((await send(body, { bytes: Buffer.from("<svg/>") })).status, 400);
  assert.equal((await send(body, { marks: [{ x: 0.9, y: 0, w: 0.4, h: 1 }] })).status, 400);
  assert.equal((await send(body, { count: 5 })).status, 400);
  assert.equal((await send(body, { as: G })).status, 403);
  assert.equal((await ok(path + "/comments")).threads.length, 0);
  const res = await send(body);
  assert.equal(res.status, 200);
  const thread = await res.json();
  const image = thread.messages[0].images[0];
  assert.deepEqual(image.boxes, boxes);
  const src = path + "/comments/images/" + image.id;
  const load = (as) => fetch(base + "/" + src, { headers: { "x-pac-visitor": JSON.stringify(as) } });
  const preview = await load(C);
  assert.match(preview.headers.get("content-type"), /image\/png/);
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), png);
  assert.equal((await load(G)).status, 403);
  const reply = await send({ text: "" }, { thread: thread.id, as: C });
  assert.equal(reply.status, 200);
  const { message } = await reply.json();
  assert.equal(message.images.length, 1);
  assert.equal((await call(path + "/comments", { method: "POST", body: { ...body, images: [image] } })).status, 400);
  await ok(path + "/share", { method: "PUT", body: { link: "anyone", role: "view" } });
  assert.equal((await load(G)).status, 200);
  await ok(path + "/share", { method: "PUT", body: { link: "closed" } });
  assert.equal((await load(B)).status, 403);
  await ok(path + "/comments/" + thread.id + "/remove", { method: "POST", body: { messageId: thread.messages[0].id } });
  assert.equal((await load(A)).status, 404);
});

test("实时连接：可阅读的连接是只读的（改动被服务端丢弃），无权访问的连不上", async () => {
  const doc = await newDoc("只读连接");
  await ok(`api/docs/${doc.id}/share`, { method: "PUT", body: { link: "closed" } });
  await ok(`api/docs/${doc.id}/members`, { method: "POST", body: { add: [{ id: "bob", label: "Bob", role: "view" }] } });
  const connect = (as) => connectDoc(doc.id, as);
  const bob = connect(B);
  assert.equal(await bob.synced, "synced");
  forceWrite(bob.ydoc, "读者偷偷写的");
  await new Promise((r) => setTimeout(r, 1500));
  const md = (await ok(`api/docs/${doc.id}/markdown`)).markdown;
  assert.ok(!md.includes("读者偷偷写的"), "只读连接的修改不能落到服务端");
  bob.provider.destroy();
  const carol = connect(C);
  assert.equal(await carol.synced, "denied");
  carol.provider.destroy();
});

test("已连接的协作者从编辑降级为阅读后，原连接也只能阅读", async () => {
  const doc = await newDoc("权限变化");
  const path = "api/docs/" + doc.id;
  const change = (role) => ok(path + "/share", { method: "PUT", body: { link: "org", role } });
  await change("edit");
  const bob = connectDoc(doc.id, B);
  try {
    assert.equal(await bob.synced, "synced");
    await change("view");
    forceWrite(bob.ydoc, "降级后写入");
    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.ok(!(await ok(path + "/markdown")).markdown.includes("降级后写入"));
  } finally {
    bob.provider.destroy();
  }
});

test("反向链接不显示无权阅读的来源文档和引用片段", async () => {
  const target = await newDoc("目标");
  const source = await newDoc("来源", A, { markdown: "内部批注 [[doc:" + target.id + "|目标]]" });
  await ok("api/docs/" + source.id + "/share", { method: "PUT", body: { link: "closed" } });
  const links = async (as) => (await ok("api/docs/" + target.id + "/backlinks", { as })).docs;
  assert.equal((await links(A))[0].docId, source.id);
  assert.deepEqual(await links(B), []);
});

async function assignedTasks(title, person, due) {
  const { id } = await newDoc(title, A, { markdown: "## 交付\n\n- [ ] 确认清单\n- [x] 发送通知\n- [ ] 其他人的工作" });
  const path = "api/docs/" + id;
  const block = (await ok(path + "/blocks")).blocks.find((b) => b.type === "taskList");
  const endpoint = path + "/blocks/" + block.id;
  const { node, blockRevision } = await ok(endpoint);
  for (const [i, item] of node.content.entries()) {
    const owner = i === 2 ? A : person;
    item.content[0].content.push({ type: "userMention", attrs: { id: owner.id, label: owner.label } },
      { type: "dateChip", attrs: { date: due } });
  }
  await ok(endpoint, { method: "PUT", body: { node, expectedBlockRevision: blockRevision } });
  return id;
}

test("个人提醒绑定当前负责人与任务，支持只读、冲突检查、取消和到时通知", async () => {
  const id = await assignedTasks("提醒范围", B, "2031-05-03");
  await ok("api/docs/" + id + "/share", { method: "PUT", body: { link: "org", role: "view" } });
  const list = async (as = B) => (await ok("api/tasks/mine", { as })).tasks.filter((t) => t.docId === id);
  const [active, done] = await list();
  const path = "api/docs/" + id + "/tasks/";
  const at = Date.now() + 600_000;
  const change = (time, previous = null, as = B, task = active) => call(path + task.taskId + "/reminder", {
    as, method: "PUT", body: { at: time, previous, expectedRevision: task.revision },
  });
  assert.equal(active.editable, false);
  assert.equal((await change(at, null, C)).status, 403);
  assert.equal((await change(at, null, B, done)).status, 409);
  assert.equal((await change(0)).status, 400);
  assert.equal((await change(at, null, B, { ...active, revision: "old" })).status, 409);
  assert.equal((await change(at)).status, 200);
  assert.equal((await list())[0].remindAt, at);
  assert.ok((await list(A)).every((t) => !t.remindAt));
  assert.equal((await change(at + 1000)).status, 409);
  assert.equal((await change(null, at)).status, 200);
  assert.equal((await list())[0].remindAt, null);
  const alerts = async (as) => (await ok("api/notifications?docId=" + id, { as })).items.filter((n) => n.reason === "reminder");
  assert.equal((await change(Date.now() + 500)).status, 200);
  for (let i = 0; i < 50 && !(await alerts(B)).length; i++) await new Promise((resolve) => setTimeout(resolve, 60));
  const notices = await alerts(B);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].blockId, active.taskId);
  assert.match(notices[0].text, /确认清单/);
  assert.deepEqual(await alerts(A), []);
  assert.deepEqual(await alerts(C), []);
  assert.equal((await list())[0].remindAt, null);
  assert.equal((await list())[0].revision, active.revision, "提醒不写正文");
});

test("我的任务只汇总本人有权阅读的任务，按截止日期排序，按任务和原版完成", async () => {
  const mine = async () => (await ok("api/tasks/mine?user=alice", { as: B })).tasks;
  const a = await assignedTasks("开会", B, "2031-05-03");
  const b = await assignedTasks("准备", B, "2031-05-01");
  const c = await assignedTasks("未共享的提案", B, "2031-05-02");
  const share = (id, link, role) => ok("api/docs/" + id + "/share", { method: "PUT", body: { link, role } });
  await share(a, "org", "edit");
  await share(b, "org", "view");
  await share(c, "closed", "view");
  assert.equal((await call("api/tasks/mine", { as: G })).status, 403);
  const list = (await mine()).filter((t) => [a, b, c].includes(t.docId));
  const alerts = async (docId) => (await ok("api/notifications?docId=" + docId, { as: B })).items.filter((n) => n.type === "task");
  assert.deepEqual((await alerts(b)).map((n) => [n.reason, n.text, n.due, n.blockId]), [
    ["assigned", "确认清单", "2031-05-01", list[0].taskId],
  ]);
  assert.deepEqual(await alerts(c), []);
  assert.deepEqual(list.map((t) => [t.docId, t.title, t.editable]), [
    [b, "确认清单", false], [a, "确认清单", true], [b, "发送通知", false], [a, "发送通知", true],
  ]);
  assert.ok(list.every((t) => t.section === "交付" && t.taskId && t.revision));
  const toggle = (task, done, expectedRevision = task.revision) => call("api/docs/" + task.docId + "/tasks/" + task.taskId, {
    method: "PUT", body: { done, expectedRevision }, as: B,
  });
  assert.equal((await toggle(list[0], true)).status, 403);
  assert.equal((await toggle(list[1], true, null)).status, 428);
  const saved = await toggle(list[1], true);
  assert.equal(saved.status, 200);
  assert.equal((await toggle(list[1], false)).status, 409);
  assert.equal((await mine()).filter((t) => t.docId === a && t.done).length, 2);
  assert.equal((await alerts(a)).length, 1, "勾选任务不重复提醒");
  await share(a, "closed", "view");
  assert.equal((await toggle(list[1], false, saved.data.revision)).status, 403);
  assert.ok(!(await mine()).some((t) => t.docId === a));
  assert.deepEqual(await alerts(a), []);
  await ok("api/docs/" + b + "/trash", { method: "POST" });
  assert.ok(!(await mine()).some((t) => t.docId === b));
});

test("敏感信息：识别手机号、身份证号（校验位）、银行卡号（Luhn），打码返回", async () => {
  const { findSensitive } = await import("../src/shared/sensitive.js");
  const items = findSensitive("联系人 13812345678，身份证 11010519491231002X，卡号 4111111111111111 4111111111111112，订单号 12345678901");
  const by = Object.fromEntries(items.map((x) => [x.kind, x]));
  assert.equal(by.phone.count, 1);
  assert.equal(by.phone.samples[0], "138****5678");
  assert.equal(by.idcard.count, 1);
  assert.equal(by.idcard.samples[0], "110***********002X");
  assert.equal(by.bankcard.count, 1, "校验位不对的卡号不算");
  assert.equal(by.bankcard.samples[0], "411*********1111");
  assert.deepEqual(findSensitive("身份证 110105194912310021 不合法，电话 2345"), []);
  const doc = await newDoc("含敏感信息");
  await ok(`api/docs/${doc.id}`, { method: "PATCH", body: { title: "客户 13900001111" } });
  const r = await ok(`api/docs/${doc.id}/sensitive`);
  assert.equal(r.items[0].kind, "phone");
});

test("互联网上获得链接的人：公网访客入口来自 PAC 网关的 x-pac-guest-url，只认网关格式", async () => {
  const guestUrl = async (header) => {
    const res = await fetch(`${base}/api/share/guest-url`, {
      headers: { "x-pac-visitor": JSON.stringify(A), ...(header ? { "x-pac-guest-url": header } : {}) },
    });
    assert.equal(res.status, 200);
    return (await res.json()).url;
  };
  assert.equal(await guestUrl(), null);
  assert.equal(await guestUrl("https://pc-1.example.test/pac/app/pac.docs/~guest/"), "https://pc-1.example.test/pac/app/pac.docs/~guest/");
  assert.equal(await guestUrl("http://pc-1.example.test/pac/app/pac.docs/~guest/"), null);
  assert.equal(await guestUrl("https://evil.example/phish?x=1"), null);
  assert.equal(await guestUrl("javascript:alert(1)"), null);
});

test("只读文件夹不能新建子文件夹或移入已有文档", async () => {
  const folder = await ok("api/docs", { method: "POST", body: { title: "资料库", isFolder: true } });
  await ok("api/docs/" + folder.id + "/share", { method: "PUT", body: { link: "closed" } });
  await ok("api/docs/" + folder.id + "/members", { method: "POST", body: { add: [{ id: "bob", role: "view" }] } });
  const doc = await newDoc("个人笔记", B);
  const create = await call("api/docs", { method: "POST", body: { title: "目录", isFolder: true, parentId: folder.id }, as: B });
  const move = await call("api/docs/" + doc.id, { method: "PATCH", body: { parentId: folder.id }, as: B });
  assert.equal(create.status, 403);
  assert.equal(move.status, 403);
  assert.equal((await ok("api/docs/" + doc.id, { as: B })).parentId, null);
});

const share = (id, body, headers) => fetch(`${base}/api/docs/${id}/share`, {
  method: "PUT", body: JSON.stringify(body),
  headers: { "content-type": "application/json", "x-pac-visitor": JSON.stringify(A), ...headers },
});
const domain = (state) => ({ ...(state !== "none" && { "x-pac-guest-url": "https://pc-1.example.test/pac/app/pac.docs/~guest/" }), "x-pac-public-access": JSON.stringify({ state, setupUrl: "https://www.example.test/computers/s1" }) });

test("全网可看只能阅读：链接设成可编辑也只对组织内的人生效", async () => {
  const doc = await newDoc("公开说明");
  await ok(`api/docs/${doc.id}/share`, { method: "PUT", body: { link: "anyone", role: "edit" } });
  assert.equal((await ok(`api/docs/${doc.id}/share`, { as: B })).role, "edit");
  const seen = await ok(`api/docs/${doc.id}/share`, { as: G });
  assert.deepEqual([seen.role, seen.link.role, seen.owner, seen.members], ["view", "view", null, []]);
  for (const [method, path, body] of [["PATCH", `api/docs/${doc.id}`, { title: "x" }], ["POST", `api/docs/${doc.id}/comments`, { text: "x" }],
    ["POST", `api/docs/${doc.id}/like`, {}], ["POST", `api/docs/${doc.id}/request`, { role: "edit" }], ["DELETE", `api/docs/${doc.id}`], ["POST", "api/docs", { title: "x" }]])
    assert.equal((await call(path, { method, body, as: G })).status, 403, `${method} ${path}`);
  const guest = connectDoc(doc.id, G);
  assert.equal(await guest.synced, "synced");
  forceWrite(guest.ydoc, "访客写的");
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(!(await ok(`api/docs/${doc.id}/markdown`)).markdown.includes("访客写的"));
  // 停止分享后，打开着的页面不能继续收到新内容。
  const dropped = guest.wait({ close: "dropped", authenticationFailed: "dropped" });
  await ok(`api/docs/${doc.id}/share/stop`, { method: "POST", body: {} });
  assert.equal(await dropped, "dropped");
  guest.provider.destroy();
  const again = connectDoc(doc.id, G);
  assert.equal(await again.synced, "denied");
  again.provider.destroy();
  assert.equal((await call(`api/docs/${doc.id}/markdown`, { as: G })).status, 403);
});

test("外部访客只看得到链接指向的内容，读不到人员、历史和其他公开文档", async () => {
  const folder = await ok("api/docs", { method: "POST", body: { title: "公开资料", isFolder: true } });
  const inside = await newDoc("资料一", A, { parentId: folder.id });
  const other = await newDoc("另一份公开文档");
  await ok(`api/docs/${inside.id}/members`, { method: "POST", body: { add: [{ id: "bob", label: "Bob", role: "edit" }] } });
  for (const id of [folder.id, other.id]) await ok(`api/docs/${id}/share`, { method: "PUT", body: { link: "anyone", role: "view" } });

  assert.deepEqual(await ids(G), []);
  const list = (await ok(`api/docs?doc=${folder.id}`, { as: G })).docs;
  assert.deepEqual(list.map((d) => d.id).sort(), [folder.id, inside.id].sort());
  assert.deepEqual((await ok(`api/docs?doc=${inside.id}`, { as: G })).docs.map((d) => d.id), [inside.id]);
  const page = await call(`?doc=${inside.id}`, { as: G });
  assert.ok(page.text.includes("pac-docs-guest") && page.text.includes("资料一"));
  assert.ok(!(await call(`?doc=${inside.id}`)).text.includes("pac-docs-guest"));
  const seen = [list, await ok(`api/docs/${inside.id}`, { as: G }), await ok(`api/docs/${inside.id}/settings`, { as: G }), page.text];
  assert.ok(!/alice|bob/.test(JSON.stringify(seen)), "不带账号 id 和协作者");

  const closed = ["api/share/candidates", "api/share/guest-url", "api/people", "api/groups", "api/templates", "api/snippets", "api/board-templates", "api/storage", "api/trash",
    "api/search?q=x", "api/open?target=x", "api/unfurl?url=https://example.com", "api/dict?q=x",
    ...["history", "versions", "diff", "backlinks", "mentions", "sensitive", "export", "audio"].map((x) => `api/docs/${inside.id}/${x}`)];
  const strange = [G, "nonsense", {}, { kind: "admin", id: "x" }];
  for (const as of strange) for (const path of closed) assert.equal((await call(path, { as })).status, 403, `${JSON.stringify(as)} ${path}`);
  assert.equal((await call("mcp", { method: "POST", as: G, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).status, 403);

  await ok(`api/docs/${inside.id}/trash`, { method: "POST", body: {} });
  assert.equal((await call(`api/docs/${inside.id}`, { as: G })).status, 403, "回收站里的文档不再公开");
});

test("全网可看要先有域名，停止分享不受域名影响", async () => {
  const doc = await newDoc("等域名");
  for (const headers of [{}, { "x-pac-public-access": '{"state":"ready"}' }])
    assert.equal((await share(doc.id, { link: "anyone" }, headers)).status, 409);
  for (const state of ["none", "error", "pending", "unknown"]) {
    const res = await share(doc.id, { link: "anyone" }, domain(state));
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, "no_public_address");
  }
  assert.equal((await ok(`api/docs/${doc.id}/share`)).link.link, "org");
  const address = await (await fetch(`${base}/api/share/guest-url`, { headers: { "x-pac-visitor": JSON.stringify(A), ...domain("none") } })).json();
  assert.deepEqual(address, { url: null, state: "none", setupUrl: "https://www.example.test/computers/s1" });
  assert.equal((await share(doc.id, { link: "anyone" }, domain("ready"))).status, 200);
  assert.equal((await share(doc.id, { password: true }, domain("error"))).status, 200);
  assert.equal((await share(doc.id, { link: "closed" }, domain("none"))).status, 200);
});

test("私有父目录不能列出单独分享的子文档，单篇分享不带父级位置", async () => {
  const folder = await ok("api/docs", { method: "POST", body: { title: "私有目录", isFolder: true } });
  const child = await newDoc("独立分享", A, { parentId: folder.id });
  await ok(`api/docs/${child.id}/share`, { method: "PUT", body: { link: "anyone" } });
  assert.deepEqual((await ok(`api/docs?doc=${folder.id}`, { as: G })).docs, []);
  const list = (await ok(`api/docs?doc=${child.id}`, { as: G })).docs;
  assert.equal(list.length, 1);
  for (const item of [list, await ok(`api/docs/${child.id}`, { as: G }), (await call(`?doc=${child.id}`, { as: G })).text])
    assert.ok(!JSON.stringify(item).includes(folder.id));
});

test("附件仅在当前文档引用且仍公开时可读，停止分享后不能重取", async () => {
  const asset = await ok("api/assets", { method: "POST", raw: Buffer.from("image") });
  const doc = await newDoc("插图", A, { markdown: `![插图](${asset.url})` });
  const other = await newDoc("无图");
  const read = (id) => fetch(`${base}/${asset.url}`, { headers: { "x-pac-visitor": JSON.stringify(G), referer: `${base}/?doc=${id}` } });
  assert.equal((await read(doc.id)).status, 403);
  for (const id of [doc.id, other.id]) await ok(`api/docs/${id}/share`, { method: "PUT", body: { link: "anyone" } });
  assert.equal((await read(other.id)).status, 403);
  const image = await read(doc.id);
  assert.equal(image.status, 200);
  assert.match(image.headers.get("cache-control"), /no-store/);
  await ok(`api/docs/${doc.id}/share/stop`, { method: "POST", body: {} });
  assert.equal((await read(doc.id)).status, 403);
});
