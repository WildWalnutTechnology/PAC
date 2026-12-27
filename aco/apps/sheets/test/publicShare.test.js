// 全网可看：启动真实服务，按网关附上的请求头分别扮演创建者、同事和外部访客。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { PublicLinks } from "../src/server/publicAccess.js";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let child, base, dataDir;

const visitor = (kind, id) => JSON.stringify({ kind, id, label: id });
const OWNER = visitor("user", "owner"), OTHER = visitor("user", "other"), GUEST = visitor("guest", "guest-1");
const GUEST_URL = "https://pc-1.example.test/pac/app/pac.sheets/~guest/";
const setupUrl = "https://www.example.test/computers/s1";
const domain = (state, url = GUEST_URL) => ({
  "x-pac-public-access": JSON.stringify({ state, setupUrl }), ...(url ? { "x-pac-guest-url": url } : {}),
});
const READY = domain("ready");

async function start() {
  child = spawn(process.execPath, ["src/server/server.js"], {
    cwd: root, stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, PORT: "0", PAC_DATA_DIR: dataDir, PAC_LISTEN_HOST: "127.0.0.1" },
  });
  const port = await new Promise((resolve, reject) => {
    child.once("exit", () => reject(new Error("server exited")));
    child.stdout.on("data", (data) => {
      const match = /listening on :(\d+)/.exec(String(data));
      if (match) resolve(match[1]);
    });
  });
  base = `http://127.0.0.1:${port}`;
}
async function stop() {
  const done = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await done;
}

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pac-sheets-public-"));
  await start();
});
after(async () => {
  await stop();
  await rm(dataDir, { recursive: true, force: true });
});

async function call(path, { as = OWNER, method = "GET", json, headers = {}, body } = {}) {
  const res = await fetch(base + path, {
    method, body: json === undefined ? body : JSON.stringify(json),
    headers: { "x-pac-visitor": as, ...(json === undefined ? {} : { "content-type": "application/json" }), ...headers },
  });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, body: data, headers: res.headers };
}
async function book(title, ops = [], as = OWNER) {
  const { body: doc } = await call("/api/workbooks", { as, method: "POST", json: { title } });
  if (ops.length) {
    const sheet = doc.sheets[0].id;
    const saved = await call(`/api/workbooks/${doc.id}/ops`, { as, method: "POST", json: { ops: ops.map((op) => ({ sheet, ...op })) } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
  }
  return doc;
}
const setPublic = (id, open, options = {}) => call(`/api/workbooks/${id}/share`, { method: "PUT", json: { public: open }, headers: READY, ...options });
const share = async (id) => {
  const { status, body } = await setPublic(id, true);
  assert.equal(status, 200, JSON.stringify(body));
  return body.token;
};

test("外部访客默认什么都用不了，身份认不出来时也按访客处理", async () => {
  const doc = await book("内部数据");
  const requests = [
    ["GET", "/api/workbooks"], ["POST", "/api/workbooks"], ["GET", `/api/workbooks/${doc.id}`], ["DELETE", `/api/workbooks/${doc.id}`],
    ["POST", `/api/workbooks/${doc.id}/ops`], ["GET", `/api/workbooks/${doc.id}/export`], ["GET", `/api/workbooks/${doc.id}/source`],
    ["GET", `/api/workbooks/${doc.id}/history`], ["GET", `/api/workbooks/${doc.id}/share`], ["PUT", `/api/workbooks/${doc.id}/share`],
    ["GET", "/api/events"], ["GET", "/api/me"], ["POST", "/api/net"], ["POST", "/api/import-preview"], ["POST", "/api/import"], ["GET", "/api/templates"], ["GET", "/api/public-address"],
    ["POST", "/mcp"], ["GET", "/mcp"], ["GET", `/_pac/edit/${doc.id}`], ["GET", "/api"], ["POST", "/"],
  ];
  const strangers = [GUEST, "not json", "{}", JSON.stringify({ kind: "user" }), JSON.stringify({ kind: "admin", id: "x" })];
  for (const as of strangers) for (const [method, path] of requests) {
    const { status } = await call(path, { as, method, ...(method === "GET" || method === "DELETE" ? {} : { json: {} }) });
    assert.equal(status, 403, `${as} ${method} ${path}`);
  }
  assert.equal((await call(`/api/workbooks/${doc.id}`)).body.title, "内部数据");
  const page = await call("/", { as: GUEST, headers: { "accept-language": "zh-CN" } });
  assert.equal(page.status, 404);
  assert.match(page.body, /链接无效或已停止分享/);
  assert.equal((await call(`/?target=${doc.id}`, { as: GUEST })).status, 404);
  assert.equal((await call("/?share=" + "a".repeat(24), { as: GUEST })).status, 404);
});

test("没有域名时不能公开，有域名后得到链接，仅创建者能设置", async () => {
  const doc = await book("对外价目");
  const path = `/api/workbooks/${doc.id}/share`;
  let r = await call(path, { headers: domain("none", null) });
  assert.deepEqual(r.body, { canShare: true, token: null, address: { url: null, state: "none", setupUrl } });
  assert.equal((await setPublic(doc.id, true, { headers: domain("none", null) })).status, 409);
  for (const headers of [{}, domain("pending"), domain("unknown"), domain("ready", null)])
    assert.equal((await setPublic(doc.id, true, { headers })).status, 409);
  assert.equal((await call(path)).body.token, null);
  // 旧版 ACO 只告诉应用链接地址。
  assert.deepEqual((await call(path, { headers: { "x-pac-guest-url": GUEST_URL } })).body.address, { url: GUEST_URL, state: "ready", setupUrl: null });
  assert.equal((await call(path, { headers: { "x-pac-guest-url": "javascript:alert(1)" } })).body.address.url, null);

  r = await setPublic(doc.id, true);
  assert.match(r.body.token, /^[A-Za-z0-9_-]{24}$/);
  assert.equal(r.body.address.url, GUEST_URL);
  assert.equal(await share(doc.id), r.body.token, "重复打开沿用同一个链接");
  const other = await call(path, { as: OTHER, headers: READY });
  assert.equal(other.body.canShare, false);
  assert.equal(other.body.token, null);
  assert.equal((await setPublic(doc.id, false, { as: OTHER })).status, 403);
  assert.equal((await setPublic(doc.id, true, { as: visitor("bot", "b1") })).status, 403);
  assert.equal((await setPublic(doc.id, "yes")).status, 400);
});

test("公开内容只读，去掉评论和人员信息；停止后作废，重新公开换新链接", async () => {
  const doc = await book("公开表", [
    { type: "setCells", cells: { A1: 2, A2: "=A1*3" }, styles: { A1: { b: true } } },
    { type: "comment", cell: "A1", action: "add", text: "内部讨论" },
    { type: "settings", settings: { copy: "owner" } },
  ]);
  const token = await share(doc.id);
  const path = `/api/public/${token}`;
  const open = await call(path, { as: GUEST });
  assert.equal(open.status, 200);
  assert.deepEqual(Object.keys(open.body).sort(), ["settings", "sheets", "title", "updatedAt", "version"]);
  assert.equal(open.body.title, "公开表");
  assert.equal(open.body.sheets[0].cells.A2, "=A1*3");
  assert.deepEqual(open.body.sheets[0].styles.A1, { b: true });
  assert.deepEqual(open.body.settings, { copy: "owner", export: "owner" });
  const text = JSON.stringify(open.body);
  for (const secret of ["内部讨论", doc.id, '"owner","label"', "createdBy", "updatedBy"]) assert.ok(!text.includes(secret), secret);
  assert.equal((await call(`/?share=${token}`, { as: GUEST })).status === 404, false);

  const etag = open.headers.get("etag");
  assert.equal((await call(path, { as: GUEST, headers: { "if-none-match": etag } })).status, 304);
  await call(`/api/workbooks/${doc.id}/ops`, { method: "POST", json: { ops: [{ type: "setCells", sheet: doc.sheets[0].id, cells: { A1: 5 } }] } });
  const next = await call(path, { as: GUEST, headers: { "if-none-match": etag } });
  assert.equal(next.body.sheets[0].cells.A1, 5);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal((await call(path, { as: GUEST, method, json: {} })).status, 404);

  // 副本不会跟着公开。
  const { body: copy } = await call(`/api/workbooks/${doc.id}/duplicate`, { method: "POST", json: {}, headers: { "idempotency-key": "a".repeat(32) } });
  assert.equal((await call(`/api/workbooks/${copy.id}/share`, { headers: READY })).body.token, null);

  // 重启后链接仍然有效。
  await stop();
  await start();
  assert.equal((await call(path, { as: GUEST })).status, 200);

  assert.equal((await setPublic(doc.id, false, { headers: domain("none", null) })).status, 200, "没有域名也能停止分享");
  assert.equal((await call(path, { as: GUEST })).status, 404);
  assert.equal((await call(`/?share=${token}`, { as: GUEST })).status, 404);
  const renewed = await share(doc.id);
  assert.notEqual(renewed, token);
  assert.equal((await call(path, { as: GUEST })).status, 404);

  const { headers } = await call(`/api/workbooks/${doc.id}`);
  await call(`/api/workbooks/${doc.id}`, { method: "DELETE", headers: { "if-match": headers.get("etag") } });
  assert.equal((await call(`/api/public/${renewed}`, { as: GUEST })).status, 404, "回收站里的表格不对外");
  const trashed = await call(`/api/workbooks/${doc.id}?purge=1`, { method: "DELETE" });
  assert.equal(trashed.status, 200);
  await stop();
  await start();
  assert.equal((await call(`/api/public/${renewed}`, { as: GUEST })).status, 404);
});

test("跨表引用换成算好的值，来源表不对外", async () => {
  const source = await book("成本底稿", [{ type: "setCells", cells: { A1: "单价", B1: 10, A2: "=B1", B2: "=1+1", C9: "不公开" } }]);
  const doc = await book("引用", [{ type: "setCells", cells: {
    A1: `=IMPORTRANGE("${source.id}","Sheet1!A1:B2")`, D1: "=SUM(B1:B2)", D2: `=SUM(IMPORTRANGE("${source.id}","Sheet1!B1:B2"))`,
  } }]);
  const token = await share(doc.id);
  const { body } = await call(`/api/public/${token}`, { as: GUEST });
  const { cells } = body.sheets[0];
  assert.deepEqual([cells.A1, cells.B1, cells.A2, cells.B2, cells.D1, cells.D2], ["单价", 10, 10, 2, "=SUM(B1:B2)", 12]);
  assert.ok(!JSON.stringify(body).includes(source.id));
  assert.ok(!JSON.stringify(body).includes("不公开"));
});

test("附件只能打开这份表格里的，只内联查看；取图只限表格里的图片", async () => {
  const doc = await book("附件");
  const add = async (name, type, content) => (await call(`/api/workbooks/${doc.id}/files`, {
    method: "POST", body: content, headers: { "content-type": type, "x-filename": encodeURIComponent(name) },
  })).body;
  const [note, page, unused] = [await add("说明.txt", "text/plain", "你好"), await add("页面.html", "text/html", "<script>1</script>"), await add("未用.txt", "text/plain", "未引用")];
  const saved = await call(`/api/workbooks/${doc.id}/ops`, { method: "POST", json: { ops: [
    { type: "setCells", sheet: doc.sheets[0].id, cells: {}, styles: { A1: { files: [note, page].map(({ id, name, size, type }) => ({ id, name, size, type })) } } },
  ] } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const token = await share(doc.id);
  const file = (id, options) => call(`/api/public/${token}/files/${id}`, { as: GUEST, ...options });
  const text = await file(note.id);
  assert.equal(text.body, "你好");
  assert.equal(text.headers.get("content-disposition"), "inline");
  assert.equal((await file(page.id)).status, 403);
  assert.equal((await file(unused.id)).status, 404);
  assert.equal((await file(note.id, { method: "DELETE" })).status, 404);
  const net = (calls) => call(`/api/public/${token}/net`, { as: GUEST, method: "POST", json: { calls } });
  assert.equal((await net([{ fn: "IMAGE", args: ["https://example.com/other.png"] }])).status, 403);
  assert.equal((await net([{ fn: "IMPORTDATA", args: ["https://example.com/"] }])).status, 403);
});

test("重复开启和停止并发时，旧链接在内存和磁盘上都失效", async () => {
  const dir = join(dataDir, "race");
  const links = await new PublicLinks(dir).init();
  const owner = JSON.parse(OWNER);
  const token = await links.open("book", owner);
  await Promise.all([links.open("book", owner), links.close("book")]);
  assert.equal(await links.token("book"), null);
  assert.equal(links.find(token), null);
  assert.equal((await new PublicLinks(dir).init()).find(token), null);
  assert.notEqual(await links.open("book", owner), token);
});

test("expired guest links use the highest supported visitor language", async () => {
  for (const [language, locale, message] of [
    ["en;q=0.3,fr-CA;q=0.8", "fr", "Ce lien"],
    ["zh-TW, pt-PT;q=0.8", "pt-BR", "Este link"],
    ["pl;q=0, sv-SE", "sv", "Länken"],
    ["zh-CN", "zh-Hans", "链接无效"],
    ["unsupported", "en", "This link"],
  ]) {
    const page = await call("/", { as: GUEST, headers: { "accept-language": language } });
    assert.equal(page.status, 404);
    assert.ok(page.body.includes(`<html lang="${locale}">`));
    assert.ok(page.body.includes(message));
  }
});
