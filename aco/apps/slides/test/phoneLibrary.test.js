// Load the Node locale adapter before installing the in-memory DOM.
import "../public/i18n.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { Window } from "happy-dom";

test("手机文稿库断线重试后仍能反复切换最近、全部、回收站和搜索", { timeout: 10000 }, async (t) => {
  const win = new Window({
    url: "http://localhost/?pac_layout=phone",
    settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true },
  });
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  win.document.body.innerHTML = html.split("<body>")[1].split("<script>")[0];
  const messages = [];
  let reply;
  let started;
  const mock = {
    window: win, document: win.document, location: win.location, history: win.history,
    addEventListener: win.addEventListener.bind(win),
    parent: { postMessage: (message) => messages.push(message.type) },
    matchMedia: (query) => ({ matches: false, addEventListener() {} }),
    screen: { width: 1200, height: 950 },
    MutationObserver: win.MutationObserver,
    Event: win.Event, Node: win.Node,
    fetch: () => new Promise((resolve) => {
      reply = resolve;
      started();
    }),
  };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, mock);
  t.after(() => {
    win.close();
    for (const key of Object.keys(mock)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
  });

  const find = (selector) => win.document.querySelector(selector);
  const count = (selector) => win.document.querySelectorAll(selector).length;
  const tap = (label) => {
    const button = find(`.ppt-library [aria-label="${label}"]`);
    assert.ok(button, label);
    button.click();
  };
  const files = [
    { name: "第一季度.ppt", modified: 1, size: 19 },
    { name: "第二季度.ppt", modified: 2, size: 29 },
  ];
  const loading = new Promise((resolve) => { started = resolve; });
  const boot = import("../public/app.js");
  await Promise.race([loading, boot]);
  assert.equal(find(".ppt-library h1").textContent, "PAC PPT");
  assert.ok(find(".ppt-loading"));
  assert.equal(count(".ppt-tabs"), 0);
  assert.equal(count(".ppt-segments > button"), 4);
  assert.ok(find(".ppt-search"));
  assert.ok(!find(".ppt-library .empty"));
  assert.deepEqual(messages, ["pac.app.ready", "pac.app.phoneNavigation"]);
  reply(Response.json({ message: "断线" }, { status: 503 }));
  await boot;
  assert.equal(find("#library-status").hidden, false);
  assert.ok(!find(".ppt-loading"));
  assert.ok(!find(".ppt-library .empty"));

  find("#reload-library").click();
  assert.ok(find(".ppt-loading"));
  reply(Response.json({ files }));
  await setImmediate();
  assert.equal(count(".ppt-file"), 2);
  tap("第二季度 的更多操作");
  assert.ok(find("#dialog").open);
  assert.equal(find("#dialog-title").textContent, "第二季度.ppt");
  assert.ok(find(".file-options").textContent.includes("收藏"));
  assert.equal(count('.file-options button > svg[aria-hidden="true"]'), count(".file-options button"));
  assert.ok(find(".file-options .destructive svg path"));
  find(".file-options .destructive").click();
  assert.equal(find("#dialog-title").textContent, "移到回收站");
  assert.equal(find("#dialog-body").textContent, "第二季度.ppt");
  find("#dialog-actions button").click();
  assert.ok(!find("#dialog").open);
  tap("文稿库");
  assert.equal(count(".ppt-library #rows .row"), 2);
  tap("返回");
  assert.equal(count(".ppt-file"), 2);
  tap("文稿库");
  assert.equal(count(".ppt-library #rows .row"), 2);
  tap("回收站");
  assert.ok(find(".ppt-loading"));
  reply(Response.json([]));
  await setImmediate();
  assert.match(find(".ppt-library .empty").textContent, /回收站为空/);
  tap("返回");
  reply(Response.json({ files }));
  await setImmediate();
  assert.equal(count(".ppt-file"), 2);
  find(".ppt-search").focus();
  find(".ppt-search").value = "第三季度";
  find(".ppt-search").dispatchEvent(new win.Event("input"));
  assert.match(find(".ppt-library .empty").textContent, /没有匹配/);
  tap("取消搜索");
  assert.equal(count(".ppt-file"), 2);
  find(".ppt-search").value = "第一季度";
  find(".ppt-search").dispatchEvent(new win.Event("input"));
  assert.equal(count(".ppt-file"), 1);
  tap("新建文稿");
  assert.ok(find(".ppt-template-row"));
  tap("关闭");
  assert.equal(find(".ppt-search").value, "第一季度");
  assert.equal(count(".ppt-file"), 1);
  tap("取消搜索");
  assert.equal(count(".ppt-file"), 2);
  tap("收藏");
  reply(Response.json({ files: files.map((file, i) => ({ ...file, starred: i === 0 })) }));
  await setImmediate();
  assert.equal(count("#rows .row"), 1);
  assert.match(find("#rows .file-open").textContent, /第一季度/);
  tap("返回");
  reply(Response.json({ files }));
  await setImmediate();
  assert.equal(count(".ppt-file"), 2);
  tap("返回");
  assert.equal(messages.at(-1), "pac.app.home");
});

test("独立手机、iPad 分屏、桌面和显式手机标记的文稿入口", async (t) => {
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  const { preferLightEditor } = await import("../public/editor.js");
  t.after(() => {
    for (const key of ["location", "screen", "matchMedia", "navigator"]) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
  });
  for (const [id, search, coarse, width, expected, userAgent = ""] of [
    ["host", "?pac_layout=phone", false, 1366, true],
    ["touch", "", true, 390, true],
    ["android", "", true, 390, true, "Android Mobile"],
    ["iphone", "", false, 1200, true, "Macintosh PAC-iPhone/1.0"],
    ["ios", "", false, 390, true, "iPhone"],
    ["tablet", "", true, 768, false, "Android"],
    ["ipad-split", "", true, 390, false, "iPad"],
    ["ipad-marker", "?pac_layout=phone", true, 390, false, "Macintosh PAC-iPad/1.0"],
    ["ipad-wide", "?pac_layout=phone", false, 820, false, "iPad"],
    ["mac", "", true, 390, false, "Macintosh"],
    ["desktop-touch", "", true, 390, false, "Windows NT"],
    ["linux-touch", "", true, 390, false, "X11; Linux x86_64"],
    ["no-screen", "", true, 0, false, "Android"],
    ["ipad", "", true, 768, false],
    ["desktop", "", false, 1366, false],
  ]) {
    Object.defineProperty(globalThis, "navigator", {value: {userAgent}, configurable: true});
    globalThis.location = { search };
    globalThis.screen = { width, height: 1024 };
    globalThis.matchMedia = () => ({ matches: coarse });
    const { phone } = await import(`../public/phone.js?case=${id}`);
    assert.equal(phone, expected, id);
    assert.equal(preferLightEditor("季度报告.pptx"), expected || coarse, id + " compact editor");
    if (id === "host") {
      assert.equal(preferLightEditor("季度报告.pptx"), true);
      assert.equal(preferLightEditor("季度报告.ppt"), false);
    }
  }
});
