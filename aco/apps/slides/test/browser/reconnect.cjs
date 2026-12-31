// Run against a test library. The script creates unique documents and moves them to the recycle bin in finally.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require(
  process.env.PAC_SLIDES_PLAYWRIGHT || "playwright-core",
);
const base = (
  process.env.PAC_SLIDES_QA_URL || "http://127.0.0.1:8080/"
).replace(/\/?$/, "/");
const verifyPreview = process.env.PAC_SLIDES_QA_PREVIEW === "1";
const prefix = "PAC 连接验收 " + Date.now();
const created = [];
async function setup(p, suffix) {
  const r = await p.request.post(base + "api/library", {
    data: { title: prefix + suffix, template: "progress" },
  });
  assert.equal(r.status(), 201);
  const doc = await r.json();
  created.push(doc.name);
  return doc.name;
}
const url = (name) => base + "?deck=" + encodeURIComponent(name),
  file = (name) => base + "api/file/" + encodeURIComponent(name);
async function doc(p, name) {
  return (await p.request.get(file(name) + "?text")).json();
}
async function openReady(page, name) {
  await page.goto(url(name));
  await page.locator("#editor").waitFor({ state: "visible" });
  await page.locator("#loading").waitFor({ state: "hidden", timeout: 120000 });
}
async function inspect(p, name, flag) {
  let d = await doc(p, name);
  assert(d.slides.some((s) => s.fields.includes(flag)));
}
async function until(f, ms = 15000) {
  const start = Date.now();
  while (!(await f())) {
    if (Date.now() - start > ms) throw Error("assertion timed out");
    await new Promise((r) => setTimeout(r, 150));
  }
}
async function cleanup() {
  const c = await chromium.launch({ channel: "chrome" });
  try {
    let p = await c.newPage();
    for (const name of new Set(created)) {
      if (!name.startsWith(prefix)) continue;
      const h = await p.request.head(file(name));
      if (h.ok())
        await p.request.delete(file(name), {
          headers: { "If-Match": h.headers().etag },
        });
    }
  } finally {
    await c.close();
  }
}
async function touch(browser) {
  const p = await browser.newPage({
    viewport: { width: 320, height: 500 },
    hasTouch: true,
    isMobile: true,
  });
  const name = await setup(p, "触屏长文件名与输入法验收");
  await openReady(p, name);
  const button = (name) => p.getByRole("button", { name, exact: true });
  assert(await p.locator(".light-editor").isVisible());
  assert(
    await p
      .locator(".light-tools")
      .evaluate((e) => e.scrollWidth <= e.clientWidth),
  );
  assert(
    await p.locator("#state").evaluate((e) => e.scrollWidth <= e.clientWidth),
  );
  const before = await p.locator(".light-fields textarea").count();
  await button("插入").tap();
  await button("文本框").tap();
  const last = p.locator(".light-fields textarea").last();
  const input = await last.elementHandle();
  // Type through an in-flight autosave, then rotate with the keyboard still open.
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await p.route("**/api/file/**", async (route) => {
    if (route.request().method() === "PATCH") await gate;
    await route.continue();
  });
  const firstSave = p.waitForRequest((r) => r.method() === "PATCH");
  const text = "输入法保留最后一次编辑";
  await last.fill("输入法");
  await firstSave;
  await last.fill(text);
  release();
  await p.setViewportSize({ width: 782, height: 128 });
  await p.waitForFunction(
    () => document.getElementById("state").textContent === "已保存",
  );
  assert(
    await input.evaluate((e) => {
      const rect = e.getBoundingClientRect();
      return (
        document.activeElement === e &&
        e.selectionStart === e.value.length &&
        rect.top >=
          document.querySelector(".editor-bar").getBoundingClientRect()
            .bottom &&
        rect.bottom <= innerHeight
      );
    }),
  );
  const fields = (await doc(p, name)).slides[0].fields;
  assert.equal(fields.length, before + 1);
  assert.equal(fields.at(-1), text);
  await p.setViewportSize({ width: 782, height: 300 });
  await button("添加文本框").tap();
  assert.equal(await p.locator(".light-fields textarea").count(), before + 2);
  await button("完成").tap();
  await button("播放").tap();
  assert(await p.locator(".editor-bar").isHidden());
  const cdp = await p.context().newCDPSession(p);
  for (const [type, x] of [
    ["touchStart", 500],
    ["touchMove", 220],
    ["touchEnd", 0],
  ])
    await cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: x ? [{ x, y: 120 }] : [],
    });
  await p.setViewportSize({ width: 390, height: 740 });
  await button("结束放映").tap();
  assert.match(
    await p.locator(".light-pages [aria-current]").getAttribute("aria-label"),
    /^第 2 页/,
  );
  await p.getByRole("button", { name: /^第 1 页/ }).tap();
  assert.equal(await last.inputValue(), text);
  await p.getByRole("button", { name: /^第 2 页/ }).tap();
  await button("演讲者备注").tap();
  const notes = "第二页演讲备注";
  await p.getByRole("dialog").locator("textarea").fill(notes);
  await button("完成").tap();
  await p.getByText(notes, { exact: true }).waitFor();
  await button("更改版式").tap();
  assert.equal(await p.locator(".ppt-layouts button").count(), 9);
  await button("两栏内容").tap();
  await button("完成").tap();
  await p.locator(".ppt-sheet").waitFor({ state: "hidden" });
  await p.reload();
  await p.getByRole("button", { name: /^第 2 页/ }).tap();
  await p.getByText(notes, { exact: true }).waitFor();
  await button("更改版式").tap();
  assert.equal(await button("两栏内容").getAttribute("aria-pressed"), "true");
  await button("关闭").tap();
  const old = await p.locator(".light-editor").elementHandle();
  await button("更多操作").tap();
  await p
    .getByRole("dialog")
    .getByRole("button", { name: "完整画布", exact: true })
    .tap();
  // A software-only client falls back to the same slide in the light editor.
  await until(async () => !(await old.evaluate((el) => el.isConnected)));
  await p.locator(".light-editor").waitFor();
  assert.match(
    await p.locator(".light-pages [aria-current]").getAttribute("aria-label"),
    /^第 2 页/,
  );
  await p.close();
  // An iPad's narrow split view must not claim the host's mobile navigation.
  const tablet = await browser.newPage({
    viewport: { width: 430, height: 740 },
    screen: { width: 1024, height: 768 },
    isMobile: true,
    hasTouch: true,
  });
  await tablet.goto(base);
  await tablet.locator("#library").waitFor();
  assert.equal(await tablet.locator("html[data-phone]").count(), 0);
  await tablet.close();
  console.log(
    "phone toolbar, keyboard resize, autosave, swipe presentation and iPad split view OK",
  );
}
async function phoneCanvas(browser) {
  const p = await browser.newPage({
    viewport: { width: 400, height: 745 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    const n = await setup(p, "触屏画布");
    await openReady(p, n);
    const button = (name) => p.getByRole("button", { name, exact: true });
    await p.getByRole("button", { name: /^第 2 页/ }).tap();
    await button("更多操作").tap();
    await p
      .getByRole("dialog")
      .getByRole("button", { name: "完整画布", exact: true })
      .tap();
    await button("画布").waitFor({ timeout: 90000 });
    const frame = p.frames().find((item) => item.url().includes("/engine/"));
    const slide = () =>
      frame.evaluate(async () => (await deckcraft.docInspect()).selection.slide);
    const visibleWidth = () =>
      frame.evaluate(async () => (await deckcraft.uiInspect()).slideRect[2]);
    assert.equal(await slide(), 1);
    await until(async () => (await visibleWidth()) >= 300);
    await button("工具与缩略图").tap();
    assert.equal((await p.locator("#surface iframe").boundingBox()).x, 0);
    await button("画布").tap();
    await until(async () => (await p.locator("#surface iframe").boundingBox()).x < 0);
    await button("下一页").tap();
    await until(async () => (await slide()) === 2);
    // Account for the host PAC window's 44 px title bar.
    await p.setViewportSize({ width: 844, height: 346 });
    await until(async () =>
      frame.evaluate(async () => {
        const { canvasRect, slideRect } = await deckcraft.uiInspect();
        return canvasRect[2] >= 840 && slideRect[3] >= 155;
      }),
    );
    await button("工具与缩略图").tap();
    assert.equal((await p.locator("#surface iframe").boundingBox()).width, 844);
    await button("画布").tap();
    await p.setViewportSize({ width: 320, height: 568 });
    await button("上一页").tap();
    await until(async () => (await slide()) === 1);
    assert(await p.evaluate(() => document.body.scrollWidth === innerWidth));
    console.log("phone canvas retained the slide across opening, paging and rotation");
  } finally {
    await p.close();
  }
}
async function software() {
  const b = await chromium.launch({
    channel: "chrome",
    args: [
      "--disable-webgl",
      "--disable-webgl2",
      "--disable-webgpu",
      "--disable-gpu",
    ],
  });
  try {
    let ctx = await b.newContext({ viewport: { width: 1024, height: 720 } }),
      p = await ctx.newPage();
    let n = await setup(p, "轻量");
    let libraryAttempts = 0;
    await p.route("**/api/library", (r) =>
      r.request().method() === "GET" && ++libraryAttempts === 1
        ? r.abort("connectionreset")
        : r.continue(),
    );
    await p.goto(url(n));
    await p.locator("#reload-library").waitFor({ state: "visible" });
    let t = Date.now();
    await p.locator("#reload-library").click();
    await p.locator("#editor").waitFor({ state: "visible" });
    await p.locator("#loading").waitFor({ state: "hidden" });
    assert.equal(await p.locator("#doc-name").textContent(), n);
    assert(await p.locator(".light-editor").isVisible());
    console.log("no GPU to editable paragraphs", Date.now() - t, "ms");
    if (verifyPreview) {
      await p
        .locator(".light-page img")
        .waitFor({ state: "visible", timeout: 60000 });
      assert(
        await p
          .locator(".light-page img")
          .evaluate((i) => i.naturalWidth > 500),
      );
      if (process.env.PAC_SLIDES_QA_SCREENSHOTS)
        await p.screenshot({
          path: path.join(
            process.env.PAC_SLIDES_QA_SCREENSHOTS,
            "light-xym.png",
          ),
        });
    }
    await p.emulateMedia({ colorScheme: "dark" });
    await p.emulateMedia({ colorScheme: "light" });
    let e = p.locator(".light-fields textarea").first();
    const flag = "轻量输入 " + Date.now();
    await e.fill(flag);
    await p.locator("#save").click();
    await until(async () => {
      let d = await doc(p, n);
      return d.slides[0].fields[0] === flag;
    });
    await p.getByRole("button", { name: "放映", exact: true }).click();
    await p.keyboard.press("ArrowRight");
    assert.match(await p.locator(".light-tools strong").textContent(), /第 2 /);
    await p.keyboard.press("Escape");
    assert(!(await p.locator(".light-show").count()));
    await p.getByRole("button", { name: "添加文本框" }).click();
    const extra = "新增文本框 " + Date.now();
    await p.locator(".light-fields textarea").last().fill(extra);
    await p.locator("#save").click();
    await until(async () => {
      let d = await doc(p, n);
      return d.slides[1].fields.includes(extra);
    });
    console.log(
      "light edit, appended shape, save and keyboard presentation OK",
    );
    // Retain a real failed update, close the window like a crashed renderer, recover in a fresh page.
    await p.route("**/api/file/**", async (r) => {
      if (r.request().method() === "PATCH") return r.abort("connectionreset");
      return r.continue();
    });
    const original = (await doc(p, n)).slides[1].fields[0];
    const lost = "断线未交付 " + Date.now();
    await p.locator(".light-fields textarea").first().fill(lost);
    await p.locator("#save").click();
    await until(async () =>
      /尚未保存/.test(await p.locator("#state").textContent()),
    );
    await p.waitForFunction(async () => {
      let tx;
      const db = await new Promise((r, j) => {
        const a = indexedDB.open("pac-slides-drafts-v1");
        a.onsuccess = () => r(a.result);
        a.onerror = j;
      });
      let result = await new Promise((r) => {
        tx = db.transaction("drafts").objectStore("drafts").getAll();
        tx.onsuccess = () => r(tx.result);
      });
      db.close();
      return result.some(
        (o) => o.encrypted?.byteLength > 0 && !o.meta && !o.name,
      );
    });
    await p.close();
    p = await ctx.newPage();
    await openReady(p, n);
    await p
      .getByRole("heading", { name: "发现尚未保存的修改" })
      .waitFor({ timeout: 12000 });
    await p.getByRole("button", { name: "另存并打开" }).click();
    await until(async () => (await p.locator("#doc-name").textContent()) !== n);
    const copy = await p.locator("#doc-name").textContent();
    created.push(copy);
    await inspect(p, copy, lost);
    assert.equal((await doc(p, n)).slides[1].fields[0], original);
    console.log(
      "encrypted offline draft survived closing, recovered as a separate PPTX, original intact",
    );
    await touch(b);
  } finally {
    await b.close();
  }
}
// SwiftShader uses page view by default. Keep testing the explicit canvas
// path, including its interrupted asset download and save acknowledgement.
async function openCanvas(p, name) {
  await openReady(p, name);
  if (await p.locator(".light-editor").isVisible()) {
    await p.locator(".light-tools button").last().click();
    await p.locator("#loading").waitFor({ state: "hidden", timeout: 120000 });
  }
}
async function graphics() {
  const b = await chromium.launch({
    channel: "chrome",
    args: [
      "--enable-unsafe-swiftshader",
      "--enable-webgl",
      "--use-gl=angle",
      "--use-angle=swiftshader",
    ],
  });
  try {
    const ctx = await b.newContext({ viewport: { width: 1200, height: 800 } });
    let p = await ctx.newPage();
    const n = await setup(p, "完整");
    let failPart = 0,
      parts = 0;
    await p.route("**/*.wasm.part0.bin", (r) =>
      ++failPart === 1 ? r.abort("connectionreset") : r.continue(),
    );
    await p.route("**/*.wasm.gz", (r) => r.abort("connectionreset"));
    p.on("request", (r) => {
      if (/\.wasm\.part\d+\.bin$/.test(r.url())) parts++;
    });
    await openCanvas(p, n);
    assert.equal(await p.locator(".light-editor").count(), 0);
    assert(parts > 3 && failPart === 2);
    console.log(
      "full canvas opened with the primary archive blocked and a failed fragment resumed;",
      parts,
      "requests including one retry",
    );
    const f = p.frames().find((f) => f.url().includes("/engine/"));
    const before = (await doc(p, n)).slides.length;
    let tries = 0;
    await p.route("**/api/file/**", async (r) => {
      if (r.request().method() === "PUT") {
        tries++;
        if (tries === 1) {
          const saved = await r.fetch();
          assert(saved.ok());
          return r.abort("connectionreset");
        }
      }
      return r.continue();
    });
    await f.evaluate(() => deckcraft.execute("slide.new", {}));
    await p.locator("#save").click();
    await until(
      async () =>
        tries >= 2 && (await p.locator("#state").textContent()) === "已保存",
      45000,
    );
    assert.equal((await doc(p, n)).slides.length, before + 1);
    let history = await (await p.request.get(file(n) + "?history")).json();
    assert.equal(history.length, 1);
    console.log(
      "full canvas replayed a lost save acknowledgement once, with one history entry",
    );
    await p.close();
    p = await ctx.newPage();
    let freshParts = 0;
    p.on("request", (r) => {
      if (/\.wasm/.test(r.url())) freshParts++;
    });
    await openCanvas(p, n);
    assert.equal(await p.locator(".light-editor").count(), 0);
    assert.equal(freshParts, 0);
    console.log(
      "warm reopen loaded the complete canvas without re-downloading any WASM",
    );
    await ctx.close();
    await phoneCanvas(b);
    const c2 = await b.newContext();
    p = await c2.newPage();
    await p.route(/\.wasm(?:\.gz|\.part\d+\.bin)?$/, (r) =>
      r.abort("connectionreset"),
    );
    const start = Date.now();
    await openCanvas(p, n);
    assert(await p.locator(".light-editor").isVisible());
    console.log(
      "all engine transfers unavailable, usable light editor in",
      Date.now() - start,
      "ms",
    );
  } finally {
    await b.close();
  }
}
(async () => {
  try {
    const results = await Promise.allSettled([software(), graphics()]);
    for (const result of results)
      if (result.status === "rejected") throw result.reason;
  } finally {
    await cleanup();
  }
})().catch((e) => {
  console.error(e.stack.replace(/~s\/[\w-]+/g, "~s/[session]").slice(0, 2200));
  process.exitCode = 1;
});
