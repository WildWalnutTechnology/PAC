// PAC_XPRA_WWW points to /usr/share/xpra/www from the app's Debian package.
// Use the real client, menu and keyboard logic. Replace the transport before it initializes.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.PAC_NATIVE_PLAYWRIGHT || "playwright-core");
const source = process.env.PAC_XPRA_WWW || "/usr/share/xpra/www";
const assets = new Set([
  "window.css",
  "chrome.js",
  "i18n.js",
  "launch.js",
  "controls.svg",
  "Montserrat-Latin.woff",
]);
const route = "http://window.test/pac/app/session/";
const screenshot = async (page, name) => {
  if (process.env.PAC_NATIVE_SHOTS)
    await page.screenshot({ path: path.join(process.env.PAC_NATIVE_SHOTS, name + ".png") });
};
async function setup(
  browser,
  width,
  height,
  app = "vlc",
  touch = true,
  screen = { width, height },
  language,
  browserLanguage = "zh-CN",
) {
  const page = await browser.newPage({
    viewport: { width, height },
    screen,
    isMobile: touch,
    hasTouch: touch,
    locale: browserLanguage,
  });
  page.setDefaultTimeout(3000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", async (r) => {
    const url = r.request().url();
    if (!url.startsWith(route)) return r.abort();
    const key = new URL(url).pathname.slice(new URL(route).pathname.length);
    if (key === "") {
      const html = fs
        .readFileSync(path.join(source, "index.html"), "utf8")
        .replace(
          "</head>",
          `<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, interactive-widget=resizes-content">
          <link rel="stylesheet" href="window.css">
          <script>
            window.packets = [];
            window.WebSocket = function(){throw Error("Remote connection attempted")};
            XpraClient.prototype.connect = function(){
              this.connected = true;
              this.topwindow = 1;
              this.remote_file_transfer = true;
              this.on_connection_progress("", "", 100);
              this.send = packet => window.packets.push(packet);
              document.getElementById("screen").insertAdjacentHTML("beforeend",
              '<div class="window desktop"><canvas width="220" height="160"></canvas></div>');
              document.dispatchEvent(new Event("connection-established"));
            };
          </script><script src="launch.js"></script></head>`,
        )
        .replace(
          "</body>",
          app === "everything" ? '<script src="selections.js"></script></body>' : "</body>",
        );
      return r.fulfill({ body: html, contentType: "text/html" });
    }
    if (key === "selections.js")
      return r.fulfill({ body: "", contentType: "application/javascript" });
    const file = path.join(assets.has(key) ? path.resolve(__dirname, "..") : source, key);
    if (!fs.existsSync(file)) return r.fulfill({ status: 404, body: "" });
    await r.fulfill({ path: file });
  });
  const url = new URL(route);
  url.searchParams.set("sharing", "true");
  if (app === "everything") url.searchParams.set("sound", "false");
  if (language) url.searchParams.set("pac_lang", language);
  await page.goto(url.href);
  await page
    .waitForFunction(() => window.client?.connected && document.querySelector("#float_menu[role]"))
    .catch((e) => {
      if (errors.length) throw Error(errors.join("\n"));
      throw e;
    });
  assert.deepEqual(errors, []);
  return { page, errors };
}
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    // Embedding PAC App preferences take precedence over the host browser (zh-CN here).
    const playlists = {
      en: "Playlist", de: "Wiedergabeliste", es: "Lista de reproducción", fr: "Liste de lecture",
      ja: "プレイリスト", ko: "재생 목록", pl: "Lista odtwarzania", "pt-BR": "Lista de reprodução",
      ru: "Плейлист", sv: "Spellista", zh: "播放列表",
    };
    for (const [locale, name] of Object.entries(playlists)) {
      const test = await setup(browser, 390, 740, "vlc", true, undefined, locale);
      assert.equal(await test.page.locator("html").getAttribute("lang"), locale === "zh" ? "zh-Hans" : locale);
      await test.page.getByRole("button", { name, exact: true }).tap();
      await test.page.waitForFunction(() => window.packets.some(p => p[0] === "key-action" && p[2] === "l"));
      assert.deepEqual(test.errors, []);
      await test.page.close();
    }
    for (const [tag, expected] of [["pt-PT", "pt-BR"], ["de_AT", "de"], ["zh-TW", "sv"]]) {
      const test = await setup(browser, 390, 740, "everything", true, undefined, tag, "sv-SE");
      assert.equal(await test.page.locator("html").getAttribute("lang"), expected);
      assert.deepEqual(test.errors, []);
      await test.page.close();
    }
    const { page, errors } = await setup(browser, 430, 782);
    await screenshot(page, "vlc");
    assert.equal(await page.locator(".pac-native-tools button").count(), 5);
    const tap = (name) => page.getByRole("button", { name, exact: true }).tap();
    const more = () => tap("窗口控制");
    const packets = () => page.evaluate(() => window.packets.filter((x) => x[0] === "key-action"));
    const expectKey = async (key, modifiers = []) => {
      await page.waitForFunction(
        () => window.packets.filter((p) => p[0] === "key-action").length >= 2,
      );
      const keys = await packets();
      assert.deepEqual(
        keys.map((x) => x.slice(1, 5)),
        [
          [1, key, true, modifiers],
          [1, key, false, modifiers],
        ],
      );
      await page.evaluate(() => (window.packets = []));
    };
    assert.equal(await page.evaluate(() => document.elementFromPoint(25, 125).tagName), "CANVAS");
    await tap("播放列表");
    await expectKey("l", ["control"]);
    await tap("播放或暂停");
    await expectKey("space");
    await tap("音轨与字幕");
    await screenshot(page, "tracks");
    await tap("切换音轨");
    await expectKey("b");
    await tap("音轨与字幕");
    await tap("显示或隐藏字幕");
    await expectKey("v", ["shift"]);
    await tap("播放速度");
    await screenshot(page, "speed");
    await tap("加快");
    await expectKey("bracketright");
    await tap("播放速度");
    await tap("恢复默认");
    await expectKey("equal");
    await tap("播放速度");
    const header = await page.locator(".pac-native-title").boundingBox();
    await page.mouse.move(190, header.y + 12);
    await page.mouse.down();
    await page.mouse.move(190, header.y + 96);
    await page.mouse.up();
    assert(!(await page.locator(".pac-native-sheet").isVisible()));
    await more();
    await screenshot(page, "controls");
    await tap("打开网络串流");
    await expectKey("n", ["control"]);
    for (const [label, key] of [
      ["打开文件", "o"],
      ["转换与保存", "r"],
    ]) {
      await more();
      await tap(label);
      await expectKey(key, ["control"]);
    }
    await more();
    await tap("屏幕键盘");
    assert.equal(await page.evaluate(() => document.activeElement.id), "pasteboard");
    await more();
    await tap("放大并平移");
    assert.equal(await page.evaluate(() => document.getElementById("screen").clientWidth), 800);
    await screenshot(page, "pan");
    await more();
    await tap("放大并平移");
    assert.equal(await page.evaluate(() => document.getElementById("screen").clientWidth), 430);
    await more();
    await page.locator(".Menu > li > a[data-icon=menu]").tap();
    await page.getByText("会话", { exact: true }).tap();
    await screenshot(page, "session");
    assert(await page.locator("#menu_list .-visible").isVisible());
    await page.getByText("信息", { exact: true }).tap();
    await page.getByText("关于 Xpra", { exact: true }).tap();
    assert(await page.locator("#about").isVisible());
    assert(!(await page.locator(".pac-native-sheet").isVisible()));
    await page.locator("#about").tap();
    await page.evaluate(() => (window.client.server_readonly = true));
    await tap("播放列表");
    await more();
    await tap("屏幕键盘");
    assert.notEqual(await page.evaluate(() => document.activeElement.id), "pasteboard");
    await page.waitForTimeout(60);
    assert.deepEqual(await packets(), []);
    assert.equal(
      await page.evaluate(() => window.packets.filter((x) => x[0] === "button-action").length),
      0,
    );
    assert.deepEqual(errors, []);
    console.log("VLC toolbar, keyboard, media shortcuts, pan, nested menus and read-only mode OK");
    await page.close();

    const files = await setup(browser, 375, 602, "everything");
    const f = files.page;
    const tool = (name) => f.getByRole("button", { name, exact: true }).tap();
    await screenshot(f, "files");
    await tool("屏幕键盘");
    assert.equal(await f.evaluate(() => document.activeElement.id), "pasteboard");
    await tool("屏幕键盘");
    assert.notEqual(await f.evaluate(() => document.activeElement.id), "pasteboard");
    await tool("下次轻点使用右键");
    await f.touchscreen.tap(58, 68);
    await f.touchscreen.tap(66, 74);
    await f.waitForFunction(
      () => window.packets.filter((x) => x[0] === "button-action").length >= 4,
    );
    assert.deepEqual(
      await f.evaluate(() =>
        window.packets.filter((x) => x[0] === "button-action").map((x) => x.slice(2, 5)),
      ),
      [
        [3, true, [58, 68]],
        [3, false, [58, 68]],
        [1, true, [66, 74]],
        [1, false, [66, 74]],
      ],
    );
    const chooser = f.waitForEvent("filechooser");
    await tool("上传文件");
    assert.equal(await (await chooser).element().getAttribute("id"), "upload");
    await f.evaluate(() => (window.client.remote_file_transfer = false));
    await tool("上传文件");
    assert(await f.getByRole("alert").isVisible());
    await tool("关闭");
    await f.setViewportSize({ width: 660, height: 286 });
    await tool("窗口控制");
    await screenshot(f, "landscape");
    await tool("关闭");
    await f.evaluate(() =>
      window.client.on_connection_progress("Connection lost", "private gateway omitted", 10),
    );
    await f.getByRole("button", { name: "重新连接" }).waitFor();
    await screenshot(f, "offline");
    assert.deepEqual(files.errors, []);
    await f.close();
    console.log("Everything right-click, upload, rotation and recovery OK");
    for (const [width, touch] of [
      [1024, true],
      [430, true],
      [430, false],
    ]) {
      const regular = await setup(browser, width, 750, "vlc", touch, { width: 1024, height: 768 });
      assert.equal(await regular.page.locator(".pac-native-tools").count(), 0);
      assert(await regular.page.locator("#screen > #float_menu").isVisible());
      await regular.page.close();
    }
    console.log("iPad, iPad split view and narrow desktop retain original controls");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
