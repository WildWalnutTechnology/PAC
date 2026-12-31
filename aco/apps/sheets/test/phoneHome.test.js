import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("手机首页加载、失败和空态互斥，单个工作簿只出现一次", async (t) => {
  const server = await createServer({
    configFile: false, appType: "custom", optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  t.after(() => server.close());
  const { PhoneHome, PhoneWorkbookMenu } = await server.ssrLoadModule("/src/client/PhoneHome.tsx");
  globalThis.window = { parent: {} };
  t.after(() => { delete globalThis.window; });
  const render = (props) => renderToStaticMarkup(createElement(PhoneHome, {
    view: "recent", query: "", list: null, templates: [], ...props,
  }));
  const loading = render({});
  assert.match(loading, /正在加载表格/);
  assert.match(loading, /模板中心/);
  assert.match(loading, /导入 Excel \/ CSV/);
  assert.match(loading, /新建空白表格/);
  assert.match(loading, /搜索表格或粘贴链接/);
  assert.doesNotMatch(loading, /还没有表格|ph-dock/);
  assert.match(render({ list: [] }), /还没有表格/);
  const error = render({ failed: true, list: [] });
  assert.match(error, /重试/);
  assert.doesNotMatch(error, /正在加载表格|还没有表格/);
  for (const view of ["starred", "trash"]) {
    assert.doesNotMatch(render({ view, list: [] }), /<h2>/);
  }
  const file = { id: "sheet1", title: "设计评审", updatedAt: new Date().toISOString() };
  const ready = render({ list: [file] });
  assert.match(ready, /ph-feature-open/);
  assert.match(ready, /设计评审 更多/);
  assert.doesNotMatch(ready, /class="ph-file"|已同步/);
  assert.equal((ready.match(/设计评审 更多/g) || []).length, 1);
  const stale = render({ list: [file], failed: true });
  assert.doesNotMatch(stale, /设计评审|ph-feature-open/);
  const menu = renderToStaticMarkup(createElement(PhoneWorkbookMenu, {
    file: { ...file, sheets: ["需求清单", "验收情况"], size: 1500 },
    items: [{ label: "取消收藏" }, "-", { label: "删除", danger: true }],
  }));
  assert.match(menu, /2 张工作表 · 2 KB/);
  assert.match(menu, /需求清单/);
  assert.match(menu, /验收情况/);
  assert.match(menu, /class="danger">删除/);
  const { Menu } = await server.ssrLoadModule("/src/client/ui.tsx");
  // SSR 使用桌面布局，快捷键和公式说明必须能各自呈现。
  const regularMenu = renderToStaticMarkup(createElement(Menu, {
    items: [{ label: "求和", detail: "SUM" }, { label: "复制", shortcut: "⌘C" }],
    onClose: () => {},
  }));
  assert.match(regularMenu, /SUM/);
  assert.match(regularMenu, /⌘C/);
  const search = render({ query: "设计", list: [file] });
  assert.match(search, /class="ph-file"/);
  assert.doesNotMatch(search, /ph-feature-open/);
});

test("PAC 手机标记在非触摸环境也选用手机网格配色", async (t) => {
  const server = await createServer({
    configFile: false, appType: "custom", optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  t.after(async () => {
    await server.close();
    for (const key of ["location", "screen", "navigator", "window", "matchMedia"]) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
  });
  for (const [id, search, coarse, dark, width, userAgent, expected, color] of [
    ["host", "?pac_layout=phone", false, false, 1200, "Macintosh", "phone", "#00845f"],
    ["dark", "?pac_layout=phone", false, true, 1200, "", "phone", "#56d9ac"],
    ["iphone", "", false, false, 1200, "Macintosh PAC-iPhone/1.0", "phone", "#00845f"],
    ["ios", "", false, false, 390, "iPhone", "phone", "#00845f"],
    ["desktop", "", false, false, 1200, "Windows NT", "regular", "#3370ff"],
    ["desktop-touch", "", true, false, 390, "Windows NT", "compact", "#3370ff"],
    ["linux-touch", "", true, false, 390, "X11; Linux x86_64", "compact", "#3370ff"],
    ["no-screen", "", true, false, 0, "Android", "compact", "#3370ff"],
    ["mac", "", true, false, 390, "Macintosh", "compact", "#3370ff"],
    ["ipad", "?pac_layout=phone", true, false, 390, "Macintosh PAC-iPad/1.0", "compact", "#3370ff"],
    ["ipad-split", "", true, false, 390, "iPad", "compact", "#3370ff"],
    ["tablet", "", true, false, 768, "Android", "compact", "#3370ff"],
    ["standalone", "", true, false, 390, "Android Mobile", "phone", "#00845f"],
  ]) {
    Object.defineProperty(globalThis, "navigator", {value: {userAgent}, configurable: true});
    globalThis.location = { search };
    globalThis.screen = { width, height: 1024 };
    const narrow = { matches: coarse };
    globalThis.matchMedia = (query) => query.includes("max-width")
      ? narrow : { matches: query.includes("dark") ? dark : coarse };
    globalThis.window = { matchMedia: globalThis.matchMedia };
    const { colors, sheetLayout } = await server.ssrLoadModule(`/src/client/theme.ts?case=${id}`);
    assert.equal(sheetLayout(), expected, id);
    assert.equal(colors().blue, color, id);
    narrow.matches = false;
    assert.equal(sheetLayout(), expected === "compact" ? "regular" : expected, id + " wide");
    narrow.matches = coarse;
    assert.equal(sheetLayout(), expected, id + " split");
  }
});
