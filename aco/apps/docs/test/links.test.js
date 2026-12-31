// 文档链接：复制出去的地址不含会话，粘贴回来能认出是哪篇文档、哪一块。

import { test } from "node:test";
import assert from "node:assert/strict";
import { appLink, appLinkText, commentAnchor, readAnchor, readLink, splitTarget, threadAt, webLink } from "../src/shared/links.js";

const BASE = "https://name.pac.computer/pac/app/pac.docs/~guest/";

test("浏览器链接和应用内链接都能带块锚点", () => {
  assert.equal(webLink(BASE, "abc"), `${BASE}?doc=abc`);
  assert.equal(webLink(BASE, "abc", "b1"), `${BASE}?doc=abc#block-b1`);
  assert.equal(appLink("abc"), "pac-app:pac.docs?target=abc");
  assert.equal(appLinkText("abc", "计划 [草稿]\n二", "b1"), "[计划 \\[草稿\\] 二](pac-app:pac.docs?target=abc%23block-b1)");
  assert.equal(appLinkText("abc", ""), "[未命名文档](pac-app:pac.docs?target=abc)");
});

test("打开目标可以指到某一块，文件路径原样返回", () => {
  assert.deepEqual(splitTarget("abc#block-b1"), { target: "abc", blockId: "b1" });
  assert.deepEqual(splitTarget("abc"), { target: "abc", blockId: null });
  assert.deepEqual(splitTarget("/home/pac/a#block-b1.md"), { target: "/home/pac/a#block-b1.md", blockId: null });
});

test("评论锚点在 PAC、公开链接和粘贴之间往返，不与块名、文件路径或私有评论混淆", () => {
  const anchor = commentAnchor("c-23");
  assert.equal(threadAt(readAnchor("#comment-c-23")), "c-23");
  assert.equal(threadAt(readAnchor("#block-comment-c-23")), null);
  assert.deepEqual(splitTarget("abc#comment-c-23"), { target: "abc", blockId: anchor });
  assert.equal(webLink(BASE, "abc", anchor), BASE + "?doc=abc#comment-c-23");
  for (const text of [webLink(BASE, "abc", anchor), appLink("abc", anchor), appLinkText("abc", "讨论", anchor)]) {
    assert.deepEqual(readLink(text, [BASE]), { id: "abc", blockId: anchor });
  }
  assert.equal(commentAnchor("p-priv"), null);
  assert.equal(readLink(BASE + "?doc=abc#comment-p-priv", [BASE]), null);
  assert.equal(readLink(BASE + "?doc=abc#comment-..%2Fx", [BASE]), null);
  assert.equal(splitTarget("/docs/abc#comment-c-23").blockId, null);
});

test("复制出去的每种链接都能识别回来", () => {
  const doc = { id: "abc", blockId: null };
  for (const text of [webLink(BASE, "abc"), "https://name.pac.computer/pac/app/pac.docs/?doc=abc", appLink("abc"), appLinkText("abc", "a [b]"), "pac.docs?doc=abc"]) {
    assert.deepEqual(readLink(text, [BASE]), doc, text);
  }
  for (const text of [webLink(BASE, "abc", "b1"), appLink("abc", "b1"), "pac.docs?doc=abc#block-b1"]) {
    assert.deepEqual(readLink(text, [BASE]), { id: "abc", blockId: "b1" }, text);
  }
});

test("别的电脑、别的应用和普通网址不当成本机文档", () => {
  for (const text of [
    "", "hello", "https://other.pac.computer/pac/app/pac.docs/~guest/?doc=abc", "https://name.pac.computer/pac/app/pac.sheets/~guest/?doc=abc",
    "https://name.pac.computer/?doc=abc", "pac-app:pac.sheets?target=abc", "pac-app:pac.docs?target=%2Fetc%2Fpasswd", "javascript:alert(1)", `${BASE}?doc=%E0`,
  ]) assert.equal(readLink(text, [BASE]), null, text);
  assert.equal(readLink(webLink(BASE, "abc"), [null]), null);
});
