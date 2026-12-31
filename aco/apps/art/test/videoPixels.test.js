import assert from "node:assert/strict";
import test from "node:test";
import {
  clipSize,
  clipScales,
  removeKey,
  smoothPortraitMask,
  sharpenFrame,
  colorRGB,
} from "../public/videoPixels.js";

test("video enlargement keeps aspect and encoder-safe dimensions with no implicit shrink", () => {
  assert.deepEqual(clipSize(1280, 720, "2"), { width: 2560, height: 1440 });
  assert.deepEqual(clipSize(1280, 720, "1080p"), { width: 1920, height: 1080 });
  assert.deepEqual(clipSize(741, 1331, "4K"), { width: 2138, height: 3840 });
  assert.equal(clipSize(3840, 2160, "2"), undefined);
  assert.equal(clipSize(3840, 2160, "720p"), undefined);
  assert.equal(clipSize(0, 0, "2"), undefined);
  assert.equal(clipSize(8192, 8192, "1"), undefined);
  assert.equal(clipSize(1280, 720, "constructor"), undefined);
  assert.deepEqual(clipScales(1920, 1080), ["1", "2", "1080p", "2K", "4K"]);
});
test("video color key preserves the subject and source alpha, softens the edge and removes spill", () => {
  const data = Uint8ClampedArray.from([0, 255, 0, 255, 255, 0, 0, 120, 0, 175, 0, 255, 255, 2, 0, 255]);
  assert.equal(removeKey(data, colorRGB("#00ff00"), 20, 40), 1);
  assert.equal(data[3], 0);
  assert.equal(data[7], 120);
  assert(data[11] > 0 && data[11] < 255);
  assert(data[9] < 175);
  assert.deepEqual(Array.from(data.slice(-4)), [255, 2, 0, 255]);
  assert.throws(() => colorRGB("#ggff00"));
});
test("temporal smoothing reduces mask flutter but follows a moving edge", () => {
  const mask = Uint8Array.from([106, 200, 0, 251]);
  assert.equal(smoothPortraitMask(mask, [120, 180, 247, 3]), mask);
  assert(mask[0] > 106 && mask[1] < 200);
  assert.deepEqual(mask.slice(-2), Uint8Array.of(0, 251));
  assert.equal(smoothPortraitMask(mask, null), mask);
});
test("video enhancement preserves solid pixels, source transparency and bounds high contrast halos", () => {
  const data = Uint8ClampedArray.from([30, 30, 30, 255, 30, 30, 30, 255, 200, 200, 200, 255]);
  sharpenFrame({ data, width: 3, height: 1 }, 100);
  assert.deepEqual([data[0], data[4], data[8]], [30, 6, 224]);
  assert.equal(data[7], 255);
});
