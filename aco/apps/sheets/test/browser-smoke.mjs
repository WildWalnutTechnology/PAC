// 运行前构建前端。只连接独立的本地服务，使用临时工作簿和全新浏览器上下文。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "playwright-core";

const useWebKit = process.env.SHEETS_BROWSER === "webkit";
const root = fileURLToPath(new URL("../", import.meta.url));
let browser, server, dataDir, base;

before(async () => {
  await access(join(root, "dist/index.html"));
  dataDir = await mkdtemp(join(tmpdir(), "pac-sheets-browser-"));
  server = spawn(process.execPath, ["src/server/server.js"], {
    cwd: root, stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, PORT: "0", PAC_LISTEN_HOST: "127.0.0.1", PAC_DATA_DIR: dataDir },
  });
  const port = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.once("exit", () => reject(new Error("本地服务已退出")));
    server.stdout.on("data", (data) => {
      const match = /listening on :(\d+)/.exec(String(data));
      if (match) resolve(match[1]);
    });
  });
  base = "http://127.0.0.1:" + port + "/";
  const executablePath = process.env.CHROME_BIN;
  browser = useWebKit ? await webkit.launch() : await chromium.launch(executablePath ? { executablePath } : { channel: "chrome" });
}, { timeout: 30000 });

after(async () => {
  await browser?.close();
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const exit = once(server, "exit");
    server.kill();
    await exit;
  }
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

const button = (page, name) => page.getByRole("button", { name, exact: true }).first();
const bar = (page) => page.locator(".bar-input textarea");
const offline = (page) => page.getByText("已离线，改动已存本机", { exact: true }).waitFor();
const ready = (page) => page.locator(".grid-root").waitFor();
const saved = (page) => page.locator(".save-state.saved").waitFor({ state: "attached" });
const frames = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function newPage(t, options = {}) {
  // isMobile 仅设置视口行为。未指定设备时用 Android 验证短边与触控兜底，避免继承运行机器的桌面 UA。
  const mobile = options.isMobile ? { userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Mobile Safari/537.36" } : {};
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 760 }, ...mobile, ...options });
  context.setDefaultTimeout(useWebKit ? 20000 : 10000);
  const errors = [];
  context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
  t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
  const page = await context.newPage();
  return { context, page };
}

async function fixture(t, props = {}, initial = [], options = {}) {
  const { context, page } = await newPage(t, options);
  const api = base + "api/workbooks";
  const create = await context.request.post(api, { data: { title: t.name, ...props } });
  assert.ok(create.ok());
  const doc = await create.json();
  const url = base + "?target=" + doc.id, path = api + "/" + doc.id;
  const initialOps = initial.map((op) => ({ sheet: doc.sheets[0].id, ...op }));
  if (initialOps.length) {
    const result = await context.request.post(path + "/ops", { data: { ops: initialOps } });
    assert.ok(result.ok());
  }
  const read = async () => (await context.request.get(path)).json();
  const write = async (action) => {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === path + "/ops" && r.ok()),
      action(),
    ]);
    await frames(page);
    return response.request().postDataJSON().ops;
  };
  return { context, page, read, write, url, endpoint: path + "/ops" };
}

async function go(page, ref) {
  const address = page.locator(".name-box");
  await address.fill(ref);
  await address.press("Enter");
  await frames(page);
}

// WebKit 调试协议会把实际返回给 fetch 的 304 显示为 200。以应用收到的状态为准。
async function openRevalidated(page, url, path) {
  await page.addInitScript((path) => {
    const fetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await fetch(...args);
      if (response.url === path && response.status === 304) window.sheetRevalidated = true;
      return response;
    };
  }, path);
  await page.goto(url);
  await Promise.all([ready(page), page.waitForFunction(() => window.sheetRevalidated)]);
}

async function paste(page, text) {
  await page.locator(".cell-editor textarea").evaluate((element, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
  await frames(page);
}

test("软键盘缩短网格时仍能看见编辑中的单元格，收起后不跳回顶部", async (t) => {
  const { page, url } = await fixture(t);
  await page.setViewportSize({ width: 402, height: 734 });
  await page.goto(url);
  await ready(page);
  await go(page, "A15");
  await bar(page).click();
  await frames(page);
  const grid = page.locator(".grid-scroll");
  const before = await grid.evaluate((el) => el.scrollTop);
  await page.setViewportSize({ width: 402, height: 433 });
  await frames(page);
  const after = await grid.evaluate((el) => el.scrollTop);
  assert.ok(after > before);
  const cell = await page.locator(".cell-editor").boundingBox();
  const area = await grid.boundingBox();
  assert.ok(cell.y >= area.y && cell.y + cell.height <= area.y + area.height + 2);
  assert.equal(await page.locator(".name-box").inputValue(), "A15");
  await page.setViewportSize({ width: 402, height: 734 });
  await frames(page);
  assert.equal(await grid.evaluate((el) => el.scrollTop), after);
});

test("手机分享权限在窄屏保留完整点击范围，创建者可分别控制复制和导出", async (t) => {
  const identity = (id) => ({ "x-pac-visitor": JSON.stringify({ kind: "user", id, label: "Alex" }) });
  const { page, url, write, read } = await fixture(t, {}, [], {
    hasTouch: true, isMobile: true, viewport: { width: 320, height: 568 },
    extraHTTPHeaders: identity("owner"),
  });
  const copy = page.getByRole("combobox", { name: "复制内容", exact: true });
  const download = page.getByRole("combobox", { name: "创建副本、打印和下载", exact: true });
  for (const visitor of ["owner", "reader"]) {
    await page.setExtraHTTPHeaders(identity(visitor));
    await page.goto(url);
    await ready(page);
    await button(page, "分享").tap();
    for (const control of [copy, download]) {
      await control.waitFor();
      const box = await control.boundingBox();
      assert.ok(box.height >= 44 && box.x >= 0 && box.x + box.width <= 320);
      assert.equal(await control.isEnabled(), visitor === "owner");
    }
    if (visitor === "owner") {
      await write(() => download.selectOption("owner"));
      assert.equal((await read()).settings.export, "owner");
    }
    assert.equal(await copy.inputValue(), "everyone");
    assert.equal(await download.inputValue(), "owner");
  }
});

test("手机触屏选格，旋转并缩短编辑区后可提交公式、取消输入和插入整行", async (t) => {
  const { page, url, read, write } = await fixture(t, {}, [], {
    hasTouch: true, isMobile: true, viewport: { width: 320, height: 600 },
  });
  const grid = page.locator(".grid-scroll");
  const action = button(page, "选区操作");
  await page.goto(url);
  await ready(page);
  await grid.tap({ position: { x: 180, y: 180 } });
  assert.equal(await page.locator(".name-box").inputValue(), "B7");
  await bar(page).tap();
  await bar(page).fill("=2+3");
  await page.setViewportSize({ width: 844, height: 120 });
  await frames(page);
  const cell = await page.locator(".cell-editor").boundingBox();
  const area = await grid.boundingBox();
  assert.ok(cell.y >= area.y + 22 && cell.y + cell.height <= area.y + area.height + 2);
  assert.equal(await bar(page).inputValue(), "=2+3");
  await write(() => button(page, "完成编辑").tap());
  await page.setViewportSize({ width: 390, height: 735 });
  await bar(page).tap();
  await bar(page).fill("未完成");
  await button(page, "取消编辑").tap();
  assert.equal(await bar(page).inputValue(), "=2+3");
  await action.tap();
  await page.getByRole("menuitem", { name: "插入", exact: true }).tap();
  await button(page, "返回上级菜单").tap();
  await page.getByRole("menuitem", { name: "插入", exact: true }).tap();
  await write(() => page.getByRole("menuitem", { name: "上方插入 1 行", exact: true }).tap());
  const { cells } = (await read()).sheets[0];
  assert.equal(cells.B8, "=2+3");
  assert.equal(cells.B7, undefined);
});

test("iPad 误带手机链接仅在分屏收起编辑工具，切换宽度后保留工作表并返回平板列表", async (t) => {
  const split = { width: 460, height: 760 };
  const { page, url, write } = await fixture(t, {}, [], {
    hasTouch: true, isMobile: true, viewport: split, userAgent: "Mozilla/5.0 (Macintosh) PAC-iPad/1.0",
  });
  await page.goto(url + "&pac_layout=phone");
  await ready(page);
  await page.locator("[data-sheets-compact-editor] .ph-tools").waitFor();
  assert.equal(await page.locator("[data-sheets-phone]").count(), 0);
  await bar(page).tap();
  await page.locator(".ph-keys").waitFor();
  await button(page, "取消编辑").tap();
  await write(() => button(page, "新建工作表").tap());
  const selected = page.getByRole("tab", { selected: true, name: "Sheet2" });
  await selected.waitFor();
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.locator(".ph-tools").waitFor({ state: "detached" });
  await selected.waitFor();
  await page.setViewportSize(split);
  await page.locator("[data-sheets-compact-editor] .ph-tools").waitFor();
  await selected.waitFor();
  await button(page, "返回").tap();
  await page.locator(".home-nav").waitFor();
  assert.equal(await page.locator("[data-sheets-phone], [data-sheets-compact-editor], .ph-home").count(), 0);
});

test("手机加载模板后新建和导入仍可见，切换工作表无需先收键盘", async (t) => {
  const { page } = await newPage(t, { hasTouch: true, isMobile: true, viewport: { width: 390, height: 735 } });
  await page.goto(base);
  await button(page, "模板中心").waitFor();
  const blank = button(page, "新建空白表格");
  const upload = button(page, "导入表格文件");
  for (const item of [blank, upload]) {
    const rect = await item.boundingBox();
    assert.ok(rect.x >= 0 && rect.x + rect.width <= 390);
  }
  await blank.tap();
  await ready(page);
  await button(page, "新建工作表").tap();
  await page.getByRole("tab", { selected: true, name: "Sheet2" }).waitFor();
  await button(page, "全部工作表").tap();
  const list = page.getByRole("listbox", { name: "工作表列表" });
  await list.waitFor();
  assert.equal(await page.getByRole("combobox", { name: "搜索工作表" }).evaluate((el) => el === document.activeElement), false);
  await list.getByRole("option", { name: "Sheet1", exact: true }).tap();
  await page.getByRole("tab", { selected: true, name: "Sheet1" }).waitFor();
});

test("手机模板中心通过宿主切换导航，返回文件列表和桌面不改工作簿", async (t) => {
  const viewport = { width: 390, height: 735 };
  const { page, context } = await newPage(t, { hasTouch: true, isMobile: true, viewport });
  await page.route("**/test-host", (route) => route.fulfill({
    contentType: "text/html",
    body: `<meta name="viewport" content="width=device-width,initial-scale=1">
      <style>*{margin:0;border:0}iframe{width:100vw;height:100dvh}</style>
      <script>window.messages=[];onmessage=e=>messages.push(e.data)</script><iframe src="/"></iframe>`,
  }));
  await page.goto(base + "test-host");
  const app = page.frames()[1];
  const navigation = (active) => page.waitForFunction((state) => window.messages
    .filter((m) => m.type === "pac.app.phoneNavigation" && m.appId === "pac.sheets").at(-1)?.active === state, active);
  await navigation(true);
  await page.setViewportSize({ width: 1024, height: 768 });
  await navigation(false);
  await app.locator(".home-nav").waitFor();
  await page.setViewportSize(viewport);
  await navigation(true);
  await button(app, "模板中心").tap();
  await app.getByRole("button", { name: /销售业绩统计/ }).tap();
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url() === base + "api/workbooks" && r.request().method() === "POST"),
    button(app.getByRole("dialog", { name: "模板预览" }), "使用此模板").tap(),
  ]);
  const created = await response.json();
  assert.equal(created.sheets[0].frozen.cols, 1);
  await ready(app);
  await button(app, "返回").tap();
  await app.locator(".ph-preview .chart-view").waitFor();
  const search = app.getByRole("searchbox", { name: "搜索表格或粘贴链接" });
  await search.tap();
  await search.fill("销售业绩");
  await app.locator(".ph-file").first().waitFor();
  await search.fill("");
  await app.locator(".ph-preview .chart-view").waitFor();
  await button(app, "返回").tap();
  await page.waitForFunction(() => window.messages.some((m) => m.type === "pac.app.home" && m.appId === "pac.sheets"));
  const stored = await (await context.request.get(base + "api/workbooks/" + created.id)).json();
  assert.equal(stored.version, created.version);
});

test("手机格式、冻结和图表取消不落盘，确认后可导出当前工作表", async (t) => {
  const { page, url, read, write } = await fixture(t, { template: "sales", layout: "phone" }, [], {
    hasTouch: true, isMobile: true, viewport: { width: 430, height: 844 },
  });
  const tap = (name) => button(page, name).tap();
  const cancel = () => tap("取消");
  const done = () => write(() => tap("完成"));
  const freeze = () => page.getByRole("switch", { name: "冻结首列" }).tap();
  const initial = await read();
  await page.goto(url);
  await ready(page);
  await go(page, "F7");
  await tap("编辑单元格");
  await bar(page).fill("=1");
  await tap("×");
  assert.equal(await bar(page).inputValue(), "=1*");
  await tap("(");
  assert.equal(await bar(page).inputValue(), "=1*(");
  assert.ok(await bar(page).evaluate((el) => document.activeElement === el && el.selectionStart === 4));
  await tap("取消编辑");
  await tap("单元格格式");
  await tap("百分比");
  await cancel();
  await tap("数据");
  await freeze();
  await cancel();
  assert.equal((await read()).version, initial.version);
  await tap("单元格格式");
  await page.getByRole("combobox", { name: "小数位数" }).selectOption("2");
  await done();
  assert.equal((await read()).sheets[0].styles.F7.nf, "#,##0.00");
  await tap("数据");
  await freeze();
  await done();
  const sheet = (await read()).sheets[0];
  assert.deepEqual(sheet.frozen, { rows: 1, cols: 0 });
  assert.equal(sheet.cells.F7, "=SUM(F2:F6)");
  await page.locator(".floating:has(.chart-view)").first().tap();
  await tap("编辑图表");
  await tap("折线图");
  await cancel();
  assert.equal((await read()).sheets[0].charts[0].type, "column");
  await tap("编辑图表");
  await tap("条形图");
  await done();
  assert.equal((await read()).sheets[0].charts[0].type, "bar");
  await saved(page);
  await tap("更多");
  await page.getByRole("menuitem", { name: "导出表格" }).tap();
  await page.getByRole("button", { name: /逗号分隔值/ }).tap();
  const [download] = await Promise.all([page.waitForEvent("download"), tap("导出到文件")]);
  assert.match(download.suggestedFilename(), /\.csv$/);
  assert.match(await readFile(await download.path(), "utf8"), /华东/);
});

test("打开与协同编辑只校验版本，事件缺失时补读整份表格，保留跳过的值", async (t) => {
  const { context, page, url, endpoint, read } = await fixture(t);
  const path = endpoint.slice(0, -4);
  const headers = { "x-pac-visitor": JSON.stringify({ kind: "user", id: "editor", label: "Alex" }) };
  await page.setExtraHTTPHeaders(headers);
  await page.addInitScript(() => {
    window.EventSource = class extends EventSource {
      constructor(...args) {
        super(...args);
        this.addEventListener("change", (event) => {
          if (!window.skipUpdate) return;
          window.skipUpdate = false;
          event.stopImmediatePropagation();
        });
      }
    };
  });
  const view = page.waitForResponse((r) => r.url() === path + "/view" && r.ok());
  await Promise.all([openRevalidated(page, url, path), view]);
  const doc = await read();
  assert.equal(doc.version, 1);
  const reads = [];
  page.on("request", (req) => { if (req.url() === path) reads.push(req.method()); });
  const change = async (cells) => {
    const response = await context.request.post(endpoint, { data: { ops: [{ type: "setCells", sheet: doc.sheets[0].id, cells }] } });
    assert.ok(response.ok());
  };
  const shows = (s) => page.waitForFunction((v) => document.querySelector(".bar-input textarea")?.value === v, s);
  await change({ A1: "第一版" });
  await shows("第一版");
  await change({ A1: "第二版" });
  await shows("第二版");
  assert.deepEqual(reads, []);
  await page.evaluate(() => { window.skipUpdate = true; });
  await change({ B1: "漏掉的修改" });
  await change({ A1: "第四版" });
  await shows("第四版");
  assert.deepEqual(reads, ["GET"]);
  await go(page, "B1");
  await shows("漏掉的修改");
});

test("UTF-16 导入按列保留原始文本，取消不上传，丢失回执后重试不重复建表", async (t) => {
  const { page, context } = await newPage(t);
  const books = async () => (await (await context.request.get(base + "api/workbooks")).json()).workbooks;
  const count = (await books()).length;
  const attempts = [];
  await page.route(base + "api/import", async (route) => {
    attempts.push(route.request().headers()["idempotency-key"]);
    const result = await route.fetch();
    assert.equal(result.status(), 201);
    if (attempts.length === 1) return route.abort("failed");
    await route.fulfill({ response: result });
  });
  await page.route(base + "api/creations", (route) => route.abort("failed"));
  await page.setViewportSize({ width: 375, height: 712 });
  await page.goto(base);
  const preview = page.locator(".file-import-table");
  const choose = async () => {
    const [files] = await Promise.all([page.waitForEvent("filechooser"), button(page, "导入表格文件").click()]);
    const source = '\ufeffsep=;\r\n发货日;单号;金额;备注\r\n2026-03-01;000128;"1,231.90";"=10+1"\r\n';
    await files.setFiles({ name: "项目支出.csv", mimeType: "text/csv", buffer: Buffer.from(source, "utf16le") });
    await preview.getByText("发货日").waitFor();
    assert.equal(await preview.locator("tbody tr").count(), 2);
  };
  await choose();
  await button(page, "取消").click();
  assert.equal(attempts.length, 0);
  await choose();
  await button(page, "A 列纯文本").click();
  await button(page, "导入").click();
  await page.getByText(/未能确认创建结果/).waitFor();
  await button(page, "重新导入").click();
  await ready(page);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0], attempts[1]);
  assert.equal((await books()).length, count + 1);
  const id = new URL(page.url()).searchParams.get("target");
  const { sheets: [sheet] } = await (await context.request.get(base + "api/workbooks/" + id)).json();
  assert.equal(sheet.cells.A2, "2026-03-01");
  assert.equal(sheet.styles.A2.nf, "@");
  assert.equal(sheet.cells.B2, "000128");
  assert.equal(sheet.cells.C2, 1231.9);
  assert.equal(sheet.cells.D2, '="=10+1"');
});

test("创建成功后丢失响应与首次回查，重试仍打开同一工作簿，收到空回执的副本可找回", async (t) => {
  const { page, context } = await newPage(t);
  const books = base + "api/workbooks";
  const receipts = [];
  await page.route(books, async (route) => {
    const res = await route.fetch();
    receipts.push((await res.json()).id);
    await route.abort();
  });
  await page.route(base + "api/creations", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.goto(base);
  const blank = button(page, "新建空白表格");
  await blank.click();
  await page.locator(".toast.error", { hasText: "未能确认创建结果" }).waitFor();
  assert.equal(page.url(), base);
  await blank.click();
  await ready(page);
  assert.deepEqual(receipts, [receipts[0], receipts[0]]);
  assert.equal(new URL(page.url()).searchParams.get("target"), receipts[0]);
  const copies = [];
  await page.route(books + "/" + receipts[0] + "/duplicate", async (route) => {
    const response = await route.fetch();
    copies.push((await response.json()).id);
    await route.fulfill({ status: 200, contentType: "text/html", body: "<html></html>" });
  });
  await button(page, "更多").click();
  await page.locator(".menu").getByText("创建副本", { exact: true }).click();
  await page.getByLabel("副本名称").fill("回执中途丢失的副本");
  await button(page, "创建").click();
  await button(page.locator(".toast", { hasText: "已创建副本" }), "打开").click();
  await page.waitForURL((url) => url.searchParams.get("target") === copies[0]);
  await ready(page);
  assert.equal(await page.getByLabel("表格标题").inputValue(), "回执中途丢失的副本");
  assert.equal(copies.length, 1);
  const list = (await (await context.request.get(books)).json()).workbooks;
  assert.equal(list.filter((d) => d.title === "回执中途丢失的副本").length, 1);
});

test("预览模板可看图表、跨表公式和搜索结果，点使用才新建工作簿", async (t) => {
  const { page } = await newPage(t);
  const writes = [];
  page.on("request", (r) => { if (r.method() === "POST" && r.url().startsWith(base + "api/workbooks")) writes.push(r.postDataJSON()); });
  await page.goto(base);
  await button(page, "销售业绩统计").hover();
  await button(page, "预览销售业绩统计").click();
  const modal = page.getByRole("dialog", { name: "模板预览" });
  await modal.locator(".chart-view").getByText("各区域月度销售额", { exact: true }).waitFor();
  assert.notEqual(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "搜索模板");
  const grid = modal.getByLabel("模板网格");
  const value = modal.getByLabel("模板单元格内容");
  await grid.focus();
  await page.keyboard.press("ArrowDown");
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
  assert.equal(await value.inputValue(), "=SUM(D2:F2)");
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "预览销售业绩统计");
  await page.setViewportSize({ width: 360, height: 640 });
  await button(page, "新建").click();
  await page.locator(".menu").getByText("模板中心", { exact: true }).click();
  await modal.getByLabel("搜索模板").fill("流水");
  await button(modal, "汇总").click();
  await grid.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  assert.equal(await value.inputValue(), '=SUMIF(流水!B:B,"收入",流水!D:D)');
  assert.deepEqual(writes, []);
  await button(modal, "使用此模板").click();
  await modal.waitFor({ state: "hidden" });
  await ready(page);
  assert.deepEqual(writes, [{ template: "budget", locale: "zh" }]);
});

test("首页在列表首次读取与事件连接之间新增的文件也可见", async (t) => {
  const { context, page } = await newPage(t);
  const { promise, resolve } = Promise.withResolvers();
  await page.route("**/api/events", async (route) => {
    await promise;
    await route.continue();
  });
  try {
    await page.goto(base);
    await page.locator(".file-row:not(.head)").first().waitFor();
    const response = await context.request.post(base + "api/workbooks", { data: { title: "连接前新建的工作簿" } });
    assert.ok(response.ok());
  } finally {
    resolve();
  }
  await page.locator(".file-row").getByText("连接前新建的工作簿", { exact: true }).waitFor();
});

test("个人模板保存与预览相互独立，快速切换不会串页，删除时防止覆盖其他窗口的更新", async (t) => {
  const { page, context } = await newPage(t);
  const headers = { "x-pac-visitor": JSON.stringify({ kind: "user", id: "template-author", label: "Office" }) };
  await page.setExtraHTTPHeaders(headers);
  await page.goto(base);
  await page.locator(".template-row").getByRole("button", { name: "个人月度记账", exact: true }).click();
  await ready(page);
  await button(page, "更多").click();
  await page.locator(".menu").getByText("保存为我的模板", { exact: true }).click();
  await page.getByLabel("模板名称").fill("财务月报");
  await page.getByLabel("模板说明").fill("分项收支明细");
  await button(page, "保存").click();
  await page.locator(".dialog-mask").waitFor({ state: "hidden" });
  await button(page, "返回").click();

  const mine = base + "api/templates/mine";
  const [item] = (await (await context.request.get(mine, { headers })).json()).templates;
  assert.equal(item.title, "财务月报");
  const project = await (await context.request.post(base + "api/workbooks", { headers, data: { template: "project" } })).json();
  const snapshot = await context.request.post(base + "api/workbooks/" + project.id + "/template", { headers, data: { title: "计划表" } });
  assert.ok(snapshot.ok());
  const secondId = (await snapshot.json()).id;
  const dialog = page.getByRole("dialog", { name: "模板预览" });
  await button(page, "预览销售业绩统计").click();
  await button(dialog, "我的模板").click();
  const list = dialog.getByRole("group", { name: "模板列表" });
  const cell = (s) => page.waitForFunction((val) => document.querySelector(".template-formula input")?.value === val, s);
  await cell("任务");
  const response = Promise.withResolvers(), resume = Promise.withResolvers();
  await page.route(mine + "/" + item.id, async (route) => {
    const res = await route.fetch();
    response.resolve();
    await resume.promise;
    await route.fulfill({ response: res }).catch(() => {});
  }, { times: 1 });
  try {
    await button(list, "财务月报").click();
    await response.promise;
    assert.ok(await button(dialog, "使用此模板").isDisabled());
    await button(list, "计划表").click();
    await cell("任务");
  } finally {
    resume.resolve();
  }
  await frames(page);
  assert.equal(await dialog.getByLabel("模板单元格内容").inputValue(), "任务");
  await button(dialog, "删除模板").click();
  const rename = await context.request.patch(mine + "/" + secondId, { headers, data: { title: "其他窗口的更新", version: 1 } });
  assert.ok(rename.ok());
  await button(dialog, "确认删除").click();
  await button(dialog, "刷新列表").click();
  await button(list, "其他窗口的更新").waitFor();
  await dialog.getByLabel("搜索模板").fill("分项");
  await cell("日期");
  const changed = await context.request.patch(mine + "/" + item.id, { headers, data: { title: "最新财务月报", version: item.version } });
  assert.ok(changed.ok());
  await button(dialog, "使用此模板").click();
  await button(dialog, "刷新列表").click();
  await button(list, "最新财务月报").waitFor();
  await cell("日期");
  await button(dialog, "使用此模板").click();
  await dialog.waitFor({ state: "hidden" });
  await ready(page);
  assert.equal(await page.getByLabel("表格标题").inputValue(), "最新财务月报");
});

test("副本确认中原表内容发生变化时不自动复制，重新检查后可以自定义名称", async (t) => {
  const { page, context, read, url, endpoint } = await fixture(t, { title: "月报" });
  await page.goto(url);
  await ready(page);
  const show = async () => {
    await button(page, "更多").click();
    await page.locator(".menu").getByText("创建副本", { exact: true }).click();
    await page.getByLabel("副本名称").waitFor();
  };
  await show();
  assert.equal(await page.getByLabel("副本名称").inputValue(), "月报 副本");
  const doc = await read();
  const edit = await context.request.post(endpoint, { data: { ops: [
    { type: "setCells", sheet: doc.sheets[0].id, cells: { A1: "刚改过的值" } },
  ] } });
  assert.ok(edit.ok());
  await button(page, "创建").click();
  await page.getByText("原表已更改，请检查最新内容后重试").waitFor();
  await button(page, "取消").click();
  await page.waitForFunction(() => document.querySelector(".bar-input textarea")?.value === "刚改过的值");
  await show();
  await page.getByLabel("副本名称").fill("   ");
  assert.equal(await button(page, "创建").isDisabled(), true);
  await page.getByLabel("副本名称").fill("周会副本");
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/duplicate")),
    button(page, "创建").click(),
  ]);
  assert.equal(response.status(), 201);
  const copy = await response.json();
  assert.equal(copy.title, "周会副本");
  assert.equal((await (await context.request.get(base + "api/workbooks/" + copy.id)).json()).sheets[0].cells.A1, "刚改过的值");
});

test("评论按同名账号区分作者和表情，链接跟随插行，撤销不覆盖其他编辑", { skip: useWebKit && "需要 Chromium 剪贴板权限" }, async (t) => {
  const { context, page, read, write, url, endpoint } = await fixture(t);
  const { page: other } = await newPage(t);
  const actor = (id) => ({ "x-pac-visitor": JSON.stringify({ kind: "user", id, label: "Sam" }) });
  const sheet = (await read()).sheets[0].id;
  const send = async (ops) => {
    const result = await context.request.post(endpoint, { headers: actor("author"), data: { ops } });
    assert.ok(result.ok());
  };
  await send([{ type: "comment", sheet, cell: "A4", action: "add", text: "请核对清单。" }]);
  const open = async (view, id) => {
    await view.setExtraHTTPHeaders(actor(id));
    await view.goto(url);
    await ready(view);
    await button(view, "评论").click();
    const thread = view.locator(".thread");
    await thread.waitFor();
    return thread;
  };
  const mine = await open(page, "author"), theirs = await open(other, "guest");
  assert.equal(await button(theirs, "编辑留言").count(), 0);
  await button(mine, "编辑留言").click();
  await mine.getByPlaceholder("编辑留言").fill("请 @张敏 核对清单。");
  await write(() => button(mine, "保存").click());
  await theirs.getByText("@张敏", { exact: true }).waitFor();
  await button(theirs, "添加表情回应").click();
  await button(other, "回应 👍").click();
  await button(mine, "👍 1 人回应").waitFor();
  await write(() => button(mine, "👍 1 人回应").click());
  await button(theirs, "👍 2 人回应").waitFor();
  await write(() => button(mine, "👍 2 人回应").click());
  assert.equal((await read()).sheets[0].comments.A4.items[0].reactions[0].by.id, "guest");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await button(mine, "复制评论链接").click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  await write(() => button(mine, "解决").click());
  await saved(page);
  await send([{ type: "insertRows", sheet, index: 1, count: 2 }]);
  assert.match(link, /^pac\.sheets\?target=/);
  assert.doesNotMatch(link, /localhost|127\.0\.0\.1|~s\//);
  await page.goto(base);
  await page.getByLabel("搜索表格").fill(link);
  // 在目标评论首次出现时取值，避免浏览器在轮询间隙跑完下一帧掩盖错误。
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector(".thread.focus.resolved")) return;
      document.body.dataset.commentSelection = document.querySelector(".name-box")?.value ?? "";
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await button(page, "在当前云电脑上打开表格").click();
  await page.locator(".thread.focus.resolved").waitFor();
  assert.equal(await page.locator("body").getAttribute("data-comment-selection"), "A6");
  assert.equal(await page.locator(".name-box").inputValue(), "A6");
  await write(() => button(page, "重新打开").click());
  const field = mine.getByPlaceholder("回复，@ 提及他人");
  await field.fill("已核对");
  await write(() => field.press("Enter"));
  await saved(page);
  await send([{ type: "setCells", sheet, cells: { C11: "另一处修改" } }]);
  await write(() => page.getByRole("button", { name: /^撤销/ }).first().click());
  const result = (await read()).sheets[0];
  assert.equal(result.comments.A6.items.length, 1);
  assert.equal(result.cells.C11, "另一处修改");
});

test("评论图片发送失败时保留草稿，重试只传缺少的图片，图片可预览并可单独移除", async (t) => {
  const { page, read, write, url, endpoint } = await fixture(t, {}, [
    { type: "comment", action: "add", cell: "A1", text: "请发一下截图" },
  ]);
  await page.goto(url);
  await ready(page);
  const shot = await page.screenshot({ clip: { x: 0, y: 180, width: 280, height: 120 } });
  await button(page, "评论").click();
  const box = page.locator(".comment-respond");
  const photos = ["验收.png", "排期.png"].map((name) => ({ name, mimeType: "image/png", buffer: shot }));
  const upload = endpoint.replace(/\/ops$/, "/files");
  let attempts = 0;
  await page.route(upload, async (route) => {
    if (++attempts === 2) await route.fulfill({ status: 503, json: { message: "模拟图片上传失败" } });
    else await route.continue();
  });
  await box.locator('input[type="file"]').setInputFiles(photos);
  await button(box, "回复").click();
  await page.locator(".toast.error").filter({ hasText: "模拟图片上传失败" }).waitFor();
  assert.equal(await box.locator(".comment-photo").count(), 2);
  assert.equal((await read()).sheets[0].comments.A1.items.length, 1);
  await write(() => button(box, "回复").click());
  assert.equal(attempts, 3);
  assert.equal(await page.locator(".toast.error").count(), 0);
  const last = page.locator(".comment-item").last();
  await button(last, "预览图片 验收.png").click();
  const preview = page.locator(".file-preview img");
  await preview.waitFor();
  await preview.evaluate((el) => el.decode());
  await page.keyboard.press("Escape");
  await button(last, "编辑留言").click();
  await button(last, "移除图片 验收.png").click();
  await write(() => button(last, "保存").click());
  const item = (await read()).sheets[0].comments.A1.items.at(-1);
  assert.equal(item.text, "");
  assert.deepEqual(item.images.map((file) => file.name), ["排期.png"]);
});

test("表内提及按账号通知，快速编辑不破坏姓名，点击后定位到插行后的留言", async (t) => {
  const { page, read, write, context, url, endpoint } = await fixture(t);
  const actor = (id) => ({ "x-pac-visitor": JSON.stringify({ kind: "user", id, label: "Alex" }) });
  const sheet = (await read()).sheets[0].id;
  const send = async (id, op) => {
    const result = await context.request.post(endpoint, { headers: actor(id), data: { ops: [{ sheet, ...op }] } });
    assert.ok(result.ok());
  };
  const open = async (id, cell) => {
    const { page: view } = await newPage(t);
    await send(id, { type: "comment", action: "add", cell, text: "候选作者" });
    await view.setExtraHTTPHeaders(actor(id));
    await view.goto(url);
    await ready(view);
    return view;
  };
  const other = await open("left", "B3"), recipient = await open("right", "B4");
  await page.setExtraHTTPHeaders({ "x-pac-visitor": JSON.stringify({ kind: "user", id: "writer", label: "Sam" }) });
  await page.goto(url);
  await ready(page);
  await go(page, "C9");
  await button(page, "评论").click();
  const panel = page.locator(".comments-panel");
  await panel.waitFor();
  const form = panel.locator(".comment-compose");
  if (!await form.count()) await button(panel, "添加评论").click();
  const input = form.locator("textarea");
  await input.fill("请 @Al");
  await page.locator(".mention-item").filter({ hasText: "right" }).click();
  // macOS 上滚动容器中的 Home / End 会滚动页面，行首、行尾使用 ⌘ 和方向键。
  const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
  await input.press(mac ? "Meta+ArrowLeft" : "Home");
  await input.pressSequentially("P1 ");
  await input.press(mac ? "Meta+ArrowRight" : "End");
  assert.equal(await input.evaluate((el) => el.selectionStart), (await input.inputValue()).length);
  await input.pressSequentially("check");
  await write(() => button(form, "发送").click());
  const note = (view) => view.locator(".toast").filter({ hasText: "在评论中提到了你" });
  await note(recipient).waitFor();
  assert.equal(await note(other).count(), 0);
  const item = (await read()).sheets[0].comments.C9.items[0];
  assert.equal(item.text, "P1 请 @Alex check");
  assert.equal(item.targets[0].id, "right");
  assert.equal(item.targets[0].start, item.text.indexOf("@Alex"));
  await send("writer", { type: "insertRows", index: 1, count: 2 });
  await button(recipient, "评论").click();
  await recipient.locator(".thread-ref").filter({ hasText: "C11" }).waitFor();
  await button(note(recipient), "查看").click();
  await recipient.locator(".thread.focus .comment-item[data-targeted]").waitFor();
  assert.equal(await recipient.locator(".name-box").inputValue(), "C11");
});

test("单击固定评论卡片，划过其他单元格保留回复，拖选多格不弹卡片", async (t) => {
  const { page, read, write, url } = await fixture(t, { template: "project" }, [
    { type: "comment", action: "add", cell: "A4", text: "准备核对" },
    { type: "comment", action: "add", cell: "A5", text: "另一条" },
  ]);
  await page.goto(url);
  await ready(page);
  const grid = page.locator(".grid-scroll");
  const card = page.locator(".comment-card");
  const field = card.getByPlaceholder("回复，@ 提及他人");
  await grid.click({ position: { x: 115, y: 116 } });
  await field.fill("只发到 A4");
  await grid.hover({ position: { x: 115, y: 140 } });
  assert.match(await card.locator(".comment-head").textContent(), /A4/);
  await write(() => field.press("Enter"));
  const sheet = (await read()).sheets[0];
  assert.equal(sheet.comments.A4.items.at(-1).text, "只发到 A4");
  assert.equal(sheet.comments.A5.items.length, 1);
  await grid.click({ position: { x: 75, y: 205 } });
  await card.waitFor({ state: "detached" });
  const { x, y } = await grid.boundingBox();
  await page.mouse.move(x + 115, y + 116);
  await page.mouse.down();
  await page.mouse.move(x + 150, y + 186, { steps: 5 });
  await page.mouse.up();
  await frames(page);
  assert.equal(await card.count(), 0);
});

test("从单元格历史粘回原图和带链接的附件，版本还原后只显示还原事件", { skip: useWebKit && "需要 Chromium 剪贴板权限" }, async (t) => {
  const { page, context, endpoint, url, read, write } = await fixture(t, { template: "project" });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(url);
  await ready(page);
  const img = "data:image/png;base64," + (await page.screenshot({ clip: { x: 38, y: 193, width: 729, height: 177 } })).toString("base64");
  const { sheets: [{ id: sheet }] } = await read();
  const path = endpoint.slice(0, -4);
  const uploaded = await context.request.post(path + "/files", {
    headers: { "x-filename": encodeURIComponent("交付说明.txt"), "content-type": "text/plain" },
    data: Buffer.from("version 1"),
  });
  assert.ok(uploaded.ok());
  const file = await uploaded.json();
  const link = "https://example.org/project";
  const change = async (value, style) => {
    const result = await context.request.post(endpoint, {
      data: { ops: [{ type: "setCells", sheet, cells: { H4: value }, styles: { H4: style } }] },
    });
    assert.ok(result.ok());
  };
  await change("验收要求", { files: [file], link });
  await change(null, { files: null, link: null, img });
  await change(null, { img: null });
  const entries = page.locator(".cell-history .cell-log");
  const openPanel = async () => {
    await page.reload();
    await ready(page);
    await page.mouse.click(807, 285, { button: "right" });
    await page.getByText("单元格历史记录", { exact: true }).click();
    await entries.first().waitFor();
  };
  const paste = async (ref) => {
    await go(page, ref);
    const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
    await write(() => page.keyboard.press(mac ? "Meta+v" : "Control+v"));
    await saved(page);
    return (await read()).sheets[0];
  };
  await openPanel();
  await button(entries.first(), "预览历史图片").click();
  await page.locator(".image-preview img").waitFor();
  await button(page, "关闭预览").click();
  await button(entries.first(), "复制修改前内容").click();
  await page.locator(".toast.ok").filter({ hasText: "已复制" }).waitFor();
  assert.ok(await page.evaluate(async () => (await navigator.clipboard.read())[0].types.includes("image/png")));
  assert.equal((await paste("B9")).styles.B9.img, img);
  await button(entries.nth(1), "复制修改前内容").click();
  await page.waitForFunction(async () => await navigator.clipboard.readText() === "验收要求");
  const restored = await paste("H9");
  assert.equal(restored.cells.H9, "验收要求");
  assert.equal(restored.styles.H9.link, link);
  assert.equal(restored.styles.H9.files[0].id, file.id);
  const original = (await (await context.request.get(path + "/history")).json()).versions.at(-1);
  const res = await context.request.post(path + "/history/" + original.id + "/restore", { data: { expectedVersion: (await read()).version } });
  assert.ok(res.ok(), await res.text());
  await openPanel();
  await entries.getByText("将表格还原到版本 " + original.version).waitFor();
  assert.equal(await entries.count(), 1);
  assert.equal(await entries.locator(".cell-version").count(), 0);
});

test("命名版本丢失回执不会多存，版本改名和删除实时同步到只读窗口", async (t) => {
  const { page, context, url, endpoint } = await fixture(t, { template: "project" });
  const path = endpoint.slice(0, -4) + "/versions";
  let posts = 0, receipts = 0;
  page.on("request", (r) => { if (r.url() === path + "/receipt") receipts++; });
  await page.route(path, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts++;
    assert.ok(route.request().postDataJSON().expectedVersion);
    const response = await route.fetch();
    assert.equal(response.status(), 201);
    return route.abort("failed");
  });
  await page.goto(url);
  await ready(page);
  await page.locator(".save-state.saved svg").first().waitFor({ state: "attached" });
  await button(page, "更多").click();
  await page.getByText("另存为版本", { exact: true }).click();
  await page.getByLabel("版本名称").fill("评审稿");
  await button(page, "确定").click();
  const link = page.getByRole("link", { name: "查看版本 评审稿" });
  await link.waitFor();
  const target = await link.getAttribute("href");
  const viewer = await context.newPage();
  await viewer.goto(target);
  await ready(viewer);
  assert.equal(posts, 1);
  assert.equal(receipts, 1);
  const versions = async () => (await (await context.request.get(path)).json()).versions;
  const original = await versions();
  assert.equal(original.length, 1);
  await button(page, "版本操作 评审稿").click();
  await page.locator(".popover").getByText("重命名", { exact: true }).click();
  await page.locator(".dialog-mask .input").fill("本地改名");
  const patch = await context.request.patch(path + "/" + original[0].id, { data: { name: "联调稿", expectedRevision: 1 } });
  assert.ok(patch.ok());
  await button(page, "确定").click();
  await page.locator(".saved-versions .field-error").filter({ hasText: "刚刚被修改" }).waitFor();
  await viewer.locator(".version-banner").filter({ hasText: "联调稿" }).waitFor();
  assert.equal((await versions())[0].name, "联调稿");
  await button(page, "版本操作 联调稿").click();
  await page.locator(".popover").getByText("删除版本", { exact: true }).click();
  await button(page.locator(".dialog-mask"), "删除").click();
  await viewer.getByText("该版本或源表格已移入回收站").waitFor();
  assert.equal(await viewer.locator(".editor").count(), 0);
  assert.equal((await context.request.get(path + "/" + original[0].id)).status(), 404);
  await button(page, "版本回收站").click();
  await page.getByText(/还剩 30 天/).waitFor();
  await button(page.locator(".saved-versions"), "恢复").click();
  await ready(viewer);
  assert.equal(viewer.url(), target);
  assert.equal((await versions())[0].deletedAt, null);
});

test("只读版本可以临时筛选普通区域，跨表小计跟随筛选，退出后恢复，不写回源表", async (t) => {
  const { page, context, url, endpoint, read } = await fixture(t, {}, [
    { type: "setCells", cells: { A1: "部门", A2: "开发", A3: "设计", A4: "开发", B1: "预算", B2: 30, B3: 80, B4: 40,
      A6: "筛选小计", B6: "=SUBTOTAL(9,B2:B4)", B7: "=SUBTOTAL(109,B2:B4)", B8: "=SUM(B2:B4)" } },
    { type: "hide", axis: "row", indices: [3] },
    { type: "addSheet", id: "report", name: "项目汇总" },
    { type: "setCells", sheet: "report", cells: { A1: "=Sheet1!B6*2" } },
  ]);
  const path = endpoint.slice(0, -4) + "/versions";
  const v = await (await context.request.post(path, { data: { name: "预览" } })).json();
  let writes = 0;
  page.on("request", (r) => { if (r.url() === endpoint) writes++; });
  const copy = async (ref) => {
    await go(page, ref);
    return page.locator(".cell-editor textarea").evaluate((element) => {
      const data = new DataTransfer();
      element.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
      return data.getData("text/plain");
    });
  };
  await page.goto(url + "&version=" + v.id);
  await ready(page);
  await go(page, "A1:B4");
  await button(page, "临时筛选").click();
  await page.locator(".grid-scroll").click({ position: { x: 127, y: 37 } });
  await page.getByRole("checkbox", { name: "设计" }).uncheck();
  await button(page, "确认").click();
  await frames(page);
  assert.equal(await copy("B6:B8"), "70\n30\n150");
  await page.getByText("项目汇总", { exact: true }).click();
  assert.equal(await copy("A1"), "140");
  await page.getByText("Sheet1", { exact: true }).click();
  await button(page, "退出临时筛选").click();
  assert.equal(await copy("B6:B8"), "150\n110\n150");
  assert.equal((await read()).version, v.docVersion);
  assert.equal(writes, 0);
});

test("多个附件只重试失败文件，网格预览原文、改名、清空和撤销保持文件引用", async (t) => {
  const { page, read, url, endpoint, write } = await fixture(t);
  const pending = endpoint.slice(0, -4) + "/files/pending";
  await page.goto(url);
  await ready(page);
  await go(page, "B2");
  const names = ["联调.txt", "排期.csv", "配置.json"];
  const firstFile = Buffer.from("前端联调");
  const attempts = [0, 0, 0];
  const keys = [];
  await page.route(pending, async (route) => {
    const req = route.request();
    if (req.method() !== "POST") return route.continue();
    const index = names.indexOf(decodeURIComponent(req.headers()["x-filename"]));
    attempts[index]++;
    if (index === 0) {
      // WebKit 不向 Playwright 暴露 File 请求体，代发时显式传入同一份字节。
      await route.fetch(useWebKit ? { postData: firstFile } : {});
      return route.abort();
    }
    if (index === 2) {
      keys.push(req.headers()["idempotency-key"]);
      if (attempts[index] === 1) return route.fulfill({ status: 503, json: { message: "服务暂不可用" } });
    }
    await route.continue();
  });
  await button(page, "插入").click();
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator(".popover").getByText("附件", { exact: true }).click(),
  ]);
  assert.ok(picker.isMultiple());
  await picker.setFiles([
    { name: names[0], mimeType: "text/plain", buffer: firstFile },
    { name: names[1], mimeType: "text/csv", buffer: Buffer.from('工作,状态\n"验收,检查",完成\n=1+1,进行中') },
    { name: names[2], mimeType: "application/json", buffer: Buffer.from("{}") },
  ]);
  const box = page.locator(".file-transfers");
  await button(box, "重试失败项").waitFor();
  assert.match(await box.innerText(), /2\/3/);
  const files = async () => (await read()).sheets[0].styles.B2?.files;
  assert.equal(await files(), undefined);
  await write(() => button(box, "重试失败项").click());
  assert.deepEqual(attempts, [1, 1, 2]);
  assert.equal(keys[0], keys[1]);
  assert.deepEqual((await files()).map((f) => f.name), names);
  await go(page, "C6");
  await page.locator(".grid-scroll").click({ position: { x: 165, y: 60 } });
  const view = page.locator(".file-preview");
  await view.getByText("前端联调").waitFor();
  await page.keyboard.press("ArrowRight");
  await view.getByRole("cell", { name: "验收,检查" }).waitFor();
  await view.getByRole("cell", { name: "=1+1" }).waitFor();
  await button(view, "原文").click();
  assert.match(await view.locator("pre").innerText(), /"验收,检查"/);
  await page.keyboard.press("Escape");
  await button(page, "重命名 联调.txt").click();
  await page.locator(".dialog-mask input").fill("说明.txt");
  await write(() => button(page.locator(".dialog-mask"), "确定").click());
  const renamed = await files();
  assert.equal(renamed[0].name, "说明.txt");
  await go(page, "B2");
  await write(() => page.keyboard.press("Delete"));
  assert.equal(await files(), undefined);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual(await files(), renamed);
});

test("粘贴附件期间收到插行，重新确认目标并可取消已送达的暂存文件", { timeout: 30000 }, async (t) => {
  const { page, read, url, endpoint, write, context } = await fixture(t);
  const sheet = (await read()).sheets[0].id;
  const pending = endpoint.slice(0, -4) + "/files/pending";
  const content = "核对内容";
  await page.goto(url);
  await ready(page);
  const pasteFile = async () => {
    await page.locator(".cell-editor textarea").evaluate((el, content) => {
      const data = new DataTransfer();
      data.items.add(new File([content], "验收.txt", { type: "text/plain" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, content);
  };
  const pause = async () => {
    let signal, release;
    const gate = new Promise((resolve) => { release = resolve; });
    const reached = new Promise((resolve) => { signal = resolve; });
    await page.route(pending, async (route) => {
      const response = await route.fetch(useWebKit ? { postData: Buffer.from(content) } : {});
      signal(route.request().headers()["idempotency-key"]);
      await gate;
      await route.fulfill({ response }).catch(() => {});
    }, { times: 1 });
    await pasteFile();
    const key = await reached;
    return { release, key };
  };
  await go(page, "A1");
  const first = await pause();
  const response = await context.request.post(endpoint, { data: { ops: [
    { type: "insertRows", sheet, index: 0, count: 1 },
    { type: "setCells", sheet, cells: { A1: "新增标题" } },
  ] } });
  assert.ok(response.ok());
  await page.waitForFunction(() => document.querySelector(".bar-input textarea").value === "新增标题");
  first.release();
  await page.getByText(/上传期间表格已更改/).waitFor();
  await go(page, "B3");
  await write(() => button(page, "添加到 B3").click());
  const state = (await read()).sheets[0];
  assert.equal(state.styles.A1?.files, undefined);
  assert.equal(state.styles.B3.files[0].name, "验收.txt");
  await go(page, "A4");
  const second = await pause();
  const [deleted] = await Promise.all([
    page.waitForResponse((r) => r.url() === pending && r.request().method() === "DELETE"),
    button(page, "取消上传").click(),
  ]);
  second.release();
  assert.ok(deleted.ok());
  assert.equal((await context.request.get(pending, { headers: { "idempotency-key": second.key } })).status(), 404);
  assert.equal((await read()).sheets[0].styles.A4?.files, undefined);
});

const picture = (i, x, y) => ({
  type: "image", action: "add",
  item: { id: "photo" + i, src: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", x, y, w: 80, h: 42 },
});

test("浮动图片成组微调、跨表剪切与撤销，输入及粘贴文字不会误写底下的单元格", async (t) => {
  const { page, write, read, url } = await fixture(t, {}, [
    { type: "setCells", cells: { A1: "保留原文" } },
    { type: "addSheet", id: "second", name: "审阅" }, picture(0, 5, 12), picture(1, 305, 75),
  ]);
  await page.goto(url);
  await ready(page);
  await page.locator('[data-image-id="photo0"]').click();
  await page.locator('[data-image-id="photo1"]').click({ modifiers: ["Shift"] });
  await frames(page);
  await page.keyboard.insertText("中文");
  await paste(page, "外部文字");
  await page.getByText(/请先选择粘贴位置/).waitFor();
  await write(() => page.keyboard.press("Shift+ArrowLeft"));
  await saved(page);
  const first = (await read()).sheets[0];
  assert.equal(first.cells.A1, "保留原文");
  assert.deepEqual(first.images.map((i) => i.x), [0, 300]);
  const clipboard = (kind, html = "") => page.locator(".cell-editor textarea").evaluate((el, { kind, html }) => {
    const data = new DataTransfer();
    data.setData("text/html", html);
    el.dispatchEvent(new ClipboardEvent(kind, { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData("text/html");
  }, { kind, html });
  const original = await clipboard("cut");
  assert.match(original, /data-pac-pictures/);
  assert.equal((await read()).sheets[0].images.length, 2);
  await page.getByText("审阅", { exact: true }).click();
  await go(page, "C4");
  await write(() => clipboard("paste", original));
  const [source, target] = (await read()).sheets;
  assert.equal(source.images.length, 0);
  assert.deepEqual(target.images.map((i) => [i.x, i.y]), [[204, 76], [504, 139]]);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  const [back, blank] = (await read()).sheets;
  assert.deepEqual(back.images, first.images);
  assert.equal(blank.images.length, 0);
});

test("浮动图片批量转换可查看尾页并逐项替换，撤销恢复全部图层", async (t) => {
  const items = Array.from({ length: 112 }, (_, i) => picture(i, 8 + 100 * (i % 8), 4 + 24 * Math.floor(i / 8)));
  const { page, write, read, url } = await fixture(t, {}, [
    { type: "setCells", cells: { B2: "暂存", C7: "保留", F14: "待换" } }, ...items,
  ]);
  await page.goto(url);
  await page.locator('[data-image-id="photo0"]').click({ button: "right", position: { x: 12, y: 10 } });
  await page.getByText("该工作表全部图片转为单元格图片", { exact: true }).click();
  const review = page.locator(".picture-review");
  for (let i = 0; i < 2; i++) await review.getByRole("button", { name: "下一页" }).click();
  await review.getByText("F14", { exact: true }).waitFor();
  await review.getByRole("checkbox", { name: /仅查看冲突/ }).check();
  assert.equal(await review.locator(".picture-targets > div").count(), 3);
  await button(page, "替换 F14").click();
  await button(page, "替换 B2").click();
  await write(() => button(page, "转换 111 张图片").click());
  const sheet = (await read()).sheets[0];
  assert.deepEqual(sheet.images.map((i) => i.id), ["photo50"]);
  assert.equal(sheet.cells.C7, "保留");
  assert.equal(sheet.styles.F14.img, items[0].item.src);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  const restored = (await read()).sheets[0];
  assert.deepEqual(restored.images, items.map((op) => op.item));
  assert.equal(restored.cells.F14, "待换");
});

test("浮动图片大图只删除当前预览，原单元格图片保留且不能输入隐藏文字", async (t) => {
  const { page, write, read, url } = await fixture(t, {}, [
    { type: "setCells", styles: { A1: { img: picture(0, 0, 0).item.src } } }, picture(1, 300, 48),
  ]);
  await page.goto(url);
  await ready(page);
  await page.locator('[data-image-id="photo1"]').dblclick();
  const viewer = page.locator("dialog.image-preview");
  await viewer.getByLabel("放大图片").click();
  await viewer.getByLabel("顺时针旋转").click();
  await write(() => viewer.getByLabel("删除图片").click());
  await viewer.waitFor({ state: "hidden" });
  await go(page, "A1");
  await page.keyboard.type("x");
  await page.getByText(/请先将单元格图片转为浮动图片/).waitFor();
  const sheet = (await read()).sheets[0];
  assert.equal(sheet.images.length, 0);
  assert.equal(sheet.styles.A1.img, picture(0, 0, 0).item.src);
  assert.equal(sheet.cells.A1, undefined);
});

test("IMAGE 四种显示模式共享已校验图片，预览和打印不直接访问原站", async (t) => {
  const src = "https://images.example.org/sample.png";
  const { page, url } = await fixture(t, {}, [{ type: "setCells", cells: {
    A1: src, A3: "=IMAGE(A1)", B3: "=IMAGE(A1,2)", C3: "=IMAGE(A1,3)", D3: "=IMAGE(A1,4,48,12)",
    E3: '=IMAGE("https://images.example.org/"&A1)', F3: '=CHAR(1)&"IMG:"&A1',
  } }]);
  const image = "data:image/png;base64," + (await page.screenshot({ clip: { x: 0, y: 0, width: 30, height: 10 } })).toString("base64");
  const requests = [];
  let direct = 0;
  await page.route("https://images.example.org/**", (route) => { direct++; return route.abort(); });
  await page.route("**/api/net", (route) => {
    requests.push(route.request().postDataJSON().calls);
    return route.fulfill({ json: { results: [[[image]]] } });
  });
  await page.addInitScript(() => {
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    window.painted = [];
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
      if (source instanceof HTMLImageElement && source.naturalWidth === 30) window.painted.push(args.slice(-2));
      return draw.call(this, source, ...args);
    };
  });
  await page.goto(url);
  await ready(page);
  await page.waitForFunction(() => window.painted.some(([w, h]) => w === 48 && h === 12));
  const painted = await page.evaluate(() => window.painted);
  assert.ok(painted.some(([w, h]) => w === 30 && h === 10));
  assert.ok(painted.some(([w, h]) => w > 80 && h > 15));
  assert.ok(painted.some(([w, h]) => w === 3 * h && h > 10));
  await go(page, "D3");
  await page.keyboard.press("Control+p");
  const body = page.locator(".print-dialog");
  const imgs = body.locator(".paper-cell img");
  await imgs.first().waitFor();
  assert.equal(await imgs.count(), 4);
  assert.deepEqual(await imgs.evaluateAll((list) => list.map((img) => [img.style.objectFit, img.style.width, img.style.height])), [
    ["contain", "100%", "100%"], ["fill", "100%", "100%"], ["fill", "auto", "auto"], ["fill", "48px", "12px"],
  ]);
  await imgs.evaluateAll((list) => Promise.all(list.map((img) => img.decode())));
  await button(page, "取消").click();
  assert.equal(direct, 0);
  assert.deepEqual(requests, [[{ fn: "IMAGE", args: [src] }]]);
});

test("数组公式定位阻挡格、选中整组结果并回到公式，文本错误码不显示诊断", async (t) => {
  const { page, read, write, url } = await fixture(t, {}, [{ type: "setCells", cells: {
    A1: 12, A2: 20, A3: 7, A4: 21, C1: "=FILTER(A1:A4,A1:A4>10)", C3: "保留",
    F2: '="#REF!"', F3: "=AVRAGE(A1:A4)", F4: "=IF()", F5: "=1/0",
  } }]);
  await page.goto(url);
  await ready(page);
  const hint = page.locator(".formula-hint");
  const address = page.locator(".name-box");
  await go(page, "C1");
  assert.match(await hint.innerText(), /C3 已有内容/);
  await button(hint, "定位到 C3").click();
  assert.equal(await address.inputValue(), "C3");
  assert.equal(await bar(page).inputValue(), "保留");
  await frames(page);
  await write(() => page.keyboard.press("Delete"));
  await go(page, "C1");
  await button(page, "数组 C1:C3").click();
  assert.equal(await address.inputValue(), "C1:C3");
  await go(page, "C2");
  assert.equal(await bar(page).inputValue(), "20");
  assert.ok(!await bar(page).isEditable());
  await button(page, "来自 C1").click();
  assert.equal(await address.inputValue(), "C1");
  assert.equal(await bar(page).inputValue(), "=FILTER(A1:A4,A1:A4>10)");
  await go(page, "F2");
  assert.equal(await hint.count(), 0);
  await go(page, "F3");
  assert.match(await hint.innerText(), /AVRAGE/);
  await button(hint, "编辑公式").click();
  const input = page.locator(".cell-editor textarea");
  await input.fill("=AVERAGE(A1:A4)");
  await write(() => input.press("Enter"));
  assert.equal((await read()).sheets[0].cells.F3, "=AVERAGE(A1:A4)");
  await go(page, "F4");
  assert.match(await hint.innerText(), /参数/);
  await button(hint, "关闭公式提示").click();
  assert.equal(await hint.count(), 0);
  await page.setViewportSize({ width: 375, height: 667 });
  await go(page, "F5");
  assert.match(await hint.innerText(), /除数/);
  const box = await hint.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 375 && box.y + box.height <= 667);
});

test("手动更新网络数据、保留上次有效值、按来源搜索并将当前结果转为普通值", async (t) => {
  const remote = '=IMPORTDATA("https://data.example.org/orders.csv")';
  const cells = {
    A1: remote, D1: "=SUM(B2:B3)", E1: remote, G1: '=IMPORTXML("https://data.example.org/notice","//notice")',
    J1: '=IF(FALSE,IMPORTDATA("https://unused.example.org/"),123)', J2: "=IMPORTDATA(J3)", J3: "https://secret.example.org/",
  };
  const { page, url, read, write } = await fixture(t, {}, [{ type: "setCells", cells }]);
  const log = [];
  await page.route(base + "api/net", (route) => {
    const request = route.request().postDataJSON();
    log.push(request);
    const results = request.calls.map(({ fn }) => fn === "IMPORTXML" ? [["通知"]] : log.length === 2 ? "#N/A" :
      [["地区", "订单"], ["华东", request.refresh ? 30 : 10], ["华北", 12]]);
    return route.fulfill({ json: { results } });
  });
  await page.goto(url);
  await ready(page);
  await button(page, "IMPORTDATA 数据来源").click();
  const source = page.locator(".network-pop");
  await source.getByText(/更新于/).waitFor();
  assert.deepEqual(log[0].calls.map((c) => c.fn).sort(), ["IMPORTDATA", "IMPORTXML"]);
  assert.equal(log[0].refresh, false);
  await button(source, "更新数据").click();
  await source.getByText(/保留 .* 的数据/).waitFor();
  assert.equal(log[1].refresh, true);
  assert.equal(log[1].calls.length, 1);
  assert.ok(await button(source, "转为普通值").isDisabled());
  await button(source, "查看全部网络数据").click();
  const panel = page.locator(".network-list");
  await panel.getByText("2 个数据源").waitFor();
  const copied = async () => {
    await go(page, "D1");
    return page.locator(".cell-editor textarea").evaluate((el) => {
      const data = new DataTransfer();
      el.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
      return data.getData("text/plain");
    });
  };
  assert.equal(await copied(), "22");
  await panel.getByRole("searchbox").fill("orders");
  assert.equal(await panel.locator(".network-row").count(), 2);
  await button(panel, "更新搜索结果").click();
  await panel.getByText(/更新于/).first().waitFor();
  assert.equal(log[2].calls.length, 1);
  assert.equal(await copied(), "42");
  await button(panel, "Sheet1!A1").click();
  assert.equal(await bar(page).inputValue(), remote);
  await button(panel, "转为普通值").click();
  await write(() => button(page.locator(".dialog-foot"), "转为普通值").click());
  const result = (await read()).sheets[0].cells;
  assert.deepEqual([result.A1, result.B2, result.B3, result.E1], ["地区", 30, 12, remote]);
  assert.equal(await panel.locator(".network-row").count(), 1);
  assert.equal(log.length, 3);
});

test("分批加载超过 50 个联网公式，协作者已替换的公式不接收旧值", async (t) => {
  const cells = {};
  for (let i = 1; i <= 55; i++) cells["A" + i] = `=IMPORTDATA("https://data.example.org/${i}.csv")`;
  const { page, context, url, read, endpoint } = await fixture(t, {}, [{ type: "setCells", cells }]);
  let release, deferred = false;
  const gate = new Promise((resolve) => { release = resolve; });
  const seen = [];
  await page.route(base + "api/net", async (route) => {
    const { calls, refresh } = route.request().postDataJSON();
    const results = calls.map(({ args }, index) => {
      seen.push(args[0]);
      if (index === 1 && !deferred) { deferred = true; return null; }
      return [["取回的结果"]];
    });
    if (refresh) await gate;
    await route.fulfill({ json: { results } }).catch(() => {});
  });
  await page.goto(url);
  await ready(page);
  await button(page, "IMPORTDATA 数据来源").click();
  await button(page, "查看全部网络数据").click();
  const panel = page.locator(".network-list");
  await panel.getByText("55 个数据源").waitFor();
  await button(panel, "全部更新").waitFor();
  assert.equal(new Set(seen).size, 55);
  assert.equal(seen.length, 56);
  await button(panel, "加载更多").click();
  assert.equal(await panel.locator(".network-row").count(), 55);
  await panel.getByRole("searchbox").fill("/1.csv");
  try {
    await button(panel, "更新搜索结果").click();
    await panel.getByText("更新中…").waitFor();
    const op = { type: "setCells", sheet: (await read()).sheets[0].id, cells: { A1: "协作者确认的值" } };
    const response = await context.request.post(endpoint, { data: { ops: [op] } });
    assert.ok(response.ok());
    await panel.getByText("没有匹配的网络数据").waitFor();
  } finally { release(); }
  await frames(page);
  assert.equal(await page.locator(".network-badge").count(), 0);
  assert.equal(await bar(page).inputValue(), "协作者确认的值");
  assert.equal((await read()).sheets[0].cells.A1, "协作者确认的值");
});

test("浏览器后退检查未提交文字和备份，取消保留历史项，保存成功后可前进和后退", async (t) => {
  const { page } = await newPage(t);
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", { value: undefined });
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("pac-sheets-pending-")) throw new DOMException("quota", "QuotaExceededError");
      return set.call(this, key, value);
    };
  });
  await page.goto(base);
  await page.getByText("新建空白表格", { exact: true }).click();
  await ready(page);
  const url = page.url();
  let offline = true;
  await page.route("**/ops", (route) => offline ? route.abort("failed") : route.continue());
  await bar(page).fill("暂存这份输入");
  await page.waitForFunction(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  await page.goBack();
  await page.getByText("还有改动未保存").waitFor();
  await button(page, "取消").click();
  await page.waitForURL(url);
  assert.equal(await bar(page).inputValue(), "暂存这份输入");
  await page.goBack();
  await page.getByText("还有改动未保存").waitFor();
  await page.goForward();
  await button(page, "取消").click();
  await page.waitForURL(url);
  offline = false;
  await button(page, "重试").click();
  await saved(page);
  await page.goBack();
  await page.locator(".home").waitFor();
  await page.goForward();
  await ready(page);
  assert.equal(await bar(page).inputValue(), "暂存这份输入");
  await bar(page).fill("这次直接后退");
  await page.goBack();
  await page.locator(".home").waitFor();
  await page.goForward();
  await ready(page);
  assert.equal(await bar(page).inputValue(), "这次直接后退");
});

test("打开删除确认后收到协作编辑，拒绝使用旧版本删除，重新确认后能从回收站恢复", async (t) => {
  const { page, context, url, read, endpoint } = await fixture(t, { title: "删除确认时的协作更新" });
  await page.goto(url);
  await ready(page);
  const menu = async () => {
    await button(page.locator(".topbar"), "更多").click();
    await page.locator(".popover").getByText("删除", { exact: true }).click();
    await page.getByText("删除表格", { exact: true }).waitFor();
  };
  await menu();
  const op = { type: "setCells", sheet: (await read()).sheets[0].id, cells: { A1: "不能漏掉的改动" } };
  assert.ok((await context.request.post(endpoint, { data: { ops: [op] } })).ok());
  await page.waitForFunction(() => document.querySelector(".bar-input textarea").value === "不能漏掉的改动");
  const confirm = () => button(page.locator(".dialog-foot"), "删除").click();
  await confirm();
  await page.getByText(/表格已发生变化/).first().waitFor();
  assert.equal((await read()).sheets[0].cells.A1, op.cells.A1);
  await menu();
  await confirm();
  await page.locator(".home").waitFor();
  await page.locator(".home-nav").getByText("回收站").click();
  const row = page.locator(".file-row").filter({ hasText: "删除确认时的协作更新" });
  await row.hover();
  await button(row, "更多").click();
  await page.locator(".popover").getByText("恢复", { exact: true }).click();
  await row.waitFor({ state: "hidden" });
  await page.locator(".home-nav").getByText("最近访问").click();
  await row.click();
  await ready(page);
  assert.equal(await bar(page).inputValue(), op.cells.A1);
});

test("正在编辑的单元格和卡片在协作冲突时保留草稿，写入前再次核对，撤销回到对方的内容", async (t) => {
  const cells = { A1: "门店", B1: "成本", A2: "徐汇", B2: 15, A3: "静安", B3: 35 };
  const { page, url, context, read, endpoint, write } = await fixture(t, {}, [{ type: "setCells", cells }]);
  await page.addInitScript(() => {
    window.EventSource = class extends EventSource {
      constructor(...args) {
        super(...args);
        this.addEventListener("change", ({ data }) => { window.changedVersion = JSON.parse(data).version; });
      }
    };
  });
  const sheet = (await read()).sheets[0].id;
  const change = async (cells) => {
    const result = await context.request.post(endpoint, { data: { ops: [{ type: "setCells", sheet, cells }] } });
    assert.ok(result.ok());
    await page.waitForFunction((version) => window.changedVersion === version, (await result.json()).version);
    await frames(page);
  };
  await openRevalidated(page, url, endpoint.slice(0, -4));
  const dialog = page.locator(".input-conflict");
  await go(page, "B2");
  await bar(page).fill("20");
  await change({ B2: 25 });
  await bar(page).press("Enter");
  await dialog.waitFor();
  assert.deepEqual(await dialog.locator("dd").allTextContents(), ["15", "25", "20"]);
  await button(page, "继续编辑").click();
  assert.equal(await bar(page).inputValue(), "20");
  await bar(page).press("Enter");
  await dialog.waitFor();
  await change({ B2: 29 });
  await dialog.getByRole("alert").waitFor();
  assert.equal(await button(page, "写入我的内容").count(), 0);
  assert.ok(await button(page, "使用最新内容").isDisabled());
  await button(page, "更新对照").click();
  assert.deepEqual(await dialog.locator("dd").allTextContents(), ["15", "29", "20"]);
  await write(() => button(page, "写入我的内容").click());
  assert.equal((await read()).sheets[0].cells.B2, 20);
  const mod = await page.evaluate(() => navigator.platform.includes("Mac")) ? "Meta" : "Control";
  await write(() => page.keyboard.press(mod + "+z"));
  assert.equal((await read()).sheets[0].cells.B2, 29);
  await go(page, "B2:B3");
  await bar(page).fill("40");
  await change({ B3: 48 });
  await bar(page).press(mod + "+Enter");
  await page.getByText(/B3 已被修改/).waitFor();
  const latest = (await read()).sheets[0].cells;
  assert.deepEqual([latest.B2, latest.B3], [29, 48]);
  await bar(page).press("Escape");
  await page.setViewportSize({ width: 375, height: 742 });
  await go(page, "B2");
  await button(page, "卡片视图").click();
  const card = page.locator("article.card");
  await card.locator(".card-field").filter({ hasText: "成本" }).click();
  await card.locator("input").fill("63");
  await change({ B2: 58 });
  await card.locator("input").press("Enter");
  await dialog.waitFor();
  assert.deepEqual(await dialog.locator("dd").allTextContents(), ["29", "58", "63"]);
  await button(page, "使用最新内容").click();
  await card.getByText("58", { exact: true }).waitFor();
  assert.equal((await read()).sheets[0].cells.B2, 58);
});

test("点击提交后遇到同格更新，不覆盖新值，本地记录保留被拒绝的草稿", async (t) => {
  const { page, url, context, read, endpoint } = await fixture(t, {}, [{ type: "setCells", cells: { A1: "原值" } }]);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route(endpoint, async (route) => { await gate; await route.continue(); }, { times: 1 });
  const saving = page.waitForRequest(endpoint);
  await page.goto(url);
  await ready(page);
  await bar(page).fill("用户按下回车");
  await bar(page).press("Enter");
  await saving;
  try {
    const op = { type: "setCells", sheet: (await read()).sheets[0].id, cells: { A1: "已收到的协作输入" } };
    assert.ok((await context.request.post(endpoint, { data: { ops: [op] } })).ok());
  } finally { release(); }
  await page.locator(".local-records-btn").click();
  const row = page.locator(".record-cell");
  await row.waitFor();
  assert.deepEqual(await row.locator("dd").allTextContents(), ["已收到的协作输入", "用户按下回车"]);
  assert.equal((await read()).sheets[0].cells.A1, "已收到的协作输入");
});

test("大文件导入按真实字节显示进度，停止上传不建表，确认写入时禁止重复提交", { skip: useWebKit && "需要 Chromium CDP 限速" }, async (t) => {
  const { page, context } = await newPage(t);
  await page.goto(base);
  const books = async () => (await (await context.request.get(base + "api/workbooks")).json()).workbooks;
  const before = (await books()).length;
  const dialog = page.locator(".dialog:has(.file-import)");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button(page, "导入表格文件").click()]);
  const rows = Array.from({ length: 14000 }, (_, n) => "A" + (10000 + n) + ",华东门店,第" + n + "条记录");
  await chooser.setFiles({ name: "门店工单.csv", mimeType: "text/csv", buffer: Buffer.from(["单号,门店,说明", ...rows].join("\n")) });
  await dialog.getByText("单号", { exact: true }).first().waitFor();
  const session = await context.newCDPSession(page);
  await session.send("Network.enable");
  try {
    await session.send("Network.emulateNetworkConditions", {
      offline: false, latency: 30, downloadThroughput: -1, uploadThroughput: 85000,
    });
    await button(dialog, "导入").click();
    await page.waitForFunction(() => Number(document.querySelector(".file-import-progress")?.getAttribute("aria-valuenow")) > 5);
    const progress = Number(await dialog.getByRole("progressbar").getAttribute("aria-valuenow"));
    assert.ok(progress > 5 && progress < 100);
    await button(dialog, "停止上传").click();
  } finally { await session.detach(); }
  await dialog.getByText(/上传已停止/).waitFor();
  assert.equal((await books()).length, before);

  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route(base + "api/import", async (route) => {
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  });
  try {
    await button(dialog, "重新导入").click();
    await dialog.getByText("正在解析并保存…").waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await dialog.isVisible());
    assert.ok(await button(dialog, "取消").isDisabled());
    assert.equal(await dialog.getByRole("progressbar").getAttribute("aria-valuenow"), null);
  } finally { release(); }
  await ready(page);
  const target = new URL(page.url()).searchParams.get("target");
  const book = await (await context.request.get(base + "api/workbooks/" + target)).json();
  assert.equal(book.sheets[0].cells.A14001, "A23999");
  assert.equal((await books()).length, before + 1);
});

test("历史记录预览突出差异，确认期间若有协作者编辑须重新核对，能找回还原前的版本", async (t) => {
  const { page, context, read, endpoint, url } = await fixture(t, { template: "project" }, [
    { type: "setCells", cells: { B4: "新同事", H4: "完成验收" }, styles: { H4: { b: true } } },
  ]);
  const doc = await read(), sheet = doc.sheets[0].id;
  await page.goto(url);
  await ready(page);
  const panel = page.locator(".history-workspace");
  const open = async () => {
    await button(page, "历史记录").click();
    await panel.waitFor();
    await panel.locator(".revision-entry:not(.current)").first().click();
    await panel.locator(".revision-changes").waitFor();
  };
  const confirm = async () => {
    await button(panel, "还原此版本").click();
    const mask = page.locator(".dialog-mask");
    await mask.waitFor();
    await button(mask, "还原").click();
    await panel.waitFor({ state: "detached" });
  };
  await open();
  assert.match(await panel.locator(".revision-summary").textContent(), /2 个单元格不同/);
  const field = panel.getByLabel("历史单元格内容");
  assert.equal(await field.inputValue(), "王五");
  await panel.locator(".template-grid").click({ position: { x: 793, y: 116 } });
  await panel.locator(".revision-location").filter({ hasText: "H4" }).waitFor();
  await button(panel, "查看差异详情").click();
  const detail = page.getByRole("dialog", { name: "单元格差异详情" });
  await detail.waitFor();
  assert.match(await detail.textContent(), /加粗默认开启/);
  assert.match(await detail.textContent(), /完成验收/);
  await page.keyboard.press("Escape");
  await detail.waitFor({ state: "detached" });
  await button(panel, "上一处差异").click();
  await button(panel, "当前版本").click();
  assert.equal(await field.inputValue(), "新同事");
  await button(panel, "下一处差异").click();
  assert.equal(await field.inputValue(), "完成验收");
  await button(panel, "历史版本").click();
  await button(panel, "还原此版本").click();
  await page.locator(".dialog-mask").waitFor();
  const res = await context.request.post(endpoint, { data: { ops: [{ type: "setCells", sheet, cells: { H10: "正在编辑" } }] } });
  assert.ok(res.ok());
  await panel.locator(".revision-message").waitFor();
  await button(page.locator(".dialog-mask"), "还原").click();
  await page.locator(".dialog-mask").waitFor({ state: "detached" });
  assert.ok(await button(panel, "还原此版本").isDisabled());
  assert.equal((await read()).sheets[0].cells.H10, "正在编辑");
  await button(panel, "重新核对").click();
  await confirm();
  const fromHistory = await read();
  assert.equal(fromHistory.sheets[0].cells.B4, "王五");
  assert.equal(fromHistory.sheets[0].cells.H10, undefined);
  await open();
  await confirm();
  assert.equal((await read()).sheets[0].cells.H10, "正在编辑");
});

test("筛选视图首次保存前不发布，排序需确认，链接打开已保存视图", async (t) => {
  const { page, context, url, read, write } = await fixture(t, { template: "project" });
  await page.goto(url);
  await ready(page);
  await button(page, "筛选选项").click();
  await page.getByText("新建筛选视图", { exact: true }).click();
  await page.locator(".view-name").waitFor();
  await page.locator(".grid-scroll").click({ position: { x: 447, y: 45 } });
  await page.getByLabel("搜索筛选值").fill("已完成");
  await button(page, "确认").click();
  await button(page, "排序").click();
  await page.getByText("升序（A → Z）", { exact: true }).click();
  await page.getByText("排序会更改共享工作表").waitFor();
  await button(page, "取消").click();
  assert.deepEqual((await read()).sheets[0].filterViews, []);
  assert.equal(new URL(page.url()).searchParams.get("view"), null);
  const [op] = await write(() => button(page, "保存筛选视图").click());
  await page.waitForURL((u) => u.searchParams.get("view") === op.view.id);
  const other = await context.newPage();
  await other.goto(page.url());
  await other.locator(".view-name").waitFor();
  assert.equal(await other.locator(".view-name").inputValue(), op.view.name);
  const sheet = (await read()).sheets[0];
  assert.deepEqual(sheet.filter.criteria, {});
  assert.equal(sheet.filterViews[0].criteria[3].values.length, 2);
});

test("多选改为单选须确认，同设置列表同时修改，局部覆盖、公式和撤销保留", async (t) => {
  const cells = { B2: "策划,设计", B3: "运营,策划", B4: true, C2: "设计,运营", C3: '=IF(1,"设计,策划","运营")', D2: "设计,运营" };
  const rule = { kind: "list", multiple: true, strict: true, options: ["策划", "设计", "运营"].map((value) => ({ value })) };
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells },
    { type: "validation", ranges: ["B2:B5", "C2:C5"], rule },
    { type: "validation", range: "B4", rule: { kind: "checkbox" } },
    { type: "validation", range: "D2:D5", rule: { ...rule, strict: false } },
  ]);
  await page.goto(url);
  await ready(page);
  await go(page, "B2");
  await button(page, "下拉列表").click();
  await page.getByLabel("验证条件", { exact: true }).selectOption("single");
  await page.getByText("将修改应用于所有同样设置的下拉列表").click();
  await button(page, "确定").click();
  await page.getByText("3 个单元格已选中多项", { exact: false }).waitFor();
  await button(page, "取消").click();
  assert.deepEqual((await read()).sheets[0].cells, cells);
  await button(page, "确定").click();
  await write(() => button(page, "保留第一项").click());
  const sheet = (await read()).sheets[0];
  assert.deepEqual(sheet.cells, { ...cells, B2: "策划", B3: "运营", C2: "设计" });
  assert.deepEqual(sheet.validations.map((v) => v.rule.multiple), [false, false, undefined, true]);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await read()).sheets[0].cells, cells);
});

test("校验提示只转换所有选项都匹配的多选值，未匹配文字不变", async (t) => {
  const cells = { B2: "策划,设计", B3: "设计,财务", B4: "设计" };
  const rule = { kind: "list", multiple: false, strict: true, options: ["策划", "设计"].map((value) => ({ value })) };
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells }, { type: "validation", range: "B2:B4", rule },
  ]);
  await page.goto(url);
  await ready(page);
  await go(page, "B2:B4");
  await write(() => button(page, "转换为下拉多选").click());
  await page.getByText("已转换 1 个单元格，1 个未匹配，已保留原文").waitFor();
  const sheet = (await read()).sheets[0];
  assert.deepEqual(sheet.cells, cells);
  assert.ok(sheet.validations.some((v) => v.range === "B2" && v.rule.multiple));
  await go(page, "B3");
  await page.locator(".invalid-hint").waitFor();
  await go(page, "A2");
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.equal((await read()).sheets[0].validations.length, 1);
});

const sales = {
  A1: "区域", B1: "订单数", C1: "金额", D1: "渠道",
  A2: "华北", B2: 3, C2: 900, D2: "门店", A3: "华东", B3: 2, C3: 1500, D3: "门店",
  A4: "华北", B4: 4, C4: 400, D4: "线上", A5: "华南", B5: 2, C5: 700, D5: "线上",
};
const summary = {
  source: { sheet: "Sheet1", range: "A1:D5" }, rows: [0], cols: [], values: [{ col: 2, agg: "sum" }], filters: {},
};

const firstQuarter = {
  A1: "门店", B1: "收入", C1: "成本", A2: "静安", B2: 6400, C2: 2900,
  A3: "滨江", B3: 5250, C3: 2340, A4: "静安", B4: 3600, C4: 1450,
};
const secondQuarter = {
  A1: "成本", B1: "门店", C1: "收入", A2: 4240, B2: "滨江", C2: 8800,
  A3: 3450, B3: "静安", C3: 8640, A4: 2880, B4: "滨江", C4: 5500, A5: 3240, B5: "北苑", C5: 6450,
};
const quarters = [
  { type: "renameSheet", name: "汇总" },
  { type: "addSheet", id: "q1", name: "一季度" },
  { type: "addSheet", id: "q2", name: "二季度" },
  { type: "setCells", sheet: "q1", cells: firstQuarter },
  { type: "setCells", sheet: "q2", cells: secondQuarter },
  { type: "resize", axis: "col", indices: [0, 1, 2, 3], size: 130 },
];

test("跨表拖选透视表数据和目标位置，按新列名匹配后撤销", async (t) => {
  const { page, url, read, write } = await fixture(t, {}, quarters);
  await page.goto(url);
  await ready(page);
  await button(page, "插入").click();
  await page.getByText("数据透视表", { exact: true }).click();
  const dialog = page.locator(".dialog");
  await dialog.getByLabel("数据源工作表").selectOption("q2");
  const grid = dialog.locator(".grid-scroll");
  const box = await grid.boundingBox();
  await page.mouse.move(box.x + 76, box.y + 35);
  await page.mouse.down();
  await page.mouse.move(box.x + 280, box.y + 109, { steps: 6 });
  await page.mouse.up();
  assert.equal(await dialog.getByLabel("透视表数据源").inputValue(), "A1:C4");
  await dialog.getByText("现有工作表").click();
  await button(page, "选择起始单元格").click();
  await grid.click({ position: { x: 210, y: 87 } });
  assert.equal(await dialog.getByLabel("起始单元格", { exact: true }).inputValue(), "B3");
  await write(() => button(page, "创建").click());
  const panel = page.locator(".pivot-panel");
  await write(() => panel.getByLabel("添加行字段").selectOption("1"));
  await write(() => panel.getByLabel("添加值字段").selectOption("2"));
  const s = (await read()).sheets[0];
  assert.deepEqual(s.pivots[0].source, { sheet: "q2", range: "A1:C4" });
  assert.equal(s.cells.C6, 22940);
  for (let i = 0; i < 3; i++) await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.equal((await read()).sheets[0].pivots.length, 0);
});

test("透视表更换数据源时校验重复映射与协作改名，计算字段引用同步调整", async (t) => {
  const pivot = {
    source: { sheet: "q1", range: "A1:C4" }, at: "A1", rows: [0], cols: [], filters: {},
    values: [{ col: 1, agg: "sum" }, { col: 2, agg: "sum" }, { col: "calc:毛利", agg: "sum" }],
    calc: [{ name: "毛利", formula: "='收入'-'成本'", mode: "sum" }],
  };
  const { page, url, read, write, endpoint } = await fixture(t, {}, [...quarters, { type: "pivot", id: "quarter", pivot }]);
  await page.goto(url);
  await ready(page);
  const dialog = page.locator(".dialog");
  const target = dialog.getByLabel("数据源工作表");
  const mapped = dialog.locator(".pivot-mappings select");
  const open = async () => {
    await button(page, "更换数据源").click();
    await target.selectOption("q2");
    await frames(page);
  };
  const apply = button(page, "应用数据源");
  await open();
  assert.equal(await dialog.getByLabel("新数据范围").inputValue(), "A1:C5");
  assert.deepEqual(await mapped.evaluateAll((list) => list.map((s) => s.value)), ["1", "2", "0"]);
  await mapped.nth(1).selectOption("0");
  assert.ok(await apply.isDisabled());
  await button(page, "按列名匹配").click();
  await write(() => apply.click());
  assert.equal((await read()).sheets[0].cells.D5, 15580);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.equal((await read()).sheets[0].cells.D4, 8560);
  await open();
  const response = await page.request.post(endpoint, { data: { ops: [{ type: "setCells", sheet: "q2", cells: { C1: "营收" } }] } });
  assert.ok(response.ok());
  await apply.click();
  await page.locator(".toast", { hasText: "列标题已变化" }).waitFor();
  assert.equal((await read()).sheets[0].pivots[0].source.sheet, "q1");
  await button(page, "取消").click();
  await open();
  assert.equal(await mapped.nth(1).inputValue(), "");
  await mapped.nth(1).selectOption("2");
  await write(() => apply.click());
  const result = (await read()).sheets[0];
  assert.equal(result.pivots[0].calc[0].formula, "='营收'-'成本'");
  assert.equal(result.cells.D5, 15580);
});

test("同页汇总随源数据伸缩后仍能撤销和重做，保存结果缺失时只补读不重复写", async (t) => {
  const { page, url, endpoint, read } = await fixture(t, {}, [
    { type: "setCells", cells: sales },
    { type: "pivot", id: "parts", pivot: { ...summary, at: "F1" } },
  ]);
  await page.goto(url);
  await ready(page);
  let refreshes = 0, blockRead = false;
  await page.route(endpoint.slice(0, -4), (route) =>
    blockRead && route.request().method() === "GET" ? route.abort("failed") : route.continue());
  await page.route(endpoint, async (route) => {
    const { ops, expectedVersion } = route.request().postDataJSON();
    assert.ok(Number.isSafeInteger(expectedVersion));
    if (ops[0].type !== "pivot" || ++refreshes !== 1) return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    assert.equal(body.pivotResults.length, 1);
    delete body.pivotResults;
    blockRead = true;
    await route.fulfill({ response, json: body });
  });
  await go(page, "A5");
  await paste(page, "华北");
  await page.getByText("已保存，等待同步最新内容").waitFor();
  assert.equal((await read()).sheets[0].cells.G4, 3500);
  await go(page, "B7");
  await paste(page, "待同步的备注");
  await offline(page);
  assert.equal((await read()).sheets[0].cells.B7, undefined);
  blockRead = false;
  await button(page, "重试").click();
  await saved(page);
  assert.equal(refreshes, 1);
  assert.equal((await read()).sheets[0].cells.B7, "待同步的备注");
  await page.keyboard.press("ControlOrMeta+z");
  await saved(page);
  const refresh = async (key) => {
    await Promise.all([
      page.waitForResponse((r) => r.url() === endpoint && r.ok() && r.request().postDataJSON().ops[0].type === "pivot"),
      page.keyboard.press(key),
    ]);
    await saved(page);
    return (await read()).sheets[0].cells;
  };
  const restored = await refresh("ControlOrMeta+z");
  assert.equal(restored.A5, "华南");
  assert.equal(restored.G5, 3500);
  const reduced = await refresh("ControlOrMeta+Shift+z");
  assert.equal(reduced.A5, "华北");
  assert.equal(reduced.G4, 3500);
  assert.equal(reduced.G5, undefined);
});

test("右键不连续标签创建父分组，双击改名、解除和撤销均保留原始明细", async (t) => {
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells: sales },
    { type: "resize", axis: "col", indices: [0, 1, 2, 3, 4, 5, 6, 7], size: 110 },
    { type: "pivot", id: "group", pivot: { ...summary, at: "E1", display: { subtotal: true } } },
  ]);
  await page.goto(url);
  await ready(page);
  const grid = page.locator(".grid-scroll");
  const label = (row, options) => grid.click({ position: { x: 518, y: 12 + row * 24 }, ...options });
  const right = { button: "right" };
  const menu = (text) => page.locator('[role="menu"]').getByText(text, { exact: true }).last();
  const sheet = async () => (await read()).sheets[0];
  const dialog = page.locator(".dialog");
  const confirm = () => dialog.getByRole("button", { name: "确定" }).click();
  await label(2);
  await label(4, { modifiers: ["ControlOrMeta"] });
  await label(4, right);
  await menu("元素分组…").click();
  assert.ok(await dialog.getByLabel("华北", { exact: true }).isChecked());
  assert.ok(await dialog.getByLabel("华南", { exact: true }).isChecked());
  assert.equal(await dialog.getByLabel("华东", { exact: true }).isChecked(), false);
  await dialog.getByLabel("分组字段名").fill("销售大区");
  await dialog.getByLabel("分组名称", { exact: true }).fill("华东");
  assert.ok(await dialog.getByRole("button", { name: "确定" }).isDisabled());
  await dialog.getByLabel("分组名称", { exact: true }).fill("直销");
  await write(confirm);
  const grouped = await sheet();
  assert.deepEqual(grouped.pivots[0].rows, [-1, 0]);
  assert.equal(grouped.cells.E1, "销售大区");
  assert.equal(grouped.cells.F1, "区域");
  const row = Number(Object.keys(grouped.cells).find((k) => grouped.cells[k] === "直销").slice(1));
  assert.equal(grouped.cells["G" + (row + 2)], 2000);
  await label(row, { clickCount: 2 });
  await dialog.getByText("重命名分组").waitFor();
  await dialog.locator("input").fill("直营区域");
  await write(confirm);
  assert.ok(Object.values((await sheet()).cells).includes("直营区域 汇总"));
  await label(1, right);
  await write(() => menu("取消分组").click());
  assert.deepEqual((await sheet()).pivots[0].rows, [0]);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await sheet()).pivots[0].rows, [-1, 0]);
  const { cells } = await sheet();
  for (const [k, v] of Object.entries(sales)) assert.equal(cells[k], v);
});

test("透视表扩展不覆盖备注，移动后完整显示，连续撤销恢复原范围", async (t) => {
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells: { ...sales, E5: "预留备注" } },
    { type: "resize", axis: "col", indices: [0, 1, 2, 3, 4, 5, 6, 7], size: 120 },
  ]);
  await page.goto(url);
  await ready(page);
  await go(page, "A1:C4");
  await button(page, "插入").click();
  await page.getByText("数据透视表", { exact: true }).click();
  await page.getByText("现有工作表").click();
  const at = page.getByLabel("起始单元格", { exact: true });
  await at.fill("E5");
  await button(page, "创建").click();
  await page.locator(".toast").filter({ hasText: "会覆盖 E5" }).waitFor();
  assert.equal((await read()).sheets[0].pivots.length, 0);
  await at.fill("E1");
  await write(() => button(page, "创建").click());
  const panel = page.locator(".pivot-panel");
  await write(() => panel.getByLabel("添加行字段").selectOption("0"));
  await write(() => panel.getByLabel("添加值字段").selectOption("2"));
  await panel.getByLabel("透视表数据源").fill("A1:C5");
  await button(page, "刷新数据透视表").click();
  assert.equal((await read()).sheets[0].cells.F4, 2800);
  await button(page, "展示配置").click();
  await panel.getByLabel("透视表起始单元格").fill("G2");
  await write(() => button(page, "移动到此处").click());
  await button(page, "字段配置").click();
  await panel.getByLabel("透视表数据源").fill("A1:C5");
  await write(() => button(page, "刷新数据透视表").click());
  const moved = (await read()).sheets[0];
  assert.equal(moved.cells.H6, 3500);
  assert.equal(moved.cells.E5, "预留备注");
  assert.equal(moved.cells.E1, undefined);
  assert.ok(await page.locator(".grid-scroll").evaluate((e) => e.scrollLeft + e.clientWidth >= 998));
  assert.ok(await page.locator(".panel-body").evaluate((e) => e.scrollWidth <= e.clientWidth));
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.equal((await read()).sheets[0].cells.H5, 2800);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.equal((await read()).sheets[0].cells.F4, 2800);
});

test("透视表按指定渠道的金额排序，值字段换位仍按金额，交叉筛选可清除", async (t) => {
  const pivot = { ...summary, at: "A7", cols: [3], values: [{ col: 1, agg: "sum" }, ...summary.values] };
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells: sales }, { type: "pivot", id: "report", pivot },
  ]);
  await page.goto(url);
  await ready(page);
  const trigger = button(page, "区域的排序与筛选");
  const choose = (name) => page.locator('[role="menu"]').getByText(name, { exact: true }).first().click();
  await trigger.click();
  await choose("按值降序");
  await choose("求和项:金额");
  await write(() => choose("门店"));
  assert.equal((await read()).sheets[0].cells.A9, "华东");
  await page.locator(".pivot-name").filter({ hasText: "金额" }).click();
  await write(() => choose("上移"));
  const sorted = (await read()).sheets[0];
  assert.equal(sorted.pivots[0].fieldOpts[0].sort.valueIndex, 0);
  assert.equal(sorted.cells.A9, "华东");
  await go(page, "A8");
  await page.keyboard.press("Alt+ArrowDown");
  await choose("按值降序");
  await choose("求和项:金额");
  await write(() => choose("线上"));
  assert.equal((await read()).sheets[0].cells.A9, "华南");
  await trigger.click();
  await choose("筛选");
  await page.locator(".filter-menu").getByLabel("华北").uncheck();
  await write(() => button(page, "确认").click());
  assert.equal((await read()).sheets[0].cells.F11, 2200);
  await trigger.click();
  await choose("筛选");
  await write(() => button(page, "清除筛选").click());
  assert.equal((await read()).sheets[0].cells.F12, 3500);
});

test("透视明细定位到跨表源行，协作变更后重新核对，另存筛选结果保留纯文本且可一次撤销", async (t) => {
  const { page, url, read, write, context, endpoint } = await fixture(t, {}, [
    { type: "addSheet", id: "sales", name: "订单" },
    { type: "setCells", sheet: "sales", cells: { A1: "部门", B1: "订单", C1: "金额",
      A2: "甲", B2: '="=1+1"', C2: 40, A3: "甲", B3: "B", C3: 30, A4: "乙", B4: "C", C4: 80 } },
    { type: "pivot", id: "report", pivot: { source: { sheet: "sales", range: "A1:C4" }, at: "A1",
      rows: [0], cols: [], values: [{ col: 2, agg: "sum" }], filters: {} } },
  ]);
  await page.goto(url);
  await ready(page);
  const box = await page.locator(".grid-scroll").boundingBox();
  const show = async () => {
    await page.mouse.dblclick(box.x + 180, box.y + 106);
    await page.getByRole("table", { name: "源数据明细" }).waitFor();
  };
  await show();
  await button(page, "定位到源表第 3 行").click();
  await page.waitForFunction(() => document.querySelector(".name-box")?.value === "A3");
  await page.getByText("Sheet1", { exact: true }).first().click();
  await show();
  assert.ok((await context.request.post(endpoint, { data: { ops: [{ type: "setCells", sheet: "sales", cells: { B3: "D" } }] } })).ok());
  await button(page, "重新读取").click();
  await page.getByLabel("查找明细").fill("=1+1");
  await write(() => button(page, "另存为工作表").click());
  const result = (await read()).sheets.at(-1);
  assert.equal(result.cells.B2, "=1+1");
  assert.equal(result.styles.B2.quotePrefix, true);
  assert.equal(result.cells.C3, undefined);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await read()).sheets.map((s) => s.name), ["Sheet1", "订单"]);
});

test("计算字段插入光标处，拒绝直接地址，求和和自定义公式分别汇总", async (t) => {
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells: sales }, { type: "pivot", id: "report", pivot: { ...summary, at: "E7" } },
  ]);
  await page.goto(url);
  await ready(page);
  await go(page, "E7");
  await button(page, "添加计算字段").click();
  const edit = page.locator(".calc-dialog");
  const formula = edit.getByLabel("公式"), name = edit.getByLabel("字段名");
  const confirm = button(page, "确定");
  await name.fill("客单价");
  await formula.fill("=A1");
  await edit.getByRole("alert").filter({ hasText: "单引号" }).waitFor();
  assert.ok(await confirm.isDisabled());
  await formula.fill("=/'订单数'");
  await formula.press("Home");
  await formula.press("ArrowRight");
  await edit.getByRole("button", { name: "金额" }).click();
  assert.equal(await formula.inputValue(), "='金额'/'订单数'");
  assert.equal(await formula.evaluate((e) => e.selectionStart), 5);
  await write(() => confirm.click());
  assert.equal((await read()).sheets[0].cells.G11, 3500 / 11);
  await button(page, "编辑计算字段 客单价").click();
  await button(page, "复制计算字段").click();
  await button(page, "自定义公式").click();
  await formula.fill("=AVERAGE('金额')");
  await name.fill("平均金额");
  await write(() => confirm.click());
  const sheet = (await read()).sheets[0];
  assert.equal(sheet.cells.G7, "客单价");
  assert.equal(sheet.cells.H11, 875);
});

async function openChart(t, type = "折线图", width = 1280) {
  const cells = { A1: "日期", B1: "华东", C1: "华南", D1: "目标" };
  for (let i = 2; i <= 9; i++) {
    cells["A" + i] = 45656 + i;
    cells["B" + i] = i * 16;
    cells["C" + i] = 20 + i * 5;
    cells["D" + i] = 90;
  }
  const book = await fixture(t, {}, [
    { type: "setCells", cells },
    { type: "setStyle", range: "A2:A9", patch: { nf: "yyyy/mm/dd" } },
  ]);
  const { page, url, read, write } = book;
  await page.setViewportSize({ width, height: 700 });
  await page.goto(url);
  await ready(page);
  await go(page, "A1:C9");
  await button(page, "插入").click();
  await page.getByText("图表", { exact: true }).hover();
  await write(() => page.getByText(type, { exact: true }).click());
  const view = page.locator(".chart-view");
  await view.waitFor();
  return { ...book, view, chart: async () => (await read()).sheets[0].charts[0] };
}

test("正负值与密集点的数据标签在深浅两色下不相交、不越界", async (t) => {
  const cells = { A1: "销售区", B1: "本年", C1: "上年", D1: "目标" };
  for (let i = 2; i <= 32; i++) {
    cells["A" + i] = "区" + (i - 1);
    cells["B" + i] = 9000 - 220 * i + (i % 2) * 800;
    cells["C" + i] = i % 4 === 0 ? -10000 + 32 * i : 500 * i - 4800;
    cells["D" + i] = 1200 + 300 * i;
  }
  const types = ["column", "bar", "line", "combo", "scatter", "pareto"];
  const ranges = ["A1:D11", "A1:C7", "A1:D32", "A1:D9", "B1:D32", "A1:B10"];
  const { page, url } = await fixture(t, {}, [
    { type: "setCells", cells },
    ...types.map((type, i) => ({ type: "chart", action: "add", item: {
      id: "c" + i, title: type, type, range: ranges[i],
      x: 10 + 430 * (i % 3), y: 10 + 298 * Math.floor(i / 3), w: 414, h: 282,
      options: { labels: true, legend: "bottom", stacked: i ? "none" : "normal" },
    } })),
  ]);
  await page.setViewportSize({ width: 1360, height: 842 });
  await page.goto(url);
  const charts = page.locator(".chart-view");
  await charts.nth(types.length - 1).waitFor();
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    await page.evaluate(() => document.fonts.ready);
    await frames(page);
    const checks = await charts.evaluateAll((elements) => elements.map((el) => {
      const rect = el.getBoundingClientRect();
      const boxes = Array.from(el.querySelectorAll(".chart-data-labels text"), (node) => node.getBoundingClientRect());
      const clipped = boxes.some((a) => a.left < rect.left || a.right > rect.right || a.top < rect.top || a.bottom > rect.bottom);
      const overlap = boxes.some((a, i) => boxes.slice(i + 1).some((b) =>
        a.right > b.left && b.right > a.left && a.bottom > b.top && b.bottom > a.top));
      return { count: boxes.length, clipped, overlap };
    }));
    assert.equal(checks.length, types.length);
    checks.forEach((check, i) => {
      assert.ok(check.count >= 4 && !check.clipped && !check.overlap, types[i] + " " + colorScheme + " " + JSON.stringify(check));
    });
  }
});

test("Excel 静态图表可关联本表并跟随数值更新，撤销重做保留原数据", async (t) => {
  const snapshot = { categories: ["苏州", "昆山"], series: [{ name: "上期", values: [12, 7] }] };
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells: { A1: "地区", B1: "本期", A2: "杭州", B2: 8, A3: "武义", B3: 4 } },
    { type: "chart", action: "add", item: {
      id: "snapshot", title: "销售量", type: "column", range: "", snapshot, options: { labels: true }, x: 260, y: 60,
    } },
  ]);
  await page.goto(url);
  const view = page.locator(".chart-view");
  await view.getByText("苏州", { exact: true }).waitFor();
  await view.dblclick({ position: { x: 50, y: 15 } });
  await page.locator(".chart-static-note").waitFor();
  const field = page.getByLabel("图表数据范围");
  await field.fill("A1:B3");
  await write(() => field.press("Enter"));
  await view.getByText("杭州", { exact: true }).waitFor();
  const chart = async () => (await read()).sheets[0].charts[0];
  assert.equal((await chart()).snapshot, undefined);
  await write(() => page.getByRole("button", { name: /^撤销/ }).first().click());
  assert.deepEqual((await chart()).snapshot, snapshot);
  await write(() => page.getByRole("button", { name: /^重做/ }).first().click());
  assert.equal((await chart()).range, "A1:B3");
  await go(page, "B2");
  await write(() => paste(page, "127"));
  await view.getByText("127", { exact: true }).waitFor();
});

test("窄屏插图避开侧栏，日期散点展开，拖选新系列后重开仍按原日期绘图", async (t) => {
  const { page, view, chart, write } = await openChart(t, "散点图", 800);
  const grid = await page.locator(".grid-root").boundingBox(), chartBox = await view.boundingBox();
  assert.ok(chartBox.x + chartBox.width <= grid.x + grid.width);
  assert.ok(chartBox.y + chartBox.height <= grid.y + grid.height);
  const points = await view.locator("svg circle").evaluateAll((list) => list.map((el) => Number(el.getAttribute("cx"))));
  assert.ok(Math.max(...points) - Math.min(...points) > 140);
  assert.match(await view.textContent(), /2025\/01\//);
  await button(page, "选择图表类型").click();
  assert.equal(await page.locator(".chart-type").count(), 14);
  await write(() => button(page, "组合图").click());
  await write(() => page.getByLabel("华南坐标轴").selectOption("right"));
  await button(page, "选择数据范围").click();
  await button(page, "添加其他范围").click();
  const preview = await page.locator(".dialog .grid-scroll").boundingBox();
  await page.mouse.move(preview.x + 370, preview.y + 36);
  await page.mouse.down();
  await page.mouse.move(preview.x + 395, preview.y + 226, { steps: 6 });
  await page.mouse.up();
  assert.equal(await page.getByLabel("数据范围 2").inputValue(), "D1:D9");
  await write(() => button(page, "确定").click());
  assert.equal((await chart()).range, "A1:C9,D1:D9");
  await page.reload();
  await view.waitFor();
  assert.match(await view.textContent(), /2025\/01\/08/);
  assert.match(await view.textContent(), /目标/);
  assert.equal((await chart()).options.fields["col:2"].axis, "right");
});

test("图例随引用更新，撤销不覆盖协作者的单元格，旧弹窗不覆盖新选区", async (t) => {
  const { page, view, chart, read, write, endpoint } = await openChart(t);
  const sheet = (await read()).sheets[0].id;
  const external = async (op) => {
    const response = await page.request.post(endpoint, { data: { ops: [{ sheet, ...op }] } });
    assert.ok(response.ok());
  };
  const edit = async (key) => {
    await button(page, "编辑系列 " + key).click();
    await page.locator(".menu").getByText("编辑", { exact: true }).click();
  };
  await edit("华东");
  const name = page.getByLabel("名称引用", { exact: true });
  const values = page.getByLabel("值引用", { exact: true });
  assert.equal(await name.inputValue(), "B1");
  assert.equal(await values.inputValue(), "B2:B9");
  await name.fill("D1:D2");
  assert.ok(await button(page, "确定").isDisabled());
  await name.fill("D1");
  await values.fill("D3:D9");
  await page.getByText("值的行需与图表数据对齐").waitFor();
  await values.fill("B2:B9");
  await write(() => button(page, "确定").click());
  assert.equal((await chart()).options.fields["col:1"].nameRef, "D1");
  await button(page, "编辑系列 目标").click();
  await write(() => page.locator(".menu").getByText("下移", { exact: true }).click());
  assert.equal((await chart()).range, "A1:A9,C1:C9,B1:B9");
  await external({ type: "setCells", cells: { D1: "业绩预期" } });
  await view.locator(".chart-legend text", { hasText: "业绩预期" }).waitFor();
  await write(() => page.getByRole("button", { name: /^撤销/ }).first().click());
  assert.equal((await read()).sheets[0].cells.D1, "业绩预期");
  const current = await chart();
  assert.equal(current.range, "A1:C9");
  await edit("业绩预期");
  await external({ type: "chart", action: "update", item: { id: current.id, range: "A1:B9" } });
  await page.waitForFunction(() => document.querySelector('[aria-label="图表数据范围"]').value === "A1:B9");
  await name.fill("C1");
  await button(page, "确定").click();
  await page.locator(".toast.error", { hasText: "图表或数据范围已变更" }).waitFor();
  assert.equal((await chart()).range, "A1:B9");
  await button(page, "取消").click();
});

test("图表从左上缩放不移动另一角，按调整后的尺寸下载高清图片", async (t) => {
  const { page, view, chart, write } = await openChart(t);
  const origin = await chart();
  const box = await view.boundingBox();
  await page.locator(".floating .handle.nw").hover();
  await page.mouse.down();
  await page.mouse.move(box.x + 440, box.y + 225, { steps: 6 });
  await write(() => page.mouse.up());
  const small = await chart();
  assert.equal(small.x + small.w, origin.x + origin.w);
  assert.equal(small.y + small.h, origin.y + origin.h);
  assert.equal(small.w, 160);
  assert.equal(small.h, 120);
  await button(page, "图表操作").click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".menu").getByText("下载为图片", { exact: true }).click(),
  ]);
  assert.match(download.suggestedFilename(), /\.png$/);
  const png = await readFile(await download.path());
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [small.w * 2, small.h * 2]);
  await button(page, "关闭图片预览").waitFor({ state: "hidden" });
});

test("俄语分列区分全角与半角分号，按所选字符拆分", async (t) => {
  const { page, url, read, write } = await fixture(t);
  await page.goto(url + "&pac_lang=ru-RU");
  await ready(page);
  await go(page, "A1");
  await write(() => paste(page, "кафе;дом；парк\nлес;луга；река"));
  await button(page, "Специальная вставка").click();
  await page.locator(".paste-options").getByText("Текст по столбцам", { exact: true }).click();
  const panel = page.locator(".split-panel");
  const separator = (name) => panel.getByRole("radio", { name, exact: true });
  await separator("Точка с запятой (;)").check();
  await separator("Полноширинная точка с запятой (；)").check();
  await write(() => button(panel, "Текст по столбцам").click());
  assert.deepEqual((await read()).sheets[0].cells, { A1: "кафе;дом", A2: "лес;луга", B1: "парк", B2: "река" });
});

test("分列预览、取消覆盖和撤销都保留原数据", async (t) => {
  const { page, read, url, write } = await fixture(t, {}, [{ type: "setCells", cells: { B2: "原值" } }]);
  await page.goto(url);
  await ready(page);
  await go(page, "A1");
  await write(() => paste(page, "001，杭州，3\n002，南京，5"));
  await button(page, "选择性粘贴").click();
  await page.locator(".paste-options").getByText("分列", { exact: true }).click();
  await page.getByLabel("第 2 列格式").selectOption("skip");
  const submit = page.locator(".split-panel").getByRole("button", { name: "分列" });
  await submit.click();
  await page.locator(".dialog-mask").getByRole("button", { name: "取消" }).click();
  const original = (await read()).sheets[0].cells;
  assert.equal(original.B2, "原值");
  await submit.click();
  await write(() => button(page, "继续分列").click());
  const sheet = (await read()).sheets[0];
  assert.deepEqual(sheet.cells, { A1: "001", A2: "002", B1: 3, B2: 5 });
  assert.equal(sheet.styles.A1.nf, "@");
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await read()).sheets[0].cells, original);
});

test("双击填充从右侧确定范围，切换方式后只需撤销一次", async (t) => {
  const cells = { B2: "房间-001", B3: "房间-003", C4: "甲", C5: "乙" };
  const { page, url, write, read } = await fixture(t, {}, [{ type: "setCells", cells }]);
  await page.goto(url);
  await ready(page);
  await go(page, "B2:B3");
  await write(() => page.locator(".grid-scroll").dblclick({ position: { x: 237, y: 96 } }));
  assert.equal((await read()).sheets[0].cells.B5, "房间-007");
  await button(page, "自动填充选项").click();
  await write(() => page.getByRole("menuitemradio", { name: "复制单元格" }).click());
  assert.equal((await read()).sheets[0].cells.B5, "房间-003");
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await read()).sheets[0].cells, cells);
});

test("拖动整列保留引用，插入行只继承显示格式，分别只需撤销一次", async (t) => {
  const cells = { A1: "商品", B1: "数量", C1: "单价", D1: "金额", A2: "键盘", B2: 2, C2: 300, D2: "=B2*C2", F1: "=$B$2" };
  const styles = { B2: { b: true, bg: "#d9e9ff", link: "https://example.com" } };
  const { page, url, write, read } = await fixture(t, {}, [
    { type: "setCells", cells, styles }, { type: "resize", axis: "col", indices: [1], size: 120 },
  ]);
  await page.goto(url);
  await ready(page);
  await go(page, "B:B");
  const grid = page.locator(".grid-root");
  const box = await grid.boundingBox();
  const ops = await write(async () => {
    await page.mouse.move(box.x + 190, box.y + 12);
    await page.mouse.down();
    await page.mouse.move(box.x + 427, box.y + 12, { steps: 6 });
    await page.mouse.up();
  });
  assert.deepEqual(ops.map((op) => op.type), ["moveDimension"]);
  const after = (await read()).sheets[0];
  assert.equal(after.cells.F1, "=$D$2");
  assert.equal(after.cells.C2, "=D2*B2");
  assert.equal(after.colWidths[3], 120);
  await grid.click({ position: { x: 14, y: 60 }, button: "right" });
  const inserted = await write(() => page.getByText("向下插入 1 行", { exact: true }).click());
  assert.deepEqual(inserted.map((op) => op.type), ["insertRows"]);
  assert.deepEqual((await read()).sheets[0].styles.D3, { b: true, bg: "#d9e9ff" });
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await read()).sheets[0], after);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await read()).sheets[0].cells, cells);
});

test("日期选择可从工具栏插入，月底翻页保留时间，严格校验限制可选日期", async (t) => {
  const at = (y, m, d) => (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000;
  const min = at(2024, 1, 31), max = at(2024, 2, 29);
  const { page, read, write, url } = await fixture(t, {}, [
    { type: "setCells", cells: { B2: min + 0.75 }, styles: { B2: { nf: "yyyy/mm/dd hh:mm" } } },
    { type: "validation", range: "B2", rule: { kind: "date", strict: true, op: "between", a: min, b: max } },
  ]);
  await page.goto(url);
  await ready(page);
  await go(page, "C2:C4");
  await button(page, "插入").click();
  await write(() => page.getByText("日期选择器", { exact: true }).click());
  const select = button(page, "选择日期");
  await select.click();
  const picker = page.locator(".date-picker");
  await picker.waitFor();
  await page.keyboard.press("Escape");
  await go(page, "B2");
  await page.locator(".cell-editor textarea").press("Alt+ArrowDown");
  await picker.waitFor();
  await page.keyboard.press("PageDown");
  await frames(page);
  assert.equal(await page.locator(":focus").getAttribute("aria-label"), "2024年2月29日");
  assert.equal(await picker.getByRole("gridcell", { name: "2024年3月1日" }).getAttribute("aria-disabled"), "true");
  await write(() => page.keyboard.press("Enter"));
  const after = (await read()).sheets[0];
  assert.equal(after.cells.B2, max + 0.75);
  assert.equal(after.validations.at(-1).range, "C2:C4");
  await page.setViewportSize({ width: 365, height: 590 });
  await go(page, "C4");
  await select.click();
  await frames(page);
  const box = await picker.boundingBox();
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 365 && box.y + box.height <= 590);
});

for (const locks of [true, false]) test("离线队列按账号和窗口隔离，联网后保留两处修改" + (locks ? "" : "（无 Web Locks）"), async (t) => {
  const { page, context, url, endpoint, read } = await fixture(t);
  if (!locks) await context.addInitScript(() => Object.defineProperty(navigator, "locks", { value: undefined }));
  const other = await context.newPage();
  const identify = (tab, id) => tab.setExtraHTTPHeaders({
    "x-pac-visitor": Buffer.from(JSON.stringify({ kind: "user", id, label: "同名" })).toString("base64"),
  });
  let paused = true;
  await context.route(endpoint, (route) => paused ? route.abort("failed") : route.continue());
  for (const [tab, ref, text] of [[page, "A1", "第一项"], [other, "B1", "第二项"]]) {
    await identify(tab, "first");
    await tab.goto(url);
    await ready(tab);
    assert.equal(await bar(tab).inputValue(), "");
    await go(tab, ref);
    await bar(tab).fill(text);
    await tab.keyboard.press("Enter");
    await offline(tab);
  }
  await identify(page, "second");
  await page.reload();
  await ready(page);
  assert.equal(await bar(page).inputValue(), "");
  await identify(page, "first");
  await page.reload();
  await offline(page);
  assert.equal(await bar(page).inputValue(), "第一项");
  await go(page, "B1");
  assert.equal(await bar(page).inputValue(), "");
  paused = false;
  for (const tab of [page, other]) {
    await tab.evaluate(() => window.dispatchEvent(new Event("online")));
    await saved(tab);
  }
  assert.deepEqual((await read()).sheets[0].cells, { A1: "第一项", B1: "第二项" });
});

test("离线改到同一格时保留远端值，本机记录不跨账号，手动恢复前再次核对", async (t) => {
  const { page, url, endpoint, read, write, context } = await fixture(t, {}, [{ type: "setCells", cells: { A1: "原值" } }]);
  const sheet = (await read()).sheets[0].id;
  const identity = (id) => page.setExtraHTTPHeaders({
    "x-pac-visitor": Buffer.from(JSON.stringify({ kind: "user", id, label: "同名" })).toString("base64"),
  });
  const change = async (value) => {
    const result = await context.request.post(endpoint, { data: { ops: [{ type: "setCells", sheet, cells: { A1: value } }] } });
    assert.ok(result.ok());
  };
  let paused = true;
  await page.route(endpoint, (route) => paused ? route.abort("failed") : route.continue());
  await identity("a");
  await page.goto(url);
  await ready(page);
  await bar(page).fill("本地输入");
  await page.keyboard.press("Enter");
  await offline(page);
  await change("协作者输入");
  paused = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  const link = page.locator(".local-records-btn");
  await link.click();
  const row = page.locator(".record-cell");
  await row.waitFor();
  assert.deepEqual(await row.locator("dd").allTextContents(), ["协作者输入", "本地输入"]);
  await identity("b");
  await page.reload();
  await ready(page);
  assert.equal(await link.count(), 0);
  await identity("a");
  await page.reload();
  await link.click();
  await button(page, "采用本地值").click();
  await change("最新协作输入");
  await row.getByText("最新协作输入").waitFor();
  await button(page, "确认替换").click();
  await page.getByText("单元格已变化，请重新核对").waitFor();
  assert.equal((await read()).sheets[0].cells.A1, "最新协作输入");
  await button(page, "采用本地值").click();
  await write(() => button(page, "确认替换").click());
  assert.equal((await read()).sheets[0].cells.A1, "本地输入");
  await button(page, "删除这条本地记录").click();
  await button(page, "删除").click();
  await link.waitFor({ state: "detached" });
  await page.reload();
  await ready(page);
  assert.equal(await link.count(), 0);
  assert.equal(await bar(page).inputValue(), "本地输入");
});

test("网关返回 200 空白页也不能丢掉待写入队列或跳过版本检查", async (t) => {
  const { page, url, endpoint, read } = await fixture(t);
  const versions = [];
  await page.route(endpoint, async (route) => {
    versions.push(route.request().postDataJSON().expectedVersion);
    if (versions.length === 1) return route.fulfill({ status: 200, contentType: "text/html", body: "<html></html>" });
    return route.continue();
  });
  await page.goto(url);
  await ready(page);
  await paste(page, "项目摘要");
  await offline(page);
  assert.equal((await read()).sheets[0].cells.A1, undefined);
  await button(page, "重试").click();
  await saved(page);
  assert.equal((await read()).sheets[0].cells.A1, "项目摘要");
  assert.equal(versions.length, 2);
  assert.ok(Number.isSafeInteger(versions[0]));
  assert.equal(versions[0], versions[1]);
});

test("缺少原文的旧透视表删除操作只保留在本地记录，不作为自动刷新重放", async (t) => {
  const { page, url, endpoint, read } = await fixture(t, {}, [
    { type: "setCells", cells: sales },
    { type: "pivot", id: "parts", pivot: { ...summary, at: "F1" } },
  ]);
  const { id, sheets } = await read();
  await page.goto(base);
  await page.evaluate(({ id, sheet }) => {
    const ops = [{ type: "pivot", sheet, id: "parts", pivot: null }];
    localStorage.setItem("pac-sheets-pending-" + id, JSON.stringify([{ ops }]));
  }, { id, sheet: sheets[0].id });
  let writes = 0;
  page.on("request", (r) => { if (r.url() === endpoint) writes++; });
  await page.goto(url);
  await ready(page);
  await button(page, "本地记录（1）").click();
  await page.getByText("修改数据透视表", { exact: true }).first().waitFor();
  assert.equal((await read()).sheets[0].cells.G5, 3500);
  assert.equal(writes, 0);
});

test("服务器已落盘但响应中断，重开后不重复创建工作表", async (t) => {
  const { page, url, endpoint, read } = await fixture(t);
  let writes = 0;
  await page.route(endpoint, async (route) => {
    writes++;
    assert.ok((await route.fetch()).ok());
    await route.abort("failed");
  });
  await page.goto(url);
  await ready(page);
  await button(page, "新建工作表").click();
  await offline(page);
  const committed = await read();
  await page.reload();
  await ready(page);
  await saved(page);
  assert.equal(writes, 1);
  assert.equal(committed.sheets.length, 2);
  assert.equal((await read()).sheets[1].id, committed.sheets[1].id);
});

test("超过同步存储配额的编辑可恢复，离线积压超过 20 MB 时按整次编辑拆包保存", async (t) => {
  const { page, url, endpoint, read } = await fixture(t, {}, [{ type: "grow", rows: 6000 }]);
  page.setDefaultTimeout(useWebKit ? 120000 : 30000);
  const sizes = [];
  let paused = true;
  await page.route(endpoint, (route) => {
    if (paused) return route.abort("failed");
    sizes.push(route.request().postDataBuffer().length);
    return route.continue();
  });
  await page.goto(url);
  await ready(page);
  for (const col of "ABCD") {
    await go(page, col + "1:" + col + "5500");
    await paste(page, col.repeat(1100));
    await offline(page);
  }
  await page.reload();
  await offline(page);
  await go(page, "D5500");
  assert.equal((await bar(page).inputValue()).length, 1100);
  paused = false;
  await button(page, "重试").click();
  await saved(page);
  assert.equal(sizes.length, 2);
  assert.ok(sizes.every((n) => n < 20 * 1024 * 1024));
  const cells = (await read()).sheets[0].cells;
  assert.equal(Object.keys(cells).length, 22000);
  for (const col of "ABCD") assert.equal(cells[col + "5500"], col.repeat(1100));
});

test("手机分享面板在每种语言下都能看清权限和复制按钮", async (t) => {
  const { page, url } = await fixture(t, { title: "QA" }, [], {
    hasTouch: true, isMobile: true, viewport: { width: 320, height: 680 },
    extraHTTPHeaders: { "x-pac-visitor": JSON.stringify({ kind: "user", id: "owner", label: "owner" }) },
  });
  for (const locale of ["de", "en", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"]) {
    await page.goto(url + "&pac_lang=" + locale);
    await ready(page);
    await page.locator(".topbar .share").click();
    const panel = page.locator(".share-panel");
    await panel.locator(".share-public select").waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), locale === "zh" ? "zh-Hans" : locale);
    assert.equal(await panel.locator("select").count(), 3);
    // A native select can truncate its label without changing its scrollWidth.
    const clipped = await panel.evaluate(async (el) => {
      await document.fonts.ready;
      const ctx = document.createElement("canvas").getContext("2d");
      const errors = [];
      if (el.scrollWidth > el.clientWidth + 1) errors.push("panel");
      for (const select of el.querySelectorAll("select")) {
        const style = getComputedStyle(select);
        ctx.font = [style.fontWeight, style.fontSize, style.fontFamily].join(" ");
        const width = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        for (const option of select.options) {
          if (ctx.measureText(option.label).width > width + 1) errors.push(option.label);
        }
      }
      return errors;
    });
    assert.deepEqual(clipped, [], locale);
    for (const button of await panel.locator(".share-actions button").all()) {
      await button.scrollIntoViewIfNeeded();
      const box = await button.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= 321 && box.height >= 44, locale);
    }
  }
});

test("全网可看：没有域名先引导设置，域名好了自动给链接；访客只读，停止后收起内容", async (t) => {
  const identity = (kind, id) => ({ "x-pac-visitor": JSON.stringify({ kind, id, label: id }) });
  const guestUrl = "https://pc-1.pac.computer/pac/app/pac.sheets/~guest/", setupUrl = "https://www.example.test/computers/s1";
  const none = { ...identity("user", "owner"), "x-pac-public-access": JSON.stringify({ state: "none", setupUrl }) };
  const { page, url, read } = await fixture(t, { title: "对外价目" }, [
    { type: "setCells", cells: { A1: "单价", B1: 12, B2: "=B1*2" } },
    { type: "comment", cell: "A1", action: "add", text: "内部讨论" },
  ], { extraHTTPHeaders: none });
  await page.goto(url);
  await ready(page);
  await button(page, "分享").click();
  const scope = page.getByRole("combobox", { name: "互联网上获得链接的人", exact: true });
  await scope.selectOption("view");
  const setup = page.getByRole("link", { name: "设置域名", exact: true });
  await setup.waitFor();
  assert.equal(await setup.getAttribute("href"), setupUrl);
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/sheets-no-domain.png" });
  assert.equal(await page.getByRole("textbox", { name: "公开链接" }).count(), 0);
  await page.setExtraHTTPHeaders({ ...none, "x-pac-guest-url": guestUrl, "x-pac-public-access": JSON.stringify({ state: "pending", setupUrl }) });
  await page.getByText("域名正在生效，请稍候").waitFor();
  assert.equal(await page.getByRole("textbox", { name: "公开链接" }).count(), 0);
  await page.setExtraHTTPHeaders({ ...none, "x-pac-guest-url": guestUrl, "x-pac-public-access": JSON.stringify({ state: "ready", setupUrl }) });
  const field = page.getByRole("textbox", { name: "公开链接" });
  await field.waitFor();
  const link = new URL(await field.inputValue());
  assert.ok(link.href.startsWith(guestUrl + "?share="));
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/sheets-shared.png" });

  for (const [name, options] of [["desktop", {}], ["phone", { hasTouch: true, isMobile: true, viewport: { width: 390, height: 780 }, colorScheme: "dark" }]]) {
    const { context, page: guest } = await newPage(t, { ...options, extraHTTPHeaders: identity("guest", "guest-1") });
    const refused = [];
    guest.on("response", (r) => { if (r.status() >= 400 && r.url().includes("/api/")) refused.push(r.url()); });
    await guest.goto(base + link.search);
    await ready(guest);
    await go(guest, "B2");
    assert.equal(await bar(guest).inputValue(), "=B1*2");
    await guest.keyboard.type("99");
    await guest.keyboard.press("Enter");
    await frames(guest);
    assert.equal(await guest.locator(".title-input").inputValue(), "对外价目");
    for (const hidden of ["返回", "分享", "评论", "历史记录", "收藏", "查看已保存版本"]) assert.equal(await guest.getByRole("button", { name: hidden, exact: true }).count(), 0, hidden);
    await guest.getByText(/^只读 · /).waitFor();
    if (process.env.SHOTS) await guest.screenshot({ path: `${process.env.SHOTS}/sheets-guest-${name}.png` });
    await button(guest, "更多").click();
    assert.deepEqual((await guest.locator(".menu-item").allInnerTexts()).map((s) => s.trim().split("\n")[0]), name === "phone" ? ["查找"] : ["查找", "快捷键"]);
    await guest.keyboard.press("Escape");
    assert.deepEqual(refused, []);
    if (name === "phone") {
      await scope.selectOption("none");
      await page.getByText("已停止全网可看，原链接已失效").waitFor();
      await guest.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await guest.getByText("链接无效或已停止分享").waitFor();
      assert.equal(await guest.locator(".grid-root").count(), 0);
    }
    await context.close();
  }
  assert.equal((await read()).sheets[0].cells.B2, "=B1*2");
});

test("复选框键入和空格写入数字、保留无效内容与公式，窄屏卡片同步切换", async (t) => {
  const cells = { A1: "任务", B1: "完成", A2: "排版", B2: 0, A3: "复核", B3: true, B4: "待核实", B5: "=B2", B6: 1, C2: "=SUM(B2:B6)", C3: '=IF(B2=1,"完成","继续")' };
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells, styles: { B2: { fc: "#16855e" } } },
    { type: "validation", range: "B2:B6", rule: { kind: "checkbox" } },
    { type: "hide", axis: "row", indices: [5], hidden: true },
  ]);
  await page.goto(url);
  await ready(page);
  await go(page, "B2");
  await page.keyboard.press("1");
  await write(() => page.keyboard.press("Enter"));
  assert.equal((await read()).sheets[0].cells.B2, 1);
  await go(page, "B4");
  await page.locator(".invalid-hint").getByText(/1.*0/).waitFor();
  await go(page, "B2:B6");
  await write(() => page.keyboard.press("Space"));
  assert.deepEqual((await read()).sheets[0].cells, { ...cells, B3: 0 });
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await read()).sheets[0].cells, { ...cells, B2: 1 });
  await page.setViewportSize({ width: 375, height: 742 });
  await go(page, "B2");
  await button(page, "卡片视图").click();
  const card = page.locator("article.card");
  const field = card.locator("button.card-field").filter({ hasText: "完成" }).first();
  assert.equal(await field.getAttribute("aria-pressed"), "true");
  assert.equal(await field.locator(".checked").evaluate((node) => node.style.backgroundColor), "rgb(22, 133, 94)");
  await card.locator(".card-value").getByText("3", { exact: true }).waitFor();
  await write(() => field.click());
  assert.equal((await read()).sheets[0].cells.B2, 0);
  assert.equal(await field.getAttribute("aria-pressed"), "false");
  await card.locator(".card-value").getByText("1", { exact: true }).waitFor();
});

test("粘贴与自动填充携带复选框，切换为仅粘贴值或不带格式后可一次撤销", async (t) => {
  const cells = { B2: 0, B3: 1, C4: "甲", C5: "乙" };
  const { page, url, write, read } = await fixture(t, {}, [
    { type: "setCells", cells }, { type: "validation", range: "B2:B3", rule: { kind: "checkbox" } },
  ]);
  await page.goto(url);
  await ready(page);
  const clipboard = (kind, html = "") => page.locator(".cell-editor textarea").evaluate((el, { kind, html }) => {
    const data = new DataTransfer();
    data.setData("text/html", html);
    el.dispatchEvent(new ClipboardEvent(kind, { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData("text/html");
  }, { kind, html });
  const rules = async () => (await read()).sheets[0].validations.map((v) => v.range);
  await go(page, "B2:B3");
  const data = await clipboard("copy");
  await go(page, "D2");
  await write(() => clipboard("paste", data));
  assert.deepEqual(await rules(), ["B2:B3", "D2:D3"]);
  await button(page, "选择性粘贴").click();
  await write(() => page.getByText("仅粘贴值", { exact: true }).last().click());
  assert.deepEqual(await rules(), ["B2:B3"]);
  assert.equal((await read()).sheets[0].cells.D3, 1);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await read()).sheets[0].cells, cells);
  await go(page, "B2:B3");
  await write(() => page.locator(".grid-scroll").dblclick({ position: { x: 237, y: 96 } }));
  assert.deepEqual(await rules(), ["B2:B3", "B4:B5"]);
  await button(page, "自动填充选项").click();
  await write(() => page.getByRole("menuitemradio", { name: "不带格式填充" }).click());
  assert.deepEqual(await rules(), ["B2:B3"]);
  assert.deepEqual((await read()).sheets[0].cells, { ...cells, B4: 0, B5: 1 });
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await read()).sheets[0].cells, cells);
});

test("整列数据验证默认跳过标题，可选择包含首行并拒绝无效复选框输入", async (t) => {
  const { page, url, read, write } = await fixture(t, {}, [{ type: "setCells", cells: { A1: "完成", B1: 1 } }]);
  await page.goto(url);
  await ready(page);
  await go(page, "A:A");
  await button(page, "下拉列表").click();
  const header = page.getByRole("checkbox", { name: "整列应用时包含首行" });
  assert.equal(await header.isChecked(), false);
  await page.getByLabel("验证条件", { exact: true }).selectOption("checkbox");
  await page.locator(".validation-more summary").click();
  await button(page, "拒绝输入").click();
  await write(() => button(page, "确定").click());
  const s = (await read()).sheets[0];
  assert.equal(s.validations[0].range, "A2:A" + s.rows);
  assert.ok(s.validations[0].rule.strict);
  await go(page, "A2");
  await page.keyboard.press("2");
  await page.keyboard.press("Enter");
  await page.getByText(/输入的内容不符合.*复选框/).waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual((await read()).sheets[0].cells, { A1: "完成", B1: 1 });
  await go(page, "B2");
  await button(page, "下拉列表").click();
  await page.getByLabel("应用范围", { exact: true }).fill("B:B");
  await header.check();
  await page.getByLabel("验证条件", { exact: true }).selectOption("checkbox");
  await write(() => button(page, "确定").click());
  assert.equal((await read()).sheets[0].validations[1].range, "B1:B" + s.rows);
});

test("跨表查找只替换选中的可见原文，保留公式和隐藏行，整批可撤销", async (t) => {
  const cells = { A1: "地区", B1: "订单状态", C1: "来源", A2: "苏州", A3: "昆山", A4: "余杭", B2: "待发货", B3: "待发货", B4: "待发货 · 加急", B5: "待发货", C2: '=IF(B2="待发货","待发货","已完成")' };
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells }, { type: "hide", axis: "row", indices: [2] },
    { type: "validation", range: "B5", rule: { kind: "list", strict: true, options: [{ value: "待发货" }] } },
    { type: "addSheet", id: "other", name: "西南区" },
    { type: "setCells", sheet: "other", cells: { A1: "重庆", B1: "待发货" } },
  ]);
  await page.goto(url);
  await ready(page);
  await go(page, "B2");
  await page.keyboard.press("ControlOrMeta+Shift+h");
  await page.getByLabel("查找内容").fill("待发货");
  await page.getByLabel("替换为").fill("已发货");
  await button(page, "结果列表").click();
  await button(page, "查找选项").click();
  await page.getByText("搜索所有工作表", { exact: true }).click();
  await page.getByText("仅搜索可见单元格", { exact: true }).click();
  await page.getByLabel("查找内容").click();
  assert.equal(await page.locator(".find-hit").count(), 5);
  await button(page, "定位 西南区 B1").click();
  await frames(page);
  assert.equal(await page.locator(".name-box").inputValue(), "B1");
  await button(page, "全部替换").click();
  await page.getByText(/B5 不符合数据验证/).waitFor();
  assert.deepEqual((await read()).sheets[0].cells, cells);
  await page.getByRole("checkbox", { name: "替换 Sheet1 B5" }).uncheck();
  await page.getByRole("checkbox", { name: "替换 Sheet1 B4" }).uncheck();
  await button(page, "替换所选").click();
  await write(() => button(page, "确认替换").click());
  const [a, b] = (await read()).sheets;
  assert.deepEqual(a.cells, { ...cells, B2: "已发货" });
  assert.equal(b.cells.B1, "已发货");
  await button(page, "关闭查找").click();
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  const [c, d] = (await read()).sheets;
  assert.deepEqual(c.cells, cells);
  assert.equal(d.cells.B1, "待发货");
});

test("查找结果可键盘翻页、调整范围和区分公式，触屏深色预览不溢出", async (t) => {
  const cells = Object.fromEntries(Array.from({ length: 67 }, (_, i) => ["A" + (i + 1), "地址" + i]));
  cells.B1 = '=A1&"路"';
  const { page, url } = await fixture(t, {}, [{ type: "setCells", cells }], { viewport: { width: 390, height: 760 }, hasTouch: true, colorScheme: "dark" });
  await page.goto(url);
  await ready(page);
  await go(page, "A1:A2");
  await page.keyboard.press("ControlOrMeta+f");
  const input = page.getByLabel("查找内容");
  await input.fill("地址");
  await button(page, "结果列表").click();
  assert.equal(await page.locator(".find-hit").count(), 30);
  await button(page, "定位 Sheet1 A1").click();
  await page.keyboard.press("End");
  await button(page, "定位 Sheet1 A67").waitFor();
  assert.equal(await page.locator(".find-count").innerText(), "68/68");
  await page.keyboard.press("ArrowUp");
  assert.equal(await page.locator(".find-count").innerText(), "67/68");
  await button(page, "上一页结果").click();
  assert.equal(await page.locator(".find-count").innerText(), "31/68");
  await button(page, "查找选项").click();
  await page.getByText("仅搜索选定范围", { exact: true }).click();
  await input.click();
  assert.equal(await page.locator(".find-count").innerText(), "1/2");
  await button(page, "查找选项").click();
  await page.getByText("仅搜索选定范围", { exact: true }).click();
  await page.getByText("搜索公式", { exact: true }).click();
  await input.click();
  await input.fill("A1");
  assert.equal(await page.locator(".find-count").innerText(), "1/1");
  await button(page, "定位 Sheet1 B1").waitFor();
  await button(page, "替换").click();
  const dims = await page.locator(".find-bar").evaluate((el) => [el.scrollWidth, el.clientWidth]);
  assert.equal(dims[0], dims[1]);
  await page.keyboard.press("Escape");
  await page.locator(".find-bar").waitFor({ state: "hidden" });
});

test("筛选交付时间可包含整天及空白，保存后小计一致，切换为相对日期可撤销", async (t) => {
  const cells = { A1: "发货日期", B1: "数量", A2: 46386, A3: 46387.99999, A4: 46388, B2: 1, B3: 2, B4: 4, B5: 8, B6: "=SUBTOTAL(9,B2:B5)" };
  const styles = Object.fromEntries(["A2", "A3", "A4"].map((ref) => [ref, { nf: "yyyy-mm-dd hh:mm" }]));
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells, styles }, { type: "filter", filter: { range: "A1:B5", criteria: {} } },
  ]);
  await page.goto(url);
  await ready(page);
  const menu = page.getByRole("dialog", { name: "筛选器" });
  const open = () => page.locator(".grid-scroll").click({ position: { x: 127, y: 37 } });
  const condition = menu.getByLabel("筛选条件", { exact: true });
  await open();
  await button(page, "按条件筛选").click();
  await condition.selectOption("between");
  await menu.getByLabel("起始值").fill("2026-12-30");
  await menu.getByLabel("结束值").fill("2026-12-31");
  await button(page, "添加筛选条件").click();
  await button(page, "满足任一").click();
  await menu.getByLabel("第二个筛选条件", { exact: true }).selectOption("empty");
  await write(() => button(page, "确认").click());
  const cond = (await read()).sheets[0].filter.criteria[0].cond;
  assert.deepEqual([cond.date, cond.op, cond.join, cond.second.op], [true, "between", "or", "empty"]);
  await page.reload();
  await ready(page);
  await go(page, "B6");
  const subtotal = await page.locator(".cell-editor textarea").evaluate((element) => {
    const data = new DataTransfer();
    element.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData("text/plain");
  });
  assert.equal(subtotal, "11");
  await open();
  await button(page, "移除第二个筛选条件").click();
  await condition.selectOption("thisWeek");
  await write(() => button(page, "确认").click());
  assert.equal((await read()).sheets[0].filter.criteria[0].cond.op, "thisWeek");
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await read()).sheets[0].filter.criteria[0].cond, cond);
});

test("自定义顺序与颜色排序支持调整优先级，只移动可见记录，单次撤销恢复", async (t) => {
  const cells = { A1: "优先级", B1: "数量", C1: "到货城市", A2: "普通", A3: "高", A4: "紧急", A5: "高",
    B2: 23, B3: 90, B4: 2, B5: 20, C2: "苏州", C3: "重庆", C4: "上海", C5: "杭州" };
  const styles = { B3: { bg: "#bbefd5" }, B5: { bg: "#bbefd5" }, A2: { fc: "#f76627" } };
  const { page, url, read, write } = await fixture(t, {}, [{ type: "setCells", cells, styles }, { type: "hide", axis: "row", indices: [2] }]);
  await page.goto(url);
  await ready(page);
  await go(page, "A1:C5");
  await page.keyboard.press("Alt+Shift+f");
  await page.getByLabel("仅排序可见行，保留隐藏行位置").check();
  await page.getByLabel("主要关键字排序方式").selectOption("custom");
  await button(page, "提取本列值").click();
  assert.equal(await page.getByLabel("主要关键字自定义顺序").inputValue(), "普通\n高\n紧急");
  await page.getByLabel("主要关键字自定义顺序").fill("紧急\n高\n普通");
  await button(page, "添加次要关键字").click();
  await page.getByLabel("次要关键字 1排序方式").selectOption("bg");
  await button(page, "#bbefd5").click();
  await button(page, "置顶").click();
  await button(page, "上移次要关键字 1").click();
  assert.equal(await page.getByLabel("主要关键字排序方式").inputValue(), "bg");
  await write(() => page.locator(".panel-foot").getByRole("button", { name: "排序", exact: true }).click());
  const sorted = (await read()).sheets[0];
  assert.deepEqual([sorted.cells.C2, sorted.cells.C3, sorted.cells.C4, sorted.cells.C5], ["杭州", "重庆", "上海", "苏州"]);
  assert.equal(sorted.styles.B2.bg, "#bbefd5");
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  const before = (await read()).sheets[0];
  assert.deepEqual(before.cells, cells);
  assert.deepEqual(before.styles, styles);
});

test("桌面端 ODS 实际下载后可再次导入，手机端支持导出 TSV 文件", async (t) => {
  const { page, context, url } = await fixture(t, {}, [{ type: "setCells", cells: {
    A1: "货号", B1: "数量", C1: "备注", A2: "006", B2: 4, C2: "含\t规格", A3: "合计", B3: "=SUM(B2:B2)",
    A5: '=XLOOKUP({"006";"未录入"},A2:A2,A2:C2,"待补")',
  } }]);
  await page.goto(url);
  await ready(page);
  await button(page, "更多").click();
  await page.getByRole("menuitem", { name: "下载为", exact: true }).hover();
  const [download] = await Promise.all([
    page.waitForEvent("download"), page.getByText("OpenDocument（.ods）", { exact: true }).click(),
  ]);
  assert.match(download.suggestedFilename(), /\.ods$/);
  const buffer = await readFile(await download.path());
  await page.goto(base);
  const [files] = await Promise.all([page.waitForEvent("filechooser"), button(page, "导入表格文件").click()]);
  const accept = await files.element().getAttribute("accept");
  assert.match(accept, /\.ods/);
  assert.match(accept, /\.numbers/);
  await files.setFiles({ name: "门店交接.ods", mimeType: "application/vnd.oasis.opendocument.spreadsheet", buffer });
  await page.getByText("导入 ODS", { exact: true }).waitFor();
  await button(page, "导入").click();
  await ready(page);
  const id = new URL(page.url()).searchParams.get("target");
  const { sheets: [sheet] } = await (await context.request.get(base + "api/workbooks/" + id)).json();
  assert.equal(sheet.cells.B3, "=SUM(B2:B2)");
  assert.equal(sheet.cells.A2, "006");
  assert.equal(sheet.cells.C2, "含\t规格");
  assert.equal(sheet.cells.B5, undefined);
  await go(page, "A5");
  await button(page, "数组 A5:C6").click();
  await go(page, "B5");
  assert.equal(await bar(page).inputValue(), "4");
  assert.ok(!await bar(page).isEditable());
  await go(page, "B6");
  assert.equal(await bar(page).inputValue(), "待补");
  const { page: phone } = await newPage(t, { hasTouch: true, isMobile: true, viewport: { width: 375, height: 688 }, colorScheme: "dark" });
  await phone.goto(page.url());
  await ready(phone);
  await button(phone, "更多").tap();
  await phone.getByRole("menuitem", { name: "导出表格" }).tap();
  await phone.getByRole("button", { name: /制表符分隔值/ }).tap();
  const [text] = await Promise.all([phone.waitForEvent("download"), button(phone, "导出到文件").tap()]);
  assert.match(text.suggestedFilename(), /\.tsv$/);
  const tsv = await readFile(await text.path(), "utf8");
  assert.match(tsv, /货号\t数量\t备注\r\n006\t4\t"含\t规格"\r\n合计\t4/);
  assert.match(tsv, /006\t4\t"含\t规格"\r\n待补\t待补\t待补/);
});

test("从 PAC 文件打开表格先只读预览，核对目标后导入副本，窗口内切换目标不会混用文件", async (t) => {
  const { context, page, read } = await fixture(t, {}, [{ type: "setCells", cells: { A1: "货品", B1: "箱数", A2: "白桃", B2: 3 } },
    { type: "addSheet", id: "second", name: "汇总" }, { type: "setCells", sheet: "second", cells: { A1: "=Sheet1!B2*5" } },
    { type: "pivot", id: "total", sheet: "second", pivot: { at: "B3", source: { sheet: "Sheet1", range: "A1:B2" },
      rows: [], cols: [], values: [{ col: 1, agg: "sum" }], filters: {} } }]);
  const source = await read();
  const books = async () => (await (await context.request.get(base + "api/workbooks")).json()).workbooks;
  const before = (await books()).length;
  const bytes = await (await context.request.get(base + "api/workbooks/" + source.id + "/export")).body();
  const target = "文档/销售与库存/门店交接表.xlsx";
  const path = base + "pac-host";
  await page.route(path, (route) => route.fulfill({ contentType: "text/html", body: '<body style="margin:0"></body>' }));
  await page.goto(path);
  await page.evaluate(({ base, data, target }) => {
    window.requests = [];
    window.current = target;
    const frame = document.createElement("iframe");
    frame.style.cssText = "border:0;width:100%;height:100%;display:block";
    window.visit = (id) => {
      window.current = id;
      frame.contentWindow.postMessage({ type: "pac.app.navigate", target: id }, "*");
    };
    addEventListener("message", (event) => {
      if (event.data !== "pac.sheets.read-open-file" || event.source !== frame.contentWindow) return;
      const port = event.ports[0];
      const selected = window.current;
      window.requests.push(event.data);
      const file = selected.endsWith(".csv") ? new Blob(["姓名,城市\n小许,武汉"]) :
        new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]);
      if (selected === "拒绝.xlsx") port.postMessage(null);
      else if (selected === "超限.xlsx") port.postMessage({ target: selected, tooLarge: true });
      else port.postMessage({ target: selected === "错位.xlsx" ? "另一份.xlsx" : selected, file });
      port.close();
    });
    frame.src = base + "?pac_target=" + encodeURIComponent(target);
    document.body.appendChild(frame);
  }, { base, data: bytes.toString("base64"), target });
  const frame = page.frameLocator("iframe");
  const view = frame.getByRole("group", { name: "文件网格" });
  const field = frame.getByLabel("文件单元格内容");
  await view.waitFor();
  await frame.getByText("1 张透视表可刷新", { exact: true }).waitFor();
  assert.equal(await field.inputValue(), "货品");
  await button(frame, "汇总").click();
  assert.equal(await field.inputValue(), "=Sheet1!B2*5");
  assert.equal(await field.isEditable(), false);
  await button(frame, "在预览中查找").click();
  const previewFind = frame.getByLabel("查找文件内容");
  await previewFind.fill("白桃");
  await frame.getByRole("status").filter({ hasText: "1 / 1" }).waitFor();
  assert.equal(await field.inputValue(), "白桃");
  await previewFind.fill("15");
  assert.equal(await field.inputValue(), "=Sheet1!B2*5");
  await previewFind.press("Escape");
  assert.equal((await books()).length, before);
  assert.deepEqual(await page.evaluate(() => window.requests), ["pac.sheets.read-open-file"]);
  const change = (next) => page.evaluate((to) => window.visit(to), next);
  for (const [invalid, message] of [["拒绝.xlsx", /无法读取/], ["错位.xlsx", /无法读取/], ["超限.xlsx", /超过 30 MB/]]) {
    await change(invalid);
    await frame.getByText(invalid, { exact: true }).waitFor();
    await frame.getByRole("alert").filter({ hasText: message }).waitFor();
    assert.equal(await view.count(), 0);
    assert.equal(await button(frame, "导入副本").count(), 0);
  }
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 390, height: 730 });
  await change("下载/联系人.csv");
  await view.waitFor();
  assert.equal(await field.inputValue(), "姓名");
  await button(frame, "在预览中查找").click();
  await previewFind.fill("武汉");
  assert.equal(await field.inputValue(), "武汉");
  assert.ok(await frame.locator(".preview-find").evaluate((el) => el.scrollWidth <= el.clientWidth));
  await button(frame, "关闭预览查找").click();
  await button(frame, "导入副本").click();
  await frame.locator(".file-import-table").getByText("武汉").waitFor();
  await button(frame, "取消").click();
  assert.equal((await books()).length, before);
  await change(target);
  await view.waitFor();
  await frame.getByText("门店交接表.xlsx", { exact: true }).waitFor();
  assert.ok(await frame.locator(".preview-conversion").evaluate((el) => el.scrollWidth <= el.clientWidth));
  await button(frame, "导入副本").click();
  await frame.locator(".editor .grid-root").waitFor();
  const current = await books();
  assert.equal(current.length, before + 1);
  const copy = current.find((b) => b.title === "门店交接表");
  assert.ok(copy && copy.id !== source.id);
  const restored = await (await context.request.get(base + "api/workbooks/" + copy.id)).json();
  assert.equal(restored.sheets[1].cells.A1, "=Sheet1!B2*5");
  assert.equal(restored.sheets[1].pivots[0].source.sheet, restored.sheets[0].id);
  assert.equal((await read()).version, source.version);
});

test("首页和文件列表按需加载，编辑器网络中断后可以重试当前工作簿", async (t) => {
  const { page, url, read } = await fixture(t, {}, [{ type: "setCells", cells: { A1: "保留原文" } }]);
  const { version } = await read();
  let requests = 0, offline = true;
  await page.route("**/assets/Editor-*.js", (route) => {
    requests++;
    return offline ? route.abort("failed") : route.continue();
  });
  await page.goto(base);
  await button(page, "新建空白表格").waitFor();
  await page.locator(".file-row:not(.head)").filter({ hasText: t.name }).waitFor();
  assert.equal(requests, 0);
  await page.goto(url);
  await button(page, "重新加载").waitFor();
  assert.ok(requests > 0);
  offline = false;
  await button(page, "重新加载").click();
  await ready(page);
  assert.equal(new URL(page.url()).searchParams.get("target"), new URL(url).searchParams.get("target"));
  assert.equal((await read()).version, version);
  assert.equal(await bar(page).inputValue(), "保留原文");
});

test("迷你图侧栏校验空白放置区和共用刻度，标记点、删除与撤销可重复编辑", async (t) => {
  const { page, url, write, read, endpoint, context } = await fixture(t, {}, [{ type: "setCells", cells: { A1: 8, B1: 10, D1: -1, A2: 7, B2: 4, D2: 9 } }]);
  await page.goto(url);
  await ready(page);
  const panel = page.locator(".spark-panel");
  const open = async (where) => {
    await go(page, where);
    await button(page, "插入").click();
    await page.getByText("迷你图", { exact: true }).first().click();
    await panel.waitFor();
  };
  await open("A1:D2");
  assert.equal(await panel.getByLabel("放置位置").inputValue(), "E1:E2");
  await panel.getByLabel("放置位置").fill("B1:B2");
  await panel.getByText(/B1 已有内容/).waitFor();
  assert.ok(await button(panel, "确定").isDisabled());
  await panel.getByLabel("放置位置").fill("E1:E2");
  await panel.getByLabel("全部数据点", { exact: true }).check();
  await panel.getByLabel("最高点", { exact: true }).check();
  const more = panel.getByText("坐标轴与空白单元格");
  await more.focus();
  await more.press("Enter");
  await panel.getByLabel("最小值", { exact: true }).selectOption("group");
  await panel.getByLabel("最大值", { exact: true }).selectOption("group");
  await panel.getByLabel("空白单元格", { exact: true }).selectOption("span");
  await panel.getByLabel("显示零轴").check();
  await write(() => button(panel, "确定").click());
  const lines = async () => (await read()).sheets[0].sparklines;
  const first = await lines();
  assert.equal(first.length, 2);
  assert.equal(first[0].min, "group");
  assert.equal(first[1].range, "A2:D2");
  assert.equal(first[1].markers.high, "#de7802");
  await open("E1");
  await write(() => button(panel, "删除迷你图").click());
  await panel.waitFor({ state: "detached" });
  await saved(page);
  assert.equal((await lines()).length, 1);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual(await lines(), first);
  await open("E1");
  const before = await read();
  const change = await context.request.post(endpoint, { data: { ops: [
    { type: "sparkline", action: "remove", id: first[1].id, sheet: before.sheets[0].id },
  ] } });
  assert.ok(change.ok());
  await panel.getByText(/图组已被修改/).waitFor();
  assert.ok(await button(panel, "确定").isDisabled());
  assert.equal((await lines()).length, 1);
});

test("深色横屏手机用触控创建盈亏图，旋转后设置区和确认按钮均可见", async (t) => {
  const { page, url, write, read } = await fixture(t, {}, [{ type: "setCells", cells: { A1: 2, B1: 9, C1: -5 } }],
    { hasTouch: true, isMobile: true, viewport: { width: 844, height: 390 }, colorScheme: "dark" });
  await page.goto(url);
  await ready(page);
  await button(page, "插入").tap();
  await button(page, "迷你图").tap();
  const panel = page.locator(".spark-panel");
  await panel.getByLabel("数据范围").fill("A1:C1");
  await panel.getByLabel("放置位置").fill("D1");
  await button(panel, "盈亏图").tap();
  await panel.getByText("坐标轴与空白单元格").tap();
  await panel.getByLabel("从右向左绘制").check();
  const confirm = button(panel, "确定");
  const assertFits = async () => {
    const settings = await panel.locator(".spark-controls").boundingBox();
    const buttonBox = await confirm.boundingBox();
    assert.ok(settings.height > 60 && settings.y + settings.height <= buttonBox.y);
    assert.ok(buttonBox.y + buttonBox.height <= page.viewportSize().height);
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  };
  await assertFits();
  await page.setViewportSize({ width: 390, height: 844 });
  await frames(page);
  await assertFits();
  await write(() => confirm.tap());
  const [line] = (await read()).sheets[0].sparklines;
  assert.equal(line.type, "winloss");
  assert.equal(line.range, "A1:C1");
  assert.equal(line.cell, "D1");
  assert.equal(line.reverse, true);
});

test("日期填充保留月底，键盘改为季度后一次撤销还原内容和格式", async (t) => {
  const days = (month, day) => Date.UTC(2024, month - 1, day) / 86400000 + 25569 + 0.5;
  const cells = { B2: days(1, 31), B3: days(2, 29), C4: "有值", C5: "有值" };
  const styles = { B2: { nf: "yyyy-mm-dd hh:mm" }, B3: { nf: "yyyy-mm-dd hh:mm" } };
  const { page, url, write, read } = await fixture(t, {}, [{ type: "setCells", cells, styles }]);
  await page.goto(url);
  await ready(page);
  await go(page, "B2:B3");
  await write(() => page.locator(".grid-scroll").dblclick({ position: { x: 237, y: 96 } }));
  assert.equal((await read()).sheets[0].cells.B4, days(3, 31));
  await button(page, "自动填充选项").click();
  const menu = page.getByRole("menu", { name: "自动填充选项" });
  await menu.waitFor();
  assert.equal(await menu.locator('[aria-checked="true"]').count(), 1);
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowUp");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "按季度填充");
  await page.mouse.move(25, 24);
  await page.emulateMedia({ colorScheme: "dark" });
  await write(() => page.keyboard.press("Enter"));
  const s = (await read()).sheets[0];
  assert.equal(s.cells.B4, days(5, 31));
  assert.equal(s.cells.B5, days(8, 31));
  assert.equal(s.styles.B5.nf, styles.B2.nf);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await read()).sheets[0].cells, cells);
  assert.deepEqual((await read()).sheets[0].styles, styles);
});

test("只读附件在可见工作表间查找，显示值和公式均可定位，Esc 先收起查找再关闭附件", async (t) => {
  const { context, page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells: { A1: "库存", B2: 6, C38: "橙子", C39: "橙子" } },
    { type: "hide", axis: "row", indices: [38] },
    { type: "addSheet", id: "b", name: "明细" },
    { type: "setCells", sheet: "b", cells: { A1: "汇总", B2: "=Sheet1!B2*4", F23: "小橙子" } },
  ]);
  const source = await read();
  const buffer = await (await context.request.get(base + "api/workbooks/" + source.id + "/export")).body();
  await page.goto(url);
  await ready(page);
  await go(page, "B2");
  await button(page, "插入").click();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.locator(".popover").getByText("附件", { exact: true }).click()]);
  await write(() => chooser.setFiles([{ name: "库存明细.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer }]));
  const version = (await read()).version;
  await go(page, "C6");
  await page.locator(".grid-scroll").click({ position: { x: 165, y: 60 } });
  const view = page.locator(".file-preview");
  const value = view.getByLabel("附件单元格内容");
  await value.waitFor();
  await page.keyboard.press("ControlOrMeta+f");
  const find = view.getByLabel("查找文件内容");
  await find.fill("橙子");
  await view.getByRole("status").filter({ hasText: "1 / 2" }).waitFor();
  assert.equal(await value.inputValue(), "橙子");
  await find.press("Enter");
  assert.equal(await value.inputValue(), "小橙子");
  await find.press("Shift+Enter");
  assert.equal(await value.inputValue(), "橙子");
  await find.fill("24");
  assert.equal(await value.inputValue(), "=Sheet1!B2*4");
  await find.fill("sheet1!");
  await view.getByRole("status").filter({ hasText: "1 / 1" }).waitFor();
  await find.fill("没有这条记录");
  await view.getByText("无结果", { exact: true }).waitFor();
  await find.press("Escape");
  await find.waitFor({ state: "detached" });
  assert.ok(await value.isVisible());
  await page.keyboard.press("Escape");
  await view.waitFor({ state: "detached" });
  assert.equal((await read()).version, version);
});

test("透视表多指标按行排列，双击纵向第二项只取对应明细，切换方向后移除旧结果", async (t) => {
  const pivot = { ...summary, at: "A7", cols: [3], values: [...summary.values, { col: 1, agg: "sum", name: "订单数" }] };
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells: sales }, { type: "pivot", id: "report", pivot },
  ]);
  await page.goto(url);
  await ready(page);
  await go(page, "A7");
  await button(page, "展示配置").click();
  const toggle = page.getByLabel("将多个值字段按行排列");
  await write(() => toggle.check());
  const report = (await read()).sheets[0];
  assert.equal(report.pivots[0].out, "A7:E16");
  assert.deepEqual([report.cells.A9, report.cells.B10, report.cells.E10], ["华北", "订单数", 7]);
  assert.equal(report.cells.G10, undefined);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1024, height: 690 });
  await page.locator(".grid-scroll").dblclick({ position: { x: 480, y: 252 } });
  const details = page.getByRole("table", { name: "源数据明细" });
  await details.waitFor();
  assert.equal(await details.locator("tbody tr").count(), 2);
  assert.match(await page.locator(".pivot-detail").innerText(), /订单数/);
  await page.keyboard.press("Escape");
  await details.waitFor({ state: "hidden" });
  if (!await toggle.isVisible()) await button(page, "展示配置").click();
  await write(() => toggle.uncheck());
  assert.equal((await read()).sheets[0].cells.E16, undefined);
});

test("按条件格式颜色筛选和排序，色阶可翻页查找，汇总、清除和撤销一致", async (t) => {
  const cells = { A1: "进度", B1: "任务", C1: "=SUBTOTAL(9,A2:A61)" };
  for (let i = 1; i <= 60; i++) {
    cells["A" + (i + 1)] = i;
    cells["B" + (i + 1)] = "事项" + i;
  }
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells },
    { type: "condFormat", format: { id: "cf", range: "A2:A61", rule: { kind: "colorScale", colors: ["#deedff", "#165dff"] } } },
    { type: "condFormat", format: { id: "hi", range: "A2:A61", rule: { kind: "formula", formula: "=A2>58" }, style: { fc: "#cc2211" } } },
    { type: "filter", filter: { range: "A1:B61", criteria: {} } },
  ]);
  await page.goto(url);
  await ready(page);
  const menu = page.getByRole("dialog", { name: "筛选器" });
  const open = () => page.locator(".grid-scroll").click({ position: { x: 127, y: 37 } });
  await open();
  await button(page, "按条件筛选").click();
  await menu.getByText("颜色包含条件格式").waitFor();
  assert.equal(await menu.locator(".palette-choices").first().locator("button").count(), 24);
  await button(page, "下一页颜色").click();
  await menu.getByText("2 / 3").waitFor();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 390, height: 712 });
  await menu.getByLabel("查找色值").fill("#165DFF");
  await button(page, "#165dff").click();
  assert.ok(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await write(() => button(page, "确认").click());
  assert.deepEqual((await read()).sheets[0].filter.criteria[0].color, { kind: "bg", value: "#165dff", conditional: true });
  await page.setViewportSize({ width: 1280, height: 760 });
  await go(page, "C1");
  const subtotal = await page.locator(".cell-editor textarea").evaluate((element) => {
    const data = new DataTransfer();
    element.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData("text/plain");
  });
  assert.equal(subtotal, "60");
  await open();
  await button(page, "#165dff").click();
  await write(() => button(page, "确认").click());
  assert.equal((await read()).sheets[0].filter.criteria[0], undefined);
  await go(page, "A1:B61");
  await page.keyboard.press("Alt+Shift+f");
  assert.ok(await page.getByLabel("数据包含标题行").isChecked());
  await page.getByLabel("主要关键字排序方式").selectOption("fc");
  await button(page, "#cc2211").click();
  await write(() => page.locator(".panel-foot").getByRole("button", { name: "排序", exact: true }).click());
  const sorted = (await read()).sheets[0];
  assert.equal(sorted.cells.B2, "事项59");
  assert.equal(sorted.cells.A1, "进度");
  assert.equal(sorted.cells.C1, cells.C1);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.equal((await read()).sheets[0].cells.B2, "事项1");
});

test("数字横轴按里程绘制，悬停读数和撤销后的位置准确", async (t) => {
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells: { A1: "里程", B1: "速度", A2: 1, B2: 30, A3: 2, B3: 45, A4: 10, B4: 25, A5: 21, B5: 65 } },
    { type: "chart", action: "add", item: { id: "axis", title: "沿途车速", type: "line", range: "A1:B5",
      options: { headerRow: true, categoryColumn: true, markers: true }, x: 50, y: 135, w: 540, h: 290 } },
  ], { viewport: { width: 1080, height: 750 } });
  await page.goto(url);
  const view = page.locator(".chart-view");
  await view.getByText("沿途车速", { exact: true }).waitFor();
  await view.dblclick({ position: { x: 50, y: 15 } });
  const toggle = page.getByRole("checkbox", { name: "将标签视为文本" });
  const points = () => view.locator("svg circle").evaluateAll((list) => list.map((p) => [Number(p.getAttribute("cx")), Number(p.getAttribute("cy"))]));
  const ratio = ([[a], [b], [c]]) => (c - b) / (b - a);
  assert.ok(await toggle.isChecked());
  const before = await points();
  assert.ok(Math.abs(ratio(before) - 1) < 0.001);
  await write(() => toggle.uncheck());
  const after = await points();
  assert.ok(Math.abs(ratio(after) - 8) < 0.001);
  assert.equal((await read()).sheets[0].charts[0].options.labelAsText, false);
  const svg = await view.locator("svg").first().boundingBox();
  await page.mouse.move(svg.x + after[1][0], svg.y + after[1][1]);
  await view.locator(".chart-tip-title").getByText("2", { exact: true }).waitFor();
  assert.match(await view.locator(".chart-tip-row").textContent(), /45/);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 980, height: 720 });
  await write(() => page.getByRole("button", { name: /^撤销/ }).first().click());
  assert.deepEqual(await points(), before);
});

test("手机数值横轴先预览，取消保持原图，确认才更新", async (t) => {
  const { page, url, read, write } = await fixture(t, { layout: "phone" }, [
    { type: "setCells", cells: { A1: "里程", B1: "速度", A2: 1, B2: 30, A3: 2, B3: 45, A4: 10, B4: 25, A5: 21, B5: 65 } },
    { type: "chart", action: "add", item: { id: "axis", title: "沿途车速", type: "line", range: "A1:B5",
      options: { headerRow: true, categoryColumn: true, markers: true }, x: 20, y: 120, w: 305, h: 200 } },
  ], { hasTouch: true, isMobile: true, colorScheme: "dark", viewport: { width: 390, height: 844 } });
  await page.goto(url);
  const initial = (await read()).version;
  await page.locator(".floating:has(.chart-view)").first().tap();
  const edit = async () => {
    await button(page, "编辑图表").tap();
    await page.locator(".ph-chart-preview").locator("..").getByText("数据", { exact: true }).first().tap();
    await page.getByRole("switch", { name: "将标签视为文本" }).tap();
  };
  await edit();
  await button(page, "取消").tap();
  assert.equal((await read()).version, initial);
  await edit();
  await write(() => button(page, "完成").tap());
  assert.equal((await read()).sheets[0].charts[0].options.labelAsText, false);
});

test("空白汇总页从明细插入图表，切换同地址来源并撤销，协作更新后重新取数", async (t) => {
  const { page, url, read, write, context, endpoint } = await fixture(t, {}, [
    { type: "addSheet", id: "src1", name: "北区明细" },
    { type: "addSheet", id: "src2", name: "南区明细" },
    { type: "setCells", sheet: "src1", cells: { A1: "品类", B1: "一季度", A2: "红茶", B2: 24, A3: "茉莉花茶", B3: 31 } },
    { type: "setCells", sheet: "src2", cells: { A1: "品类", B1: "二季度", A2: "菠萝", B2: 78, A3: "橙子", B3: 96 } },
  ], { viewport: { width: 1100, height: 740 } });
  await page.goto(url);
  await ready(page);
  const start = async () => {
    await button(page, "插入").click();
    await page.getByText("图表", { exact: true }).hover();
    await page.getByText("柱状图", { exact: true }).click();
    await page.getByLabel("数据范围 1").waitFor();
  };
  const chart = async () => (await read()).sheets[0].charts[0];
  const source = page.locator(".dialog").getByRole("combobox", { name: "来源工作表" });
  await start();
  assert.equal(await source.inputValue(), "src1");
  assert.equal(await page.getByLabel("数据范围 1").inputValue(), "A1:B3");
  await button(page, "取消").click();
  assert.equal(await chart(), undefined);
  await start();
  await write(() => button(page, "确定").click());
  const view = page.locator(".chart-view");
  await view.getByText("红茶", { exact: true }).waitFor();
  assert.equal((await chart()).sourceSheet, "src1");
  await button(page, "选择数据范围").click();
  await source.selectOption("src2");
  await page.emulateMedia({ colorScheme: "dark" });
  await write(() => button(page, "确定").click());
  await view.getByText("菠萝", { exact: true }).waitFor();
  assert.equal((await chart()).sourceSheet, "src2");
  await write(() => page.getByRole("button", { name: /^撤销/ }).first().click());
  await view.getByText("红茶", { exact: true }).waitFor();
  assert.equal((await chart()).sourceSheet, "src1");
  const result = await context.request.post(endpoint, { data: { ops: [
    { type: "setCells", sheet: "src1", cells: { A2: "绿茶", B2: 360 } },
    { type: "renameSheet", sheet: "src1", name: "茶品" },
  ] } });
  assert.ok(result.ok());
  await view.getByText("绿茶", { exact: true }).waitFor();
  await page.reload();
  await view.getByText("绿茶", { exact: true }).waitFor();
  assert.doesNotMatch(await view.textContent(), /菠萝|红茶/);
  assert.deepEqual((await read()).sheets[0].cells, {});
});

test("手机跨表切换图表来源，草稿按新表区域预览，取消修改不丢失原来字段", async (t) => {
  const { page, url, read, write } = await fixture(t, { layout: "phone" }, [
    { type: "addSheet", id: "other", name: "南区明细" },
    { type: "setCells", cells: { A1: "品类", B1: "一季度", A2: "红茶", B2: 24 } },
    { type: "setCells", sheet: "other", cells: { A1: "品类", B1: "二季度", A2: "菠萝", B2: 78, A3: "橙子", B3: 96 } },
    { type: "chart", action: "add", item: { id: "south", title: "分区销售", type: "column", range: "A1:B2",
      options: { headerRow: true, categoryColumn: true, fields: { "col:1": { nameRef: "B1", color: "#a73311" } } },
      x: 20, y: 120, w: 305, h: 200 } },
  ], { hasTouch: true, isMobile: true, colorScheme: "dark", viewport: { width: 390, height: 844 } });
  await page.goto(url);
  await ready(page);
  const chart = async () => (await read()).sheets[0].charts[0];
  const initial = await chart();
  await page.locator(".floating:has(.chart-view)").first().tap();
  const edit = async () => {
    await button(page, "编辑图表").tap();
    const preview = page.locator(".ph-chart-preview");
    await preview.locator("..").getByText("数据", { exact: true }).first().tap();
    const choose = page.getByRole("combobox", { name: "来源工作表" });
    await choose.selectOption("other");
    assert.equal(await page.getByLabel("图表数据范围").inputValue(), "A1:B3");
    await preview.getByText("橙子", { exact: true }).waitFor();
    await page.getByRole("switch", { name: "汇总相同的类别" }).tap();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  };
  await edit();
  await button(page, "取消").tap();
  assert.deepEqual(await chart(), initial);
  await edit();
  await write(() => button(page, "完成").tap());
  const after = await chart();
  assert.equal(after.sourceSheet, "other");
  assert.equal(after.range, "A1:B3");
  assert.equal(after.options.aggregate, true);
  assert.equal(after.options.fields, undefined);
});

test("复用同簿的下拉列表，双表关联、独立副本、键盘选择和跨表框选", async (t) => {
  const rule = { kind: "list", source: "B2:B6", strict: true, multiple: true, help: "可多选",
    options: [{ value: "线下", color: "#339988" }, { value: "线上", color: "#aa3388" }] };
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "addSheet", name: "门店' A", id: "other" },
    { type: "setCells", sheet: "other", cells: { A1: "渠道", B1: "选项", B2: "线下", B3: "线上", B4: "线上", B7: "合计" } },
    { type: "validation", sheet: "other", ranges: ["A2:A6", "D2:D6"], rule },
    { type: "validation", sheet: "other", range: "E2:E9", rule: { kind: "list", options: [{ value: "北京" }, { value: "上海" }] } },
  ], { viewport: { width: 1280, height: 742 } });
  await page.goto(url);
  await ready(page);
  const target = async (cell) => {
    await go(page, cell);
    await button(page, "下拉列表").click();
  };
  const rules = async () => (await read()).sheets[0].validations;
  const use = async () => {
    await button(page, "复用已有列表").click();
    const search = page.getByLabel("搜索已有列表");
    await search.fill("华盛顿");
    assert.ok(await button(page, "使用列表").isDisabled());
    await search.fill("线下");
    assert.equal(await page.getByRole("radio").count(), 1);
    await search.fill("");
    await page.getByRole("radio").first().focus();
    await page.keyboard.press("ArrowDown");
    assert.ok(await page.getByRole("radio").last().isChecked());
    await page.keyboard.press("ArrowUp");
    await page.getByText("2 个范围", { exact: false }).waitFor();
  };
  await target("C2");
  await use();
  await page.keyboard.press("Escape");
  assert.equal((await rules()).length, 0);
  await use();
  await button(page, "使用列表").click();
  const input = page.getByLabel("选项引用范围");
  assert.equal(await input.inputValue(), "'门店'' A'!B2:B6");
  await write(() => button(page, "确定").click());
  assert.deepEqual((await rules())[0].rule.options, rule.options);
  assert.equal((await rules())[0].rule.help, "可多选");
  assert.ok((await rules())[0].rule.strict && (await rules())[0].rule.multiple);
  await page.emulateMedia({ colorScheme: "dark" });
  await target("C3");
  await button(page, "复用已有列表").click();
  await page.getByLabel("搜索已有列表").fill("门店");
  await page.getByLabel("跟随原数据更新").uncheck();
  await button(page, "使用列表").click();
  await write(() => button(page, "确定").click());
  const copy = (await rules())[1];
  assert.equal(copy.rule.source, undefined);
  assert.deepEqual(copy.rule.options, rule.options);
  await target("D2");
  await button(page, "引用数据").click();
  await button(page, "框选选项来源").click();
  await page.getByLabel("选项来源工作表").selectOption("other");
  const range = page.getByLabel("选项区域");
  await range.fill("B2:B6");
  await button(page, "引用选区").click();
  assert.equal(await input.inputValue(), "'门店'' A'!B2:B6");
  await write(() => button(page, "确定").click());
  assert.deepEqual((await rules())[2].rule.options.map((o) => o.value), ["线下", "线上"]);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.equal((await rules()).length, 2);
  assert.deepEqual((await read()).sheets[0].cells, {});
});

test("手机横竖屏切换保留跨表下拉草稿，确认一次后可撤销", async (t) => {
  const rule = { kind: "list", source: "B2:B6", strict: true, multiple: true, help: "可多选",
    options: [{ value: "线下", color: "#339988" }, { value: "线上", color: "#aa3388" }] };
  const { page, url, read, write } = await fixture(t, { layout: "phone" }, [
    { type: "addSheet", name: "门店' A", id: "other" },
    { type: "setCells", sheet: "other", cells: { A1: "渠道", B1: "选项", B2: "线下", B3: "线上", B4: "线上", B7: "合计" } },
    { type: "validation", sheet: "other", ranges: ["A2:A6", "D2:D6"], rule },
    { type: "validation", sheet: "other", range: "E2:E9", rule: { kind: "list", options: [{ value: "北京" }, { value: "上海" }] } },
  ], { hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  await page.goto(url);
  await ready(page);
  const tap = (name) => button(page, name).tap();
  await go(page, "C2");
  await tap("插入");
  await page.getByText("下拉列表", { exact: true }).first().tap();
  await tap("复用已有列表");
  await page.getByLabel("搜索已有列表").fill("线下");
  await page.setViewportSize({ width: 844, height: 390 });
  await frames(page);
  assert.equal(await page.getByLabel("搜索已有列表").inputValue(), "线下");
  await tap("使用列表");
  assert.equal(await page.getByLabel("选项引用范围").inputValue(), "'门店'' A'!B2:B6");
  await tap("框选选项来源");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light" });
  await frames(page);
  assert.equal(await page.getByLabel("选项区域").inputValue(), "B2:B6");
  await tap("引用选区");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await write(() => tap("确定"));
  assert.equal((await read()).sheets[0].validations[0].range, "C2");
  await write(() => tap("撤销"));
  assert.equal((await read()).sheets[0].validations.length, 0);
});

test("长列表按页编辑，定位及键盘跨页调序、菜单移动、拖动、批量编辑保留颜色与撤销", async (t) => {
  const options = Array.from({ length: 3000 }, (_, i) => ({ value: "商品" + (i + 1), color: i % 2 ? "#55cc77" : "#ffaacc" }));
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "validation", range: "B2:B42", rule: { kind: "list", options } },
  ]);
  const current = async () => (await read()).sheets[0].validations.at(-1).rule.options;
  await page.goto(url);
  await ready(page);
  await go(page, "B2");
  await button(page, "下拉列表").click();
  const panel = page.locator(".validation-panel");
  const input = (i) => panel.getByLabel("选项 " + i, { exact: true });
  const find = panel.getByLabel("查找列表选项");
  await find.fill("商品3000");
  await input(3000).waitFor();
  assert.ok(await panel.locator(".option-row").count() <= 32);
  await input(3000).press("Alt+ArrowUp");
  assert.equal(await input(2999).inputValue(), "商品3000");
  await find.fill("商品33");
  await input(33).press("Alt+ArrowUp");
  await input(32).waitFor();
  assert.equal(await input(32).evaluate((el) => document.activeElement === el), true);
  assert.equal(await input(32).inputValue(), "商品33");
  await button(panel, "调整选项 32 的顺序").click();
  await page.getByRole("menuitem", { name: "移到顶部" }).click();
  assert.equal(await input(1).inputValue(), "商品33");
  await button(panel, "调整选项 2 的顺序").dragTo(input(3));
  assert.equal(await input(3).inputValue(), "商品1");
  await write(() => button(panel, "确定").click());
  const changed = await current();
  assert.deepEqual(changed.slice(0, 3), [options[32], options[1], options[0]]);
  assert.deepEqual(changed[2998], options[2999]);
  await button(page, "下拉列表").click();
  await button(panel, "批量录入").click();
  await panel.getByLabel("批量录入选项").fill("商品2,商品33\n新品");
  await button(panel, "完成批量录入").click();
  await write(() => button(panel, "确定").click());
  assert.deepEqual((await current()).slice(0, 2), [options[1], options[32]]);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual(await current(), changed);
});

test("名称框定义、管理跨表区域并通过公式重算，来源变更、删除和撤销", async (t) => {
  const { context, page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells: { A1: "数量", A2: 4, A3: 7, A4: 11, B1: "=SUM(季度销量)" } },
    { type: "addSheet", id: "src", name: "门店' A" },
    { type: "setCells", sheet: "src", cells: { B1: "销量", B2: 7, B3: 9, B4: 25 } },
  ], { viewport: { width: 1030, height: 722 } });
  const book = await read();
  const total = async () => {
    const res = await context.request.post(base + "mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "range.read", arguments: { workbook: book.id, range: "B1" } } } });
    return (await res.json()).result.structuredContent.values[0][0];
  };
  await page.goto(url);
  await ready(page);
  assert.equal(await total(), "#NAME?");
  await go(page, "A2:A4");
  await go(page, "季度销量");
  const dialog = page.locator(".dialog");
  const area = dialog.getByLabel("引用区域", { exact: true });
  await area.waitFor();
  assert.equal(await area.inputValue(), "A2:A4");
  await write(() => button(dialog, "创建名称").click());
  assert.equal(await total(), 22);
  const browse = async () => {
    await button(page, "菜单（全部功能）").click();
    await page.getByText("数据", { exact: true }).first().hover();
    await page.getByText("名称管理", { exact: true }).click();
    await dialog.getByLabel("已有名称").selectOption("0");
  };
  await browse();
  await dialog.getByLabel("引用工作表").selectOption("src");
  await area.fill("B2:B4");
  const previewPixel = async (dark) => {
    await page.emulateMedia({ colorScheme: dark ? "dark" : "light" });
    await page.waitForFunction((dark) => {
      const canvas = document.querySelector(".dialog .grid-canvas");
      if (!canvas?.width || !canvas.clientWidth) return false;
      const dpr = canvas.width / canvas.clientWidth;
      const [red, , , alpha] = canvas.getContext("2d").getImageData(272 * dpr, 82 * dpr, 1, 1).data;
      return alpha === 255 && (dark ? red < 65 : red > 225);
    }, dark, { timeout: 3500 });
  };
  await previewPixel(true);
  await previewPixel(false);
  await previewPixel(true);
  await write(() => button(dialog, "保存更改").click());
  assert.equal(await total(), 41);
  await go(page, "季度销量");
  assert.equal(await page.locator(".name-box").inputValue(), "B2:B4");
  await page.getByRole("tab", { name: "门店' A", selected: true }).waitFor();
  await browse();
  await button(dialog, "删除名称").click();
  await button(dialog, "返回编辑").click();
  assert.equal(await total(), 41);
  await button(dialog, "删除名称").click();
  await write(() => button(dialog, "确认删除").click());
  assert.equal(await total(), "#NAME?");
  await write(() => page.getByRole("button", { name: /^撤销/ }).first().click());
  assert.equal(await total(), 41);
  await page.reload();
  await ready(page);
  await go(page, "Sheet1!A3");
  assert.equal(await page.locator(".name-box").inputValue(), "A3");
});

test("公式建议按工作表作用域补全中文名称，回车可提交且不会添加函数括号", async (t) => {
  const { page, url, read, write, endpoint } = await fixture(t, {}, [
    { type: "setCells", cells: { A1: "收入", A2: 30, A3: 45, A4: 70 } },
    { type: "nameRange", action: "add", name: "季度收入", range: "A2:A4" },
    { type: "nameRange", action: "add", name: "年度收入", range: "A2:A3" },
  ]);
  const sheet = (await read()).sheets[0].id;
  assert.ok((await page.request.post(endpoint, { data: { ops: [
    { type: "nameRange", action: "add", sheet, scope: sheet, name: "季度收入", range: "A2:A3" },
  ] } })).ok());
  await page.goto(url);
  await ready(page);
  await go(page, "B2");
  await bar(page).focus();
  await bar(page).fill("=SUM(季度");
  const hint = page.locator(".fx-suggest-item").filter({ hasText: "季度收入" });
  await hint.waitFor();
  assert.match(await hint.innerText(), /A2:A3/);
  assert.equal(await page.locator(".fx-cat").innerText(), "本表名称");
  await bar(page).press("Tab");
  assert.equal(await bar(page).inputValue(), "=SUM(季度收入");
  assert.equal(await page.locator(".bar-input .fx-mirror span").filter({ hasText: "季度收入" }).count(), 1);
  await page.keyboard.type(")");
  await write(() => bar(page).press("Enter"));
  assert.equal((await read()).sheets[0].cells.B2, "=SUM(季度收入)");
  await go(page, "C2");
  await bar(page).focus();
  await bar(page).fill('="季度');
  assert.equal(await hint.count(), 0);
  await bar(page).press("Escape");
});

test("手机横竖屏保留局部名称草稿，协作者改动后阻止过期的提交", async (t) => {
  const { context, page, url, read, write, endpoint } = await fixture(t, { layout: "phone" }, [
    { type: "setCells", cells: { A1: "收入" } },
    { type: "addSheet", id: "other", name: "收入明细" },
    { type: "setCells", sheet: "other", cells: { B1: "金额", B2: 12, B3: 30 } },
  ], { hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const main = (await read()).sheets[0];
  await page.goto(url);
  await ready(page);
  const start = async () => {
    await button(page, "数据").tap();
    await page.getByText("名称管理", { exact: true }).tap();
  };
  const dialog = page.locator(".dialog");
  await start();
  await dialog.locator("#range-name-value").fill("本期收入");
  await dialog.getByLabel("作用域").selectOption(main.id);
  await dialog.getByLabel("引用工作表").selectOption("other");
  await dialog.getByLabel("引用区域").fill("B2:B3");
  await frames(page);
  await page.setViewportSize({ width: 844, height: 390 });
  await frames(page);
  assert.equal(await dialog.getByLabel("作用域").inputValue(), main.id);
  assert.equal(await dialog.getByLabel("引用区域").inputValue(), "B2:B3");
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth && el.offsetHeight <= innerHeight));
  await write(() => button(dialog, "创建名称").tap());
  await saved(page);
  assert.deepEqual((await read()).sheets[1].namedRanges, [{ name: "本期收入", scope: main.id, range: "B2:B3" }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await start();
  await dialog.getByLabel("已有名称").selectOption("0");
  await dialog.getByLabel("引用区域").fill("B3");
  const changed = await context.request.post(endpoint, { data: { ops: [
    { type: "setCells", sheet: main.id, cells: { A1: "同期" } },
    { type: "nameRange", sheet: "other", name: "本期收入", scope: main.id, action: "update", range: "B2" },
  ] } });
  assert.ok(changed.ok());
  await page.waitForFunction(() => document.querySelector(".bar-input textarea")?.value === "同期");
  await button(dialog, "保存更改").tap();
  await page.getByText("工作簿已变化，请重新打开名称管理核对").waitFor({ timeout: 3500 });
  await button(dialog, "取消").tap();
  assert.equal((await read()).sheets[1].namedRanges[0].range, "B2");
});

test("下拉选项可跟随命名区域，重新指定来源后自动刷新，手动改选可脱离名称", async (t) => {
  const { context, page, url, read, write, endpoint } = await fixture(t, {}, [
    { type: "addSheet", name: "项目状态", id: "src" },
    { type: "setCells", sheet: "src", cells: { A1: "一期", A2: "进行中", A3: "已完成", B1: "二期", B2: "待评审", B3: "试运行" } },
    { type: "nameRange", sheet: "src", action: "add", name: "阶段", range: "A2:A3" },
  ], { viewport: { width: 1024, height: 720 } });
  await page.goto(url);
  await ready(page);
  const choose = async (target) => {
    await go(page, target);
    await button(page, "菜单（全部功能）").click();
    await page.getByText("数据", { exact: true }).first().hover();
    await page.getByText("数据验证 / 下拉列表", { exact: true }).click();
    await button(page, "引用数据").click();
    await button(page, "框选选项来源").click();
    await page.getByLabel("从命名区域选择").selectOption("阶段");
    assert.equal(await page.getByLabel("选项来源工作表").inputValue(), "src");
  };
  await choose("D2:D5");
  const area = page.getByLabel("选项区域"), rule = async () => (await read()).sheets[0].validations;
  assert.equal(await area.inputValue(), "A2:A3");
  await button(page, "引用选区").click();
  assert.equal(await page.getByLabel("选项引用范围").inputValue(), "阶段");
  await write(() => button(page, "确定").click());
  assert.equal((await rule())[0].rule.source, "阶段");
  assert.deepEqual((await rule())[0].rule.options.map((o) => o.value), ["进行中", "已完成"]);
  await write(async () => {
    const changed = await context.request.post(endpoint, { data: { ops: [
      { type: "nameRange", action: "update", sheet: "src", name: "阶段", range: "B2:B3" },
    ] } });
    assert.ok(changed.ok());
  });
  assert.deepEqual((await rule())[0].rule.options.map((o) => o.value), ["待评审", "试运行"]);
  await page.emulateMedia({ colorScheme: "dark" });
  await choose("E2:E5");
  assert.equal(await area.inputValue(), "B2:B3");
  await area.fill("A2:A3");
  assert.equal(await page.getByLabel("从命名区域选择").inputValue(), "");
  await button(page, "引用选区").click();
  assert.match(await page.getByLabel("选项引用范围").inputValue(), /项目状态.*!A2:A3/);
  await write(() => button(page, "确定").click());
  assert.deepEqual((await rule())[1].rule.options.map((o) => o.value), ["进行中", "已完成"]);
});

test("公式格插入定位链接不改公式，可跨表框选、跳转、移除和撤销", async (t) => {
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells: { A1: "金额", A2: "=B2*2", B2: 12, A3: 43000 }, styles: { A3: { nf: "yyyy-mm-dd" } } },
    { type: "addSheet", id: "other", name: "门店' A" },
    { type: "setCells", sheet: "other", cells: { B6: "一店", B7: "二店", C6: 14, C7: 21 } },
  ], { viewport: { width: 1260, height: 720 } });
  await page.goto(url);
  await ready(page);
  await go(page, "A2");
  await page.keyboard.press("ControlOrMeta+k");
  await button(page, "链接到单元格").click();
  await page.getByLabel("链接目标工作表").selectOption("other");
  await button(page, "框选链接位置").click();
  await page.getByLabel("链接选区").fill("B6:C7");
  await button(page, "使用选区").click();
  assert.equal(await page.getByLabel("目标单元格范围").inputValue(), "B6:C7");
  await write(() => button(page, "确定").click());
  const updated = (await read()).sheets[0];
  assert.equal(updated.cells.A2, "=B2*2");
  assert.equal(updated.styles.A2.link, "#sheet=other&range=B6%3AC7");
  const card = page.locator(".link-card");
  await card.getByRole("link", { name: "门店' A!B6:C7" }).waitFor();
  await card.getByRole("link").click();
  await page.getByRole("tab", { name: "门店' A", selected: true }).waitFor();
  assert.equal(await page.locator(".name-box").inputValue(), "B6:C7");
  await go(page, "Sheet1!A2");
  await write(() => button(card, "移除链接").click());
  assert.equal((await read()).sheets[0].cells.A2, "=B2*2");
  assert.equal((await read()).sheets[0].styles.A2?.link, undefined);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  await button(card, "编辑链接").click();
  assert.equal(await page.getByLabel("目标单元格范围").inputValue(), "B6:C7");
  await page.getByLabel("链接文字").fill("总销售");
  await button(page, "确定").click();
  await button(page, "取消").click();
  assert.equal((await read()).sheets[0].cells.A2, "=B2*2");
  await button(page, "确定").click();
  await write(() => button(page, "替换为文字").click());
  assert.equal((await read()).sheets[0].cells.A2, "总销售");
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.equal((await read()).sheets[0].cells.A2, "=B2*2");
  await go(page, "A3");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByLabel("链接地址").fill("https://example.org/demo?target=web&sheet=other");
  await write(() => button(page, "确定").click());
  const savedDate = (await read()).sheets[0];
  assert.equal(savedDate.cells.A3, 43000);
  assert.equal(savedDate.styles.A3.nf, "yyyy-mm-dd");
  assert.equal(await card.locator("a").getAttribute("href"), savedDate.styles.A3.link);
});

test("手机插入命名位置，在窄屏边缘打开链接卡片，工作表改名后按实时指向跳转", async (t) => {
  const { page, url, read, write, endpoint } = await fixture(t, { layout: "phone" }, [
    { type: "addSheet", id: "q1", name: "销售 1" },
    { type: "nameRange", action: "add", sheet: "q1", name: "本月明细", range: "C4:C5" },
    { type: "setCells", sheet: "q1", cells: { C4: 45, C5: 32, D4: 41, D5: 99 } },
  ], { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "dark" });
  await page.goto(url);
  await ready(page);
  await go(page, "D3");
  await button(page, "插入").tap();
  await page.getByText("链接", { exact: true }).first().tap();
  await button(page, "链接到单元格").tap();
  await page.getByLabel("链接到命名区域").selectOption({ index: 1 });
  await write(() => button(page, "确定").tap());
  const owner = (await read()).sheets[0];
  assert.equal(owner.cells.D3, "本月明细");
  const card = page.locator(".link-card");
  await card.getByText("本月明细 · 销售 1!C4:C5").waitFor();
  assert.ok((await page.request.post(endpoint, { data: { ops: [
    { type: "renameSheet", sheet: "q1", name: "结算页" },
    { type: "nameRange", action: "update", sheet: "q1", name: "本月明细", range: "D4:D5" },
  ] } })).ok());
  await card.getByText("本月明细 · 结算页!D4:D5").waitFor();
  await frames(page);
  const bounds = await card.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
  await card.getByRole("link").tap();
  await page.getByRole("tab", { name: "结算页", selected: true }).waitFor();
  assert.equal(await page.locator(".name-box").inputValue(), "D4:D5");
});

test("粘贴 PAC 选区位置时进入当前应用的目标工作簿，隐藏和失效位置保留原窗口", async (t) => {
  const { context, page, url, read, write } = await fixture(t, {}, [
    { type: "addSheet", id: "restricted", name: "已隐藏" },
    { type: "sheetProps", sheet: "restricted", props: { hidden: true } },
    { type: "setCells", cells: { A3: "不可用", A4: "移除", A5: "过期" }, styles: {
      A3: { link: "#sheet=restricted&range=A1" }, A4: { link: "#sheet=gone" }, A5: { link: "#REF!" }, A6: { nf: "@" },
    } },
  ]);
  const created = await context.request.post(base + "api/workbooks", { data: { title: "利润明细" } });
  const other = await created.json();
  const link = "pac.sheets?target=" + other.id + "&sheet=" + other.sheets[0].id + "&range=C2%3AE5";
  await page.goto(url);
  await ready(page);
  const card = page.locator(".link-card");
  for (const target of ["A3", "A4", "A5"]) {
    await go(page, target);
    await card.getByRole("link").click();
    assert.equal(await page.locator(".name-box").inputValue(), target);
    assert.equal(context.pages().length, 1);
    assert.equal(await card.getByRole("link").getAttribute("href"), null);
    assert.equal(await button(card, "复制链接").isDisabled(), true);
  }
  await go(page, "A6");
  await write(() => paste(page, link));
  assert.equal((await read()).sheets[0].styles.A6?.link, undefined);
  await go(page, "A1");
  await write(() => paste(page, link));
  const stored = (await read()).sheets[0];
  assert.equal(stored.styles.A1.link, link);
  assert.equal(stored.cells.A1, link);
  await card.getByRole("link").focus();
  await page.keyboard.press("Enter");
  await page.waitForURL((u) => u.searchParams.get("target") === other.id);
  await ready(page);
  await page.waitForFunction(() => document.querySelector(".name-box")?.value === "C2:E5");
  assert.equal(context.pages().length, 1);
  await page.goBack();
  await page.waitForURL(url);
  await ready(page);
  await go(page, "C2");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByLabel("链接地址").fill("pac.sheets?target=bad&path=file");
  await button(page, "确定").click();
  await page.getByText(/请输入有效的网页/).waitFor();
  await page.getByLabel("链接地址").fill(link);
  await page.getByLabel("链接文字").fill("=4+7");
  await write(() => button(page, "确定").click());
  const final = (await read()).sheets[0];
  assert.equal(final.cells.C2, "=4+7");
  assert.equal(final.styles.C2.quotePrefix, true);
  assert.equal(final.styles.C2.link, link);
});

test("HYPERLINK 公式可跟随引用跳转，显示标签和数组结果仍可参与计算，移除源地址后禁用", async (t) => {
  const { page, url, read, endpoint } = await fixture(t, {}, [
    { type: "setCells", cells: { A1: "#明细!A3:B4", A2: "https://example.org/order", B1: '=HYPERLINK(A1,"本期订单")',
      B2: '=HYPERLINK(A2,"来源")', B3: '=LEN(B1)', C1: '=HYPERLINK(A1:A2,{"明细";"入口"})', C4: '=HYPERLINK("#清单","转到名单")' } },
    { type: "addSheet", name: "明细", id: "other" },
    { type: "setCells", sheet: "other", cells: { A1: "标题", A3: 21, B4: "客户", D7: "名单" } },
    { type: "nameRange", name: "清单", action: "add", sheet: "other", range: "D7" },
  ]);
  const sheet = (await read()).sheets[0].id;
  await page.goto(url);
  await ready(page);
  const card = page.locator(".link-card");
  await go(page, "B1");
  await card.getByText("明细!A3:B4").waitFor();
  assert.equal(await button(card, "移除链接").count(), 0);
  assert.equal(await button(card, "编辑公式").count(), 1);
  await card.getByRole("link").click();
  assert.equal(await page.locator(".name-box").inputValue(), "A3:B4");
  await go(page, "Sheet1!C2");
  assert.equal(await card.getByRole("link").getAttribute("href"), "https://example.org/order");
  await go(page, "C4");
  await card.getByRole("link").click();
  assert.equal(await page.locator(".name-box").inputValue(), "D7");
  await go(page, "Sheet1!B1");
  assert.ok((await page.request.post(endpoint, { data: { ops: [
    { type: "setCells", sheet, cells: { A1: "#明细!B4" } },
  ] } })).ok());
  await card.getByText("明细!B4").waitFor();
  assert.ok((await page.request.post(endpoint, { data: { ops: [
    { type: "setCells", sheet, cells: { A1: null } },
  ] } })).ok());
  await card.waitFor({ state: "detached" });
  assert.equal((await read()).sheets[0].styles.B1?.link, undefined);
});

test("目标超出当前范围时不能保存，协作修改原格后不覆盖其他人的输入", async (t) => {
  const { page, url, endpoint, read } = await fixture(t, {}, [
    { type: "setCells", cells: { A1: "销售金额" } },
  ]);
  const sheet = (await read()).sheets[0].id;
  await page.goto(url);
  await ready(page);
  await page.keyboard.press("ControlOrMeta+k");
  await button(page, "链接到单元格").click();
  await page.getByLabel("目标单元格范围").fill("B99999");
  await button(page, "确定").click();
  await page.getByText("链接目标超出当前工作表范围").waitFor({ timeout: 3000 });
  assert.equal((await read()).sheets[0].styles.A1?.link, undefined);
  await button(page, "框选链接位置").click();
  assert.equal(await button(page, "使用选区").isDisabled(), true);
  await page.getByLabel("链接选区").fill("C12");
  await button(page, "使用选区").click();
  assert.ok((await page.request.post(endpoint, { data: { ops: [
    { type: "setCells", sheet, cells: { A1: "销售总额" } },
  ] } })).ok());
  await page.waitForFunction(() => document.querySelector(".bar-input textarea")?.value === "销售总额", null, { timeout: 4000 });
  await button(page, "确定").click();
  await page.getByText("原单元格已变化，请重新打开链接面板").waitFor();
  const current = (await read()).sheets[0];
  assert.equal(current.styles.A1?.link, undefined);
  assert.equal(current.cells.A1, "销售总额");
});

test("透视表原表顺序可以切换到字段排序再恢复，新行追加且合计不变", async (t) => {
  const { page, url, read, write } = await fixture(t, {}, [
    { type: "setCells", cells: { A1: "门店", B1: "金额", A2: "北京", B2: 18, A3: "上海", B3: 30, A4: "广州", B4: 10 } },
    { type: "pivot", id: "stores", pivot: { source: { sheet: "Sheet1", range: "A1:B4" }, rows: [0], cols: [], at: "A6",
      values: [{ col: 1, agg: "sum" }], fieldOpts: { 0: { importedOrder: ["上海", "北京"] } } } },
  ], { viewport: { width: 1024, height: 720 }, colorScheme: "dark" });
  await page.goto(url);
  await ready(page);
  const check = async (expected) => {
    const { cells } = (await read()).sheets[0];
    assert.deepEqual([cells.A7, cells.A8, cells.A9, cells.B10], [...expected, 58]);
  };
  const choose = (name) => page.locator('[role="menu"]').getByText(name, { exact: true }).first().click();
  await check(["上海", "北京", "广州"]);
  await button(page, "门店的排序与筛选").click();
  await write(() => choose("按字段升序"));
  await check(["北京", "广州", "上海"]);
  await go(page, "A6");
  await page.keyboard.press("Alt+ArrowDown");
  await write(() => choose("按原表顺序"));
  await check(["上海", "北京", "广州"]);
});

test("PAC 个人列表跨工作簿复用，手动更新与删除不会改动已应用的副本", async (t) => {
  const extraHTTPHeaders = { "x-pac-visitor": JSON.stringify({ kind: "user", id: "list-editor", label: "Sam" }) };
  const rule = { kind: "list", source: "B2:B6", strict: true, multiple: true, help: "可多选",
    options: [{ value: "线下", color: "#339988" }, { value: "线上", color: "#aa3388" }] };
  const source = await fixture(t, {}, [
    { type: "setCells", cells: { A1: "渠道", B1: "选项", B2: "线下", B3: "线上", B4: "线上" } },
    { type: "validation", range: "A2:A6", rule },
  ], { extraHTTPHeaders });
  const a = source.page;
  const initial = (await source.read()).version;
  await a.goto(source.url);
  await ready(a);
  await go(a, "D1");
  await button(a, "下拉列表").click();
  await button(a, "复用已有列表").click();
  const save = async () => {
    await button(a, "存为我的列表").click();
    await a.getByLabel("个人列表名称").fill("常用渠道");
    await button(a.locator(".dialog"), "保存").click();
  };

  await save();
  await a.locator(".toast").filter({ hasText: "已存为我的列表" }).waitFor();
  await save();
  await button(a, "确认更新").waitFor();

  await button(a, "确认更新").click();
  await a.locator(".toast").filter({ hasText: "已更新我的列表" }).waitFor();
  assert.equal((await source.read()).version, initial);

  const { page, url, read, write } = await fixture(t, { layout: "phone" }, [], {
    extraHTTPHeaders, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, colorScheme: "dark",
  });
  const tap = (name) => button(page, name).tap();
  await page.goto(url);
  await ready(page);
  await go(page, "C2:C5");
  await tap("插入");
  await page.getByText("下拉列表", { exact: true }).first().tap();
  await tap("复用已有列表");
  await page.getByRole("radio").waitFor();
  await page.getByLabel("搜索我的列表").fill("线上");

  assert.equal(await page.getByRole("radio").count(), 1);
  await tap("重命名");
  await page.getByLabel("个人列表名称").fill("渠道类型");
  await button(page.locator(".dialog"), "保存").tap();
  await page.getByText("渠道类型", { exact: true }).waitFor();
  await page.setViewportSize({ width: 844, height: 390 });
  await frames(page);

  assert.equal(await page.getByLabel("搜索我的列表").inputValue(), "线上");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await tap("使用列表");
  assert.equal(await page.getByLabel("选项引用范围").count(), 0);
  assert.equal((await read()).sheets[0].validations.length, 0);
  await write(() => tap("确定"));
  const [savedList] = (await read()).sheets[0].validations;
  assert.equal(savedList.range, "C2:C5");
  const { source: _binding, ...fields } = rule;
  assert.deepEqual(savedList.rule, { ...fields, hideArrow: false, noColor: false });
  await button(a, "我的列表").click();
  await a.getByText("渠道类型", { exact: true }).waitFor();
  await button(a, "删除列表").click();
  await button(a.locator(".dialog"), "删除").click();
  await a.getByText("暂无个人列表", { exact: false }).waitFor();
  assert.deepEqual((await read()).sheets[0].validations, [savedList]);
  await write(() => tap("撤销"));
  assert.deepEqual((await read()).sheets[0].validations, []);
});

test("个人列表在浏览期间有改动会提示重新选择，加载失败可重试，取消不改原表", async (t) => {
  const extraHTTPHeaders = { "x-pac-visitor": JSON.stringify({ kind: "user", id: "private-concurrent", label: "Sam" }) };
  const rule = { kind: "list", strict: true, options: [{ value: "已确认", color: "#3370ff" }] };
  const { page, context, url, read } = await fixture(t, {}, [
    { type: "validation", range: "B3", rule },
  ], { extraHTTPHeaders, viewport: { width: 1060, height: 720 } });
  await page.goto(url);
  await ready(page);
  await button(page, "插入").click();
  await page.locator('[role="menu"]').getByText("下拉列表", { exact: true }).first().click();
  await button(page, "复用已有列表").click();
  const dialog = page.locator(".dialog");
  await button(dialog, "存为我的列表").click();
  await dialog.getByLabel("个人列表名称").fill("试用列表");
  await button(dialog, "保存").click();
  await button(dialog, "我的列表").waitFor();
  const mine = base + "api/lists/mine";
  await page.route(mine, (r) => r.fulfill({ status: 503, json: { message: "暂时无法读取我的列表" } }), { times: 1 });
  await button(dialog, "我的列表").click();
  await button(dialog, "重试").click();
  await dialog.getByText("试用列表").waitFor();
  const [original] = (await (await context.request.get(mine)).json()).lists;
  const renamed = await context.request.patch(mine + "/" + original.id, { data: { title: "更新后的列表", version: original.version } });
  assert.equal(renamed.status(), 200);
  await button(dialog, "使用列表").click();
  await page.getByText("个人列表已变化", { exact: false }).waitFor();
  await dialog.getByText("更新后的列表", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual((await read()).sheets[0].validations.map((v) => v.range), ["B3"]);
});

test("历史预览按范围核对并逐格还原，隐藏和保护记录跳过，保留评论及当前格式且可一次撤销", async (t) => {
  const actor = (id) => ({ "x-pac-visitor": JSON.stringify({ kind: "user", id, label: "Sam" }) });
  const { page, url, read, write } = await fixture(t, { template: "project" }, [
    { type: "setCells", cells: { B4: "更改", B5: "同事", B6: "新同事", B7: "筛掉", B9: "新增", H4: "完成验收" }, styles: { B4: { b: true } } },
    { type: "comment", action: "add", cell: "B4", text: "请保留评论" },
    { type: "protect", action: "add", range: "B5", id: "lock", note: "已锁定" },
    { type: "filter", filter: { range: "A1:H7", criteria: { 1: { values: ["筛掉"] } } } },
  ], { extraHTTPHeaders: actor("earlier-editor") });
  await page.setExtraHTTPHeaders(actor("new-editor"));
  const before = (await read()).sheets[0];
  await page.goto(url);
  await ready(page);
  const panel = page.locator(".history-workspace");
  await button(page, "历史记录").click();
  await panel.locator(".revision-entry:not(.current)").first().click();
  await panel.locator(".revision-changes").waitFor();

  assert.ok(await button(panel, "还原此版本").isDisabled());
  await button(panel, "按范围还原内容").click();
  const dialog = page.locator(".dialog:has(.revision-recovery)");
  const input = dialog.getByLabel("还原范围");
  assert.equal(await input.inputValue(), "B4");
  await input.fill("B1:H9");
  await dialog.getByText("跳过 · 受保护").waitFor();
  await dialog.getByText("跳过 · 已隐藏或筛掉").waitFor();
  assert.ok(await dialog.getByLabel("还原 B5").isDisabled());
  assert.ok(await dialog.getByLabel("还原 B9").isDisabled());
  await dialog.getByLabel("历史为空白时清空").check();
  await dialog.getByLabel("还原 H4").uncheck();
  await button(dialog, "还原 3 格").waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await frames(page);

  assert.equal(await input.inputValue(), "B1:H9");
  assert.ok(!await dialog.getByLabel("还原 H4").isChecked());
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await write(() => button(dialog, "还原 3 格").click());
  await panel.waitFor({ state: "detached" });
  const restored = (await read()).sheets[0];
  assert.equal(restored.cells.B4, "王五");
  assert.equal(restored.cells.B6, "钱七");
  assert.equal(restored.cells.B9, undefined);
  assert.deepEqual([restored.cells.B5, restored.cells.B7, restored.cells.H4], ["同事", "筛掉", "完成验收"]);
  assert.deepEqual(restored.styles, before.styles);
  assert.deepEqual(restored.comments, before.comments);
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.deepEqual((await read()).sheets[0].cells, before.cells);
});

test("局部还原预览中收到协作者的更改后停止提交，按 Esc 回到历史并重新核对", async (t) => {
  const { page, url, endpoint, read } = await fixture(t, { template: "project" }, [
    { type: "setCells", cells: { B4: "试算" } },
  ]);
  const sheet = (await read()).sheets[0].id;
  await page.goto(url);
  await ready(page);
  const panel = page.locator(".history-workspace");
  await button(page, "历史记录").click();
  await panel.locator(".revision-entry:not(.current)").first().click();
  await button(panel, "按范围还原内容").click();
  const dialog = page.locator(".dialog:has(.revision-recovery)");
  await button(dialog, "还原 1 格").waitFor();
  assert.ok((await page.request.post(endpoint, { data: { ops: [{ type: "setCells", sheet, cells: { B4: "最新" } }] } })).ok());
  await dialog.getByText("表格已更新，请重新核对后再还原").waitFor();
  assert.ok(await button(dialog, "还原 1 格").isDisabled());
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await button(panel, "重新核对").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });

  await button(panel, "按范围还原内容").click();
  await dialog.getByText("最新", { exact: true }).waitFor();
  await button(dialog, "取消").click();
  assert.equal((await read()).sheets[0].cells.B4, "最新");
});

test("从源表对比命名版本，按名称检索后局部取回，命名版本和只读链接不受影响", async (t) => {
  const { page, context, url, endpoint, read, write } = await fixture(t, { template: "project" });
  const path = endpoint.slice(0, -4) + "/versions";
  await page.goto(url);
  await ready(page);
  await go(page, "B4");
  await button(page, "更多").click();
  await page.getByText("另存为版本", { exact: true }).click();
  await page.getByLabel("版本名称").fill("交付前");
  await button(page, "确定").click();
  const link = page.getByRole("link", { name: "查看版本 交付前" });
  await link.waitFor();
  const viewer = await context.newPage();
  await viewer.goto(new URL(await link.getAttribute("href"), url).href);
  await ready(viewer);
  assert.equal(await button(viewer, "按范围还原内容").count(), 0);
  const sheet = (await read()).sheets[0].id;
  const other = await context.newPage();
  await other.goto(url);
  await ready(other);
  assert.ok((await other.request.post(endpoint, { data: { ops: [
    { type: "setCells", sheet, cells: { B4: "临时调整", H4: "保留新备注" } },
  ] } })).ok());
  await page.waitForFunction(() => document.querySelector(".bar-input textarea")?.value === "临时调整");
  await button(page, "版本操作 交付前").click();
  await page.locator(".popover").getByText("与当前版本对比", { exact: true }).click();
  const panel = page.locator(".history-workspace");
  await panel.locator(".revision-summary").filter({ hasText: "2 个单元格不同" }).waitFor();
  assert.equal(await button(panel, "还原此版本").count(), 0);
  await panel.locator(".revision-entry").filter({ hasText: "交付前" }).waitFor();

  await button(panel, "自动记录").click();
  await panel.locator(".revision-entry:not(.current)").first().waitFor();
  await button(panel, "已保存版本").click();
  await panel.getByLabel("搜索历史记录").fill("交付前");
  await panel.locator(".revision-entry").filter({ hasText: "交付前" }).click();
  await button(panel, "按范围还原内容").click();
  const dialog = page.locator(".dialog:has(.revision-recovery)");
  await dialog.getByText("王五").waitFor();
  const [savedVersion] = (await (await context.request.get(path)).json()).versions;
  const archive = path + "/" + savedVersion.id;
  const rename = await other.request.patch(archive, { data: { name: "交付终稿", expectedRevision: savedVersion.revision } });
  assert.ok(rename.ok());
  await dialog.waitFor({ state: "detached" });
  await panel.getByText("版本已变化或无法读取", { exact: false }).waitFor();
  assert.equal((await read()).sheets[0].cells.B4, "临时调整");
  await button(panel, "重新选择").click();
  const search = panel.getByLabel("搜索历史记录");
  assert.equal(await search.inputValue(), "");
  await search.fill("交付终稿");
  const meta = archive + "/meta";
  const verified = page.waitForResponse((r) => r.url() === meta && r.ok());
  await panel.locator(".revision-entry").filter({ hasText: "交付终稿" }).click();
  await verified;
  await button(panel, "按范围还原内容").click();

  await page.route(meta, (route) => route.abort(), { times: 1 });
  await button(dialog, "还原 1 格").click();
  await dialog.getByText(/无法核对已保存版本/).waitFor();
  assert.equal((await read()).sheets[0].cells.B4, "临时调整");
  assert.ok(await dialog.getByLabel("还原 B4").isChecked());

  // 核对未结束时取消，即使稍后收到响应也不能写入。
  let finish;
  const paused = new Promise((resolve) => { finish = resolve; });
  await page.route(meta, async (route) => { await paused; await route.continue().catch(() => {}); }, { times: 1 });
  await Promise.all([page.waitForRequest(meta), button(dialog, "还原 1 格").click()]);
  await button(dialog, "取消").click();
  finish();
  await dialog.waitFor({ state: "detached" });
  await button(panel, "按范围还原内容").click();
  const ops = await write(() => button(dialog, "还原 1 格").click());
  assert.equal(ops.length, 1);
  assert.deepEqual(ops[0].cells, { B4: "王五" });
  const live = (await read()).sheets[0];
  assert.deepEqual([live.cells.B4, live.cells.H4], ["王五", "保留新备注"]);
  const frozen = (await (await context.request.get(archive)).json()).sheets[0];
  assert.deepEqual([frozen.cells.B4, frozen.cells.H4], ["王五", "表格编辑器"]);
  await viewer.locator(".version-banner").filter({ hasText: "交付终稿" }).waitFor();
  await write(() => page.keyboard.press("ControlOrMeta+z"));
  assert.equal((await read()).sheets[0].cells.B4, "临时调整");
});

test("默认列宽的提醒分两行显示，宽列显示一行，手动行高不变", async (t) => {
  const me = { kind: "user", id: "stock", label: "Alex" };
  const st = { nf: "yyyy/mm/dd hh:mm", remind: { at: "2099-10-10T12:00:00Z", users: ["Alex"], accounts: [me], on: true } };
  const day = Date.parse(st.remind.at) / 86400000 + 25569;
  const { page, url, read } = await fixture(t, {}, [
    { type: "setCells", cells: { A1: day, B1: day, A2: day }, styles: { A1: st, B1: st, A2: st } },
    { type: "resize", axis: "col", indices: [1], size: 180 },
    { type: "resize", axis: "row", indices: [1], size: 24 },
  ], { extraHTTPHeaders: { "x-pac-visitor": JSON.stringify(me) } });
  await page.addInitScript(() => {
    const draw = CanvasRenderingContext2D.prototype.fillText;
    window.paint = new Set();
    CanvasRenderingContext2D.prototype.fillText = function (s, ...args) {
      if (typeof s === "string" && (s.includes("2099") || s === "12:00" || /^#+$/.test(s))) window.paint.add(s);
      return draw.call(this, s, ...args);
    };
  });
  await page.goto(url);
  await ready(page);
  await frames(page);

  const labels = await page.evaluate(() => [...window.paint]);
  assert.ok(labels.includes("2099/10/10") && labels.includes("12:00"), JSON.stringify(labels));
  assert.ok(labels.includes("2099/10/10 12:00"));
  assert.ok(labels.some((s) => /^#+$/.test(s)));
  const sheet = (await read()).sheets[0];
  assert.equal(sheet.rowHeights[1], 24);
  assert.equal(sheet.rowHeights[0], undefined);
  assert.equal(sheet.colWidths[0], undefined);
});

test("手机深色模式从已到期提醒回到单元格，旋转屏幕后可以取消编辑", async (t) => {
  const me = { kind: "user", id: "me", label: "Lee" };
  const st = { nf: "yyyy/mm/dd hh:mm", remind: { at: "2025-01-01T02:00:00Z", users: ["Lee"], accounts: [me],
    note: "检查未发送的订单", on: true, sentAt: "2025-01-01T02:00:01Z" } };
  const { page, url, read } = await fixture(t, {}, [{ type: "setCells", cells: { B3: 45658 + 2 / 24 }, styles: { B3: st } }],
    { hasTouch: true, isMobile: true, colorScheme: "dark", viewport: { width: 375, height: 700 },
      extraHTTPHeaders: { "x-pac-visitor": JSON.stringify(me) } });
  const original = await read();
  await page.goto(url);
  await ready(page);
  const panel = page.locator(".reminder-panel");
  const open = async () => {
    await button(page, "更多").tap();
    await page.getByRole("menuitem", { name: "我的提醒" }).tap();
    await panel.getByText("检查未发送的订单").waitFor();
  };
  await open();

  await panel.getByText("检查未发送的订单").tap();
  await panel.waitFor({ state: "detached" });
  assert.equal(await page.locator(".name-box").inputValue(), "B3");
  await open();
  await button(panel, "设置 B3 的日期提醒").tap();
  const date = page.locator("#remind-at");
  await date.waitFor();
  await page.locator(".dialog textarea").fill("仍在编辑的内容");
  await page.setViewportSize({ width: 700, height: 375 });
  await frames(page);

  assert.equal(await page.locator(".dialog textarea").inputValue(), "仍在编辑的内容");
  const dialog = page.locator(".dialog:has(.remind-toggle)");
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().bottom <= window.innerHeight));
  await button(dialog, "取消").tap();
  await date.waitFor({ state: "detached" });
  assert.equal((await read()).version, original.version);
});

test("同名提醒人逐个选择，跨时区改备注和关闭提醒不更改日期，超长内容不写入", async (t) => {
  const as = (id) => ({ "x-pac-visitor": JSON.stringify({ kind: "user", label: "Alex", id }) });
  const { page, url, read, write } = await fixture(t, {}, [], { extraHTTPHeaders: as("first"), timezoneId: "Asia/Shanghai" });
  await page.setExtraHTTPHeaders(as("second"));
  await page.goto(url);
  await ready(page);
  await go(page, "B2");
  const open = async () => {
    await button(page, "插入").click();
    await page.locator(".popover").getByText("日期提醒", { exact: true }).click();
    await page.locator("#remind-at").waitFor();
  };
  const dialog = page.locator(".dialog:has(.remind-toggle)");
  await open();
  await page.locator("#remind-at").fill("2099-03-12T13:27");
  await page.locator("#remind-name").fill("Alex");
  await button(dialog, "Alex · 用户 · first").click();
  assert.equal(await dialog.locator(".remind-users .chip").count(), 2);
  const note = dialog.locator("textarea");
  await note.fill("人".repeat(1001));
  await dialog.getByRole("alert").waitFor();
  assert.ok(await button(dialog, "确定").isDisabled());
  await note.fill("核对含税价格");

  await write(() => button(dialog, "确定").click());
  const first = (await read()).sheets[0], before = first.styles.B2.remind;
  assert.deepEqual(before.users, ["Alex"]);
  assert.deepEqual(before.accounts.map((v) => v.id).sort(), ["first", "second"]);
  assert.ok(before.id);
  assert.equal(before.at, "2099-03-12T05:27:00.000Z");
  const west = await newPage(t, { extraHTTPHeaders: as("first"), timezoneId: "America/New_York" });
  const other = west.page;
  await other.goto(url);
  await ready(other);
  await go(other, "B2");
  const edit = async () => {
    await button(other, "插入").click();
    await other.locator(".popover").getByText("日期提醒", { exact: true }).click();
    await other.locator("#remind-at").waitFor();
  };
  const confirm = async () => {
    await Promise.all([
      other.waitForResponse((r) => r.url().endsWith("/ops") && r.ok()),
      button(other.locator(".dialog:has(.remind-toggle)"), "确定").click(),
    ]);
    await saved(other);
  };
  await edit();
  assert.notEqual(await other.locator("#remind-at").inputValue(), "2099-03-12T13:27");
  await button(other, "移除提醒人 Alex · 用户 · second").click();
  await other.locator(".dialog textarea").fill("改了备注");
  await confirm();
  const edited = (await read()).sheets[0];
  assert.equal(edited.cells.B2, first.cells.B2);
  assert.equal(edited.styles.B2.remind.at, before.at);
  assert.equal(edited.styles.B2.remind.id, before.id);
  assert.deepEqual(edited.styles.B2.remind.accounts.map((v) => v.id), ["first"]);
  assert.equal(edited.styles.B2.remind.note, "改了备注");
  await edit();
  await other.locator(".remind-toggle input").uncheck();
  await confirm();
  const off = (await read()).sheets[0];
  assert.equal(off.cells.B2, first.cells.B2);
  assert.equal(off.styles.B2.remind, undefined);
});

test("德语表格按启动语言显示选区统计和提醒日期，不改变工作簿数值", async (t) => {
  const me = { kind: "user", id: "north", label: "Alex" };
  const at = "2099-10-12T12:34:00Z";
  const cells = { A1: 1234, A2: 0.5, B1: Date.parse(at) / 86400000 + 25569 };
  const { page, url, read } = await fixture(t, {}, [{
    type: "setCells", cells,
    styles: { B1: { nf: "yyyy/mm/dd hh:mm", remind: { id: "r1", at, users: ["Alex"], on: true, accounts: [me] } } },
  }], {
    locale: "en-US", timezoneId: "UTC", extraHTTPHeaders: { "x-pac-visitor": JSON.stringify(me) },
  });
  const before = await read();
  await page.goto(url + "&pac_lang=de-AT");
  await ready(page);
  await go(page, "A1:A2");
  await button(page, "Mehr").click();
  await page.getByRole("menuitem", { name: "Meine Erinnerungen" }).click();
  const time = page.locator(".reminder-row time");
  const when = await time.innerText();
  assert.equal(await time.getAttribute("datetime"), at);
  assert.deepEqual([await page.locator(".stats b").first().innerText(), when], [
    "1.234,5",
    new Intl.DateTimeFormat("de", {
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
      timeZone: "UTC", hourCycle: "h23",
    }).format(new Date(at)),
  ]);
  const after = await read();
  assert.equal(after.version, before.version);
  assert.deepEqual(after.sheets[0].cells, before.sheets[0].cells);
});

test("我的提醒仅显示当前账号，切换已到期、跨表定位和协作插行不改筛选，支持键盘翻页", async (t) => {
  const me = { kind: "user", id: "north", label: "Alex" };
  const rule = (id, note, account = me) => ({ nf: "yyyy/mm/dd hh:mm",
    remind: { id, note, at: "2099-10-10T12:00:00Z", users: ["Alex"], on: true, accounts: [account] } });
  const cells = {}, styles = {};
  for (let i = 1; i <= 26; i++) {
    cells["D" + i] = Date.parse("2099-10-10T12:00:00Z") / 86400000 + 25569;
    styles["D" + i] = rule("r" + i, "检查仓位 " + i);
  }
  const old = rule("rOld", "错过的盘点");
  old.remind.at = "2025-01-01T02:00:00Z";
  old.remind.sentAt = "2025-01-01T02:00:15Z";
  const { page, url, read, context, endpoint } = await fixture(t, {}, [
    { type: "setCells", cells: { A1: 45658.4, A2: 65028.5, A3: 65028.5 },
      styles: { A1: old, A2: rule("else", "另一位 Alex 的提醒", { ...me, id: "south" }), A3: rule("hide", "隐藏的任务") } },
    { type: "hide", axis: "row", indices: [2] },
    { type: "addSheet", id: "stock", name: "分区库存" },
    { type: "setCells", sheet: "stock", cells, styles },
  ], { extraHTTPHeaders: { "x-pac-visitor": JSON.stringify(me) } });
  const before = await read();
  await page.goto(url);
  await ready(page);
  await button(page, "更多").click();
  await page.getByRole("menuitem", { name: "我的提醒" }).click();
  const panel = page.locator(".reminder-panel"), rows = panel.locator(".reminder-row");
  await button(panel, "待提醒 27").waitFor();
  assert.equal(await rows.count(), 24);
  await panel.locator(".reminder-rows[data-below]").waitFor();
  await rows.last().scrollIntoViewIfNeeded();
  await panel.locator(".reminder-rows[data-above]").waitFor();
  assert.equal(await panel.getByText("另一位 Alex 的提醒").count(), 0);
  await rows.first().click();
  await page.getByText("目标行列已隐藏或被筛选，请先显示该单元格").waitFor();
  assert.equal(await page.locator(".name-box").inputValue(), "A1");
  await button(panel, "下一页").click();
  assert.equal(await rows.count(), 3);
  await rows.first().focus();
  await page.keyboard.press("ArrowDown");
  assert.ok(await rows.nth(1).evaluate((row) => row === document.activeElement));
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".name-box").value === "D25");
  await page.mouse.move(50, 50);
  assert.equal(await rows.nth(1).getAttribute("aria-current"), "location");
  await button(panel, "已到期 1").click();
  await panel.getByText("错过的盘点").click();
  await page.waitForFunction(() => document.querySelector(".name-box").value === "A1");
  await button(panel, "待提醒 27").click();
  const search = panel.getByLabel("搜索我的提醒");
  await search.fill("仓位 26");
  assert.equal(await rows.count(), 1);
  assert.equal((await read()).version, before.version);
  const response = await context.request.post(endpoint, { data: { ops: [{ type: "insertRows", sheet: "stock", index: 0, count: 2 }] } });
  assert.ok(response.ok());
  await rows.filter({ hasText: "D28" }).waitFor();
  await rows.first().click();
  await page.waitForFunction(() => document.querySelector(".name-box").value === "D28");
  await search.fill("分区库存");

  await page.emulateMedia({ colorScheme: "dark" });

  assert.equal((await read()).version, before.version + 1);
});

test("到期通知仅送给指定同名账号，收到后再插行仍能定位到移动后的提醒", async (t) => {
  const as = (id) => ({ "x-pac-visitor": JSON.stringify({ id, kind: "user", label: "Jules" }) });
  const { page, url, context, endpoint, read } = await fixture(t, {}, [], { extraHTTPHeaders: as("user-one") });
  const { page: other } = await newPage(t, { extraHTTPHeaders: as("user-two") });
  await Promise.all([page, other].map(async (p) => {
    await p.addInitScript(() => {
      window.reminders = [];
      window.EventSource = class extends EventSource {
        constructor(...args) {
          super(...args);
          this.addEventListener("reminder", (evt) => window.reminders.push(JSON.parse(evt.data)));
        }
      };
    });
    await openRevalidated(p, url, endpoint.slice(0, -4));
  }));
  const { sheets: [sheet] } = await read();
  const apply = async (ops) => {
    const req = await context.request.post(endpoint, { data: { ops: ops.map((op) => ({ ...op, sheet: sheet.id })) } });
    assert.equal(req.status(), 200);
  };
  const at = new Date(Date.now() - 2000).toISOString();
  const remind = { at, id: "realtest", users: ["Jules"], accounts: [{ kind: "user", id: "user-one", label: "Jules" }],
    note: "复核出库单", on: true };
  await apply([{ type: "setCells", cells: { C4: Date.parse(at) / 86400000 + 25569 }, styles: { C4: { nf: "yyyy/mm/dd hh:mm", remind } } }]);
  // 独立服务每 20 秒扫描一次到期提醒。
  await page.getByText(/日期提醒.*复核出库单/).first().waitFor({ timeout: 45000 });
  const seen = await page.evaluate(() => window.reminders);
  assert.deepEqual(seen.map((x) => [x.id, x.cell]), [["realtest", "C4"]]);
  assert.ok((await read()).sheets[0].styles.C4.remind.sentAt);
  await apply([{ type: "insertRows", index: 0, count: 3 }, { type: "setCells", cells: { A1: "已移到 C7" } }]);
  await page.waitForFunction(() => document.querySelector(".bar-input textarea").value === "已移到 C7");
  await button(page, "查看").click();
  await page.waitForFunction(() => document.querySelector(".name-box").value === "C7");
  assert.deepEqual(await other.evaluate(() => window.reminders), []);
});

test("XLOOKUP 按当前参数提示，多个查找键取回跨表结果，协作更新后仍可定位源公式", async (t) => {
  const { page, read, write, endpoint, url } = await fixture(t, {}, [
    { type: "setCells", cells: {
      A1: 33, A2: 44, A3: 11, E2: '=XLOOKUP(A2,A1:A3,A1:A2,"无")', E3: "=XMATCH(A2,A1:A3,0,0)",
    } },
    { type: "addSheet", id: "price", name: "报价,明细" },
    { type: "setCells", sheet: "price", cells: {
      A1: 11, A2: 22, A3: 33, B1: "铅笔", B2: "水笔", B3: "圆珠笔", C1: 2, C2: 3, C3: 4,
    } },
  ]);
  await page.goto(url);
  await ready(page);
  const hint = page.locator(".formula-hint");
  await go(page, "E2");
  assert.match(await hint.innerText(), /行数需要一致/);
  await go(page, "E3");
  assert.match(await hint.innerText(), /搜索模式.*升序/);
  await go(page, "B1");
  const input = bar(page);
  await input.focus();
  const arg = page.locator(".bar-input .fx-syntax .cur");
  const desc = page.locator(".bar-input .fx-hint-desc");
  await input.fill('=XLOOKUP(22,{11,22,33},{"铅笔","水笔","圆珠笔"},"空,值",');
  assert.match(await arg.innerText(), /匹配模式/);
  assert.match(await desc.innerText(), /通配符/);
  const formula = `=XLOOKUP(A1:A3,'报价,明细'!A1:A3,'报价,明细'!B1:C3,"缺货",0,2)`;
  await input.fill(formula.slice(0, -2));
  assert.match(await arg.innerText(), /搜索模式/);
  assert.match(await desc.innerText(), /二分查找/);
  await input.fill(formula);
  await write(() => input.press("Enter"));
  assert.equal((await read()).sheets[0].cells.B1, formula);
  await go(page, "B1");
  await button(page, "数组 B1:C3").click();
  await go(page, "C2");
  assert.equal(await input.inputValue(), "缺货");
  assert.ok(!await input.isEditable());
  await go(page, "C3");
  assert.equal(await input.inputValue(), "2");
  assert.ok((await page.request.post(endpoint, { data: { ops: [
    { type: "setCells", sheet: "price", cells: { C1: 27 } },
  ] } })).ok());
  await page.waitForFunction(() => document.querySelector(".bar-input textarea")?.value === "27");
  await button(page, "来自 B1").click();
  assert.equal(await input.inputValue(), formula);
  await page.reload();
  await ready(page);
  await go(page, "B3");
  assert.equal(await input.inputValue(), "铅笔");
});

test("窄屏深色填入查找公式时参数说明可见，方向切换后仍能修改并保存", async (t) => {
  const { page, url, write, read } = await fixture(t, { layout: "phone" }, [
    { type: "setCells", cells: { A1: 4, A2: 2, A3: 1, B1: "甲", B2: "乙", B3: "丙" } },
  ], { colorScheme: "dark", hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  await page.goto(url);
  await ready(page);
  await go(page, "C2");
  const input = bar(page);
  await input.tap();
  await input.fill("=XMATCH(2,A1:A3,0,");
  const help = page.locator(".bar-input .fx-hint");
  for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport);
    await frames(page);
    assert.match(await help.innerText(), /二分查找/);
    const box = await help.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= viewport.width + 1 && box.y >= 0 && box.y + box.height <= viewport.height + 1);
  }
  await input.fill("=XMATCH(2,A1:A3,0,-2)");
  await write(() => input.press("Enter"));
  assert.equal((await read()).sheets[0].cells.C2, "=XMATCH(2,A1:A3,0,-2)");
});

test("离页时暂停首页搜索和实时连接，返回或取消离页后只恢复当前搜索", async (t) => {
  const title = "离页测试·春季订单";
  const { page } = await fixture(t, { title });
  const requests = [];
  page.on("request", (request) => requests.push(new URL(request.url())));
  const connections = () => requests.filter((url) => url.pathname === "/api/events").length;
  const searches = () => requests.filter((url) => url.pathname === "/api/workbooks").map((url) => url.searchParams.get("q"));
  await page.goto(base);
  const item = page.locator(".file-name").getByText(title, { exact: true });
  await item.waitFor();
  const search = page.getByPlaceholder("搜索表格");
  const initial = connections();
  assert.ok(initial > 0);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    window.dispatchEvent(new Event("pagehide"));
  });
  await search.fill("过期条件");
  await frames(page);
  await search.fill("春季");
  await frames(page);
  assert.equal(searches().some(Boolean), false);
  const resumed = page.waitForRequest((request) => request.url() === base + "api/events");
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  await Promise.all([resumed, item.waitFor()]);
  assert.equal(connections(), initial + 1);
  assert.ok(searches().includes("春季"));
  assert.ok(!searches().includes("过期条件"));

  // 用户在浏览器的离页确认框里选择留下时没有 pagehide 或 pageshow。
  const stay = page.waitForRequest((request) => request.url() === base + "api/events");
  await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  await search.fill("订单");
  await Promise.all([stay, item.waitFor()]);
  assert.equal(connections(), initial + 2);
  assert.ok(searches().includes("订单"));
});

async function importSourceFixture(context, title = "门店 · 跨簿月报") {
  const headers = { "x-pac-visitor": JSON.stringify({ kind: "user", id: "source", label: "owner" }) };
  const list = base + "api/workbooks";
  const source = await (await context.request.post(list, { headers, data: { title } })).json();
  const path = list + "/" + source.id;
  const update = async (...ops) => {
    const { version } = await (await context.request.get(path, { headers })).json();
    const result = await context.request.post(path + "/ops", { headers, data: { ops, expectedVersion: version } });
    assert.equal(result.status(), 200, (await result.text()).slice(0, 260));
  };
  const name = { type: "nameRange", action: "add", name: "销量", sheet: "sales", range: "B3:B4" };
  await update(
    { type: "addSheet", id: "sales", name: "门店' A" },
    { type: "setCells", sheet: "sales", cells: { B3: 23, B4: 41, D58: 72, D59: 96, G4: 15, G5: 32, G6: 77 } },
    name, { ...name, scope: "sales", range: "D58:D59" },
    { type: "addSheet", id: "hidden", name: "临时表" },
    { ...name, sheet: "hidden", name: "不展示" },
    { type: "sheetProps", sheet: "hidden", props: { hidden: true } },
  );
  const pick = async (page) => {
    const search = page.getByRole("combobox", { name: "搜索表格" });
    await search.fill(base + "?pac_target=" + source.id);
    await search.press("Enter");
    const names = page.getByLabel("从命名区域选择");
    await names.waitFor();
    return names;
  };
  return { source, update, name, pick, path };
}

test("跨工作簿引用名称能定位来源，重选时核对源版本，改指向后更新并断开保留结果", async (t) => {
  const { context, page, url, read, write } = await fixture(t, {}, [], { colorScheme: "dark", viewport: { width: 1024, height: 730 } });
  const { source, update, name, pick } = await importSourceFixture(context);
  await page.goto(url);
  await ready(page);
  await go(page, "C5");
  await button(page, "菜单（全部功能）").click();
  await page.getByText("数据", { exact: true }).first().hover();
  await page.getByText("跨表引用", { exact: true }).last().click();
  await button(page, "新建跨表引用").click();
  const names = await pick(page);
  assert.equal(await names.locator("option").count(), 3);
  await names.selectOption("'门店'' A'!销量");
  const range = page.getByLabel("引用范围", { exact: true });
  assert.equal(await range.inputValue(), "D58:D59");
  await names.selectOption("销量");
  assert.equal(await range.inputValue(), "B3:B4");
  assert.equal(await page.getByLabel("源工作表").inputValue(), "sales");
  await range.fill("G4:G5");
  assert.equal(await names.inputValue(), "");
  await names.selectOption("销量");
  await update({ ...name, action: "update", range: "G4:G6" });
  await button(page, "引用数据").click();
  await page.getByText("源表格已更新，请核对范围后再次确认").waitFor();
  assert.equal(await range.inputValue(), "G4:G6");
  assert.equal((await read()).sheets[0].cells.C5, undefined);
  await write(() => button(page, "引用数据").click());
  const formula = `=IMPORTRANGE("${source.id}","销量")`;
  assert.equal((await read()).sheets[0].cells.C5, formula);
  const link = page.getByRole("link", { name: "访问源表格" });
  await link.waitFor();
  const params = () => link.evaluate((a) => Object.fromEntries(new URL(a.href).searchParams));
  assert.equal((await params()).range, "G4:G6");
  assert.equal((await params()).sheet, "sales");
  assert.equal((await params()).target, source.id);
  await update({ ...name, action: "update", range: "B3:B4" });
  await button(page, "更新数据").click();
  await page.waitForFunction(() => new URL(document.querySelector(".import-ref a").href).searchParams.get("range") === "B3:B4");
  await button(page, "更新引用范围").click();
  assert.equal(await names.inputValue(), "销量");
  assert.equal(await range.inputValue(), "B3:B4");
  await button(page, "取消").click();
  await write(() => button(page, "断开引用").click());
  const { cells } = (await read()).sheets[0];
  assert.deepEqual([cells.C5, cells.C6, cells.C7], [23, 41, undefined]);
});

test("跨表引用在确认前及断开前重新核对复制权限，不写入被拒绝的旧数据", async (t) => {
  const extraHTTPHeaders = { "x-pac-visitor": JSON.stringify({ kind: "user", id: "view", label: "reader" }) };
  const { context, page, url, read, write } = await fixture(t, {}, [], { extraHTTPHeaders });
  const { source, update, pick } = await importSourceFixture(context);
  const copy = (value) => update({ type: "settings", settings: { copy: value } });
  await page.goto(url);
  await ready(page);
  await button(page, "菜单（全部功能）").click();
  await page.getByText("数据", { exact: true }).first().hover();
  await page.getByText("跨表引用", { exact: true }).last().click();
  await button(page, "新建跨表引用").click();
  const names = await pick(page);
  await names.selectOption("销量");
  await copy("owner");
  await button(page, "引用数据").click();
  await page.getByRole("alert").filter({ hasText: "源表格仅允许创建者复制数据" }).waitFor();
  assert.equal((await read()).sheets[0].cells.A1, undefined);
  await copy("everyone");
  await button(page, "重试").click();
  await names.selectOption("销量");
  await write(() => button(page, "引用数据").click());
  await page.getByRole("link", { name: "访问源表格" }).waitFor();
  await copy("owner");
  await button(page, "断开引用").click();
  await page.locator(".import-ref .import-error").filter({ hasText: "仅允许创建者复制" }).waitFor();
  assert.equal((await read()).sheets[0].cells.A1, `=IMPORTRANGE("${source.id}","销量")`);
  assert.ok(await button(page, "断开引用").isDisabled());
  await copy("everyone");
  await button(page, "更新数据").click();
  await page.getByRole("link", { name: "访问源表格" }).waitFor();
  await update({ type: "setCells", sheet: "sales", cells: { B3: 999 } });
  await button(page, "断开引用").click();
  await page.getByText("源表格已更新，请核对结果后再断开引用").waitFor();
  assert.equal((await read()).sheets[0].cells.A1, `=IMPORTRANGE("${source.id}","销量")`);
  await write(() => button(page, "断开引用").click());
  assert.equal((await read()).sheets[0].cells.A1, 999);
});

test("窄屏中引用工作簿的局部名称，旋转屏幕保留选区，核对中取消不改公式", async (t) => {
  const { context, page, url, read, write } = await fixture(t, { layout: "phone" }, [], {
    hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 },
  });
  const { source, pick, path } = await importSourceFixture(context);
  await page.goto(url);
  await ready(page);
  const input = bar(page);
  await input.tap();
  await input.fill("=IMPORTRANGE(");
  const open = async () => {
    await button(page, "选择表格").tap();
    const names = await pick(page);
    await names.selectOption("'门店'' A'!销量");
    return names;
  };
  const names = await open();
  for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport);
    await frames(page);
    assert.equal(await names.inputValue(), "'门店'' A'!销量");
    assert.equal(await page.getByLabel("引用范围", { exact: true }).inputValue(), "D58:D59");
    const dialog = page.locator(".dialog:has(.import-source)");
    // 两行都能放下时，旋转后仍应看见 D58 和 D59。表头和默认行高均为 24px。
    assert.ok(await dialog.locator(".grid-scroll").evaluate((el) =>
      el.scrollTop <= 57 * 24 + 1 && el.scrollTop + el.clientHeight >= 60 * 24 - 1));
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    for (const item of [names, button(page, "引用数据")]) {
      const box = await item.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= viewport.width + 1);
    }
  }
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route(path + "/source", async (route) => {
    await gate;
    await route.continue();
  }, { times: 1 });
  const checking = page.waitForRequest(path + "/source");
  try {
    await button(page, "引用数据").tap();
    await checking;
    await button(page, "取消").tap();
  } finally {
    release();
  }
  await frames(page);
  assert.equal(await input.inputValue(), "=IMPORTRANGE(");
  assert.equal((await read()).sheets[0].cells.A1, undefined);
  await open();
  await button(page, "引用数据").tap();
  const formula = `=IMPORTRANGE("${source.id}","'门店'' A'!销量")`;
  await page.waitForFunction((text) => document.querySelector(".bar-input textarea").value === text, formula);
  await write(() => input.press("Enter"));
  assert.equal((await read()).sheets[0].cells.A1, formula);
});

test("跨表搜索回车早于清单返回时按链接精确打开，按名称等结果，改词取消上次选择", async (t) => {
  const { context, page, url } = await fixture(t);
  const title = "跨簿月报回车测试";
  const { source } = await importSourceFixture(context, title);
  await page.goto(url);
  await ready(page);
  await bar(page).fill("=IMPORTRANGE(");
  const search = page.getByRole("combobox", { name: "搜索表格" });
  const names = page.getByLabel("从命名区域选择");
  const list = base + "api/workbooks";
  for (const mode of ["link", "title", "changed"]) {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await page.route(list, async (route) => {
      await gate;
      await route.continue();
    }, { times: 1 });
    try {
      const started = page.waitForRequest(list);
      await button(page, "选择表格").click();
      await started;
      await search.fill(mode === "link" ? "pac.sheets?target=" + source.id : title);
      await search.press("Enter");
      if (mode === "link") {
        await names.waitFor();
      } else {
        assert.equal(await names.count(), 0);
        if (mode === "changed") await search.fill("找不到这份工作簿");
        release();
        if (mode === "changed") {
          await page.getByText("未找到匹配的表格").waitFor();
          assert.equal(await names.count(), 0);
          await search.fill(title);
          await page.getByRole("option", { name: title }).first().waitFor();
          await frames(page);
          assert.equal(await names.count(), 0);
          await search.press("Enter");
        }
        await names.waitFor();
      }
    } finally {
      release();
    }
    await button(page, "取消").click();
    await frames(page);
    assert.equal(await bar(page).inputValue(), "=IMPORTRANGE(");
  }
});
