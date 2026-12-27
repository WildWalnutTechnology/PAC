// 飞书「删除的内容将进入回收站，30 天后自动彻底删除」：用 PAC_DOCS_TRASH_MS 把保留期缩短来测。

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

const call = async (path, { method = "GET", body } = {}) => {
  const res = await fetch(`${base}/${path}`, {
    method,
    headers: { "content-type": "application/json", "x-pac-visitor": JSON.stringify(A) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data };
};

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pac-docs-trash-"));
  process.env.PAC_DOCS_TRASH_MS = "1500";
  try {
    ({ child, base } = await startLocalApp(root, dataDir));
  } finally {
    delete process.env.PAC_DOCS_TRASH_MS;
  }
});
after(async () => {
  await stop(child);
  await rm(dataDir, { recursive: true, force: true });
});

test("回收站里超过保留期的文档（连同子文档）被自动彻底删除，没到期的留着", async () => {
  const old = (await call("api/docs", { method: "POST", body: { title: "旧文档", markdown: "x" } })).data;
  const kid = (await call("api/docs", { method: "POST", body: { title: "子文档", parentId: old.id } })).data;
  assert.equal((await call(`api/docs/${old.id}/trash`, { method: "POST", body: {} })).status, 200);
  assert.ok((await call("api/trash")).data.docs.some((d) => d.id === old.id));
  await new Promise((r) => setTimeout(r, 1700));
  const fresh = (await call("api/docs", { method: "POST", body: { title: "新删的", markdown: "y" } })).data;
  await call(`api/docs/${fresh.id}/trash`, { method: "POST", body: {} });
  const ids = (await call("api/trash")).data.docs.map((d) => d.id);
  assert.ok(!ids.includes(old.id), "过期的已清掉");
  assert.ok(ids.includes(fresh.id), "刚删的还在");
  // 飞书回收站列「剩余时间」：服务端给出到期时间 = 删除时间 + 保留期
  const f = (await call("api/trash")).data.docs.find((d) => d.id === fresh.id);
  assert.equal(Date.parse(f.trashExpiresAt) - Date.parse(f.trashedAt), 1500);
  assert.equal((await call(`api/docs/${old.id}`)).status, 404);
  assert.equal((await call(`api/docs/${kid.id}`)).status, 404);
});
