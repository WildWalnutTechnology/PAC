import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("最近文档等目录和访客都就绪才显示空态，回收站独立加载", async (t) => {
  const server = await createServer({
    configFile: false, appType: "custom", optimizeDeps: { noDiscovery: true },
    resolve: { dedupe: ["react", "react-dom", "fflate"] },
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  });
  t.after(() => server.close());
  const { PhoneLibrary, PhoneCards } = await server.ssrLoadModule("/src/client/PhoneLibrary.tsx");
  const render = (props, docs = []) => renderToStaticMarkup(createElement(PhoneLibrary, {
    tab: "home", visitorState: "ready", loaded: true, positions: new Map(), ...props,
    children: (list) => createElement(PhoneCards, { list, docs, order: props.order, empty: "暂无最近文档", menu: () => null }),
  }));
  for (const props of [{ loaded: false }, { visitorState: "loading" }, { tab: "library", loaded: false }]) {
    const html = render(props);
    assert.match(html, /正在加载文档/);
    assert.doesNotMatch(html, /暂无最近文档|重试/);
  }
  for (const props of [{ failed: true }, { visitorState: "failed" }]) {
    const html = render(props);
    assert.match(html, /重试/);
    assert.doesNotMatch(html, /暂无最近文档|正在加载文档/);
  }
  assert.doesNotMatch(render({ tab: "trash", failed: true }), /重试/);
  assert.match(render({}), /暂无最近文档/);
  const rows = ["第一季度", "第二季度"].map((id) => ({
    id, title: "个人云电脑设计评审记录·" + id, updatedAt: new Date().toISOString(),
  }));
  const ready = render({ list: true }, rows);
  assert.match(ready, /文档导航/);
  assert.match(ready, /pd-create/);
  const [header, browser] = ready.split("</header>");
  assert.match(header, /aria-label="新建"/);
  assert.doesNotMatch(header, /aria-label="更多"/);
  assert.match(browser, /aria-label="更多" aria-haspopup="dialog"/);
  assert.doesNotMatch(ready, /pd-banner|pd-dock/);
  assert.match(render({ tab: "trash" }), /搜索回收站/);
  assert.doesNotMatch(render({ tab: "trash" }), /搜索文档或粘贴链接/);
  const numeric = render({ order: "name" }, rows.map((row, i) => ({ ...row, title: i ? "v2" : "v10" })));
  assert.deepEqual([...numeric.matchAll(/<b>(v\d+)<\/b>/g)].map((m) => m[1]), ["v2", "v10"]);
  assert.match(ready, /第一季度/);
  assert.match(ready, /第二季度/);
  assert.doesNotMatch(ready, /暂无最近文档/);
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 28).getTime() });
  const day = new Date(2026, 11, 14);
  const duplicates = rows.map((row, index) => {
    day.setHours(12, index, 0, 0);
    return { ...row, title: "同名文档", updatedAt: day.toISOString() };
  });
  const dates = render({ list: true }, duplicates);
  assert.match(dates, />12月14日 12:00<\/time>/);
  assert.match(dates, />12月14日 12:01<\/time>/);
});

test("手机文件操作保留完整标题，删除先二次确认，取消不执行操作", async (t) => {
  const { Window } = await import("happy-dom");
  const win = new Window();
  const { document } = win;
  document.documentElement.dataset.docsPhone = "";
  const host = document.createElement("div");
  document.body.append(host);
  const server = await createServer({
    configFile: false, appType: "custom", optimizeDeps: { noDiscovery: true },
    resolve: { dedupe: ["react", "react-dom", "fflate"] },
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  });
  const { Menu, confirmDialog } = await server.ssrLoadModule("/src/client/ui.tsx");
  const { createRoot } = await import("react-dom/client");
  Object.assign(globalThis, {
    window: win, document, HTMLElement: win.HTMLElement, ResizeObserver: win.ResizeObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(host);
  t.after(async () => {
    // Wait for both React roots, including the one created by confirmDialog.
    // A single setImmediate can run before React's queued work on a busy runner.
    await act(() => root.unmount());
    await win.happyDOM.waitUntilComplete();
    win.close();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.HTMLElement;
    delete globalThis.ResizeObserver;
    await server.close();
  });

  const title = "个人云电脑设计评审记录·第三季度";
  let pending;
  const remove = () => {
    pending = confirmDialog({ title, danger: true, ok: "删除", alt: { label: "仅移除访问记录" } });
  };
  await act(() => root.render(createElement(Menu, {
    anchor: host, phoneTitle: title, onClose: () => root.render(null),
    items: [{ label: "排序", submenu: [{ label: "按名称", checked: true }] },
      { label: "删除", danger: true, onClick: remove }],
  })));
  assert.equal(document.querySelector("dialog[open] strong").textContent, title);
  await act(() => document.querySelector(".menu-row").click());
  assert.equal(document.querySelector(".menu-row-label").textContent, "按名称");
  assert.equal(document.querySelectorAll(".menu-row-check").length, 1);
  await act(() => document.querySelector('[aria-label="返回"]').click());
  assert.equal(document.querySelector("dialog[open] strong").textContent, title);
  assert.equal(pending, undefined);
  await act(() => document.querySelector(".menu-row.danger").click());
  assert.ok(!document.querySelector("dialog[open]"));
  assert.equal(document.activeElement.textContent, "取消");
  await act(() => document.activeElement.click());
  assert.equal(await pending, false);
});

test("手机宿主标识优先于指针与屏幕，桌面窄窗和 iPad 保持原布局", async (t) => {
  const server = await createServer({
    configFile: false, appType: "custom", optimizeDeps: { noDiscovery: true },
    resolve: { dedupe: ["react", "react-dom", "fflate"] },
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  });
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  t.after(async () => {
    await server.close();
    for (const key of ["location", "screen", "navigator", "matchMedia"]) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
  });
  for (const [id, search, coarse, width, expected, userAgent = ""] of [
    ["host", "?pac_layout=phone", false, 1200, "phone", "Macintosh"],
    ["iphone", "", false, 1200, "phone", "Macintosh PAC-iPhone/1.0"],
    ["ipad", "", true, 768, "compact"],
    ["ipad-title", "?pac_layout=phone", true, 390, "compact", "Macintosh PAC-iPad/1.0"],
    ["ipad-split", "", true, 390, "compact", "iPad"],
    ["desktop", "", false, 1200, "compact"],
    ["desktop-touch", "", true, 390, "compact", "Windows NT 10.0"],
    ["linux-touch", "", true, 390, "compact", "X11; Linux x86_64"],
    ["no-screen", "", true, 0, "compact", "Android"],
    ["mac", "", true, 390, "compact", "Macintosh"],
    ["tablet", "", true, 540, "compact", "Android"],
    ["standalone", "", true, 390, "phone", "Android Mobile"],
    ["ios", "", false, 390, "phone", "iPhone"],
  ]) {
    Object.defineProperty(globalThis, "navigator", {value: {userAgent}, configurable: true});
    globalThis.location = { search };
    globalThis.matchMedia = (query) => ({ matches: coarse || !query.includes("coarse") });
    globalThis.screen = { width, height: 1024 };
    const { useDocsLayout } = await server.ssrLoadModule(`/src/client/touch.ts?case=${id}`);
    function Layout() {
      const { phone, compact } = useDocsLayout();
      return phone ? "phone" : compact ? "compact" : "wide";
    }
    assert.equal(renderToStaticMarkup(createElement(Layout)), expected, id);
  }
});
