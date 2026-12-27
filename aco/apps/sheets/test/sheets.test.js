// 启动真实服务（临时数据目录、随机端口），通过 HTTP 驱动：界面接口、操作重放、冲突、
// SSE、MCP 工具、导入导出、历史版本、回收站。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let child;
let base;
let dataDir;

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const BOT = JSON.stringify({ kind: "bot", id: "b1", label: "report-bot" });

async function rpc(method, params, id = 1) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-pac-visitor": BOT },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  return res.json();
}
const call = async (name, args) => (await rpc("tools/call", { name, arguments: args })).result;
const sc = async (name, args) => {
  const r = await call(name, args);
  assert.ok(!r.isError, `${name} failed: ${JSON.stringify(r.structuredContent ?? r.content)}`);
  return r.structuredContent;
};
const api = async (path, init = {}) => {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  const ct = res.headers.get("content-type") ?? "";
  return { status: res.status, body: ct.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer()), headers: res.headers };
};

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pac-sheets-"));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["src/server/server.js"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), PAC_DATA_DIR: dataDir, PAC_LISTEN_HOST: "127.0.0.1" },
    stdio: "pipe",
  });
  for (let i = 0; i < 400; i++) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start");
});

after(async () => {
  child?.kill();
  await rm(dataDir, { recursive: true, force: true });
});

test("healthz, seeded workbook, templates", async () => {
  const health = await (await fetch(`${base}/healthz`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.version, JSON.parse(await readFile(join(root, "pac-app.json"), "utf8")).version);
  const { body } = await api("/api/workbooks");
  assert.equal(body.workbooks.length, 1);
  const { body: t } = await api("/api/templates");
  assert.ok(t.templates.length >= 4);
  assert.deepEqual(t.templates.find((item) => item.id === "budget").preview.map((s) => s.name), ["流水", "汇总"]);
  const unknown = await api("/api/workbooks", { method: "POST", json: { template: "deleted-template" } });
  assert.equal(unknown.status, 400);
  assert.equal((await api("/api/workbooks")).body.workbooks.length, 1);
  const created = await api("/api/workbooks", { method: "POST", json: { template: "sales" } });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.sheets, t.templates.find((item) => item.id === "sales").preview);
  assert.equal(created.body.title, "销售业绩统计");
  assert.equal(created.body.sheets[0].cells.G2, "=SUM(D2:F2)");
});

test("ops: optimistic replay, conflict, structural ops keep formulas right", async () => {
  const { body: doc } = await api("/api/workbooks", { method: "POST", json: { title: "ops" } });
  const sheet = doc.sheets[0].id;
  let r = await api(`/api/workbooks/${doc.id}/ops`, {
    method: "POST",
    json: {
      expectedVersion: doc.version,
      ops: [
        { type: "setCells", sheet, cells: { A1: 1, A2: 2, A3: "=SUM(A1:A2)" }, styles: { A1: { b: true } } },
        { type: "merge", sheet, range: "C1:D2" },
        { type: "insertRows", sheet, index: 0, count: 2 },
      ],
    },
  });
  assert.equal(r.status, 200);
  const v1 = r.body.version;
  let { body: now } = await api(`/api/workbooks/${doc.id}`);
  assert.equal(now.sheets[0].cells.A5, "=SUM(A3:A4)");
  assert.deepEqual(now.sheets[0].styles.A3, { b: true });
  assert.deepEqual(now.sheets[0].merges, ["C3:D4"]);

  // 过期版本 → 409，带最新内容
  r = await api(`/api/workbooks/${doc.id}/ops`, { method: "POST", json: { expectedVersion: doc.version, ops: [{ type: "setCells", sheet, cells: { B1: 1 } }] } });
  assert.equal(r.status, 409);
  assert.equal(r.body.latestVersion, v1);
  assert.equal(r.body.latest.sheets[0].cells.A5, "=SUM(A3:A4)");

  // 新工作表 + 跨表引用 + 改名
  r = await api(`/api/workbooks/${doc.id}/ops`, {
    method: "POST",
    json: {
      expectedVersion: v1,
      ops: [
        { type: "addSheet", id: "s2", name: "汇总" },
        { type: "setCells", sheet: "s2", cells: { A1: "=Sheet1!A5*10" } },
        { type: "renameSheet", sheet, name: "数据 表" },
        { type: "deleteRows", sheet, index: 0, count: 1 },
      ],
    },
  });
  assert.equal(r.status, 200);
  ({ body: now } = await api(`/api/workbooks/${doc.id}`));
  assert.equal(now.sheets[1].cells.A1, "='数据 表'!A4*10");
  const read = await sc("range.read", { workbook: doc.id, sheet: "汇总", range: "A1" });
  assert.deepEqual(read.values, [[30]]);

  // 非法操作 → 400，数据不变
  r = await api(`/api/workbooks/${doc.id}/ops`, { method: "POST", json: { expectedVersion: r.body.version, ops: [{ type: "renameSheet", sheet: "s2", name: "数据 表" }] } });
  assert.equal(r.status, 400);
});

test("协作变更后旧的移入回收站、恢复和永久删除请求不能误操作新版本", async () => {
  const doc = (await api("/api/workbooks", { method: "POST", json: { title: "跨窗口删除" } })).body;
  const path = "/api/workbooks/" + doc.id;
  const tag = (version) => `"workbook-${doc.id}-${version}"`;
  const change = (at, action = "trash") => api(path + (action === "restore" ? "/restore" : action === "purge" ? "?purge=1" : ""), {
    method: action === "restore" ? "POST" : "DELETE", headers: { "if-match": at },
  });
  const before = (await api(path)).headers.get("etag");
  const op = { type: "setCells", sheet: doc.sheets[0].id, cells: { A1: "保留协作者的内容" } };
  const next = await api(path + "/ops", { method: "POST", json: { ops: [op] } });
  assert.equal((await change(before)).status, 412);
  assert.equal((await api(path)).body.sheets[0].cells.A1, op.cells.A1);
  const trashed = await change(tag(next.body.version));
  assert.equal(trashed.status, 200);
  const old = tag(trashed.body.version);
  const restored = await change(old, "restore");
  assert.equal(restored.status, 200);
  const again = await change(tag(restored.body.version));
  assert.equal(again.status, 200);
  assert.equal((await change(old, "restore")).status, 412);
  assert.equal((await change(old, "purge")).status, 412);
  assert.equal((await change(tag(again.body.version), "purge")).status, 200);
  assert.equal((await api(path)).status, 404);
});

test("个人访问时间按账号隔离，不修改工作簿、编辑版本或最近修改人。重连只在版本变化时返回正文", async () => {
  const profile = (id, kind = "user") => ({ "x-pac-visitor": JSON.stringify({ kind, id, label: "Alex" }) });
  const make = async (title) => (await api("/api/workbooks", { method: "POST", json: { title }, headers: profile("one") })).body;
  const doc = await make("个人访问测试 A");
  // The list is newest first; two made in the same millisecond have no order.
  while (new Date().toISOString() <= doc.updatedAt) await new Promise((done) => setTimeout(done, 1));
  const other = await make("个人访问测试 B");
  const path = "/api/workbooks/" + doc.id;
  const list = async (headers) => (await api("/api/workbooks?q=" + encodeURIComponent("个人访问测试"), { headers })).body.workbooks;
  const before = await api(path);
  const tag = before.headers.get("etag");
  assert.ok(tag);
  const check = () => api(path, { headers: { ...profile("two"), "if-none-match": tag } });
  const visit = await api(path + "/view", { method: "POST", headers: profile("two") });
  assert.equal(visit.status, 200);
  assert.deepEqual((await api(path)).body, before.body);
  const cached = await check();
  assert.equal(cached.status, 304);
  assert.equal(cached.body.length, 0);
  assert.equal(cached.headers.get("cache-control"), "no-store");
  assert.equal((await list(profile("two")))[0].id, doc.id);
  assert.ok((await list(profile("two")))[0].viewedAt);
  for (const headers of [profile("one"), profile("two", "bot"), {}]) {
    const result = await list(headers);
    assert.equal(result[0].id, other.id);
    assert.equal(result.find((s) => s.id === doc.id).viewedAt, null);
  }
  const save = await api(path + "/ops", { method: "POST", headers: profile("one"), json: {
    expectedVersion: doc.version, ops: [{ type: "setCells", sheet: doc.sheets[0].id, cells: { A1: "更新" } }],
  } });
  assert.equal(save.status, 200);
  const current = await check();
  assert.equal(current.status, 200);
  assert.equal(current.body.sheets[0].cells.A1, "更新");
  assert.notEqual(current.headers.get("etag"), tag);
  await api(path, { method: "DELETE" });
  assert.equal((await api(path + "/view", { method: "POST", headers: profile("two") })).status, 404);
});

test("the gateway can verify a committed UI edit without reading cells or replaying it", async () => {
  const { body: book } = await api("/api/workbooks", { method: "POST", json: { title: "receipt" } });
  const receipt = "e".repeat(32);
  const headers = {
    "x-pac-visitor": JSON.stringify({ kind: "user", id: "owner", label: "You" }),
    "x-pac-edit-id": receipt,
    "x-pac-edit-resource": book.id,
  };
  const path = `/api/workbooks/${book.id}`;
  const probe = (id) => fetch(`${base}/_pac/edit/${book.id}`, { method: "HEAD", headers: { "x-pac-edit-probe": id } });
  const save = (expectedVersion, visitor = headers["x-pac-visitor"]) => api(path + "/ops", {
    method: "POST",
    headers: { ...headers, "x-pac-visitor": visitor },
    json: { expectedVersion, ops: [{ type: "setCells", sheet: book.sheets[0].id, cells: { A1: 42 } }] },
  });
  const saved = await save(1);
  assert.equal(saved.headers.get("x-pac-edit-id"), receipt);
  assert.equal((await probe(receipt)).headers.get("x-pac-revision"), "2");
  assert.equal((await probe("f".repeat(32))).headers.get("x-pac-edit-status"), "absent");
  assert.equal((await api(path)).body._pacEdit, undefined);
  assert.equal((await save(1)).body.latest._pacEdit, undefined);
  await api(path, { method: "PATCH", json: { viewed: true } });
  assert.equal((await probe(receipt)).headers.get("x-pac-revision"), "2");
  const bot = await save(3, BOT);
  assert.equal(bot.status, 200);
  assert.equal(bot.headers.has("x-pac-edit-id"), false);
  assert.equal((await probe(receipt)).headers.get("x-pac-edit-status"), "absent");
});

test("sort, filter, validation, cond formats, comments survive round trip", async () => {
  const { body: doc } = await api("/api/workbooks", { method: "POST", json: { title: "sort" } });
  const sheet = doc.sheets[0].id;
  const r = await api(`/api/workbooks/${doc.id}/ops`, {
    method: "POST",
    json: {
      expectedVersion: doc.version,
      ops: [
        { type: "setCells", sheet, cells: { A1: "名字", B1: "分数", A2: "乙", B2: 3, A3: "甲", B3: "=1+0", A4: "丙", B4: 2 } },
        { type: "sort", sheet, range: "A1:B4", keys: [{ col: 1, asc: true }], hasHeader: true },
        { type: "filter", sheet, filter: { range: "A1:B4", criteria: { 1: { cond: { op: "gt", a: 1 } } } } },
        { type: "validation", sheet, ranges: ["A2:A4"], rule: { kind: "list", options: [{ value: "甲", color: "#bacefd" }] } },
        { type: "condFormat", sheet, action: "upsert", format: { id: "f1", range: "B2:B4", rule: { kind: "cell", op: "gt", a: 2 }, style: { bg: "#fde2e2" } } },
        { type: "comment", sheet, action: "add", cell: "A2", text: "看一下", id: "t1", itemId: "m1" },
      ],
    },
  });
  assert.equal(r.status, 200);
  const { body: now } = await api(`/api/workbooks/${doc.id}`);
  const s = now.sheets[0];
  assert.deepEqual([s.cells.A2, s.cells.A3, s.cells.A4], ["甲", "丙", "乙"]);
  assert.equal(s.filter.range, "A1:B4");
  assert.equal(s.validations.length, 1);
  assert.equal(s.condFormats[0].id, "f1");
  assert.equal(s.comments.A2.items[0].text, "看一下");
});

test("MCP: tools list, read/write/conflict/SSE/append, format, sheets, find, chart", async () => {
  const init = await rpc("initialize", { protocolVersion: "2025-03-26" });
  assert.equal(init.result.serverInfo.name, "pac.sheets");
  const tools = (await rpc("tools/list", {})).result.tools.map((t) => t.name);
  for (const t of ["workbook.list", "workbook.create", "sheet.list", "range.read", "range.write", "rows.append", "range.format", "range.sort", "dimension.insert", "range.find", "filter.set", "validation.set", "comment.add", "chart.add", "pivot.create", "pivot.refresh", "comment.list", "comment.reply"]) assert.ok(tools.includes(t), t);

  const wb = await sc("workbook.create", { title: "Agent 表", rows: [["月份", "金额", "占比"], ["1 月", "¥1,200", "12%"], ["2 月", 800, "2026/11/28"]] });
  const workbook = wb.id;
  const read0 = await sc("range.read", { workbook, range: "A1:C3", withText: true });
  assert.deepEqual(read0.values[1], ["1 月", 1200, 0.12]);
  assert.equal(read0.text[1][1], "¥1,200");
  assert.equal(read0.text[1][2], "12%");

  const controller = new AbortController();
  const sse = await fetch(`${base}/api/events?workbook=${workbook}`, { signal: controller.signal });
  const reader = sse.body.getReader();
  await reader.read();

  const write = await sc("range.write", { workbook, range: "H1", values: [[1, 2], [3, "=SUM(H1:H2)+I1"]], expectedVersion: read0.version });
  assert.equal(write.version, read0.version + 1);
  assert.equal(write.range, "H1:I2");
  let frame = "";
  while (!frame.includes("event: change")) frame += new TextDecoder().decode((await reader.read()).value);
  assert.match(frame, /report-bot/);
  controller.abort();

  const read1 = await sc("range.read", { workbook, range: "H1:I2" });
  const bounded = { workbook, sheet: read1.sheetId, range: "H1:I2", localOnly: true };
  assert.deepEqual(await sc("range.read", bounded), { ...read1, localOnly: true });
  for (const change of [{ sheet: read1.sheet }, { range: "A1:Z99999" }, { range: "K1:B9" }, { sheet: undefined }])
    assert.equal((await call("range.read", { ...bounded, ...change })).isError, true);
  assert.deepEqual(read1.values, [[1, 2], [3, 6]]);
  assert.equal(read1.formulas[1][1], "=SUM(H1:H2)+I1");

  const stale = await call("range.write", { workbook, range: "H1", values: [[9]], expectedVersion: read0.version });
  assert.equal(stale.isError, true);
  assert.equal(stale.structuredContent.error, "version_conflict");
  assert.equal(stale.structuredContent.conflict.range, "H1");

  const append = await sc("rows.append", { workbook, rows: [["1 月", 1500], ["3 月", 900]], keyColumn: "A" });
  assert.equal(append.updated, 1);
  assert.equal(append.appended, 1);

  await sc("range.format", { workbook, range: "A1:C1", style: { b: true, bg: "#e1eaff" }, border: "all" });
  await sc("sheet.add", { workbook, name: "明细" });
  await sc("sheet.update", { workbook, sheet: "明细", rename: "明细2", frozenRows: 1 });
  await sc("dimension.insert", { workbook, axis: "row", before: 2, count: 1 });
  const sheets = await sc("sheet.list", { workbook });
  assert.deepEqual(sheets.sheets.map((s) => s.name), ["Sheet1", "明细2"]);
  const found = await sc("range.find", { workbook, query: "3 月" });
  assert.equal(found.hits[0].cell, "A5");
  const chart = await sc("chart.add", { workbook, range: "A1:B6", type: "line", title: "趋势" });
  assert.ok(chart.chart);
  await sc("validation.set", { workbook, range: "D2:D9", kind: "list", options: ["是", "否"] });
  await sc("comment.add", { workbook, cell: "A1", text: "Agent 加的评论" });
  const sorted = await sc("range.sort", { workbook, range: "A1:B6", keys: [{ column: "B", ascending: false }], hasHeader: true });
  assert.ok(sorted.version);
  const after = await sc("range.read", { workbook, range: "B2:B5" });
  assert.deepEqual(after.values.map((r) => r[0]), [1500, 900, 800, null]);
});

test("上传与建表独立，暂存内容按账号和请求隔离，停止上传后不会建表，重复提交只返回一份", async () => {
  const bytes = Buffer.from("名称,销量\n牛奶,25");
  const headers = {
    "x-pac-visitor": JSON.stringify({ kind: "user", id: "one", label: "Alex" }),
    "idempotency-key": "a7".repeat(16),
    "x-import-ticket": "0b".repeat(16),
    "x-import-size": String(bytes.length),
    "x-filename": "sales.csv",
  };
  const other = { ...headers, "x-pac-visitor": JSON.stringify({ kind: "user", id: "two", label: "Alex" }) };
  const stage = (overrides) => api("/api/imports", { method: "POST", body: bytes, headers: { ...headers, ...overrides } });
  const commit = (h = headers) => api("/api/import", { method: "POST", headers: h });
  const count = async () => (await api("/api/workbooks")).body.workbooks.length;
  const initial = await count();
  assert.equal((await stage({ "x-import-size": String(bytes.length + 1) })).status, 400);
  assert.equal((await stage({ "x-import-size": String(bytes.length - 1) })).status, 400);
  assert.equal((await stage({ "x-import-size": String(31 * 1024 * 1024) })).status, 413);
  assert.equal((await stage({ "x-import-ticket": "bad" })).status, 400);
  assert.equal((await stage()).body.size, bytes.length);
  assert.equal(await count(), initial);
  await api("/api/imports", { method: "DELETE", headers });
  assert.equal((await commit()).status, 410);
  assert.equal(await count(), initial);
  assert.equal((await stage()).status, 201);
  await api("/api/imports", { method: "DELETE", headers: other });
  assert.equal((await commit(other)).status, 410);
  assert.equal((await commit({ ...headers, "idempotency-key": "af".repeat(16) })).status, 410);
  const results = await Promise.all([commit(), commit()]);
  assert.ok(results.every((res) => res.status === 201));
  assert.equal(results[0].body.id, results[1].body.id);
  assert.equal((await api("/api/workbooks/" + results[0].body.id)).body.sheets[0].cells.A2, "牛奶");
  assert.equal(await count(), initial + 1);
});

test("普通压缩包改名为 Excel 不得创建空白表格", async () => {
  const { default: JSZip } = await import("jszip");
  const body = await new JSZip().file("说明.txt", "普通文件").generateAsync({ type: "nodebuffer" });
  const before = (await api("/api/workbooks")).body.workbooks.length;
  const rejected = await api("/api/import", { method: "POST", headers: { "x-filename": "invalid.xlsx" }, body });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.message, /没有可读取的/);
  assert.equal((await api("/api/workbooks")).body.workbooks.length, before);
});

test("二进制 Excel 导入保留多表、单元格类型、合并和隐藏，错误文件不产生空工作簿", async () => {
  const { utils, write } = await import("xlsx");
  const book = utils.book_new();
  const main = utils.aoa_to_sheet([["登记表"], ["编号", "是否提交", "时间", "标题"], ["00023", true, 45890, "=1+1"]]);
  main["!merges"] = [utils.decode_range("A1:D1")];
  main.C3.z = "yyyy-mm-dd";
  utils.book_append_sheet(book, main, "清单");
  utils.book_append_sheet(book, utils.aoa_to_sheet([["原始记录"]]), "归档");
  utils.book_set_sheet_visibility(book, 1, 1);
  const data = write(book, { type: "buffer", bookType: "biff8" });
  const headers = { "x-filename": encodeURIComponent("交接记录.xls"), "idempotency-key": "0".repeat(31) + "a" };
  const upload = (body, h = headers) => api("/api/import", { method: "POST", body, headers: h });
  const initial = (await api("/api/workbooks")).body.workbooks.length;
  assert.equal((await upload("不是电子表格")).status, 400);
  assert.equal((await upload(Buffer.alloc(0))).status, 400);
  assert.equal((await upload(data, { "x-filename": "%ff" })).status, 400);
  assert.equal((await api("/api/workbooks")).body.workbooks.length, initial);
  const [one, two] = await Promise.all([upload(data), upload(data)]);
  assert.equal(one.status, 201, one.body.message);
  assert.equal(one.body.id, two.body.id);
  assert.equal(one.body.title, "交接记录");
  const { body: { sheets } } = await api("/api/workbooks/" + one.body.id);
  const [sheet, saved] = sheets;
  assert.equal(saved.hidden, true);
  assert.deepEqual(sheet.merges, ["A1:D1"]);
  assert.equal(sheet.cells.A3, "00023");
  assert.equal(sheet.cells.B3, true);
  assert.equal(sheet.cells.C3, 45890);
  assert.equal(sheet.styles.C3.nf, "yyyy-mm-dd");
  assert.equal(sheet.cells.D3, '="=1+1"');
  assert.equal((await api("/api/workbooks")).body.workbooks.length, initial + 1);
});

test("export xlsx/csv, import back, history, trash", async () => {
  const { body: list } = await api("/api/workbooks");
  const id = list.workbooks.find((w) => w.title === "Agent 表").id;
  const x = await api(`/api/workbooks/${id}/export?format=xlsx`);
  assert.equal(x.status, 200);
  assert.ok(x.body.length > 1000);
  assert.match(x.headers.get("content-disposition"), /filename\*=UTF-8''Agent/);
  const csv = await api(`/api/workbooks/${id}/export?format=csv`);
  assert.match(csv.body.toString("utf8"), /月份,金额,占比/);

  const imp = await fetch(`${base}/api/import`, { method: "POST", headers: { "x-filename": encodeURIComponent("回读.xlsx") }, body: x.body });
  assert.equal(imp.status, 201);
  const imported = await imp.json();
  const { body: back } = await api(`/api/workbooks/${imported.id}`);
  assert.equal(back.title, "回读");
  assert.ok(Object.values(back.sheets[0].cells).some((v) => typeof v === "string" && v.startsWith("=SUM(")));
  assert.equal(back.sheets[0].styles.A1.b, true);
  assert.equal(back.sheets[1].name, "明细2");

  const csvImp = await fetch(`${base}/api/import`, { method: "POST", headers: { "x-filename": encodeURIComponent("数据.csv") }, body: "名称,数量,日期\n苹果,3,2026/11/28\n\"梨,大\",5,2026/11/29\n" });
  const csvDoc = await (await fetch(`${base}/api/workbooks/${(await csvImp.json()).id}`)).json();
  assert.equal(csvDoc.sheets[0].cells.A3, "梨,大");
  assert.equal(typeof csvDoc.sheets[0].cells.C2, "number");

  const hist = await api(`/api/workbooks/${id}/history`);
  assert.ok(hist.body.versions.length >= 1);
  const snap = hist.body.versions.at(-1);
  const restored = await api(`/api/workbooks/${id}/history/${snap.id}/restore`, { method: "POST" });
  assert.equal(restored.status, 200);

  assert.equal((await api(`/api/workbooks/${id}`, { method: "DELETE" })).status, 200);
  assert.ok(!(await api("/api/workbooks")).body.workbooks.some((w) => w.id === id));
  assert.ok((await api("/api/workbooks?view=trash")).body.workbooks.some((w) => w.id === id));
  await api(`/api/workbooks/${id}/restore`, { method: "POST" });
  assert.ok((await api("/api/workbooks")).body.workbooks.some((w) => w.id === id));
});

test("legacy 0.1 cells endpoint still works", async () => {
  const { body: list } = await api("/api/workbooks");
  const w = list.workbooks.at(-1);
  const r = await api(`/api/workbooks/${w.id}/cells`, { method: "POST", json: { updates: { Z1: "x" }, expectedVersion: w.version } });
  assert.equal(r.status, 200);
  const stale = await api(`/api/workbooks/${w.id}/cells`, { method: "POST", json: { updates: { Z1: "y" }, expectedVersion: 1 } });
  assert.equal(stale.status, 409);
});

test("row/col groups follow inserts; pivot tables via ops and MCP", async () => {
  const { body: doc } = await api("/api/workbooks", { method: "POST", json: { title: "分组透视" } });
  const sheet = doc.sheets[0].id;
  let r = await api(`/api/workbooks/${doc.id}/ops`, {
    method: "POST",
    json: {
      expectedVersion: doc.version,
      ops: [
        { type: "setCells", sheet, cells: { A1: "部门", B1: "人", C1: "金额", A2: "研发", B2: "甲", C2: 10, A3: "研发", B3: "乙", C3: 5, A4: "市场", B4: "丙", C4: 7 } },
        { type: "group", sheet, axis: "row", start: 1, end: 3 },
        { type: "group", sheet, axis: "row", start: 2, end: 3 },
        { type: "groupToggle", sheet, axis: "row", start: 2, end: 3 },
        { type: "insertRows", sheet, index: 0, count: 1 },
      ],
    },
  });
  assert.equal(r.status, 200);
  let { body: now } = await api(`/api/workbooks/${doc.id}`);
  assert.deepEqual(now.sheets[0].groups.rows, [
    { start: 2, end: 4, collapsed: false },
    { start: 3, end: 4, collapsed: true },
  ]);
  r = await api(`/api/workbooks/${doc.id}/ops`, {
    method: "POST",
    json: {
      expectedVersion: r.body.version,
      ops: [
        { type: "deleteRows", sheet, index: 0, count: 1 },
        { type: "addSheet", id: "pv", name: "透视" },
        { type: "pivot", sheet: "pv", pivot: { source: { sheet, range: "A1:C4" }, rows: [0], cols: [], values: [{ col: 2, agg: "sum" }, { col: 1, agg: "counta" }], filters: {} } },
      ],
    },
  });
  assert.equal(r.status, 200);
  ({ body: now } = await api(`/api/workbooks/${doc.id}`));
  const pv = now.sheets.find((s) => s.id === "pv");
  assert.deepEqual([pv.cells.A1, pv.cells.B1, pv.cells.C1], ["部门", "求和项:金额", "计数项:人"]);
  assert.deepEqual([pv.cells.A2, pv.cells.B2, pv.cells.C2], ["市场", 7, 1]);
  assert.deepEqual([pv.cells.A3, pv.cells.B3, pv.cells.C3], ["研发", 15, 2]);
  assert.deepEqual([pv.cells.A4, pv.cells.B4], ["总计", 22]);

  const made = await sc("pivot.create", { workbook: doc.id, sheet: "Sheet1", source: "A1:C4", rows: ["B"], cols: ["A"], values: [{ column: "C", agg: "max" }] });
  assert.deepEqual(made.values[0], ["最大值项:金额", "市场", "研发", "总计"]);
  assert.deepEqual(made.values.at(-1), ["总计", 7, 10, 10]);
  await sc("range.write", { workbook: doc.id, sheet: "Sheet1", range: "C2", values: [[100]], expectedVersion: (await sc("range.read", { workbook: doc.id, range: "A1" })).version });
  await sc("pivot.refresh", { workbook: doc.id, sheet: made.sheet });
  const again = await sc("range.read", { workbook: doc.id, sheet: made.sheet, range: "A1:D6" });
  assert.equal(again.values.at(-1)[3], 100);

  const source = { workbook: doc.id, sheet: "Sheet1" };
  const config = { ...source, targetSheet: "Sheet1", at: "F2", source: "A1:C4", rows: ["A", "B"],
    display: { subtotal: true }, values: [{ column: "C", agg: "median" }, { column: "C", agg: "sum", show: "parentRow" }] };
  const placed = await sc("pivot.create", config);
  assert.equal(placed.range, "F2:I8");
  assert.deepEqual(placed.values.at(-2).slice(2), [52.5, 105 / 112]);
  assert.equal((await call("pivot.create", config)).isError, true);
  const query = { ...source, range: "H7", withPivotRows: true };
  const detail = await sc("range.read", query);
  assert.deepEqual(detail.pivotDetail.rowNumbers, [2, 3]);
  assert.deepEqual(detail.pivotDetail.rowLabels, ["研发"]);
  assert.equal(detail.version, placed.version);
  assert.equal((await call("range.read", { ...query, localOnly: true, sheet })).isError, true);
  await sc("range.write", { ...source, range: "C2", values: [[60]], expectedVersion: placed.version });
  assert.equal((await call("range.read", query)).isError, true);
  await sc("pivot.refresh", { ...source, cell: "H7" });
  const latest = await sc("range.read", { ...query, detailOffset: 1 });
  assert.equal(latest.pivotDetail.total, 2);
  assert.equal(latest.pivotDetail.value, 32.5);
  assert.deepEqual(latest.pivotDetail.rowNumbers, [3]);
});

test("rich text runs, cell images, rotation and filter views survive export/import; mentions", async () => {
  const { body: doc } = await api("/api/workbooks", { method: "POST", json: { title: "富文本" } });
  const sheet = doc.sheets[0].id;
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const r = await api(`/api/workbooks/${doc.id}/ops`, {
    method: "POST",
    json: {
      expectedVersion: doc.version,
      ops: [
        { type: "setCells", sheet, cells: { A1: "重要提醒", B1: "竖排", C1: "斜", A2: 1, A3: 2 }, styles: { A1: { runs: [{ start: 0, end: 2, b: true, fc: "#f54a45" }] }, B1: { vt: true }, C1: { rot: 45 }, D1: { img: png } } },
        { type: "filterView", sheet, action: "add", view: { id: "v1", name: "我的", range: "A1:A3", criteria: { 0: { cond: { op: "gt", a: 1 } } } } },
        { type: "insertCols", sheet, index: 0, count: 1 },
        { type: "comment", sheet, action: "add", cell: "B2", text: "@Agent 帮忙核对", mentions: ["Agent"] },
      ],
    },
  });
  assert.equal(r.status, 200);
  const { body: now } = await api(`/api/workbooks/${doc.id}`);
  const s = now.sheets[0];
  assert.deepEqual(s.styles.B1.runs, [{ start: 0, end: 2, b: true, fc: "#f54a45" }]);
  assert.equal(s.filterViews[0].range, "B1:B3");
  assert.ok(s.filterViews[0].criteria[1]);
  const listed = await sc("comment.list", { workbook: doc.id, mentioned: "Agent" });
  assert.equal(listed.threads.length, 1);
  await sc("comment.reply", { workbook: doc.id, cell: "B2", text: "好的 @张三", resolve: true });

  const x = await api(`/api/workbooks/${doc.id}/export?format=xlsx`);
  const imp = await fetch(`${base}/api/import`, { method: "POST", headers: { "x-filename": "rt.xlsx" }, body: x.body });
  const back = await (await fetch(`${base}/api/workbooks/${(await imp.json()).id}`)).json();
  const b = back.sheets[0];
  assert.equal(b.cells.B1, "重要提醒");
  assert.equal(b.filterViews?.[0]?.name, "我的");
  assert.equal(b.filterViews[0].range, "B1:B3");
  assert.deepEqual(b.filterViews[0].criteria, s.filterViews[0].criteria);
  assert.deepEqual(b.styles.B1.runs, [{ start: 0, end: 2, b: true, fc: "#f54a45" }]);
  assert.equal(b.styles.C1.vt, true);
  assert.equal(b.styles.D1.rot, 45);
  assert.match(b.styles.E1.img, /^data:image\/png;base64,/);
});

test("insert/delete cells with shift, pivots on an existing sheet, IMPORTRANGE across workbooks", async () => {
  const { body: a } = await api("/api/workbooks", { method: "POST", json: { title: "源表" } });
  const sa = a.sheets[0].id;
  await api(`/api/workbooks/${a.id}/ops`, { method: "POST", json: { expectedVersion: a.version, ops: [{ type: "setCells", sheet: sa, cells: { A1: "名", B1: "值", A2: "甲", B2: 1, A3: "乙", B3: 2, A4: "甲", B4: 3 } }] } });
  const { body: b } = await api("/api/workbooks", { method: "POST", json: { title: "汇总表" } });
  const sb = b.sheets[0].id;
  let r = await api(`/api/workbooks/${b.id}/ops`, {
    method: "POST",
    json: {
      expectedVersion: b.version,
      ops: [
        { type: "setCells", sheet: sb, cells: { A1: `=IMPORTRANGE("${a.id}","Sheet1!A1:B4")`, D1: 1, D2: 2, D3: 3, E1: "x" } },
        { type: "insertCells", sheet: sb, range: "D2", shift: "down" },
        { type: "deleteCells", sheet: sb, range: "E1", shift: "left" },
        { type: "pivot", sheet: sb, id: "pv1", pivot: { source: { sheet: sb, range: "A1:B4" }, rows: [0], cols: [], values: [{ col: 1, agg: "sum" }], filters: {}, at: "G1" } },
      ],
    },
  });
  assert.equal(r.status, 200);
  const { body: now } = await api(`/api/workbooks/${b.id}`);
  const s = now.sheets[0];
  assert.deepEqual([s.cells.D1, s.cells.D2, s.cells.D3, s.cells.D4, s.cells.E1], [1, undefined, 2, 3, undefined]);
  // 批次内新写入的 IMPORTRANGE 立即参与服务端汇总，不能写回一张空表。
  assert.equal(s.pivots[0].at, "G1");
  assert.equal(s.pivots[0].out, "G1:H4");
  assert.equal(s.cells.H4, 6);
  assert.deepEqual(new Set([s.cells.H2, s.cells.H3]), new Set([4, 2]));
  // MCP 读取时带跨表数据
  const read = await sc("range.read", { workbook: b.id, range: "A1:B4" });
  assert.deepEqual(read.values, [["名", "值"], ["甲", 1], ["乙", 2], ["甲", 3]]);
  const localRead = await call("range.read", { workbook: b.id, sheet: sb, range: "A1:B4", localOnly: true });
  assert.equal(localRead.isError, true);
  assert.equal(localRead.structuredContent.error, "external_dependency");
  // 生成区的限制在服务端同样生效。旧接口不能直接改值，整批失败也不能留下前半次操作。
  const blocked = await api(`/api/workbooks/${b.id}/ops`, { method: "POST", json: {
    expectedVersion: now.version, ops: [{ type: "setCells", sheet: sb, cells: { J5: "旧稿" } }, { type: "clear", sheet: sb, range: "H4" }],
  } });
  assert.equal(blocked.status, 400);
  assert.equal((await api(`/api/workbooks/${b.id}/cells`, { method: "POST", json: { updates: { H4: "覆盖" } } })).status, 400);
  assert.equal((await api(`/api/workbooks/${b.id}`)).body.sheets[0].cells.J5, undefined);
  r = await api(`/api/workbooks/${b.id}/ops`, { method: "POST", json: { expectedVersion: now.version, ops: [{ type: "pivot", sheet: sb, id: "pv1", pivot: null }] } });
  assert.equal(r.status, 200);
  const { body: after } = await api(`/api/workbooks/${b.id}`);
  assert.equal(after.sheets[0].pivots.length, 0);
  assert.equal(after.sheets[0].cells.G1, undefined);
});

test("只取跨表展开数据的部分列也要按权限重新取值，未就绪时保留原汇总", async () => {
  const create = async (title) => (await api("/api/workbooks", { method: "POST", json: { title } })).body;
  const src = await create("分店收入");
  const dest = await create("透视统计");
  const write = (doc, ops) => api(`/api/workbooks/${doc.id}/ops`, {
    method: "POST", json: { includePivotResults: true, ops: ops.map((op) => ({ ...op, sheet: doc.sheets[0].id })) },
  });
  const values = { A1: "编号", B1: "区域", C1: "金额", A2: 1, B2: "华北", C2: 15, A3: 2, B3: "华北", C3: 16 };
  await write(src, [{ type: "setCells", cells: values }]);
  const result = await write(dest, [
    { type: "setCells", cells: { A1: `=IMPORTRANGE("${src.id}","Sheet1!A1:C3")` } },
    { type: "pivot", id: "sum", pivot: {
      source: { sheet: dest.sheets[0].id, range: "B1:C3" }, at: "E1", rows: [1], cols: [], values: [{ col: 2, agg: "sum" }],
    } },
  ]);
  assert.equal(result.status, 200);
  assert.equal(result.body.pivotResults[0].cells.F3, 31);
  assert.equal(result.body.pivotResults[0].cells.A1, undefined);
  const refresh = { type: "pivot", id: "sum", committedPivot: { cells: { F3: 123 } } };
  await write(src, [{ type: "setCells", cells: { C3: 40 } }]);
  assert.equal((await write(dest, [refresh])).body.pivotResults[0].cells.F3, 55);
  await api(`/api/workbooks/${src.id}`, { method: "DELETE" });
  assert.equal((await write(dest, [refresh])).status, 400);
  assert.equal((await api(`/api/workbooks/${dest.id}`)).body.sheets[0].cells.F3, 55);
});

test("受保护的数据在写锁内按访问者身份校验，老接口、跨表批次与快照还原遵守同一保护", async () => {
  const person = (id, label = id) => ({ kind: "user", id, label });
  const as = (v) => ({ "x-pac-visitor": JSON.stringify(v) });
  const owner = as(person("owner"));
  const setter = as(person("setter", "Grace"));
  const allowed = person("trusted", "Sam");
  const other = as(person("other", "Sam"));
  const { body: doc } = await api("/api/workbooks", { method: "POST", headers: owner, json: { title: "保护" } });
  const sheet = doc.sheets[0].id;
  const path = "/api/workbooks/" + doc.id;
  const edit = (headers, ...ops) => api(path + "/ops", { method: "POST", headers, json: { ops } });
  const write = (value) => ({ type: "setCells", sheet, cells: { B2: value } });
  const lock = { type: "protect", action: "add", sheet, id: "p", range: "$B$2:B4", owner: "other",
    editors: ["Sam"], editorAccounts: [allowed], note: "已审核" };
  assert.equal((await edit(setter, write(1), lock)).status, 200);
  const protectedDoc = (await api(path)).body;
  const p = protectedDoc.sheets[0].protected[0];
  assert.equal(p.owner, "Grace");
  assert.equal(p.ownerIdentity.id, "setter");
  assert.equal(p.range, "B2:B4");
  for (const headers of [other, as(person("not-setter", "Grace")), as({ ...allowed, kind: "bot" }), {}]) {
    assert.equal((await edit(headers, write(2))).status, 403);
  }
  const changes = [
    { type: "setCells", sheet, styles: { B2: { b: true } } },
    { type: "setStyle", sheet, range: "B3", patch: { nf: "@" } },
    { type: "validation", sheet, range: "B3", rule: { kind: "checkbox" } },
    { type: "moveRange", sheet, from: "D3:F5", toCol: 0, toRow: 0 },
    { type: "clear", sheet, ranges: ["A2", "B4"] },
    { type: "sort", sheet, range: "A1:C3" },
    { type: "deleteRows", sheet, index: 1, count: 2 },
    { type: "deleteCells", sheet, range: "A2", shift: "left" },
    { type: "protect", sheet, id: "p", action: "remove" },
    { type: "protect", sheet, id: "p", action: "update", patch: { editors: ["Alex"] } },
    { type: "restoreSheet", data: doc.sheets[0] },
    { type: "restoreWorkbook", sheets: doc.sheets },
  ];
  for (const op of changes) {
    const r = await edit(other, { type: "setCells", sheet, cells: { A1: "不得部分提交" } }, op);
    assert.equal(r.status, 403, JSON.stringify(op));
  }
  assert.equal((await api(path + "/cells", { method: "POST", headers: other, json: { updates: { B2: 2 } } })).status, 403);
  const after = (await api(path)).body;
  assert.equal(after.sheets[0].cells.A1, undefined);
  assert.equal(after.version, protectedDoc.version);
  assert.equal((await edit(other, { type: "setCells", sheet, cells: { C1: 20 } })).status, 200);
  assert.equal((await edit(as(person("trusted", "new-name")), write(3))).status, 200);
  assert.equal((await edit(owner, write(4))).status, 200);
  assert.equal((await edit(setter, write(5))).status, 200);
  const locked = await edit(owner, { type: "protect", action: "sheet", sheet });
  assert.equal(locked.status, 200);
  assert.equal((await edit(setter, write(6))).status, 403);
  assert.equal((await edit(other, { type: "protect", sheet, action: "sheet", off: true })).status, 403);
  await sc("range.write", { workbook: doc.id, range: "B2", values: [[7]], expectedVersion: locked.body.version });
  assert.equal((await api(path)).body.sheets[0].cells.B2, 7);
});

test("剪贴板权限：仅创建者时其他人不能下载，也不能改这个设置", async () => {
  const asUser = (label) => ({ "x-pac-visitor": JSON.stringify({ kind: "user", id: label, label }) });
  const res = await fetch(`${base}/api/workbooks`, { method: "POST", headers: { "content-type": "application/json", ...asUser("alice") }, body: JSON.stringify({ title: "权限" }) });
  const doc = await res.json();
  let r = await fetch(`${base}/api/workbooks/${doc.id}/ops`, { method: "POST", headers: { "content-type": "application/json", ...asUser("bob") }, body: JSON.stringify({ expectedVersion: doc.version, ops: [{ type: "settings", settings: { copy: "owner" } }] }) });
  assert.equal(r.status, 400);
  r = await fetch(`${base}/api/workbooks/${doc.id}/ops`, { method: "POST", headers: { "content-type": "application/json", ...asUser("alice") }, body: JSON.stringify({ expectedVersion: doc.version, ops: [{ type: "settings", settings: { copy: "owner" } }] }) });
  assert.equal(r.status, 200);
  assert.equal((await fetch(`${base}/api/workbooks/${doc.id}/export?format=xlsx`, { headers: asUser("bob") })).status, 403);
  assert.equal((await fetch(`${base}/api/workbooks/${doc.id}/export?format=xlsx`, { headers: asUser("alice") })).status, 200);
});

test("创建副本、下载和复制独立授权，同名用户与机器人不能代替创建者，历史版本沿用当前权限", async () => {
  const actor = (id, kind = "user", label = "editor") => ({ "x-pac-visitor": JSON.stringify({ kind, id, label }) });
  const owner = actor("alice");
  const other = actor("bob");
  const { body: doc } = await api("/api/workbooks", { method: "POST", headers: owner, json: { title: "权限验证" } });
  const basePath = `/api/workbooks/${doc.id}`;
  const settings = (headers, policy) => api(basePath + "/ops", {
    method: "POST", headers, json: { ops: [{ type: "settings", settings: policy, by: "editor" }] },
  });
  const duplicate = (headers) => api(basePath + "/duplicate", { method: "POST", headers, json: {} });
  const { body: snapshot } = await api(basePath + "/versions", { method: "POST", headers: owner, json: { name: "开放时期" } });
  assert.equal((await settings(owner, { copy: "owner" })).status, 200);
  const upload = await fetch(base + basePath + "/files", { method: "POST", headers: { ...owner, "content-type": "text/plain" }, body: "example" });
  const file = await upload.json();
  const filePath = basePath + "/files/" + file.id;
  for (const headers of [{}, other, actor("alice", "bot")]) {
    assert.equal((await settings(headers, { copy: "everyone", export: "everyone" })).status, 400);
    assert.equal((await duplicate(headers)).status, 403);
    assert.equal((await api(basePath + "/duplicate?version=" + snapshot.id, { method: "POST", headers })).status, 403);
    assert.equal((await api(basePath + "/export?format=csv&version=" + snapshot.id, { headers })).status, 403);
    for (const format of ["csv", "tsv", "ods"]) {
      assert.equal((await api(basePath + "/export?format=" + format, { headers })).status, 403);
    }
    assert.equal((await api(filePath + "?download=1", { headers })).status, 403);
    assert.equal((await api(filePath, { headers })).status, 200);
  }
  assert.equal((await settings(owner, { export: "invalid" })).status, 400);
  assert.equal((await settings(owner, { copy: null })).status, 400);
  assert.equal((await settings(owner, { unrelated: "everyone" })).status, 400);
  assert.equal((await duplicate(actor("alice", "user", "renamed"))).status, 201);
  assert.equal((await settings(owner, { export: "everyone" })).status, 200);
  assert.equal((await api(basePath + "/source", { headers: other })).status, 403);
  assert.equal((await duplicate(other)).status, 201);
  assert.equal((await api(filePath + "?download=1", { headers: other })).status, 200);
  const policy = { export: "owner", copy: "everyone" };
  assert.equal((await settings(owner, policy)).status, 200);
  assert.equal((await api(basePath + "/source", { headers: other })).status, 200);
  assert.equal((await duplicate(other)).status, 403);
  assert.deepEqual((await api(basePath + "/permissions", { headers: other })).body.settings, policy);
  const version = await api(basePath + "/versions/" + snapshot.id, { headers: other });
  assert.deepEqual(version.body.settings, policy);
  assert.equal(version.body.createdBy.id, "alice");
  assert.equal(version.body.docVersion, doc.version);
});

test("单元格历史图片仅在原工作簿预览，复制和下载权限单独校验", async () => {
  const headers = { "x-pac-visitor": JSON.stringify({ id: "history", kind: "user", label: "Yun" }) };
  const create = async () => (await api("/api/workbooks", { method: "POST", headers, json: {} })).body;
  const doc = await create(), sheet = doc.sheets[0].id;
  const path = "/api/workbooks/" + doc.id;
  const send = (...ops) => api(path + "/ops", { method: "POST", headers, json: { ops } });
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  assert.equal((await send({ type: "setCells", sheet, styles: { A1: { img: "data:image/png;base64," + png } } },
    { type: "settings", settings: { copy: "owner", export: "everyone" } })).status, 200);
  const log = (await api(path + "/cellhistory?cell=A1&sheet=" + sheet)).body.entries;
  const name = log[0].afterInfo.image;
  const image = path + "/cellhistory/" + name;
  const preview = await api(image);
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body, Buffer.from(png, "base64"));
  assert.equal(preview.headers.get("content-type"), "image/png");
  assert.match(preview.headers.get("cache-control"), /no-store/);
  assert.equal((await api(image + "?copy=1")).status, 403);
  assert.equal((await api(image + "?download=1")).status, 200);
  assert.equal((await api(image + "?copy=1", { headers })).status, 200);
  assert.equal((await send({ type: "settings", settings: { copy: "everyone", export: "owner" } })).status, 200);
  assert.equal((await api(image + "?download=1")).status, 403);
  assert.equal((await api(image + "?copy=1")).status, 200);
  assert.equal((await api(image + "?download=1&copy=1")).status, 403);
  assert.equal((await api("/api/workbooks/" + (await create()).id + "/cellhistory/" + name)).status, 404);
});

test("Excel 附件预览和转换按最新权限与真实引用检查，预览不加载工作簿外部图片", async () => {
  const as = (id) => ({ "x-pac-visitor": JSON.stringify({ kind: "user", id, label: "editor" }) });
  const owner = as("a"), guest = as("b");
  const { body: book } = await api("/api/workbooks", { method: "POST", headers: owner, json: {} });
  const path = "/api/workbooks/" + book.id;
  const { toXlsx } = await import("../src/server/io.js");
  const { newSheet } = await import("../src/shared/model.js");
  const source = newSheet("简报", "a");
  source.cells = { A1: 10, A2: 20, A3: "=SUM(A1:A2)", A4: '=IMAGE("https://example.invalid/pic.png")' };
  const { body: file } = await api(path + "/files", {
    method: "POST", headers: { ...owner, "content-type": "application/octet-stream", "x-filename": "sample.xlsx" },
    body: await toXlsx({ sheets: [source] }),
  });
  const url = path + "/files/" + file.id;
  const setup = async (...ops) => {
    const result = await api(path + "/ops", { method: "POST", headers: owner, json: { ops } });
    assert.equal(result.status, 200, result.body.message);
  };
  const attach = (files) => ({ type: "setCells", sheet: book.sheets[0].id, cells: {}, styles: { B2: { files } } });
  const convert = (headers, query = "") => api(url + "/import" + query, { method: "POST", headers });
  assert.equal((await convert(owner)).status, 404);
  await setup(attach([{ ...file, name: "交付.xlsx" }]));
  const preview = await api(url + "/preview", { headers: guest });
  assert.equal(preview.status, 200);
  const sheet = preview.body.sheets[0];
  assert.equal(preview.body.results[sheet.id].A3, 30);
  assert.equal(preview.body.results[sheet.id].A4, "[图片]");
  assert.equal((await convert(owner, "?name=sample.xlsx")).status, 404);
  await setup({ type: "settings", settings: { export: "owner", copy: "everyone" } });
  assert.equal((await api(url + "/preview", { headers: guest })).status, 403);
  assert.equal((await convert(guest)).status, 403);
  const original = (await api(path)).body;
  const receipt = await convert(owner);
  assert.equal(receipt.status, 201);
  assert.equal(receipt.body.title, "交付");
  assert.notEqual(receipt.body.id, book.id);
  const next = (await api("/api/workbooks/" + receipt.body.id)).body;
  assert.equal(next.sheets[0].cells.A3, "=SUM(A1:A2)");
  assert.equal(next.createdBy.id, "a");
  assert.equal((await api(path)).body.version, original.version);
  await setup(attach(null));
  assert.equal((await convert(owner)).status, 404);
});

test("附件支持改名下载和媒体分段，文本预览不能绕过下载权限或执行网页", async () => {
  const as = (id) => ({ "x-pac-visitor": JSON.stringify({ kind: "user", id, label: "editor" }) });
  const owner = as("a"), guest = as("b");
  const { body: doc } = await api("/api/workbooks", { method: "POST", headers: owner, json: {} });
  const path = "/api/workbooks/" + doc.id;
  const upload = async (name, type, body) => {
    const res = await api(path + "/files", {
      method: "POST", headers: { ...owner, "content-type": type, "x-filename": encodeURIComponent(name) }, body,
    });
    return base + path + "/files/" + res.body.id;
  };
  const audio = await upload("原始.mp3", "audio/mpeg", "abcdefghij");
  const csv = await upload("数据.csv", "text/csv", "区域,季度\n华东,四季度");
  const script = await upload("伪装.txt", "text/html", "<script></script>");
  const settings = await api(path + "/ops", {
    method: "POST", headers: owner, json: { ops: [{ type: "settings", settings: { export: "owner" } }] },
  });
  assert.equal(settings.status, 200);
  const head = await fetch(audio, { method: "HEAD", headers: guest });
  assert.equal(head.headers.get("accept-ranges"), "bytes");
  assert.equal(head.headers.get("content-length"), "10");
  assert.equal(await head.text(), "");
  for (const [part, expected, range] of [
    ["1-4", "bcde", "1-4"], ["7-", "hij", "7-9"], ["8-17", "ij", "8-9"], ["-2", "ij", "8-9"],
  ]) {
    const res = await fetch(audio, { headers: { ...guest, range: "bytes=" + part } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("content-range"), "bytes " + range + "/10");
    assert.equal(res.headers.get("content-length"), String(expected.length));
    assert.equal(await res.text(), expected);
  }
  for (const range of ["bytes=8-1", "bytes=10-", "bytes=-0"]) {
    const res = await fetch(audio, { headers: { ...guest, range } });
    assert.equal(res.status, 416);
    assert.equal(res.headers.get("content-range"), "bytes */10");
  }
  const renamed = audio + "?download=1&name=" + encodeURIComponent("验收/计划\r\n.mp3");
  const file = await fetch(renamed, { headers: owner });
  assert.ok(file.headers.get("content-disposition").endsWith(encodeURIComponent("验收_计划__.mp3")));
  assert.equal(await file.text(), "abcdefghij");
  for (const target of [renamed, csv, csv + "?preview=text&download=1", script]) {
    assert.equal((await fetch(target, { headers: { ...guest, range: "bytes=1-2" } })).status, 403);
    assert.equal((await fetch(target, { method: "HEAD", headers: guest })).status, 403);
  }
  const preview = await fetch(csv + "?preview=text", { headers: guest });
  assert.equal(preview.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(preview.headers.get("x-content-type-options"), "nosniff");
  assert.equal(preview.headers.get("content-security-policy"), "sandbox");
  assert.equal(await preview.text(), "区域,季度\n华东,四季度");
  assert.equal((await fetch(script + "?preview=text", { headers: guest })).status, 415);
});

test("暂存附件按工作簿及账号隔离，版本和保护校验通过后才归档，取消不能删除已归档文件", async () => {
  const as = (id) => ({ "x-pac-visitor": JSON.stringify({ kind: "user", id, label: "Ann" }) });
  const owner = as("owner"), guest = as("guest");
  const { body: doc } = await api("/api/workbooks", { method: "POST", headers: owner, json: {} });
  const sheet = doc.sheets[0].id;
  const path = "/api/workbooks/" + doc.id;
  const file = path + "/files/pending";
  const key = "e".repeat(32);
  const headers = { ...guest, "content-type": "text/plain", "x-filename": "plan.txt", "idempotency-key": key };
  const upload = (body) => api(file, { method: "POST", headers, body });
  const send = (by, ops, expectedVersion) => api(path + "/ops", { method: "POST", headers: by, json: { ops, expectedVersion } });
  const { status, body: item } = await upload("project");
  assert.equal(status, 201);
  assert.equal(item.hash, undefined);
  assert.equal(item.owner, undefined);
  assert.deepEqual((await api(file, { headers })).body, item);
  assert.equal((await api(file, { headers: { ...headers, ...owner } })).status, 404);
  assert.equal((await api(file, { headers: guest })).status, 400);
  const archived = path + "/files/" + item.id;
  assert.equal((await api(archived)).status, 404);
  assert.equal((await upload("different file")).status, 409);
  assert.deepEqual((await upload("project")).body, item);
  const add = (ref) => ({ type: "setCells", sheet, cells: {}, styles: { [ref]: { files: [item] } } });
  assert.equal((await send(owner, [add("A2")])).status, 404);
  const lock = { type: "protect", action: "add", sheet, range: "B2:B4", id: "p" };
  assert.equal((await send(owner, [lock])).status, 200);
  assert.equal((await send(guest, [add("A2")], doc.version)).status, 409);
  assert.ok((await send(guest, [add("B2")])).status >= 400);
  assert.equal((await api(archived)).status, 404);
  assert.equal((await send(guest, [add("A2")])).status, 200);
  assert.equal((await api(file, { headers, method: "DELETE" })).status, 200);
  assert.equal((await api(archived)).body.toString(), "project");
  assert.equal((await api(path)).body.sheets[0].styles.A2.files[0].name, "plan.txt");
  const next = { ...headers, "idempotency-key": "a".repeat(32) };
  const { body: other } = await api(file, { method: "POST", headers: next, body: "temporary" });
  await api(file, { method: "DELETE", headers: next });
  assert.equal((await api(file, { headers: next })).status, 404);
  assert.equal((await send(guest, [{ type: "setCells", sheet, styles: { C2: { files: [other] } } }])).status, 404);
});

test("图片评论只接受当前工作簿内真实存在的图片，预览和下载遵守原权限，复制表格去掉讨论", async () => {
  const headers = { "x-pac-visitor": JSON.stringify({ id: "photos", kind: "user", label: "Ann" }) };
  const create = async () => (await api("/api/workbooks", { method: "POST", headers, json: {} })).body;
  const doc = await create(), other = await create();
  const path = "/api/workbooks/" + doc.id;
  const upload = async (id, bytes, type = "image/png") => {
    const { body: { id: fid, size, name, type: mime } } = await api("/api/workbooks/" + id + "/files", {
      method: "POST", headers: { ...headers, "x-filename": "doc.png", "content-type": type }, body: bytes,
    });
    return { id: fid, type: mime, name, size };
  };
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const pic = await upload(doc.id, png);
  const bad = await upload(doc.id, Buffer.from("This is not a picture"));
  const wrongBook = await upload(other.id, png);
  const wrongType = await upload(doc.id, png, "image/png-stub");
  const send = (...ops) => api(path + "/ops", { method: "POST", headers, json: { ops } });
  const baseOp = { type: "comment", sheet: doc.sheets[0].id, action: "add", cell: "$a$1", itemId: "pic", text: "" };
  for (const invalid of [bad, wrongBook, { ...pic, name: "changed.png" }, { ...pic, size: 1000 }]) {
    assert.equal((await send({ ...baseOp, images: [invalid] })).status, 422);
  }
  assert.equal((await api(path)).body.version, doc.version);
  assert.equal((await send({ ...baseOp, images: [pic] }, { type: "settings", settings: { export: "owner" } })).status, 200);
  const original = (await api(path)).body.sheets[0].comments.A1;
  assert.deepEqual(original.items[0].images, [pic]);
  assert.equal((await send({ ...baseOp, action: "edit", images: [wrongBook] })).status, 422);
  const thread = structuredClone(original);
  thread.items[0].images = [wrongBook];
  assert.equal((await send({ ...baseOp, action: "restore", thread })).status, 422);
  assert.deepEqual((await api(path)).body.sheets[0].comments.A1, original);
  assert.equal((await api(path + "/files/" + pic.id)).status, 200);
  assert.equal((await api(path + "/files/" + wrongType.id)).status, 403);
  assert.equal((await api(path + "/files/" + pic.id + "?download=1")).status, 403);
  assert.equal((await api(path + "/files/" + pic.id + "?download=1", { headers })).status, 200);
  const duplicate = (await api(path + "/duplicate", { method: "POST", headers, json: {} })).body;
  assert.deepEqual((await api("/api/workbooks/" + duplicate.id, { headers })).body.sheets[0].comments, {});
  assert.equal((await api("/api/workbooks/" + duplicate.id + "/files/" + pic.id, { headers })).status, 404);
});

test("整表撤销不能伪造他人的评论，插删行和恢复真实内容仍可用", async () => {
  const user = (id) => ({ "x-pac-visitor": JSON.stringify({ id, kind: "user", label: "Sam" }) });
  const { body } = await api("/api/workbooks", { method: "POST", headers: user("owner"), json: {} });
  const path = "/api/workbooks/" + body.id;
  const sheet = body.sheets[0].id;
  const apply = async (id, ...ops) => api(path + "/ops", { method: "POST", headers: user(id), json: { ops } });
  assert.equal((await apply("first", { type: "comment", sheet, action: "add", cell: "B2", text: "原留言", itemId: "m" })).status, 200);
  const original = (await api(path)).body.sheets[0];
  const forged = structuredClone(original);
  forged.comments.B2.items[0].text = "伪造留言";
  for (const comments of [{ B0: original.comments.B2 }, { ZZZ5: original.comments.B2 }, [original.comments.B2]]) {
    assert.equal((await apply("second", { type: "restoreSheet", data: { ...original, comments } })).status, 400);
  }
  for (const op of [
    { type: "comment", sheet, action: "edit", cell: "B2", text: "其他留言", itemId: "m" },
    { type: "restoreSheet", data: forged }, { type: "restoreWorkbook", sheets: [forged] },
    { type: "restoreSheet", data: body.sheets[0] },
  ]) assert.equal((await apply("second", op)).status, 403);
  assert.equal((await apply("second", { type: "deleteRows", sheet, index: 1, count: 1 })).status, 200);
  const removed = (await api(path)).body.sheets[0];
  assert.deepEqual(removed.comments, {});
  const back = { type: "restoreWorkbook", sheets: [original] };
  assert.equal((await apply("third", back)).status, 403);
  assert.equal((await apply("second", back)).status, 200);
  assert.deepEqual((await api(path)).body.sheets[0].comments, original.comments);
  assert.equal((await apply("second", { type: "restoreWorkbook", sheets: [removed] })).status, 200);
  assert.equal((await apply("second", { type: "restoreSheet", data: forged })).status, 403);
});

test("副本只复制所选版本的附件与数据，保留日期格式，不延续评论、提醒和权限", async () => {
  const headers = { "x-pac-visitor": JSON.stringify({ kind: "user", id: "owner", label: "A" }) };
  const post = (path, json) => api(path, { method: "POST", headers, json });
  const { body: doc } = await post("/api/workbooks", { title: "旧项目" });
  const path = "/api/workbooks/" + doc.id, sheet = doc.sheets[0].id;
  const upload = async (name, body) => (await api(path + "/files", {
    method: "POST", headers: { ...headers, "content-type": "text/plain", "x-filename": encodeURIComponent(name) }, body,
  })).body;
  const file = await upload("需求.txt", "文件内容"), unused = await upload("无关.txt", "其他");
  const remind = { at: "2099-01-01T07:00:00Z", on: true, users: ["A"], note: "内部跟进" };
  const saved = await post(path + "/ops", { ops: [
    { type: "setCells", sheet, cells: { A1: 45250, B1: "=A1+1" }, styles: {
      A1: { nf: "yyyy/mm/dd", remind }, C1: { files: [file] }, C2: { files: [{ ...file, name: "另一处.txt" }] },
    } },
    { type: "comment", action: "add", sheet, cell: "A1", text: "私有评论" },
    { type: "protect", action: "add", sheet, id: "range", range: "A1:B1", editors: ["Alex"] },
    { type: "protect", action: "sheet", sheet, editors: ["Alex"], enabled: true },
    { type: "settings", settings: { export: "owner" } },
  ] });
  assert.equal(saved.status, 200);
  const { body: original } = await api(path);
  assert.ok(original.sheets[0].comments.A1 && original.sheets[0].protected.length && original.sheets[0].protectSheet);
  const duplicate = path + "/duplicate";
  assert.equal((await post(duplicate, { title: " " })).status, 400);
  assert.equal((await post(duplicate, { title: "更名", expectedVersion: 1 })).status, 409);
  const { body: v } = await post(path + "/versions", { name: "归档" });
  const { status, body: copy } = await post(duplicate + "?version=" + v.id, { title: "  新项目  " });
  assert.equal(status, 201);
  const target = "/api/workbooks/" + copy.id;
  const { body } = await api(target), [s] = body.sheets;
  assert.equal(body.title, "新项目");
  assert.equal(body.settings?.export, undefined);
  assert.equal(body.createdBy.id, "owner");
  assert.deepEqual(s.comments, {});
  assert.deepEqual(s.protected, []);
  assert.equal(s.protectSheet, undefined);
  assert.deepEqual(s.styles.A1, { nf: "yyyy/mm/dd" });
  assert.equal(s.styles.C2.files[0].name, "另一处.txt");
  assert.deepEqual(s.cells, original.sheets[0].cells);
  assert.equal((await api(target + "/files/" + unused.id)).status, 404);
  assert.deepEqual((await api(path)).body.sheets, original.sheets);
  assert.equal((await api(path + "?purge=1", { method: "DELETE" })).status, 409);
  await api(path, { method: "DELETE" });
  assert.equal((await api(path + "/files/" + file.id)).status, 404);
  assert.equal((await api(path + "?purge=1", { method: "DELETE" })).status, 200);
  assert.equal((await api(path + "/files/" + file.id + "?download=1")).status, 404);
  assert.equal((await api(target + "/files/" + file.id + "?download=1")).body.toString(), "文件内容");
});

test("附件引用无效或缺失时不生成残缺的副本，不触碰原表附件", async () => {
  const { body: doc } = await api("/api/workbooks", { method: "POST", json: { title: "带附件" } });
  const path = "/api/workbooks/" + doc.id, sheet = doc.sheets[0].id;
  const { body: file } = await api(path + "/files", { method: "POST", body: "original" });
  for (const id of ["../unknown", "fmissing"]) {
    const save = await api(path + "/ops", { method: "POST", json: { ops: [
      { type: "setCells", sheet, cells: {}, styles: { A1: { files: [file, { id }] } } },
    ] } });
    assert.equal(save.status, 200);
    const result = await api(path + "/duplicate", { method: "POST" });
    assert.equal(result.status, 422);
    assert.equal((await api("/api/workbooks")).body.workbooks.some((b) => b.title === "带附件 副本"), false);
    assert.equal((await api(path + "/files/" + file.id)).body.toString(), "original");
  }
});

test("我的模板按网关用户隔离，复制权限、命名版本、列表元数据与引用附件独立", async () => {
  const actor = (id, kind = "user", label = "Alex") => ({ "x-pac-visitor": JSON.stringify({ kind, id, label }) });
  const owner = actor("t-owner"), other = actor("t-other"), bot = actor("t-owner", "bot");
  const books = "/api/workbooks", mine = "/api/templates/mine";
  const post = (path, json, headers = owner) => api(path, { method: "POST", headers, json });
  const { body: doc } = await post(books, { title: "原文件", template: "budget" });
  const path = books + "/" + doc.id, sheet = doc.sheets[0].id;
  const file = (await api(path + "/files", { method: "POST", headers: { ...owner, "content-type": "text/plain" }, body: "template file" })).body;
  await post(path + "/ops", { ops: [
    { type: "setCells", sheet, cells: { D2: 123 }, styles: { B5: { files: [file] } } },
    { type: "comment", action: "add", sheet, cell: "D2", text: "内部评论" },
    { type: "settings", settings: { export: "owner" } },
  ] });
  const { body: v } = await post(path + "/versions", { name: "旧版" });
  await post(path + "/ops", { ops: [{ type: "setCells", sheet, cells: { D2: 987 } }] });
  const save = path + "/template?version=" + v.id;
  assert.equal((await post(save, { title: "未经授权" }, other)).status, 403);
  for (const headers of [{}, bot, actor("t-owner", "thread")]) {
    assert.equal((await api(mine, { headers })).status, 403);
    assert.equal((await post(save, {}, headers)).status, 403);
  }
  const { status, body: template } = await post(save, { title: "个人收支", description: "月末结算" });
  assert.equal(status, 201);
  const target = mine + "/" + template.id;
  assert.deepEqual(template.sheetNames, ["流水", "汇总"]);
  assert.equal(template.version, 1);
  assert.equal(template.content, undefined);
  assert.equal(template.preview, undefined);
  assert.deepEqual((await api(mine, { headers: actor("t-owner", "user", "Renamed") })).body.templates, [template]);
  assert.deepEqual((await api(mine, { headers: other })).body.templates, []);
  assert.ok(!(await api("/api/templates", { headers: owner })).body.templates.some((t) => t.id === template.id));
  const use = { template: template.id, templateVersion: template.version };
  for (const headers of [other, bot, {}]) {
    const deny = headers === other ? 404 : 403;
    assert.equal((await api(target, { headers })).status, deny);
    assert.equal((await api(target, { headers, method: "DELETE", json: { version: 1 } })).status, deny);
    assert.equal((await api(target, { headers, method: "PATCH", json: { version: 1, title: "修改" } })).status, deny);
    assert.equal((await post(books, use, headers)).status, deny);
    assert.equal((await post(save, { templateId: template.id, templateVersion: 1 }, headers)).status, deny);
  }
  await api(path, { method: "DELETE", headers: owner });
  await api(path + "?purge=1", { method: "DELETE", headers: owner });
  const { body: preview } = await api(target, { headers: owner });
  assert.equal(preview.preview[0].cells.D2, 123);
  assert.deepEqual(preview.preview[0].comments, {});
  const { body: copy } = await post(books, use);
  assert.equal(copy.title, template.title);
  assert.equal(copy.createdBy.id, "t-owner");
  const copyPath = books + "/" + copy.id;
  assert.deepEqual((await api(copyPath)).body.sheets, preview.preview);
  assert.equal((await api(target, { headers: owner, method: "DELETE", json: { version: 1 } })).status, 200);
  assert.equal((await api(target, { headers: owner })).status, 404);
  assert.equal((await post(books, use)).status, 404);
  assert.equal((await api(copyPath + "/files/" + file.id)).body.toString(), "template file");
});

test("丢失新建回执时按请求和用户读取提交结果，并发重试不重复建表或恢复回收站文件", async () => {
  const who = (id) => JSON.stringify({ kind: "user", id, label: "Same" });
  const headers = { "x-pac-visitor": who("one"), "idempotency-key": "1".repeat(32) };
  const create = (h = headers) => api("/api/workbooks", { method: "POST", headers: h, json: { title: "测试回执表格" } });
  const receipt = (h = headers) => api("/api/creations", { headers: h });
  assert.equal((await receipt()).status, 404);
  assert.equal((await create({ ...headers, "idempotency-key": "../bad" })).status, 400);
  const results = await Promise.all([create(), create(), create()]);
  assert.ok(results.every((r) => r.status === 201 && r.body.version === 1));
  const { id } = results[0].body;
  assert.ok(results.every((r) => r.body.id === id));
  assert.equal((await receipt()).body.id, id);
  const other = { ...headers, "x-pac-visitor": who("two") };
  assert.equal((await receipt(other)).status, 404);
  assert.notEqual((await create(other)).body.id, id);
  const source = "/api/workbooks/" + id;
  const dup = { ...headers, "idempotency-key": "2".repeat(32) };
  const duplicate = () => api(source + "/duplicate", { method: "POST", headers: dup, json: { expectedVersion: 1 } });
  const copy = await duplicate();
  assert.equal(copy.status, 201);
  assert.notEqual(copy.body.id, id);
  assert.equal((await receipt(dup)).body.id, copy.body.id);
  assert.equal((await api(source, { method: "DELETE", headers })).status, 200);
  assert.equal((await receipt()).status, 409);
  assert.equal((await create()).status, 409);
  assert.equal((await duplicate()).body.id, copy.body.id);
});

test("个人模板重命名与更新内容做版本检查，并发仅提交一次，旧预览不能用来新建或删除", async () => {
  const headers = { "x-pac-visitor": JSON.stringify({ kind: "user", id: "revisions", label: "A" }) };
  const send = (path, json, method = "POST") => api(path, { method, headers, json });
  const books = "/api/workbooks";
  const create = async (template) => (await send(books, { template })).body;
  const a = await create("sales"), b = await create("roster");
  const source = books + "/" + a.id + "/template", replace = books + "/" + b.id + "/template";
  assert.equal((await send(source, { expectedVersion: 5 })).status, 409);
  assert.equal((await send(source, { description: "描述".repeat(101) })).status, 400);
  const { body: item } = await send(source, {});
  const target = "/api/templates/mine/" + item.id;
  assert.equal((await send(target, { title: "  ", version: 1 }, "PATCH")).status, 400);
  assert.equal((await send(target, { title: "标题" }, "PATCH")).status, 400);
  const edited = await send(target, { version: 1, title: "月报", description: "说明" }, "PATCH");
  assert.equal(edited.status, 200);
  assert.equal(edited.body.version, 2);
  assert.equal((await send(books, { template: item.id, templateVersion: 1 })).status, 409);
  assert.equal((await send(books, { template: item.id })).status, 400);
  const update = { templateId: item.id, templateVersion: 2, expectedVersion: b.version };
  const results = await Promise.all([send(replace, update), send(replace, update)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const conflict = results.find((r) => r.status === 409);
  assert.equal(conflict.body.latest, undefined);
  assert.equal((await send(target, { version: 2 }, "DELETE")).status, 409);
  const latest = (await api(target, { headers })).body;
  assert.equal(latest.title, "月报");
  assert.equal(latest.description, "说明");
  assert.equal(latest.version, 3);
  assert.equal(latest.preview[0].name, "花名册");
  assert.equal((await send(books, { template: item.id, templateVersion: 3, title: "新入职" })).body.title, "新入职");
});

test("下载和创建副本使用正在查看的版本，删除或不存在的版本不会退回源表", async () => {
  const { body: doc } = await api("/api/workbooks", { method: "POST", json: { title: "初稿" } });
  const path = "/api/workbooks/" + doc.id;
  const edit = (title, value) => api(path + "/ops", {
    method: "POST", json: { ops: [
      { type: "title", title },
      { type: "setCells", sheet: doc.sheets[0].id, cells: { A1: value } },
    ] },
  });
  assert.equal((await edit("初稿", 123)).status, 200);
  const { body: v } = await api(path + "/versions", { method: "POST", json: { name: "存档" } });
  assert.equal((await edit("定稿", 789)).status, 200);
  const csv = path + "/export?format=csv";
  assert.equal((await api(csv)).body.toString().trim(), "789");
  assert.equal((await api(csv + "&version=" + v.id)).body.toString().trim(), "123");
  const duplicate = (vid) => api(path + "/duplicate?version=" + vid, { method: "POST" });
  const { body: copy } = await duplicate(v.id);
  assert.equal(copy.title, "初稿 副本");
  assert.equal((await api("/api/workbooks/" + copy.id)).body.sheets[0].cells.A1, 123);
  assert.equal((await api(path + "/versions/" + v.id, { method: "PATCH", json: { deleted: true } })).status, 200);
  for (const vid of [v.id, "", "v404", "invalid"]) {
    assert.equal((await api(csv + "&version=" + vid)).status, 404);
    assert.equal((await duplicate(vid)).status, 404);
  }
});

test("跨表预览、MCP 和嵌套引用都按访问者检查源表复制权限", async () => {
  const actor = (id, kind = "user") => ({ "x-pac-visitor": JSON.stringify({ kind, id, label: "same" }) });
  const create = async (name, cells, restricted = false) => {
    const headers = actor("alice");
    const { body: doc } = await api("/api/workbooks", { method: "POST", headers, json: { title: name } });
    const ops = [{ type: "setCells", sheet: doc.sheets[0].id, cells }];
    if (restricted) ops.push({ type: "settings", settings: { copy: "owner" } });
    const saved = await api(`/api/workbooks/${doc.id}/ops`, { method: "POST", headers, json: { ops, expectedVersion: doc.version } });
    assert.equal(saved.status, 200);
    return doc.id;
  };
  const source = await create("源数据", { A1: 87 }, true);
  const middle = await create("中间表", { A1: `=IMPORTRANGE("https://pac.local/?pac_target=${source}", "Sheet1!A1")` });
  const report = await create("汇总表", { A1: `=IMPORTRANGE("${middle}","Sheet1!A1")` });
  const path = `/api/workbooks/${source}/source`;
  const ok = await api(path, { headers: actor("alice") });
  assert.equal(ok.body.sheets[0].cells.A1, 87);
  const conditional = { "if-none-match": ok.headers.get("etag") };
  const unchanged = await api(path, { headers: { ...actor("alice"), ...conditional } });
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.body.length, 0);
  for (const headers of [{}, actor("bob"), actor("alice", "bot")]) {
    const denied = await api(path, { headers: { ...headers, ...conditional } });
    assert.equal(denied.status, 403);
    assert.ok(!denied.body.sheets);
  }
  for (const workbook of [middle, report]) {
    assert.deepEqual((await sc("range.read", { workbook, range: "A1" })).values, [["#REF!"]]);
    const csv = (headers) => api(`/api/workbooks/${workbook}/export?format=csv`, { headers }).then(({ body }) => body.toString().trim());
    assert.equal(await csv(actor("alice")), "87");
    assert.equal(await csv(actor("bob")), "#REF!");
  }
  await api(`/api/workbooks/${middle}`, { method: "DELETE" });
  assert.equal((await api(`/api/workbooks/${middle}/source`)).status, 404);
});

test("跨表引用第 5001 行之后的值仍可通过 CSV 和未指定范围的 MCP 取回", async () => {
  const newBook = async (cells) => {
    const { body: d } = await api("/api/workbooks", { method: "POST", json: {} });
    const response = await api(`/api/workbooks/${d.id}/ops`, {
      method: "POST", json: { expectedVersion: d.version, ops: [{ type: "setCells", sheet: d.sheets[0].id, cells }] },
    });
    assert.equal(response.status, 200);
    return d.id;
  };
  const source = await newBook({ A1: 42, A5200: "最后一条" });
  const workbook = await newBook({ A1: `=IMPORTRANGE("${source}","Sheet1!A1:A5200")` });
  const { values, range } = await sc("range.read", { workbook });
  assert.equal(range, "A1:A5200");
  assert.deepEqual(values[0], [42]);
  assert.deepEqual(values.at(-1), ["最后一条"]);
  const csv = await api(`/api/workbooks/${workbook}/export?format=csv`);
  assert.equal(csv.body.toString().trim().split("\r\n").at(-1), "最后一条");
});

test("each agent edit is reversible and a stale restore cannot replace a human edit", async () => {
  const { id: workbook } = await sc("workbook.create", { title: "History" });
  const path = `/api/workbooks/${workbook}`;
  const read = () => sc("range.read", { workbook, range: "A1" });
  const write = (expectedVersion, value) => sc("range.write", { workbook, range: "A1", values: [[value]], expectedVersion });
  const start = await read();
  const first = await write(start.version, "initial");
  const second = await write(first.version, "agent");
  assert.equal(second.beforeVersion, first.version);
  assert.equal(second.sheetId, start.sheetId);
  const { versions } = (await api(path + "/history")).body;
  const snap = versions.find((v) => v.version === first.version);
  const restore = (expectedVersion) => api(`${path}/history/${snap.id}/restore`, { method: "POST", json: { expectedVersion } });
  const human = await api(path + "/cells", { method: "POST", json: { updates: { A1: "human" }, expectedVersion: second.version } });
  assert.equal((await restore(second.version)).status, 409);
  assert.deepEqual((await read()).values, [["human"]]);
  assert.equal((await restore(human.body.version)).status, 200);
  assert.deepEqual((await read()).values, [["initial"]]);
  assert.ok((await api(path + "/history")).body.versions.some((v) => v.version === human.body.version));
});

test("Agent 批量写入与追加遵守严格验证，引用选项按真实数据更新，所有已有工作簿写工具都接受版本校验", async () => {
  const { id: workbook } = await sc("workbook.create", { title: "审核", rows: [["数量", "通过", "渠道", "选项"], [3, 0, "门店", "门店"], [2, 0, "线上", "线上"]] });
  const current = await sc("range.read", { workbook, range: "A1" });
  const number = await sc("validation.set", { workbook, range: "A:A", kind: "number", integer: true, strict: true, expectedVersion: current.version });
  const old = await call("range.format", { workbook, range: "A2", style: { b: true }, expectedVersion: current.version });
  assert.equal(old.structuredContent.error, "version_conflict");
  const check = await sc("validation.set", { workbook, range: "B:B", kind: "checkbox", strict: true, expectedVersion: number.version });
  const list = await sc("validation.set", { workbook, range: "C2:C10", kind: "list", source: "D2:D6", colors: ["#aabbcc"], strict: true, help: "渠道", expectedVersion: check.version });
  const inspect = await sc("range.read", { workbook, range: "A1:C3", withValidation: true });
  assert.deepEqual(inspect.validations.map((v) => v.range), ["A2:A3", "B2:B3", "C2:C3"]);
  assert.equal(inspect.validations[2].rule.options[0].color, "#aabbcc");
  assert.equal(inspect.validations[2].rule.help, "渠道");
  assert.equal((await call("validation.set", { workbook, range: "C3", kind: "unknown" })).isError, true);
  assert.equal((await call("validation.set", { workbook, range: "C3", kind: "list", source: "C1:C5" })).isError, true);
  for (const row of [[1.2, 0, "门店"], [4, 2, "线上"], [4, 1, "其他"]]) {
    const failure = await call("range.write", { workbook, range: "A2", values: [row], expectedVersion: list.version });
    assert.match(JSON.stringify(failure), /不符合数据验证/);
    assert.match(JSON.stringify(await call("rows.append", { workbook, rows: [row] })), /不符合数据验证/);
  }
  assert.deepEqual((await sc("range.read", { workbook, range: "A2:C2" })).values, [[3, 0, "门店"]]);
  const changed = await sc("range.write", { workbook, range: "D3", values: [["快闪"]], expectedVersion: list.version });
  assert.equal((await call("rows.append", { workbook, rows: [[7, 1, "线上"]] })).isError, true);
  const append = await sc("rows.append", { workbook, rows: [[7, 1, "快闪"]], expectedVersion: changed.version });
  const values = await sc("range.write", { workbook, range: "E2", values: [["=SUM(B2:B4)", '=IF(B4=1,"已通过","复核")']], expectedVersion: append.version });
  const next = await sc("range.read", { workbook, range: "E2:F2" });
  assert.equal(values.version, next.version);
  assert.deepEqual(next.values, [[1, "已通过"]]);
  const { result } = await rpc("tools/list", {});
  const { permissions } = JSON.parse(await readFile(join(root, "pac-app.json"), "utf8"));
  for (const tool of result.tools) {
    if (permissions[tool.name].effect !== "write" || tool.name === "workbook.create") continue;
    assert.equal(tool.inputSchema.properties.expectedVersion.type, "integer", tool.name);
    assert.deepEqual(permissions[tool.name].action.versionFields, ["expectedVersion"], tool.name);
  }
});

test("Agent 查找可分页并限定可见范围，区分显示值、公式和数组结果", async () => {
  const { id: workbook } = await sc("workbook.create", {
    title: "查找", rows: [["渠道", "状态"], ["北区", "完成"], ["南区", "完成"], ["西区", "完成"], ["北区", '=IF(1,"完成","待办")'], ["北区", '=TRANSPOSE({"完成","完成"})']],
  });
  await sc("filter.set", { workbook, range: "A1:B7", criteria: { A: { values: ["西区"] } } });
  const query = { workbook, query: "完成", mode: "display", visibleOnly: true, limit: 2, range: "B2:B6" };
  const page = await sc("range.find", query);
  assert.equal(page.total, 4);
  assert.equal(page.nextOffset, 2);
  assert.deepEqual(page.hits.map((m) => m.cell), ["B2", "B3"]);
  const tail = await sc("range.find", { ...query, offset: page.nextOffset });
  assert.equal(page.version, tail.version);
  assert.deepEqual(tail.hits.map((m) => m.cell), ["B5", "B6"]);
  assert.equal(tail.nextOffset, undefined);
  const formula = await sc("range.find", { workbook, query: "if(", mode: "formula" });
  assert.deepEqual(formula.hits.map((m) => m.cell), ["B5"]);
  const spill = await sc("range.find", { workbook, query: "完成", mode: "display", range: "B7" });
  assert.equal(spill.hits[0].kind, "spill");
  assert.equal((await call("range.find", { workbook, query: "", limit: -5 })).isError, true);
});

test("ODS 与 Numbers 使用同一隔离导入流程，错误容器不建表，导出遵循权限", async () => {
  const { utils, write } = await import("xlsx");
  const { default: numbers } = await import("xlsx/dist/xlsx.zahl.mjs");
  const book = utils.book_new();
  // The fixture uses UTC instants. Without UTC, the writer shifts them by the machine's local offset.
  const ws = utils.aoa_to_sheet([
    ["订单", "数量", "日期", "出库", "时间"],
    ["007", 94, new Date("2026-12-15T00:00:00Z"), true, new Date("2026-07-15T12:00:00Z")],
  ], { cellDates: true, UTC: true });
  utils.book_append_sheet(book, ws, "交接");
  const data = write(book, { type: "buffer", bookType: "numbers", numbers });
  const upload = (body, name) => api("/api/import", { method: "POST", headers: { "x-filename": encodeURIComponent(name) }, body });
  const count = (await api("/api/workbooks")).body.workbooks.length;
  assert.equal((await upload(data, "错后缀.ods")).status, 400);
  assert.equal((await upload("不是工作簿", "错格式.numbers")).status, 400);
  assert.equal((await api("/api/workbooks")).body.workbooks.length, count);
  const imp = await upload(data, "采购.Numbers");
  assert.equal(imp.status, 201, imp.body.message);
  assert.equal(imp.body.title, "采购");
  const path = "/api/workbooks/" + imp.body.id;
  const { body: { sheets: [sheet] } } = await api(path);
  assert.equal(sheet.cells.B2, 94);
  assert.equal(sheet.cells.A2, "007");
  assert.equal(sheet.cells.D2, true);
  assert.equal(sheet.cells.C2, 46371);
  assert.equal(sheet.cells.E2, 46218.5);
  const ods = await api(path + "/export?format=ods");
  assert.equal(ods.status, 200);
  assert.match(ods.headers.get("content-type"), /opendocument\.spreadsheet/);
  assert.match(ods.headers.get("content-disposition"), /\.ods/);
  const restored = await upload(ods.body, "采购.ods");
  assert.equal(restored.status, 201, restored.body.message);
  const { body: { sheets: [copy] } } = await api("/api/workbooks/" + restored.body.id);
  assert.deepEqual(copy.cells, sheet.cells);
  const tsv = await api(path + "/export?format=tsv&sheet=" + sheet.id);
  assert.match(tsv.headers.get("content-type"), /tab-separated-values/);
  assert.match(tsv.body.toString(), /订单\t数量\t日期\t出库\t时间\r\n007\t94\t/);
  assert.equal((await api(path + "/export?format=ods&version=missing")).status, 404);
});

test("Agent 分页读取一亿格矩形，跳过空行保留真实坐标，协作者写入后停止旧快照翻页", async () => {
  const { id: workbook } = await sc("workbook.create", { title: "稀疏账本", rows: [["项目", "说明"], [false, 0]] });
  const first = await sc("range.read", { workbook });
  const last = await sc("range.write", { workbook, expectedVersion: first.version, range: "ALL100000", values: [["=B2+7"]] });
  const page = await sc("range.read", { workbook });
  assert.equal(page.sourceRange, "A1:ALL100000");
  assert.equal(page.range, "A1:ALL10");
  assert.equal(page.nextOffset, 10);
  assert.equal(page.totalRows, 100000);
  assert.equal(page.values.length * page.values[0].length, 10000);
  const request = { workbook, range: page.sourceRange, expectedVersion: page.version, skipEmpty: true, limit: 2 };
  const rows = await sc("range.read", request);
  assert.equal(rows.totalRows, 3);
  assert.deepEqual(rows.rowNumbers, [1, 2]);
  assert.deepEqual(rows.values[1].slice(0, 2), [false, 0]);
  const second = await sc("range.read", { ...request, offset: rows.nextOffset });
  assert.deepEqual(second.rowNumbers, [100000]);
  assert.equal(second.values[0].at(-1), 7);
  assert.equal(second.formulas[0].at(-1), "=B2+7");
  assert.equal(second.nextOffset, undefined);
  const headers = { "x-pac-visitor": JSON.stringify({ kind: "user", id: "writer", label: "Editor" }) };
  const response = await api("/api/workbooks/" + workbook + "/ops", { method: "POST", headers,
    json: { expectedVersion: last.version, ops: [{ type: "setCells", sheet: first.sheetId, cells: { B3: "协作者改动" } }] } });
  assert.equal(response.status, 200);
  for (const [name, args] of [["range.read", { ...request, offset: 2 }], ["range.find", { workbook, query: "项目", expectedVersion: page.version }]]) {
    const conflict = await call(name, args);
    assert.equal(conflict.isError, true);
    assert.match(JSON.stringify(conflict), /version_conflict|重新读取/);
  }
  assert.equal((await call("rows.append", { workbook, rows: [["太远"]] })).isError, true);
  assert.equal((await sc("range.read", { workbook, range: "B3" })).values[0][0], "协作者改动");
});

test("Agent 保存、读取和更新视图不会改变共享筛选，隐藏行列和跳过空行均与网格一致", async () => {
  const { id: workbook } = await sc("workbook.create", { rows: [["区域", "备注", "分数"], ["北", "一", 81], ["南", "二", 0], ["北", "三", 50], ["南", "四", 90]] });
  const initial = await sc("range.read", { workbook });
  const sheet = initial.sheetId;
  const edited = await api("/api/workbooks/" + workbook + "/ops", { method: "POST", json: { ops: [
    { type: "setCells", sheet, cells: { D1: "=SUBTOTAL(9,C2:C5)" } },
    { type: "hide", sheet, axis: "col", indices: [1] }, { type: "hide", sheet, axis: "row", indices: [4] },
  ] } });
  assert.equal(edited.status, 200);
  const shared = await sc("filter.set", { workbook, range: "A1:C5", criteria: { A: { values: ["北"] } } });
  const view = await sc("filter.set", { workbook, expectedVersion: shared.version, range: "A1:C5",
    newView: "北区", criteria: { A: { values: ["南"] }, C: { cond: { op: "gte", a: 60 } } } });
  const report = await sc("sheet.list", { workbook, withFilters: true });
  assert.ok((await call("sheet.list", { workbook, expectedVersion: shared.version })).isError);
  assert.equal((await sc("sheet.list", { workbook, expectedVersion: view.version })).version, view.version);
  const [info] = report.sheets;
  assert.equal(info.filterViews[0].id, view.viewId);
  assert.equal(info.filterViews[0].criteria.C.cond.a, 60);
  assert.deepEqual(info.criteria.A.values, ["北"]);
  const table = await sc("range.read", { workbook, range: "A:C", view: "北区", skipEmpty: true });
  assert.equal(table.viewId, view.viewId);
  assert.deepEqual(table.columns, ["A", "C"]);
  assert.deepEqual(table.rowNumbers, [1, 2]);
  assert.deepEqual(table.values[1], ["北", 81]);
  const subtotal = { workbook, sheet, range: "D1" };
  assert.deepEqual((await sc("range.read", { ...subtotal, view: view.viewId })).values, [[81]]);
  assert.deepEqual((await sc("range.read", subtotal)).values, [[90]]);
  assert.equal((await sc("range.find", { ...subtotal, mode: "display", view: "北区", query: "81" })).hits[0]?.cell, "D1");
  const visible = await sc("range.read", { workbook, range: "A1:C5", visibleOnly: true });
  assert.deepEqual(visible.rowNumbers, [1, 3]);
  const query = { workbook, sheet, view: view.viewId, query: "北" };
  assert.deepEqual((await sc("range.find", query)).hits.map((h) => h.cell), ["A2"]);
  await sc("filter.set", { workbook, view: view.viewId, criteria: { A: { values: ["南"] } } });
  assert.deepEqual((await sc("range.read", { ...subtotal, view: "北区" })).values, [[131]]);
  assert.deepEqual((await sc("range.find", query)).hits.map((h) => h.cell), ["A2", "A4"]);
  assert.deepEqual((await sc("range.read", { workbook, range: "A1:C5", visibleOnly: true })).rowNumbers, [1, 3]);
  for (const args of [{ view: "无此视图" }, { newView: "北区" }, { view: view.viewId, enabled: false }, { criteria: { Z: { values: [] } } }])
    assert.ok((await call("filter.set", { workbook, ...args })).isError);
});

test("Agent 批量追加只继承格式，地址和行列参数非法时不写入", async () => {
  const { id: workbook } = await sc("workbook.create", { rows: [["说明"], ["原记录"]] });
  const { sheetId: sheet } = await sc("range.read", { workbook });
  const example = { b: true, bg: "#112233", link: "https://example.org", runs: [{ start: 0, end: 1, i: true }], quotePrefix: true };
  await api("/api/workbooks/" + workbook + "/ops", { method: "POST", json: { ops: [{ type: "setCells", sheet, cells: {}, styles: { A2: example } }] } });
  const append = await sc("rows.append", { workbook, rows: [["第二条"], ["第三条"]] });
  const current = await sc("range.read", { workbook, range: "A2:A4", withFormat: true });
  assert.deepEqual(current.styles.A2, { b: true, bg: "#112233" });
  const doc = (await api("/api/workbooks/" + workbook)).body;
  assert.ok(doc.sheets[0].styles.A2.link);
  assert.deepEqual(doc.sheets[0].styles.A3, current.styles.A2);
  assert.deepEqual(doc.sheets[0].styles.A4, current.styles.A2);
  for (const [name, args] of [
    ["range.read", { range: "A1:B2:C3" }], ["range.read", { range: "A100001" }], ["range.read", { range: "A1", limit: 0 }],
    ["range.read", { range: "A1", sheet, localOnly: true, skipEmpty: true }],
    ["range.write", { range: "A1:B2:C3", values: [[1]] }], ["range.write", { range: "ALL1", values: [[1, 2]] }],
    ["range.write", { range: "A1", values: [[{ note: "非法" }]] }], ["range.clear", { range: "A1:A2:A3" }],
    ["range.clear", { range: "A1", what: "unknown" }], ["range.merge", { range: "A1:A3", mode: "bad" }],
    ["dimension.insert", { axis: "row", before: 1, count: -1 }], ["dimension.delete", { axis: "other", start: 1 }],
  ]) {
    const res = await call(name, { workbook, expectedVersion: append.version, ...args });
    assert.equal(res.isError, true, name + " " + JSON.stringify(args));
  }
  assert.equal((await sc("range.read", { workbook, range: "A1" })).version, append.version);
});

test("Agent 创建多区域组合图和成组迷你图，按原坐标、图表标识与版本核对结果", async () => {
  const { id: workbook } = await sc("workbook.create", { rows: [
    ["区域", "备注", "销量", "毛利", "=SEQUENCE(3,1)"], ["东", "正常", 12, 0.3], ["西", "", 15, 0.2], ["东", "", 66, 0.4],
  ] });
  const mixed = { workbook, type: "combo", range: "A1:A4,C1:D4", title: "地区汇总",
    options: { aggregation: "median", aggregate: true, labels: true, yTitle: "件数", legend: "right", headerRow: true, categoryColumn: true },
    series: [{ column: "C", color: "#009955", type: "column" }, { column: "D", type: "line", axis: "right", aggregation: "average" }],
    frame: { x: 160, y: 20, w: 500, h: 330 } };
  const added = await sc("chart.add", mixed);
  const spark = { workbook, range: "C2:D4", type: "sparkline",
    sparkline: { at: "F2:F4", type: "line", min: "group", max: "group", markers: { last: "#de7802" }, blanks: "span" } };
  const receipt = await sc("chart.add", { ...spark, expectedVersion: added.version });
  assert.equal(receipt.count, 3);
  const info = (await sc("sheet.list", { workbook, withCharts: true, expectedVersion: receipt.version })).sheets[0];
  assert.equal(info.charts[0].id, added.chart);
  assert.deepEqual(info.charts[0].frame, mixed.frame);
  assert.equal(info.charts[0].options.fields["col:3"].axis, "right");
  assert.equal(info.charts[0].options.aggregation, "median");
  assert.equal(info.sparklines, 3);
  const result = await sc("range.read", { workbook, range: "F:F", skipEmpty: true, withFormat: true, withText: true, limit: 2 });
  assert.deepEqual(result.rowNumbers, [2, 3]);
  assert.deepEqual(result.text[0], ["[迷你图]"]);
  assert.deepEqual(Object.keys(result.sparklines), ["F2", "F3"]);
  assert.equal(result.sparklines.F3.range, "C3:D3");
  assert.equal(result.sparklines.F2.group, receipt.chart);
  for (const args of [
    { ...mixed, options: { aggregation: "divide" } }, { ...mixed, series: [{ column: "B" }] },
    { ...mixed, options: { labels: "true" } }, { ...mixed, expectedVersion: added.version },
    { ...mixed, frame: { w: -2 } }, { ...mixed, options: { wrong: true } },
    spark, { ...spark, sparkline: { at: "E1:E3" } }, { ...spark, sparkline: { at: "C2:C4" } },
    { ...spark, sparkline: { at: "G2:G4", min: 9, max: 8 } }, { ...spark, sparkline: { at: "G2:G4", color: "bad" } },
  ]) assert.ok((await call("chart.add", args)).isError, JSON.stringify(args));
  assert.equal((await sc("sheet.list", { workbook })).version, receipt.version);
});

test("Agent 预览填充不写入，按筛选行延续季度和相对公式，遇到已存在内容或版本变化整批停止", async () => {
  const { id: workbook } = await sc("workbook.create", { rows: [
    ["部门", "季度", "计算"], ["甲", "2025Q4", "=ROW(A2)+$D$1"], ["乙", "保留", "=1"], ["甲"], ["甲", "旧内容"],
  ] });
  const sheet = (await sc("sheet.list", { workbook })).sheets[0].sheetId;
  const base = { workbook, sheet, range: "B2:C5", source: "B2:C2", view: "甲组" };
  const v = await sc("filter.set", { workbook, sheet, range: "A1:C5", newView: "甲组", criteria: { A: { values: ["乙"] } } });
  const preview = await sc("fill.preview", base);
  assert.equal(preview.version, v.version);
  assert.equal(preview.count, 4);
  assert.equal(preview.existing, 1);
  assert.equal(preview.needsOverwrite, true);
  assert.deepEqual(preview.occupied, ["B5"]);
  assert.equal(preview.sample.find((s) => s.cell === "B4").after, "2026Q1");
  assert.equal(preview.sample.find((s) => s.cell === "C5").after, "=ROW(A5)+$D$1");
  assert.ok((await call("range.fill", base)).isError);
  assert.ok((await call("range.fill", { ...base, expectedVersion: v.version })).isError);
  assert.equal((await sc("sheet.list", { workbook })).version, v.version);
  const next = await sc("range.write", { workbook, sheet, range: "D1", values: [[42]], expectedVersion: v.version });
  assert.ok((await call("range.fill", { ...base, expectedVersion: v.version, overwrite: true })).isError);
  const saved = await sc("range.fill", { ...base, expectedVersion: next.version, overwrite: true });
  assert.equal(saved.count, 4);
  assert.equal(saved.beforeVersion, next.version);
  const result = await sc("range.read", { workbook, sheet, range: "B3:C5", expectedVersion: saved.version });
  assert.deepEqual(result.values, [["保留", 1], ["2026Q1", 46], ["2026Q2", 47]]);
  const { result: listing } = await rpc("tools/list", {});
  const fill = listing.tools.find((tool) => tool.name === "range.fill");
  assert.equal(fill._meta["pac/action"].preview, "fill.preview");
  assert.equal(fill._meta["pac/action"].version, "required");
});

test("Agent 填充按日期、格式、可见行和严格验证工作，预览会拒绝受保护区域和数组结果", async () => {
  const { body: doc } = await api("/api/workbooks", { method: "POST", json: { title: "填充权限" } });
  const workbook = doc.id, sheet = doc.sheets[0].id;
  const write = await api("/api/workbooks/" + workbook + "/ops", { method: "POST", json: { ops: [
    { type: "setCells", sheet, cells: { A1: 45322.5, B1: 4, C1: "=SEQUENCE(3,1)", E1: "原始值", E2: 8 },
      styles: { A1: { nf: "yyyy-mm-dd hh:mm" }, E1: { b: true } } },
    { type: "hide", sheet, axis: "row", indices: [1] },
    { type: "protect", action: "add", sheet, id: "lock", range: "D2", note: "锁定" },
    { type: "validation", sheet, range: "B3", rule: { kind: "number", op: "lt", a: 6, strict: true } },
  ] } });
  assert.equal(write.status, 200);
  const args = { workbook, sheet, source: "A1", range: "A1:A4", mode: "months", skipHiddenRows: true };
  const preview = await sc("fill.preview", args);
  assert.deepEqual(preview.sample.map((s) => [s.cell, s.after]), [["A3", 45351.5], ["A4", 45382.5]]);
  const filled = await sc("range.fill", { ...args, expectedVersion: preview.version });
  const formatted = await sc("range.fill", { workbook, sheet, source: "E1", range: "E1:E2", mode: "format", expectedVersion: filled.version });
  const read = await sc("range.read", { workbook, sheet, range: "A1:E4", withFormat: true, expectedVersion: formatted.version });
  assert.equal(read.values[1][4], 8);
  assert.equal(read.styles.E2.b, true);
  assert.equal(read.styles.A3.nf, "yyyy-mm-dd hh:mm");
  for (const [source, range, mode] of [["C1", "C1:C2", "copy"], ["D1", "D1:D2", "series"], ["B1", "B1:B3", "series"],
    ["A1", "B2:B4", "auto"], ["A2", "A1:A4", "auto"], ["B1", "B1:B2", "months"], ["A1", "A1:E5", "copy"]]) {
    const opts = { workbook, sheet, source, range, mode, expectedVersion: formatted.version, overwrite: true };
    assert.ok((await call("fill.preview", opts)).isError, range);
    assert.ok((await call("range.fill", opts)).isError, range);
  }
  assert.equal((await sc("sheet.list", { workbook })).version, formatted.version);
});

test("导入与预览报告可刷新的透视表和静态结果数量，不写入工作簿或首页索引", async () => {
  const { default: JSZip } = await import("jszip");
  const { toXlsx } = await import("../src/server/io.js");
  const { applyOp, newSheet } = await import("../src/shared/model.js");
  const src = newSheet("数据"), host = newSheet("统计");
  const doc = { sheets: [src, host] };
  src.cells = { A1: "品名", B1: "价格", A2: "红茶", B2: 10, A3: "绿茶", B3: 25 };
  for (const at of ["A1", "F5"]) applyOp(doc, { type: "pivot", id: at, sheet: host.id,
    pivot: { at, source: { sheet: src.id, range: "A1:B3" }, rows: [0], cols: [], filters: {}, values: [{ col: 1, agg: "sum" }] } });
  const zip = await JSZip.loadAsync(await toXlsx(doc));
  const path = "xl/worksheets/sheet2.xml";
  zip.file(path, (await zip.file(path).async("string")).replace("<v>35</v>", "<v>99</v>"));
  const body = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const post = async (endpoint) => {
    const response = await fetch(base + endpoint, { method: "POST", headers: { "x-filename": "summary.xlsx" }, body });
    assert.ok(response.ok);
    return response.json();
  };
  const preview = await post("/api/import-preview");
  assert.equal(preview.conversionNote, "1 张透视表可刷新，1 张透视表仅保留结果");
  assert.equal(preview.sheets[1].pivots[0].at, "F5");
  assert.equal(preview.sheets[1].cells.B4, 99);
  const result = await post("/api/import");
  assert.equal(result.conversionNote, preview.conversionNote);
  const { body: saved } = await api("/api/workbooks/" + result.id);
  assert.equal(saved.conversionNote, undefined);
  assert.equal(saved.sheets[1].cells.B4, 99);
  assert.equal(saved.sheets[1].pivots.length, 1);
  const { body: list } = await api("/api/workbooks");
  assert.equal(list.workbooks.find((w) => w.id === result.id).conversionNote, undefined);
});

test("Agent 条件格式先预览再提交，管理优先级、按渲染颜色查找和筛选，局部清除保留相对引用", async () => {
  const made = await sc("workbook.create", { rows: [
    ["任务", "数量", "小计"], ["任务甲", 1, "=SUBTOTAL(9,B2:B5)"], ["任务乙", 7], ["任务丙", 3], ["任务丁", 16],
  ] });
  const workbook = made.id, sheet = made.sheets[0].name ?? made.sheets[0];
  const base = { workbook, sheet };
  const args = { ...base, range: "A2:A5", rule: { kind: "formula", formula: "=$B2>5" }, style: { fc: "#cc4411", b: true } };
  const preview = await sc("conditional.preview", args);
  assert.equal(preview.version, made.version);
  assert.equal(preview.changed, 2);
  assert.deepEqual(preview.sample.map((item) => item.cell), ["A3", "A5"]);
  assert.deepEqual((await sc("range.read", { ...base, range: args.range, withConditional: true })).conditionalFormats, []);
  const first = await sc("conditional.set", { ...args, expectedVersion: preview.version });
  assert.equal(first.beforeVersion, preview.version);
  assert.ok(first.ruleId);
  const second = await sc("conditional.set", { ...base, range: "A3,A4", rule: { kind: "notEmpty" }, style: { fc: "#225544" }, expectedVersion: first.version });
  const read = () => sc("range.read", { ...base, range: "A2:C5", withConditional: true });
  const data = await read();
  assert.equal(data.conditionalStyles.A3.fc, "#cc4411");
  assert.equal(data.conditionalStyles.A4.fc, "#225544");
  assert.equal(data.conditionalFormats[1].id, second.ruleId);
  const raised = await sc("conditional.set", { ...base, action: "move", ruleId: second.ruleId, priority: 1, expectedVersion: second.version });
  assert.equal((await read()).conditionalStyles.A3.fc, "#225544");
  const color = { kind: "fc", value: "#225544", conditional: true };
  const active = await sc("filter.set", { ...base, range: "A1:B5", criteria: { A: { color } }, expectedVersion: raised.version });
  const visible = await sc("range.read", { ...base, range: "A1:B5", visibleOnly: true });
  assert.deepEqual(visible.rowNumbers, [1, 3, 4]);
  assert.equal((await read()).values[0][2], 10);
  const found = await sc("range.find", { ...base, query: "任务", range: "A2:A5", visibleOnly: true });
  assert.equal(found.total, 2);
  const removed = await sc("conditional.set", { ...base, action: "remove", ruleId: second.ruleId, expectedVersion: active.version });
  assert.equal((await read()).conditionalStyles.A3.fc, "#cc4411");
  await sc("conditional.set", { ...base, action: "clear", range: "A2:A3", expectedVersion: removed.version });
  const cleared = await read();
  assert.equal(cleared.conditionalStyles.A3, undefined);
  assert.equal(cleared.conditionalFormats[0].rule.formula, "=$B4>5");
  assert.equal(cleared.conditionalStyles.A5.fc, "#cc4411");
  assert.ok((await call("conditional.set", { ...args, expectedVersion: made.version })).isError);
  assert.equal((await read()).version, cleared.version);
});

test("Agent 色阶、图标、数据条规则可核对，拒绝错误参数、敏感样式和未获授权修改的区域", async () => {
  const { body: doc } = await api("/api/workbooks", { method: "POST", json: { title: "条件格式权限" } });
  const workbook = doc.id, sheet = doc.sheets[0].id;
  const v = await api("/api/workbooks/" + workbook + "/ops", { method: "POST", json: { ops: [
    { type: "setCells", sheet, cells: { B1: 1, B2: 2, B3: 3 } },
    { type: "protect", action: "add", sheet, id: "lock", range: "B4", note: "锁定" },
  ] } });
  assert.equal(v.status, 200);
  const base = { workbook, sheet, range: "B1:B3", expectedVersion: v.body.version };
  const rule = { kind: "colorScale", colors: ["#ffffff", "#eeeeee", "#000000"], midType: "percentile", midValue: 50 };
  for (const bad of [
    { range: "B1:B4", rule }, { range: "A0", rule }, { rule, expectedVersion: undefined },
    { rule: { ...rule, midValue: 101 } }, { rule: { ...rule, colors: ["red", "#ffffff"] } },
    { rule: { kind: "formula", formula: "=SUM(" }, style: { b: true } },
    { rule: { kind: "date", when: "recent" }, style: { b: true } },
    { rule: { kind: "unique" }, style: { files: [{ id: "someone" }] } },
    { rule: { kind: "iconSet", set: "bad" } }, { rule: { kind: "dataBar", fill: "blue" } },
    { rule: { kind: "cell", op: "between", a: 5 }, style: { b: true } },
    { rule, ruleId: "missing" }, { action: "remove" }, { action: "move", ruleId: "unknown", priority: -1 },
  ]) assert.ok((await call("conditional.set", { ...base, ...bad })).isError, JSON.stringify(bad));
  const scale = await sc("conditional.set", { ...base, rule });
  const icons = await sc("conditional.set", { ...base, rule: { kind: "iconSet", set: "stars3" }, expectedVersion: scale.version });
  await sc("conditional.set", { ...base, rule: { kind: "dataBar", color: "#e52a11", barOnly: true }, expectedVersion: icons.version });
  const read = await sc("range.read", { workbook, sheet, range: "B1:B4", withConditional: true });
  assert.equal(read.conditionalFormats.length, 3);
  assert.equal(read.conditionalStyles.B2.bg, "#eeeeee");
  assert.equal(read.conditionalStyles.B3.icon.idx, 2);
  assert.equal(read.conditionalStyles.B3.bar.color, "#e52a11");
});

test("文件预览在隔离解析环境计算跨表条件格式与筛选，小计和预览查找的可见行保持一致", async () => {
  const { toXlsx } = await import("../src/server/io.js");
  const { newSheet } = await import("../src/shared/model.js");
  const { searchCells, searchPattern } = await import("../src/shared/search.js");
  const src = newSheet("明细"), settings = newSheet("设置");
  src.cells = { A1: "项目", B1: "库存", C1: "=SUBTOTAL(9,B2:B4)", A2: "任务甲", B2: 8, A3: "任务乙", B3: 3, A4: "任务丙", B4: 6 };
  settings.cells = { A1: 5 };
  src.condFormats = [
    { id: "f", range: "A2:D4", rule: { kind: "formula", formula: "=$B2>'设置'!$A$1" }, style: { fc: "#cd2020", b: true } },
    { id: "ordinary", range: "A2:A4", rule: { kind: "notEmpty" }, style: { bg: "#ffeecc" } },
  ];
  src.filter = { range: "A1:B4", criteria: { 0: { color: { kind: "fc", value: "#cd2020", conditional: true } } } };
  src.hiddenRows = [3];
  const body = await toXlsx({ sheets: [src, settings] });
  const response = await fetch(base + "/api/import-preview", { method: "POST", headers: { "x-filename": "preview.xlsx" }, body });
  assert.equal(response.status, 200);
  const preview = await response.json();
  const [sheet] = preview.sheets;
  const values = preview.results[sheet.id];
  assert.equal(values.C1, 14);
  const matches = searchCells(sheet, values, searchPattern("任务"), { visibleOnly: true, mode: "any" });
  assert.deepEqual(matches.map((m) => m.r), [1]);
  const formats = preview.appearance[sheet.id];
  assert.equal(formats.A2.fc, "#cd2020");
  assert.equal(formats.A2.bg, "#ffeecc");
  assert.equal(formats.D2.b, true);
  assert.equal(formats.A3?.fc, undefined);
  assert.equal(preview.appearance[preview.sheets[1].id], undefined);
});

test("Agent 替换仅处理核对过的范围，跳过公式、锁定和隐藏行，保留编号前导零与等号原文", async () => {
  const { body: doc } = await api("/api/workbooks", { method: "POST", json: { title: "替换" } });
  const workbook = doc.id, sheet = doc.sheets[0].id;
  const root = "/api/workbooks/" + workbook;
  const { body: saved } = await api(root + "/ops", { method: "POST", json: { ops: [
    { type: "setCells", sheet, cells: { A1: "编号", A2: "00123", A3: "00123", A4: "00123", A5: "00123", A6: '="00123"', A7: "00123", A8: "00123", B2: "00123" } },
    { type: "hide", sheet, axis: "row", indices: [3] },
    { type: "protect", sheet, action: "add", range: "A5", note: "保留" },
  ] } });
  const args = { workbook, sheet, range: "A2:A7", query: "23", replacement: "04", visibleOnly: true, exclude: ["A7"] };
  const preview = await sc("replace.preview", args);
  assert.equal(preview.version, saved.version);
  assert.equal(preview.matches, 5);
  assert.equal(preview.count, 2);
  assert.equal(preview.skipped, 2);
  assert.equal(preview.excluded, 1);
  assert.deepEqual(preview.sample.map((s) => [s.cell, s.after]), [["A2", "00104"], ["A3", "00104"]]);
  assert.deepEqual(preview.reasons, { "受保护": 1, "公式结果": 1 });
  assert.equal((await api(root)).body.version, saved.version);
  assert.ok((await call("range.replace", args)).isError);
  assert.ok((await call("range.replace", { ...args, expectedVersion: saved.version, expectedCount: 3 })).isError);
  const write = await sc("range.replace", { ...args, expectedVersion: saved.version, expectedCount: 2 });
  assert.equal(write.beforeVersion, saved.version);
  assert.equal(write.count, 2);
  assert.ok((await call("range.replace", { ...args, expectedVersion: saved.version })).isError);
  const second = await sc("range.replace", { workbook, sheet, range: "B2", query: "00123", replacement: "=2+3", expectedVersion: write.version });
  const result = await sc("range.read", { workbook, sheet, range: "A2:B8" });
  assert.equal(second.version, result.version);
  assert.deepEqual(result.values.map((vs) => vs[0]), ["00104", "00104", "00123", "00123", "00123", "00123", "00123"]);
  assert.equal(result.values[0][1], "=2+3");
  assert.equal(result.formulas[0][1], null);
  assert.equal(result.formulas[4][0], '="00123"');
  const unchanged = await sc("range.replace", { ...args, query: "找不到", exclude: [], expectedVersion: second.version });
  assert.equal(unchanged.count, 0);
  assert.equal(unchanged.version, second.version);
});

test("Agent 替换会依据最新引用选项整批校验，支持按筛选视图缩小范围和显式修改公式", async () => {
  const { body: doc } = await api("/api/workbooks", { method: "POST", json: { title: "按视图替换" } });
  const workbook = doc.id, sheet = doc.sheets[0].id;
  const { body: saved } = await api("/api/workbooks/" + workbook + "/ops", { method: "POST", json: { ops: [
    { type: "setCells", sheet, cells: { A1: "城市", B1: "状态", C1: "=SUM(D2:D3)", D2: 3, D3: 5, A2: "北京", B2: "待发", A3: "上海", B3: "待发", A4: "北京", B4: "待发", F1: "待发", F2: "已发" } },
    { type: "validation", sheet, range: "B4", rule: { kind: "list", options: [{ value: "待发" }, { value: "取消" }], source: "F1:F2", strict: true } },
  ] } });
  const view = await sc("filter.set", { workbook, sheet, range: "A1:B4", newView: "北京", criteria: { A: { values: ["上海"] } }, expectedVersion: saved.version });
  const args = { workbook, sheet, range: "B2:B4", query: "待发", replacement: "取消", wholeCell: true, view: "北京", expectedVersion: view.version };
  const invalid = await sc("replace.preview", args);
  assert.equal(invalid.blocked.cell, "B4");
  assert.ok((await call("range.replace", args)).isError);
  assert.equal((await sc("range.read", { workbook, sheet, range: "B2" })).values[0][0], "待发");
  for (const patch of [{ exclude: ["D1"] }, { exclude: ["B2:B3"] }, { query: "" }, { sheet: undefined }, { range: undefined }, { mode: "unknown" }, { visibleOnly: "false" }])
    assert.ok((await call("range.replace", { ...args, replacement: "已发", ...patch })).isError);
  const changed = await sc("range.replace", { ...args, replacement: "已发" });
  assert.equal(changed.count, 2);
  const next = await sc("range.replace", { workbook, sheet, range: "C1", query: "SUM", replacement: "MAX", mode: "formula", expectedVersion: changed.version });
  const data = await sc("range.read", { workbook, sheet, range: "B1:C4", expectedVersion: next.version });
  assert.deepEqual(data.values.map((row) => row[0]), ["状态", "已发", "待发", "已发"]);
  assert.equal(data.formulas[0][1], "=MAX(D2:D3)");
  assert.equal(data.values[0][1], 5);
});

test("Agent 在汇总工作表创建图表时能指定同一工作簿的来源表，不能借来源名称打开外部内容", async () => {
  const doc = await sc("workbook.create", { rows: [["月份", "预计", "实际"], ["一月", 100, 80], ["二月", 50, 90]] });
  const workbook = doc.id;
  const list = await sc("sheet.list", { workbook });
  const source = list.sheets[0];
  const report = await sc("sheet.add", { workbook, name: "汇总" });
  const base = { workbook, sheet: "汇总", sourceSheet: source.name, range: "A1:A3,C1:C3", type: "line", expectedVersion: report.version };
  for (const v of [{ sourceSheet: "不在工作簿内" }, { sourceSheet: "https://example.invalid/a.xlsx" },
    { type: "sparkline", sparkline: { at: "D1:D3" } }]) assert.ok((await call("chart.add", { ...base, ...v })).isError);
  const made = await sc("chart.add", base);
  assert.equal(made.sourceSheetId, source.sheetId);
  const sheets = (await sc("sheet.list", { workbook, withCharts: true })).sheets;
  assert.equal(sheets[0].charts.length, 0);
  assert.equal(sheets[1].charts[0].sourceSheet, source.name);
  assert.equal(sheets[1].charts[0].sourceSheetId, source.sheetId);
  assert.equal(sheets[1].charts[0].range, base.range);
});

test("Agent 查找同簿已有下拉列表，跨表可跟随原引用或仅复制选项，改动版本、越界与循环都不写入", async () => {
  const { id: workbook } = await sc("workbook.create", { rows: [["渠道", "来源"], ["线下", "线下"], ["线上", "线上"]] });
  const { sheets: [sheet] } = await sc("sheet.list", { workbook });
  const args = { workbook, kind: "list", range: "A2:A8,C2:C6", source: "B2:B6", multiple: true, strict: true, colors: ["#001155", "#bb11dd"], help: "可多选" };
  await sc("validation.set", args);
  await sc("validation.set", { workbook, kind: "list", range: "E1:E5", options: ["北京", "上海"] });
  const created = await sc("sheet.add", { workbook, name: "汇总" });
  const page = await sc("dropdown.list", { workbook, limit: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.nextOffset, 1);
  assert.equal((await sc("dropdown.list", { workbook, offset: 1, expectedVersion: page.version })).lists[0].options[0].value, "北京");
  const result = await sc("dropdown.list", { workbook, query: "线下", sheet: sheet.name });
  assert.equal(result.lists.length, 1);
  const [list] = result.lists;
  assert.equal(list.rangeCount, 2);
  assert.ok(list.multiple && list.strict);
  assert.equal(list.options[1].color, "#bb11dd");
  const reuse = { sheet: list.sheetId, ruleId: list.ruleId };
  const copy = { workbook, sheet: "汇总", range: "D2:D6", kind: "list", reuse, expectedVersion: created.version };
  for (const change of [{ options: ["冲突"] }, { source: "C2:C4" }, { expectedVersion: undefined }, { reuse: { ...reuse, ruleId: "none" } },
    { sheet: sheet.name, range: "B1:B3" }, { reuse: { ...reuse, sheet: "不存在" } }]) {
    assert.ok((await call("validation.set", { ...copy, ...change })).isError);
  }
  const linked = await sc("validation.set", copy);
  assert.ok((await call("validation.set", copy)).isError);
  assert.ok((await call("dropdown.list", { workbook, expectedVersion: page.version })).isError);
  const snap = await sc("validation.set", { ...copy, range: "E2:E6", reuse: { ...reuse, asValues: true }, expectedVersion: linked.version });
  const change = await sc("range.write", { workbook, sheet: sheet.name, range: "B3", values: [["直营"]], expectedVersion: snap.version });
  const after = await sc("range.read", { workbook, sheet: "汇总", range: "D2:E2", withValidation: true, expectedVersion: change.version });
  const [live, fixed] = after.validations.map((x) => x.rule);
  assert.equal(live.help, args.help);
  assert.ok(live.multiple && live.strict && live.source.includes("!B2:B6"));
  assert.equal(live.options[1].value, "直营");
  assert.equal(fixed.source, undefined);
  assert.deepEqual(fixed.options[1], list.options[1]);
  assert.equal((await sc("dropdown.list", { workbook, query: "直营", sheet: "汇总" })).total, 1);
});

test("复用列表遵守复制限制和目标保护，不列出隐藏工作表及指向它的引用", async () => {
  const owner = { "x-pac-visitor": JSON.stringify({ kind: "user", id: "owner", label: "owner" }) };
  const { body: doc } = await api("/api/workbooks", { method: "POST", headers: owner, json: { title: "标签复用" } });
  const workbook = doc.id, sheet = doc.sheets[0].id;
  const save = (ops) => api("/api/workbooks/" + workbook + "/ops", { method: "POST", headers: owner, json: { ops } });
  const rule = { kind: "list", options: [{ value: "可见" }] };
  const added = await save([
    { type: "addSheet", name: "字典", id: "dict" },
    { type: "setCells", sheet: "dict", cells: { A1: "待核对" } },
    { type: "validation", sheet: "dict", range: "B2:B10", rule },
    { type: "validation", sheet, range: "A2:A7", rule },
    { type: "validation", sheet, range: "D2:D7", rule: { ...rule, source: "字典!A1:A9" } },
    { type: "sheetProps", sheet: "dict", props: { hidden: true } },
    { type: "protect", action: "add", sheet, range: "C2:C7", id: "p" },
  ]);
  assert.equal(added.status, 200, JSON.stringify(added.body).slice(0, 150));
  const first = await sc("dropdown.list", { workbook });
  assert.equal(first.total, 1);
  assert.equal(first.lists[0].range, "A2:A7");
  const reuse = { sheet, ruleId: first.lists[0].ruleId };
  const args = { workbook, kind: "list", range: "C2:C7", expectedVersion: first.version, reuse };
  assert.ok((await call("validation.set", args)).isError);
  assert.equal((await sc("sheet.list", { workbook })).version, first.version);
  assert.equal((await save([{ type: "settings", settings: { copy: "owner" } }])).status, 200);
  const version = (await sc("sheet.list", { workbook })).version;
  assert.ok((await call("dropdown.list", { workbook })).isError);
  assert.ok((await call("validation.set", { ...args, range: "E2", expectedVersion: version })).isError);
  assert.equal((await sc("sheet.list", { workbook })).version, version);
});

test("Agent 按名称分页读取，局部优先，跨表改指向和删除均核对版本", async () => {
  const { id: workbook } = await sc("workbook.create", { rows: [["收入"], [15], [7], [14]] });
  const { version } = await sc("sheet.add", { workbook, name: "分析" });
  const first = (await sc("sheet.list", { workbook })).sheets[0];
  const add = { workbook, name: "季度收入", action: "add", sheet: first.sheetId, range: "$A$2:$A$4" };
  for (const params of [{}, { expectedVersion: version - 1 }, { expectedVersion: version, action: "update" },
    { expectedVersion: version, sheet: "" }, { expectedVersion: version, scope: "外部" }, { expectedVersion: version, range: "A1,C4" }])
    assert.ok((await call("range.name", { ...add, ...params })).isError);
  const global = await sc("range.name", { ...add, expectedVersion: version });
  assert.equal(global.range, "A2:A4");
  assert.equal(global.beforeVersion, version);
  assert.equal((await sc("sheet.list", { workbook })).sheets[0].namedRanges, undefined);
  const local = await sc("range.name", { ...add, expectedVersion: global.version, scope: "分析", range: "A2:A3" });
  const list = await sc("sheet.list", { workbook, withNames: true });
  assert.deepEqual(list.sheets[0].namedRanges, [
    { name: add.name, range: global.range },
    { name: add.name, range: local.range, scope: "分析", scopeId: list.sheets[1].sheetId },
  ]);
  const named = { workbook, range: add.name, expectedVersion: local.version };
  const part = await sc("range.read", { ...named, limit: 2 });
  assert.equal(part.nextOffset, 2);
  assert.deepEqual((await sc("range.read", { ...named, offset: 2 })).values, [[14]]);
  for (const params of [{ sheet: "分析" }, { range: "'分析'!季度收入" }]) {
    const page = await sc("range.read", { ...named, ...params });
    assert.equal(page.sheetId, first.sheetId);
    assert.equal(page.range, "A2:A3");
    assert.deepEqual(page.values, [[15], [7]]);
  }
  assert.ok((await call("range.read", { ...named, sheet: first.sheetId, localOnly: true })).isError);
  assert.ok((await call("range.write", { ...named, values: [[0]] })).isError);
  const edit = { ...add, action: "update", scope: list.sheets[1].sheetId, sheet: "分析", range: "B7" };
  const change = await sc("range.name", { ...edit, expectedVersion: local.version });
  assert.ok((await call("range.read", named)).isError);
  assert.ok((await call("range.name", { ...edit, expectedVersion: local.version })).isError);
  assert.equal((await sc("range.read", { workbook, sheet: "分析", range: add.name })).range, "B7");
  const rm = { ...edit, action: "remove", expectedVersion: change.version };
  delete rm.range;
  assert.ok((await call("range.name", { ...rm, sheet: first.sheetId })).isError);
  await sc("range.name", rm);
  assert.equal((await sc("range.read", { workbook, sheet: "分析", range: add.name })).range, "A2:A4");
  assert.ok((await call("range.read", { workbook, range: "'分析'!季度收入" })).isError);
});

test("Agent 不能借名称改动受保护的来源或引用隐藏工作表", async () => {
  const headers = { "x-pac-visitor": JSON.stringify({ kind: "user", id: "owner", label: "owner" }) };
  const { body: doc } = await api("/api/workbooks", { method: "POST", headers, json: { title: "名称保护" } });
  const workbook = doc.id, sheet = doc.sheets[0].id;
  const { status } = await api("/api/workbooks/" + workbook + "/ops", { method: "POST", headers, json: { ops: [
    { type: "addSheet", name: "其他", id: "other" },
    { type: "nameRange", name: "金额", action: "add", sheet, range: "C3" },
    { type: "nameRange", name: "内部", action: "add", sheet: "other", range: "A1" },
    { type: "protect", action: "add", sheet, range: "C2:C7", id: "p" },
    { type: "sheetProps", sheet: "other", props: { hidden: true } },
  ] } });
  assert.equal(status, 200);
  const result = await sc("sheet.list", { workbook, withNames: true });
  assert.deepEqual(result.sheets[1].namedRanges, []);
  const args = { workbook, sheet, action: "update", name: "金额", range: "B2", expectedVersion: result.version };
  for (const params of [{}, { action: "remove" }, { name: "新区域", action: "add", range: "C3" },
    { name: "新区域", action: "add", scope: "other" }, { name: "内部", sheet: "other" }, { name: "内部" }])
    assert.ok((await call("range.name", { ...args, ...params })).isError, JSON.stringify(params));
  assert.ok((await call("range.read", { workbook, range: "内部" })).isError);
  assert.equal((await sc("sheet.list", { workbook })).version, result.version);
});

test("我的列表按网关账号隔离，服务端核对来源和复制权限，动态选项保存为独立快照", async () => {
  const as = (id, kind = "user") => ({ "x-pac-visitor": JSON.stringify({ kind, id, label: "Alex" }) });
  const owner = as("list-owner"), other = as("list-other");
  const mine = "/api/lists/mine";
  const post = (path, json, headers = owner) => api(path, { method: "POST", headers, json });
  const { body: doc } = await post("/api/workbooks", { title: "独立引用" });
  const sheet = doc.sheets[0].id, path = "/api/workbooks/" + doc.id;
  const rule = { kind: "list", options: [{ value: "待核对", color: "#123456" }, { value: "已完成", color: "#abcdef" }],
    strict: true, multiple: true, noColor: false, hideArrow: true, help: "按需多选" };
  const first = await post(path + "/ops", { ops: [
    { type: "setCells", sheet, cells: { A1: "待核对", A2: '="已完成"' } },
    { type: "validation", sheet, range: "B2:B20", rule: { ...rule, source: "A1:A2" } },
    { type: "settings", settings: { copy: "owner" } },
  ] });
  assert.equal(first.status, 200);
  const { body: current } = await api(path, { headers: owner });
  const { listSignature } = await import("../src/shared/listCatalog.js");
  const input = { expectedVersion: current.version, signature: listSignature(rule), sheet,
    ruleId: current.sheets[0].validations[0].id, title: " 项目状态 " };
  const save = path + "/lists";
  for (const headers of [{}, as("list-owner", "bot"), as("list-owner", "thread"), as("list-owner", "guest")]) {
    assert.equal((await api(mine, { headers })).status, 403);
    assert.equal((await post(save, input, headers)).status, 403);
  }
  assert.equal((await post(save, input, other)).status, 403);
  assert.equal((await post(save, { ...input, expectedVersion: doc.version })).status, 409);
  assert.equal((await post(save, { ...input, signature: "stale" })).status, 409);
  assert.equal((await post(save, { ...input, title: " " })).status, 400);
  assert.equal((await post(save, { ...input, title: "A".repeat(81) })).status, 400);
  const result = await post(save, { ...input, rule: { ...rule, source: "Q1:Q5", secret: "ignored" } });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const saved = result.body;
  assert.equal(saved.title, "项目状态");
  assert.deepEqual(saved.rule, rule);
  assert.deepEqual(Object.keys(saved).sort(), ["id", "rule", "title", "version"]);
  assert.equal((await post(save, input)).status, 409);
  const target = mine + "/" + saved.id;
  assert.deepEqual((await api(mine, { headers: other })).body.lists, []);
  assert.equal((await api(target + "?version=1", { headers: other })).status, 404);
  assert.equal((await api(target + "?version=1", { headers: owner })).headers.get("cache-control"), "no-store");
  const change = (method, json, headers = owner) => api(target, { method, json, headers });
  assert.equal((await change("PATCH", { version: 1, title: "替换" }, other)).status, 404);
  assert.equal((await change("DELETE", { version: 1 }, other)).status, 404);
  const rename = await Promise.all(["甲", "乙"].map((title) => change("PATCH", { title, version: saved.version })));
  assert.deepEqual(rename.map((v) => v.status).sort(), [200, 409]);
  assert.equal(rename.find((v) => v.status === 409).body.latest, undefined);
  assert.equal((await change("DELETE", {})).status, 400);
  assert.equal((await change("DELETE", { version: 1 })).status, 409);
  const modified = await post(path + "/ops", { ops: [{ type: "setCells", sheet, cells: { A2: "已通过" } }] });
  assert.deepEqual((await api(mine, { headers: owner })).body.lists[0].rule, rule);
  const update = { ...input, expectedVersion: modified.body.version, listId: saved.id, version: 2 };
  assert.equal((await post(save, update)).status, 409);
  const fresh = { ...rule, options: [rule.options[0], { value: "已通过", color: "#b7edb1" }] };
  const replaced = await post(save, { ...update, signature: listSignature(fresh) });
  assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
  assert.deepEqual(replaced.body, { ...saved, version: 3, rule: fresh });
  assert.equal((await api(target + "?version=2", { headers: owner })).status, 409);
  assert.equal((await change("DELETE", { version: 3 })).status, 200);
  assert.equal((await api(target + "?version=3", { headers: owner })).status, 404);
  assert.deepEqual((await api(mine, { headers: owner })).body.lists, []);
});

test("跨表名称的源数据改动同步到 Agent、导出和局部透视表，删除定义时保留最后一次汇总", async () => {
  const { id: src } = await sc("workbook.create", { rows: [
    ["编号", "门店", "销量", "", "编号", "门店", "销量"],
    [1, "北", 14, "", 1, "西", 18], [2, "北", 15, "", 2, "西", 32],
  ] });
  const { sheets: [source], version } = await sc("sheet.list", { workbook: src });
  const add = { workbook: src, sheet: source.sheetId, name: "数据", range: "A1:C3", action: "add" };
  const first = await sc("range.name", { ...add, expectedVersion: version });
  const second = await sc("range.name", { ...add, scope: source.sheetId, range: "E1:G3", expectedVersion: first.version });
  const { id: workbook } = await sc("workbook.create", { rows: [[
    `=IMPORTRANGE("${src}","数据")`, null, null, null, null, null, null,
    `=SUM(IMPORTRANGE("${src}","${source.name}!数据"))`,
  ]] });
  const sheet = (await sc("sheet.list", { workbook })).sheets[0].sheetId;
  const read = (range) => sc("range.read", { workbook, sheet, range }).then((r) => r.values);
  assert.deepEqual(await read("B2:C3"), [["北", 14], ["北", 15]]);
  assert.deepEqual(await read("H1"), [[53]]);
  const local = await call("range.read", { workbook, sheet, range: "A1:C3", localOnly: true });
  assert.equal(local.structuredContent.error, "external_dependency");
  const pivot = (config) => api("/api/workbooks/" + workbook + "/ops", {
    method: "POST", json: { ops: [{ type: "pivot", id: "monthly", sheet, pivot: config }], includePivotResults: true },
  });
  const summary = await pivot({ source: { sheet, range: "B1:C3" }, at: "E1", rows: [1], cols: [], values: [{ col: 2, agg: "sum" }] });
  assert.equal(summary.status, 200, summary.body.message);
  assert.equal(summary.body.pivotResults[0].cells.F3, 29);
  const updated = await sc("range.name", { ...add, action: "update", range: "E1:G3", expectedVersion: second.version });
  assert.equal((await pivot()).body.pivotResults[0].cells.F3, 50);
  assert.deepEqual(await read("B2:C3"), [["西", 18], ["西", 32]]);
  const csv = (await api("/api/workbooks/" + workbook + "/export?format=csv")).body.toString();
  assert.ok(csv.includes("西,18"));
  await sc("range.name", { workbook: src, sheet: source.sheetId, name: "数据", action: "remove", expectedVersion: updated.version });
  assert.equal((await pivot()).status, 400);
  assert.deepEqual(await read("F3"), [[50]]);
  assert.deepEqual(await read("A1"), [["#REF!"]]);
  assert.deepEqual(await read("H1"), [[53]]);
});
