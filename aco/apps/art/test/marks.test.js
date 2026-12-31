import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_MARKS, sourcePoint, worldPoint, markedPrompt } from "../public/markData.js";

test("image marks are stable under cropping, mirroring, rotation and nonuniform resizing", () => {
  for (const angle of [0, 90, -30, 145])
    for (const flipX of [true, false])
      for (const flipY of [true, false]) {
        const node = { x: -128, y: 300, w: 325, h: 58, crop: [0.3, 0.02, 0.58, 0.89], flipX, flipY, angle };
        for (const p of [
          { x: 0.32, y: 0.03 },
          { x: 0.88, y: 0.91 },
          { x: 0.5, y: 0.45 },
        ]) {
          const back = sourcePoint(node, worldPoint(node, p));
          assert(Math.abs(back.x - p.x) < 1e-6 && Math.abs(back.y - p.y) < 1e-6);
        }
        assert.equal(worldPoint(node, { x: 0.11, y: 0.32 }), undefined);
      }
});
test("a marked edit names the correct reference and rejects missing references or oversized requests", () => {
  const m = { x: 0.6, y: 0.43349, asset: "second", note: "换成金色" };
  const d = { kind: "image", marks: [m], prompt: "只调整颜色", refs: ["first", "second"] };
  assert.match(markedPrompt(d), /参考图 2，距左 60%，距上 43.3%.*换成金色\n只调整颜色/);
  assert.equal(markedPrompt({ ...d, prompt: "", marks: [{ ...m, note: "" }] }), "");
  assert.throws(() => markedPrompt({ ...d, refs: [] }));
  assert.throws(() => markedPrompt({ ...d, marks: Array(MAX_MARKS + 1).fill(m) }));
  assert.throws(() => markedPrompt({ ...d, prompt: "字".repeat(3999) }));
  assert.throws(() => markedPrompt({ ...d, kind: "video" }));
  assert.equal(markedPrompt({ prompt: "  hello  " }), "hello");
});
