import { test } from "node:test";
import assert from "node:assert/strict";
import { prosemirrorJSONToYDoc } from "y-prosemirror";
import * as Y from "yjs";
import { openingBlocks } from "../src/client/openingBlocks.js";
import { markdownToJson } from "../src/shared/markdown.js";
import { schema } from "../src/shared/schema.js";

function preview(markdown) {
  const doc = prosemirrorJSONToYDoc(schema(), markdownToJson(markdown), "default");
  try {
    const before = Y.encodeStateAsUpdate(doc);
    const blocks = openingBlocks(doc);
    assert.deepEqual(Y.encodeStateAsUpdate(doc), before);
    return blocks;
  } finally {
    doc.destroy();
  }
}

test("opening a synced document only previews consecutive plain headings and paragraphs", () => {
  assert.deepEqual(preview("## 标题\n\n正文\n\n- 列表\n\n末尾"), [
    { tag: "h2", text: "标题" },
    { tag: "p", text: "正文" },
  ]);
  assert.deepEqual(preview("首段含有 **加粗**\n\n下一段"), []);
  assert.deepEqual(preview("首段\n\n含有 $a+b$ 的公式"), [{ tag: "p", text: "首段" }]);
});

test("opening preview bounds work on long documents", () => {
  assert.equal(preview(Array(100).fill("内容").join("\n\n")).length, 16);
  assert.deepEqual(preview("a".repeat(5000)), []);
});
