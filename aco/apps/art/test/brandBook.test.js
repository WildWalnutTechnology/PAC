import assert from "node:assert/strict";
import { test } from "node:test";
import { brandPixels, brandSuggestions, brandText } from "../public/brandBookData.js";
test("brand guide parsing uses explicit codes, excludes invalid values and weights declarations above sampled colors", () => {
  const text =
    "字体：思源黑体, Inter\nFont: Inter\n#112233\nHex: 00bb88\nRGB(12, 15, 255)\nRGB 32 999 0\n#FF00AA00";
  const page = brandText(text);
  assert.deepEqual(page.fonts, ["思源黑体", "Inter"]);
  assert.deepEqual(page.colors, ["#112233", "#00bb88", "#0c0fff"]);
  const parsed = brandSuggestions([
    { ...page, sampled: ["#102030", "#bbbbbb"] },
    { ...page, sampled: ["#bbbcba"] },
  ]);
  assert.deepEqual(parsed.colors, [...page.colors, "#bbbbbb"]);
  assert.deepEqual(parsed.fonts, page.fonts);
  assert.deepEqual([...parsed.declared], page.colors);
  assert(!parsed.declared.has("#bbbbbb"));
  assert.equal((parsed.guide.match(/Font: Inter/g) || []).length, 1);
  assert.deepEqual(brandText("Font: <img/>\nFont: /F1\n#ff88aa33").fonts, []);
});
test("logo area sees the contrasting region and leaves blank or transparent pages alone", () => {
  const data = new Uint8ClampedArray(100 * 60 * 4).fill(255);
  assert.deepEqual(brandPixels(data, 100, 60), { colors: [], box: [0, 0, 1, 1] });
  data.set([1, 2, 3, 0], 8);
  for (let y = 10; y < 50; y++) for (let x = 20; x < 80; x++) data.set([35, 92, 221, 255], (y * 100 + x) * 4);
  assert.deepEqual(brandPixels(data, 100, 60), { colors: ["#235cdd"], box: [0.18, 8 / 60, 0.82, 52 / 60] });
});
