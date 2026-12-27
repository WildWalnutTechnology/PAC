import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkbookService } from "../src/server/workbooks.js";

const first = { kind: "user", id: "a", label: "顾静" };
const second = { ...first, id: "b" };
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "sheets-archive-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const notices = [];
  const service = await new WorkbookService(root, { publish(id, name, event) {
    if (name === "versions") notices.push({ id, ...event });
  } }).init();
  clearInterval(service.reminderTimer);
  const doc = await service.create("保留资料", first);
  return { service, doc, archive: service.archive, id: doc.id, dir: join(service.versionDir, doc.id), notices };
}

test("同一时刻多次保存可独立打开，重试同一请求不复制版本，网关身份区分同名用户", async (t) => {
  const { archive, id, service, doc, notices } = await fixture(t);
  const copies = await Promise.all(Array.from({ length: 10 }, () => archive.create(id, { name: "初稿" }, first)));
  assert.equal(new Set(copies.map((v) => v.id)).size, 10);
  const body = { name: "提交稿", expectedVersion: doc.version, requestId: "b".repeat(32) };
  const v = await archive.create(id, body, first);
  assert.deepEqual(await archive.receipt(id, body.requestId, first), v);
  await assert.rejects(archive.receipt(id, body.requestId, second), { status: 404 });
  const sameName = await archive.create(id, body, second);
  assert.notEqual(sameName.id, v.id);
  await service.apply(id, [{ type: "setCells", sheet: "s1", cells: { A1: "新改动" } }], doc.version, second);
  assert.deepEqual(await archive.create(id, body, first), v);
  await assert.rejects(archive.create(id, { ...body, name: "其他名称" }, first), { status: 409 });
  await assert.rejects(archive.create(id, { ...body, requestId: "a".repeat(32) }, first), { status: 409 });
  assert.equal(notices.length, 12);
  assert.ok(notices.every((item) => !item.sheets && !item.requestId));
  const results = await archive.list(id);
  assert.equal(results.versions.length, 12);
  assert.equal(results.unavailable, 0);
  const read = await archive.read(id, v.id);
  assert.equal(read.sheets[0].cells.A1, undefined);
  assert.equal(read.docVersion, doc.version);
  assert.equal(read.permissionVersion, doc.version + 1);
  assert.equal(read.revision, 1);
  assert.equal((await archive.read(id, v.id, true)).sheets, undefined);
});

test("过时的改名和删除操作不能覆盖已提交修改。回收站中不能阅读，恢复后原链接可用", async (t) => {
  const { archive, id, dir } = await fixture(t);
  const v = await archive.create(id, { name: "数据" }, first);
  const results = await Promise.allSettled(["导入前", "导入后"].map((name) => archive.patch(id, v.id, { expectedRevision: 1, name })));
  assert.deepEqual(results.map((r) => r.status === "fulfilled" ? r.value.name : r.reason.status), ["导入前", 409]);
  await assert.rejects(archive.patch(id, v.id, { expectedRevision: 1, deleted: true }), { status: 409 });
  const removed = await archive.patch(id, v.id, { expectedRevision: 2, deleted: true });
  assert.equal(removed.revision, 3);
  assert.equal(Date.parse(removed.expiresAt) - Date.parse(removed.deletedAt), 30 * 86400000);
  for (const header of [true, false]) await assert.rejects(archive.read(id, v.id, header), { status: 404 });
  await assert.rejects(archive.patch(id, v.id, { name: "回收站改名" }), { status: 404 });
  assert.deepEqual((await archive.list(id)).versions, [removed]);
  await archive.patch(id, v.id, { expectedRevision: 3, deleted: false });
  const read = await archive.read(id, v.id);
  assert.equal(read.name, "导入前");
  assert.equal(read.revision, 4);
  assert.equal(read.expiresAt, null);
  assert.deepEqual(await readdir(dir), [v.id + ".json"]);
});

test("旧版本缺少期限时保留，过期版本不能恢复，损坏记录不影响其他列表项", async (t) => {
  const { archive, dir, id, doc } = await fixture(t);
  const current = await archive.create(id, { name: "当前" }, first);
  const at = "2023-01-01T00:00:00.000Z";
  const data = { id: "vold", name: "旧版", at, by: "旧用户", title: "旧文档", sheets: doc.sheets, docVersion: 1, deletedAt: at };
  await writeFile(join(dir, "vold.json"), JSON.stringify(data));
  await writeFile(join(dir, "vexpired.json"), JSON.stringify({ ...data, id: "vexpired", expiresAt: "2023-01-31T00:00:00Z" }));
  await writeFile(join(dir, "vunavailable.json"), "{");
  const list = await archive.list(id);
  assert.deepEqual(list.versions.map((v) => v.id), [current.id, "vold"]);
  assert.equal(list.unavailable, 1);
  assert.equal(list.versions[1].expiresAt, null);
  assert.equal(list.versions[1].revision, 1);
  assert.equal(list.versions[1].sheetCount, 1);
  assert.ok(!(await readdir(dir)).includes("vexpired.json"));
  await assert.rejects(archive.patch(id, "vexpired", { deleted: false }), { status: 404 });
  await archive.patch(id, "vold", { deleted: false });
  assert.equal((await archive.read(id, "vold")).title, "旧文档");
});

test("拒绝非法名称、过期修订号和已删除工作簿的版本读写", async (t) => {
  const { archive, id, service } = await fixture(t);
  for (const name of ["   ", "字".repeat(101), 42]) await assert.rejects(archive.create(id, { name }, first), { status: 400 });
  await assert.rejects(archive.create(id, { name: "测试", requestId: "invalid" }, first), { status: 400 });
  const v = await archive.create(id, { name: "  归档  " }, first);
  assert.equal(v.name, "归档");
  for (const patch of [{}, { name: "" }, { name: "其他", deleted: true }, { deleted: 1 }, { deleted: true, expectedRevision: -1 }]) {
    await assert.rejects(archive.patch(id, v.id, patch), { status: 400 });
  }
  await service.trash(id);
  await assert.rejects(archive.create(id, { name: "无效" }, first), { status: 404 });
  await assert.rejects(archive.patch(id, v.id, { name: "无效" }), { status: 404 });
  await assert.rejects(archive.read(id, v.id), { status: 404 });
  await assert.rejects(archive.list(id), { status: 404 });
});
