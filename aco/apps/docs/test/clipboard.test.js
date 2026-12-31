// 复制和粘贴的内容整理：给外部应用的 HTML 与纯文本，以及粘回文档时的还原。

import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { createServer } from "vite";
import { cleanClipboard, clipboardText, prefersFiles, readClipboard } from "../src/shared/clipboard.js";

test("编辑和阅读模式全选复制 Markdown，局部复制及禁止导出时保留普通文本", async (t) => {
  const server = await createServer({
    configFile: false, appType: "custom", optimizeDeps: { noDiscovery: true },
    resolve: { dedupe: ["react", "react-dom", "fflate"] },
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  });
  t.after(() => server.close());
  const window = new Window();
  const { document, Element } = window;
  Object.assign(globalThis, { window, document, Element, location: window.location });
  let detach;
  t.after(() => {
    detach?.();
    for (const key of ["window", "document", "Element", "location"]) delete globalThis[key];
  });
  const { attachClipboard } = await server.ssrLoadModule("/src/client/clipboard.ts");
  const root = document.body.appendChild(document.createElement("div"));
  root.innerHTML = "<h2>正文</h2>";
  const slice = { size: 4, content: { childCount: 1 } };
  const selection = { from: 0, to: 4, content: () => slice };
  const doc = { content: { size: 4 }, slice: () => slice };
  const view = {
    dom: root, editable: true, hasFocus: () => true, state: { selection, doc },
    serializeForClipboard: () => ({ dom: root.cloneNode(true) }),
    posAtDOM: (_, offset) => offset === 0 ? 0 : 4,
  };
  const editor = { view, getJSON: () => ({
    type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "正文" }] }],
  }) };
  const guard = { allowed: () => true, markdownTitle: "标题" };
  detach = attachClipboard(editor, guard);
  function copy() {
    const clipboardData = new window.DataTransfer();
    root.dispatchEvent(new window.ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }));
    return clipboardData;
  }
  const full = copy();
  assert.equal(full.getData("text/plain"), "# 标题\n\n## 正文");
  assert.equal(full.getData("text/markdown"), full.getData("text/plain"));
  assert.match(full.getData("text/html"), /<h2[^>]*>正文<\/h2>/);
  // 单独选中唯一的图片节点也覆盖全文，仍走原来的节点复制路径。
  selection.node = { type: { name: "image" } };
  assert.equal(copy().getData("text/markdown"), "");
  delete selection.node;
  selection.from = 1;
  assert.equal(copy().getData("text/plain"), "正文");
  view.editable = false;
  window.getSelection().selectAllChildren(root);
  assert.equal(copy().getData("text/plain"), full.getData("text/plain"));
  guard.markdownTitle = null;
  assert.equal(copy().getData("text/plain"), "正文");
});

const dom = (html) => {
  const root = new Window().document.createElement("div");
  root.innerHTML = html;
  return root;
};
const PNG = "data:image/png;base64,AAAA";
const options = { from: "pc-1", image: () => PNG, docUrl: (id, block) => `https://name.pac.computer/?doc=${id}${block ? `#block-${block}` : ""}` };
const clean = (html, extra) => cleanClipboard(dom(html), { ...options, ...extra });

test("复制的内容没有块 id、类名、相对地址和修订标记", () => {
  const root = clean(
    '<p data-block-id="b1" class="x">一<span data-comment="c1">评论</span><del data-suggest="s">删</del><ins data-suggest="s">增</ins> <a href="?doc=d2#block-b9">块</a> <a href="api/assets/a.pdf">附件</a></p>' +
      '<img src="api/assets/a.png" alt="图">',
  );
  const html = root.innerHTML;
  assert.doesNotMatch(html, /data-block-id|class=|data-comment|data-suggest|删/);
  assert.match(html, /一评论增/);
  assert.equal(root.querySelector("a").getAttribute("href"), "https://name.pac.computer/?doc=d2#block-b9");
  assert.equal(root.querySelectorAll("a")[1].hasAttribute("href"), false);
  assert.equal(root.querySelector("img").getAttribute("src"), PNG);
});

test("取不到的图片不留相对地址；剪切保留评论", () => {
  assert.equal(clean('<img src="api/assets/a.png">', { image: () => null }).querySelector("img").hasAttribute("src"), false);
  assert.ok(clean('<p><span data-comment="c1">评论</span></p>', { cut: true }).querySelector("[data-comment]"));
});

test("纯文本：一段一行，列表带符号和缩进，表格按制表符分列", () => {
  const root = clean(
    "<h1>标题</h1><p>一<br>二</p><p></p><ul><li><p>甲</p><ul><li><p>乙</p></li></ul></li></ul><ol start=\"3\"><li><p>丙</p></li></ol>" +
      '<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input></label><div><p>完成</p></div></li><li data-type="taskItem" data-checked="false"><label></label><div><p>没做</p></div></li></ul>' +
      '<div data-callout data-emoji="💡" data-color="yellow"><p>注意</p></div><pre><code class="language-js">a\n  b</code></pre>' +
      "<table><tbody><tr><th><p>A</p></th><th><p>B</p></th></tr><tr><td><p>1</p></td><td><p>2</p><p>3</p></td></tr></tbody></table><hr>",
  );
  assert.equal(clipboardText(root), "标题\n一\n二\n\n- 甲\n  - 乙\n3. 丙\n☑ 完成\n☐ 没做\n💡 注意\na\n  b\nA\tB\n1\t2 3\n---");
  assert.match(root.querySelector("[data-callout]").getAttribute("style"), /background-color:#fff8db/);
  assert.match(root.querySelector("td").getAttribute("style"), /border:1px solid/);
});

test("电子表格按计算结果变成普通表格", () => {
  const el = dom('<div data-sheet-block></div>');
  el.firstElementChild.setAttribute("data-attrs", JSON.stringify({ rows: 3, cols: 3, cells: { A1: "1", B1: "=A1+1" } }));
  assert.equal(clipboardText(cleanClipboard(el, options)), "1\t2");
});

test("同一台电脑粘回去和原来一样", () => {
  const source =
    '<p><a href="?doc=d2#block-b9">块</a></p><img src="api/assets/a.png"><table><tbody><tr><th style="background-color: red"><p>A</p></th><td><p>B</p></td></tr></tbody></table>' +
    '<div data-callout data-emoji="💡"><p>注意</p></div>';
  const back = readClipboard(clean(source), { from: "pc-1", upload: () => assert.fail("不该重复上传") });
  assert.equal(back.innerHTML, dom(source).innerHTML);
});

test("从别的电脑粘贴：图片重新上传，文档和附件只留文字和链接", () => {
  const root = clean('<p><a data-doc-mention="d2" href="?doc=d2">周报</a></p><img src="api/assets/a.png"><div data-file-block><a href="api/assets/a.pdf">📎 a.pdf</a></div>');
  const sent = [];
  readClipboard(root, { from: "pc-2", upload: (data) => (sent.push(data), "blob:1") });
  assert.deepEqual(sent, [PNG]);
  assert.equal(root.querySelector("img").getAttribute("src"), "blob:1");
  assert.equal(root.querySelector("a").hasAttribute("data-doc-mention"), false);
  assert.equal(root.querySelector("a").getAttribute("href"), "https://name.pac.computer/?doc=d2");
  assert.equal(root.querySelector("[data-file-block]"), null);
  assert.match(root.textContent, /a\.pdf/);
  assert.doesNotMatch(root.innerHTML, /data-pac-/);
});

test("伪造的还原标记不能带进脚本地址", () => {
  const root = dom('<p data-pac-from="pc-1"><a data-pac-href="javascript:alert(1)">x</a><a data-pac-href="//evil.test">y</a><img data-pac-src="https://evil.test/a.png"></p>');
  readClipboard(root, { from: "pc-1" });
  assert.doesNotMatch(root.innerHTML, /javascript|evil/);
});

test("同时有 HTML 和图片文件：Excel 用表格，网页上复制的单张图用文件", () => {
  assert.equal(prefersFiles(dom("<table><tr><td>1</td></tr></table>")), false);
  assert.equal(prefersFiles(dom("<p>文字</p><img src='x'>")), false);
  assert.equal(prefersFiles(dom("<img src='https://e.com/a.png'>")), true);
  assert.equal(prefersFiles(clean('<img src="api/assets/a.png">')), false);
});
