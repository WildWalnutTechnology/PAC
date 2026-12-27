// 文档所有权、密级、权限设置、权限申请与存储空间：
// 飞书「查看云文档创建者、所有者和协作者」「转移云文档所有权」「批量转移云文档所有权」「为云文档设置密级」
// 「设置云文档分享、复制、下载、评论等权限」「申请云文档权限」「查看并管理云文档存储空间」。

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startLocalApp, stop } from "../../../app-sdk/test/local-app.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let child, base, dataDir;

const A = { kind: "user", id: "alice", label: "Alice" };
const B = { kind: "user", id: "bob", label: "Bob" };
const C = { kind: "user", id: "carol", label: "Carol" };

const call = async (path, { method = "GET", body, as = A, raw } = {}) => {
  const res = await fetch(`${base}/${path}`, {
    method,
    headers: { "content-type": raw ? "image/png" : "application/json", "x-pac-visitor": JSON.stringify(as) },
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
  dataDir = await mkdtemp(join(tmpdir(), "pac-docs-settings-"));
  process.env.PAC_DOCS_ASSET_GRACE_MS = "0";
  try {
    ({ child, base } = await startLocalApp(root, dataDir));
  } finally {
    delete process.env.PAC_DOCS_ASSET_GRACE_MS;
  }
});
after(async () => {
  await stop(child);
  await rm(dataDir, { recursive: true, force: true });
});

test("文档信息：所有者默认是创建者，协作者包含编辑者和评论者，记录访问次数", async () => {
  const doc = await newDoc("信息");
  const { blocks } = await ok(`api/docs/${doc.id}/blocks`);
  await ok(`api/docs/${doc.id}/comments`, { method: "POST", body: { blockId: blocks[0].id, text: "看一下", quote: "正文" }, as: B });
  const before = (await ok(`api/docs/${doc.id}`)).updatedAt;
  await ok(`api/docs/${doc.id}/visit`, { method: "POST", body: {}, as: B });
  await ok(`api/docs/${doc.id}/visit`, { method: "POST", body: {} });
  // 打开不算修改
  assert.equal((await ok(`api/docs/${doc.id}`)).updatedAt, before);
  const s = await ok(`api/docs/${doc.id}/settings`);
  assert.equal(s.owner.id, "alice");
  assert.equal(s.creator.id, "alice");
  assert.equal(s.isOwner, true);
  assert.equal(s.visitCount, 2);
  const ids = s.collaborators.map((c) => c.id);
  assert.ok(ids.includes("alice") && ids.includes("bob"), JSON.stringify(ids));
  assert.ok(s.collaborators.find((c) => c.id === "bob").roles.includes("comment"));
  const sb = await ok(`api/docs/${doc.id}/settings`, { as: B });
  assert.equal(sb.isOwner, false);
  assert.equal(sb.allow, undefined);
});

test("转移所有权：只有所有者能转，转移后原所有者失去管理权，新所有者收到通知", async () => {
  const doc = await newDoc("转移");
  assert.equal((await call(`api/docs/${doc.id}/owner`, { method: "POST", body: { owner: C }, as: B })).status, 403);
  assert.equal((await call(`api/docs/${doc.id}/owner`, { method: "POST", body: {} })).status, 400);
  const out = await ok(`api/docs/${doc.id}/owner`, { method: "POST", body: { owner: B } });
  assert.deepEqual(out.transferred, [doc.id]);
  const meta = await ok(`api/docs/${doc.id}`);
  assert.equal(meta.owner.id, "bob");
  assert.equal(meta.createdBy.id, "alice");
  assert.equal((await ok(`api/docs/${doc.id}/settings`, { as: B })).isOwner, true);
  assert.equal((await call(`api/docs/${doc.id}/settings`, { method: "PUT", body: { hideAvatars: true } })).status, 403);
  const notes = await ok("api/notifications", { as: B });
  assert.ok(notes.items.some((n) => n.type === "owner" && n.docId === doc.id && n.by.id === "alice"));
  const { people } = await ok("api/people");
  assert.ok(people.some((p) => p.id === "alice") && people.some((p) => p.id === "bob"));
  assert.ok(people.every((p) => p.kind === "user"));
});

test("批量转移所有权：跳过不是自己的文档", async () => {
  const d1 = await newDoc("批量1");
  const d2 = await newDoc("批量2");
  const theirs = await newDoc("别人的", B);
  const out = await ok("api/owner/transfer", { method: "POST", body: { ids: [d1.id, d2.id, theirs.id, "nope"], owner: C } });
  assert.deepEqual(out.transferred.sort(), [d1.id, d2.id].sort());
  assert.equal(out.skipped.length, 2);
  assert.ok(out.skipped.some((s) => s.id === theirs.id && /不是/.test(s.reason)));
  assert.equal((await ok(`api/docs/${d1.id}`)).owner.id, "carol");
  assert.equal((await ok(`api/docs/${theirs.id}`)).owner, undefined);
});

test("密级：所有者设置，机密/绝密文档只有所有者能导出和创建副本", async () => {
  const doc = await newDoc("密级");
  assert.equal((await call(`api/docs/${doc.id}/settings`, { method: "PUT", body: { classification: "secret" }, as: B })).status, 403);
  assert.equal((await call(`api/docs/${doc.id}/settings`, { method: "PUT", body: { classification: "top" } })).status, 400);
  // 内部：不限制
  await ok(`api/docs/${doc.id}/settings`, { method: "PUT", body: { classification: "internal" } });
  assert.equal((await call(`api/docs/${doc.id}/export?format=markdown`, { as: B })).status, 200);
  const s = await ok(`api/docs/${doc.id}/settings`, { method: "PUT", body: { classification: "secret" } });
  assert.equal(s.classification, "secret");
  assert.equal(s.perms.export.value, "owner");
  assert.equal(s.perms.comment.value, "all");
  assert.equal((await ok(`api/docs/${doc.id}`)).classification, "secret");
  const denied = await call(`api/docs/${doc.id}/export?format=markdown`, { as: B });
  assert.equal(denied.status, 403);
  assert.match(denied.data.message, /绝密/);
  assert.equal(denied.data.details.perm, "export");
  assert.equal((await call(`api/docs/${doc.id}/duplicate`, { method: "POST", body: {}, as: B })).status, 403);
  assert.equal((await call(`api/docs/${doc.id}/export?format=markdown`)).status, 200);
  const sb = await ok(`api/docs/${doc.id}/settings`, { as: B });
  assert.deepEqual(sb.can, { copy: false, export: false, comment: true });
  // 取消密级
  await ok(`api/docs/${doc.id}/settings`, { method: "PUT", body: { classification: null } });
  assert.equal((await ok(`api/docs/${doc.id}`)).classification, undefined);
  assert.equal((await call(`api/docs/${doc.id}/export?format=markdown`, { as: B })).status, 200);
});

test("权限设置：导出、副本、评论仅所有者；子文档继承文件夹设置", async () => {
  const folder = await newDoc("文件夹");
  const kid = await newDoc("子文档", A, { parentId: folder.id });
  const s = await ok(`api/docs/${folder.id}/settings`, { method: "PUT", body: { perms: { export: "owner", comment: "owner", copy: "owner" } } });
  assert.deepEqual(s.ownPerms, { export: "owner", comment: "owner", copy: "owner" });
  assert.equal((await call(`api/docs/${folder.id}/settings`, { method: "PUT", body: { perms: { copy: "nobody" } } })).status, 400);
  const { blocks } = await ok(`api/docs/${folder.id}/blocks`);
  for (const id of [folder.id, kid.id]) {
    assert.equal((await call(`api/docs/${id}/export?format=docx`, { as: B })).status, 403, `export ${id}`);
    assert.equal((await call(`api/docs/${id}/duplicate`, { method: "POST", body: {}, as: B })).status, 403, `duplicate ${id}`);
  }
  const c = await call(`api/docs/${folder.id}/comments`, { method: "POST", body: { blockId: blocks[0].id, text: "hi" }, as: B });
  assert.equal(c.status, 403);
  assert.match(c.data.message, /评论/);
  // 所有者不受限制
  await ok(`api/docs/${folder.id}/comments`, { method: "POST", body: { blockId: blocks[0].id, text: "hi" } });
  await ok(`api/docs/${kid.id}/duplicate`, { method: "POST", body: {} });
  // 子文档：继承 → 自己放开
  const ks = await ok(`api/docs/${kid.id}/settings`, { as: B });
  assert.equal(ks.perms.copy.inherited, true);
  assert.equal(ks.perms.copy.from, folder.id);
  assert.equal(ks.can.copy, false);
  await ok(`api/docs/${kid.id}/settings`, { method: "PUT", body: { perms: { export: "all" } } });
  assert.equal((await call(`api/docs/${kid.id}/export?format=markdown`, { as: B })).status, 200);
  // 恢复继承
  await ok(`api/docs/${kid.id}/settings`, { method: "PUT", body: { perms: { export: null } } });
  assert.equal((await call(`api/docs/${kid.id}/export?format=markdown`, { as: B })).status, 403);
  // 头像可见范围
  assert.equal((await ok(`api/docs/${kid.id}/settings`, { method: "PUT", body: { hideAvatars: true } })).hideAvatars, true);
  assert.equal((await ok(`api/docs/${kid.id}`)).hideAvatars, true);
});

test("申请权限：通知所有者，所有者同意后申请人可以导出，申请人收到结果", async () => {
  const doc = await newDoc("申请");
  await ok(`api/docs/${doc.id}/settings`, { method: "PUT", body: { perms: { export: "owner" } } });
  assert.equal((await call(`api/docs/${doc.id}/export?format=markdown`, { as: B })).status, 403);
  assert.equal((await call(`api/docs/${doc.id}/request`, { method: "POST", body: { perm: "fly" }, as: B })).status, 400);
  const r = await ok(`api/docs/${doc.id}/request`, { method: "POST", body: { perm: "export", text: "需要发给客户" }, as: B });
  assert.equal(r.sent, true);
  // 重复申请只留一条
  await ok(`api/docs/${doc.id}/request`, { method: "POST", body: { perm: "export" }, as: B });
  const notes = await ok("api/notifications");
  const reqs = notes.items.filter((n) => n.type === "request" && n.docId === doc.id);
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].by.id, "bob");
  assert.equal(reqs[0].perm, "export");
  // 别人处理不了这条申请
  assert.equal((await call(`api/requests/${reqs[0].id}`, { method: "POST", body: { approve: true }, as: C })).status, 404);
  const settled = await ok(`api/requests/${reqs[0].id}`, { method: "POST", body: { approve: true } });
  assert.equal(settled.status, "approved");
  assert.equal((await call(`api/docs/${doc.id}/export?format=markdown`, { as: B })).status, 200);
  assert.equal((await call(`api/docs/${doc.id}/export?format=markdown`, { as: C })).status, 403);
  assert.equal((await ok(`api/docs/${doc.id}/settings`, { as: B })).can.export, true);
  assert.ok((await ok("api/notifications", { as: B })).items.some((n) => n.type === "granted" && n.docId === doc.id));
  // 已经有权限：不再发申请
  assert.equal((await ok(`api/docs/${doc.id}/request`, { method: "POST", body: { perm: "export" }, as: B })).already, true);
  // 所有者能看到并收回
  const s = await ok(`api/docs/${doc.id}/settings`);
  assert.equal(s.allow.export[0].id, "bob");
  await ok(`api/docs/${doc.id}/settings`, { method: "PUT", body: { revoke: [{ perm: "export", id: "bob" }] } });
  assert.equal((await call(`api/docs/${doc.id}/export?format=markdown`, { as: B })).status, 403);
  // 拒绝
  await ok(`api/docs/${doc.id}/request`, { method: "POST", body: { perm: "export" }, as: C });
  const req2 = (await ok("api/notifications")).items.find((n) => n.type === "request" && n.by.id === "carol" && !n.status);
  assert.equal((await ok(`api/requests/${req2.id}`, { method: "POST", body: { approve: false } })).status, "rejected");
  assert.ok((await ok("api/notifications", { as: C })).items.some((n) => n.type === "denied"));
  assert.equal((await call(`api/docs/${doc.id}/export?format=markdown`, { as: C })).status, 403);
});

test("存储空间：统计大小、列出引用，清理只删没被文档和历史版本引用的附件", async () => {
  const png = (n) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(n, n % 251)]);
  const used = await ok("api/assets", { method: "POST", raw: png(3000) });
  const orphan = await ok("api/assets", { method: "POST", raw: png(5000) });
  const old = await ok("api/assets", { method: "POST", raw: png(4000) });
  const doc = await newDoc("有图", A, { markdown: `![图](${used.url})` });
  // 只在历史版本里引用的附件：存快照后把图删掉
  const hist = await newDoc("历史图", A, { markdown: `![旧图](${old.url})\n\n文字` });
  await ok(`api/docs/${hist.id}/history`, { method: "POST", body: { name: "带图" } });
  const { blocks } = await ok(`api/docs/${hist.id}/blocks`);
  const imgBlock = blocks.find((b) => b.type !== "paragraph" || !b.text) ?? blocks[0];
  const got = await ok(`api/docs/${hist.id}/blocks/${imgBlock.id}`);
  await ok(`api/docs/${hist.id}/blocks/${imgBlock.id}`, { method: "PUT", body: { node: { type: "paragraph", attrs: got.node.attrs?.["block-id"] ? { "block-id": got.node.attrs["block-id"] } : {}, content: [{ type: "text", text: "图删了" }] }, expectedBlockRevision: got.blockRevision } });
  assert.doesNotMatch((await ok(`api/docs/${hist.id}/markdown`)).markdown, /api\/assets/);

  const s = await ok("api/storage");
  assert.ok(s.total > 0 && s.assets >= 12000 && s.docs > 0 && s.history > 0, JSON.stringify(s).slice(0, 300));
  assert.equal(s.assetCount, 3);
  const row = (name) => s.largest.find((r) => r.name === name);
  assert.equal(row(orphan.name).unused, true);
  assert.equal(row(used.name).unused, false);
  assert.deepEqual(row(used.name).docs.map((d) => d.id), [doc.id]);
  assert.equal(row(old.name).unused, false);
  assert.equal(row(old.name).historyOnly, true);
  assert.equal(s.unused.count, 1);
  assert.equal(s.unused.size, 5004);
  assert.deepEqual(s.largest.map((r) => r.size), [...s.largest.map((r) => r.size)].sort((a, b) => b - a));

  const out = await ok("api/storage/cleanup", { method: "POST", body: {} });
  assert.deepEqual(out, { removed: 1, freed: 5004 });
  assert.equal((await call(orphan.url)).status, 404);
  assert.equal((await call(used.url)).status, 200);
  assert.equal((await call(old.url)).status, 200);
  // 回收站里的文档仍然算引用（可以恢复）
  await ok(`api/docs/${doc.id}/trash`, { method: "POST", body: {} });
  assert.equal((await ok("api/storage/cleanup", { method: "POST", body: {} })).removed, 0);
  assert.equal((await call(used.url)).status, 200);
});

test("访问记录偏好（飞书「设置 › 文档 › 访问记录」）：关闭后打开别人的文档不计访问次数，自己的照常计", async () => {
  const doc = await newDoc("访问记录偏好");
  const count = async () => (await ok(`api/docs/${doc.id}/settings`)).visitCount;
  await ok(`api/docs/${doc.id}/visit`, { method: "POST", body: { private: true }, as: B });
  assert.equal(await count(), 0);
  // 最近访问照常更新
  assert.ok((await ok(`api/docs/${doc.id}`)).viewedAt);
  await ok(`api/docs/${doc.id}/visit`, { method: "POST", body: {}, as: B });
  assert.equal(await count(), 1);
  await ok(`api/docs/${doc.id}/visit`, { method: "POST", body: { private: true } });
  assert.equal(await count(), 2);
});

test("飞书删除确认「仅移除访问记录」：文档保留，最近访问时间清空", async () => {
  const doc = await newDoc("只删访问记录");
  await ok(`api/docs/${doc.id}/visit`, { method: "POST", body: {} });
  assert.ok((await ok(`api/docs/${doc.id}`)).viewedAt);
  const after = await ok(`api/docs/${doc.id}/visit`, { method: "POST", body: { forget: true } });
  assert.equal(after.viewedAt, undefined);
  const again = await ok(`api/docs/${doc.id}`);
  assert.equal(again.viewedAt, undefined);
  assert.equal(again.visitForgotten, true);
  assert.equal(again.trashed ?? false, false);
  // 再次打开：回到「最近访问」
  const back = await ok(`api/docs/${doc.id}/visit`, { method: "POST", body: {} });
  assert.ok(back.viewedAt);
  assert.equal(back.visitForgotten, undefined);
});

test("飞书 ⋯「提及的人」：通知被 @ 的人一次，记入已通知，对方收到正文提及通知", async () => {
  const doc = await newDoc("提及测试");
  assert.deepEqual((await ok(`api/docs/${doc.id}/mentions`)).notified, []);
  const r = await ok(`api/docs/${doc.id}/mentions`, { method: "POST", body: { ids: ["bob", "bob", "carol"] } });
  assert.equal(r.sent, 2);
  assert.deepEqual(r.notified.sort(), ["bob", "carol"]);
  // 再通知一次不重复发
  assert.equal((await ok(`api/docs/${doc.id}/mentions`, { method: "POST", body: { ids: ["bob"] } })).sent, 0);
  assert.deepEqual((await ok(`api/docs/${doc.id}/mentions`)).notified.sort(), ["bob", "carol"]);
});

test("飞书「转换为模板」：文档标为模板后可用它新建，标题沿用、建在指定位置；未转换的不行", async () => {
  const tpl = await ok("api/docs", { method: "POST", body: { title: "周报模板", markdown: "## 本周进展" } });
  const folder = await newDoc("周报");
  assert.ok((await call(`api/docs/${tpl.id}/duplicate`, { method: "POST", body: { fromTemplate: true } })).status >= 400);
  const on = await ok(`api/docs/${tpl.id}`, { method: "PATCH", body: { isTemplate: true } });
  assert.equal(on.isTemplate, true);
  const used = await ok(`api/docs/${tpl.id}/duplicate`, { method: "POST", body: { fromTemplate: true, parentId: folder.id } });
  assert.equal(used.title, "周报模板");
  assert.equal(used.parentId, folder.id);
  assert.equal(used.isTemplate, undefined);
  assert.match((await call(`api/docs/${used.id}/export?format=markdown`)).text, /本周进展/);
  const off = await ok(`api/docs/${tpl.id}`, { method: "PATCH", body: { isTemplate: false } });
  assert.equal(off.isTemplate, undefined);
});

test("飞书「转换为子文档」：用选中的内容块建子文档，去掉评论锚点和块 id；空标题叫「未命名文档」", async () => {
  const parent = await newDoc("父文档");
  const blank = await ok("api/docs", { method: "POST", body: { title: "" } });
  assert.equal(blank.title, "未命名文档");
  // 触屏编辑器新建时保留一个可撤销输入的空段，块 ID 必须由服务端生成。
  const empty = { title: "", parentId: parent.id, content: [{ type: "paragraph" }] };
  const fresh = await ok("api/docs", { method: "POST", body: empty });
  const { blocks } = await ok(`api/docs/${fresh.id}/blocks`);
  assert.equal(blocks.length, 1);
  assert.ok(blocks[0].id);
  assert.equal(blocks[0].type, "paragraph");
  const content = [
    { type: "paragraph", attrs: { "block-id": "keep-me-not" }, content: [{ type: "text", text: "搬走的段落", marks: [{ type: "comment", attrs: { id: "t1" } }, { type: "bold" }] }] },
  ];
  const kid = await ok("api/docs", { method: "POST", body: { title: "搬走的段落", parentId: parent.id, content } });
  assert.equal(kid.parentId, parent.id);
  assert.equal(kid.title, "搬走的段落");
  const md = (await call(`api/docs/${kid.id}/export?format=markdown`)).text;
  assert.match(md, /\*\*搬走的段落\*\*/);
  assert.doesNotMatch(md, /keep-me-not|t1/);
  // 不合法的节点被拒绝
  assert.ok((await call("api/docs", { method: "POST", body: { parentId: parent.id, content: [{ type: "nope" }] } })).status >= 400);
  await ok(`api/docs/${parent.id}/trash`, { method: "POST" });
  assert.equal((await call("api/docs", { method: "POST", body: empty })).status, 404);
});
