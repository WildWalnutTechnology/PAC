import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { printOnDevice } from "@t3tools/pac-app-sdk/browser";

test("iOS print includes document text but strips editor controls, hidden content and URLs", async (t) => {
  const win = new Window();
  t.after(() => win.close());
  const sent = [];
  const previous = globalThis.window;
  globalThis.window = { __pacPrintDocument: (...args) => sent.push(args) };
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  const body = win.document.createElement("div");
  body.innerHTML = `
    <p contenteditable="true" data-ref="private" onclick="private()">
      正文 <a href="https://example.invalid/private">标题</a>
    </p>
    <script>private()</script><form><input value="private"></form>
    <div hidden>private</div><span class="editor">private<img></span>
    <table><tr><td>数据</td></tr></table>`;
  const original = body.innerHTML;
  const options = { name: "报告", title: "<报告>", mode: "pdf", css: "p{color:black}", omit: ".editor" };
  assert.equal(printOnDevice(body, options), true);
  assert.equal(body.innerHTML, original);
  assert.equal(sent.length, 1);
  const [[file, filename, mode]] = sent;
  assert.equal(filename, "报告.pdf");
  assert.equal(mode, "pdf");
  assert.equal(file.type, "application/vnd.pac.print+json");
  const { html, width, height, margin } = JSON.parse(await file.text());
  assert.deepEqual([width, height, margin], [794, 1123, 48]);
  assert.match(html, /&lt;报告&gt;/);
  assert.match(html, /正文/);
  assert.match(html, /标题/);
  assert.match(html, /<td>数据<\/td>/);
  assert.doesNotMatch(html, /private|<form|<script|href|onclick|contenteditable/);
  body.append(win.document.createElement("img"));
  assert.throws(() => printOnDevice(body, options), /not ready/);
  assert.equal(sent.length, 1);
});
