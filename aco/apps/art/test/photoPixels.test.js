import { test } from "node:test";
import { portraitGuide, portraitPixels } from "../public/portraitMatte.js";
import assert from "node:assert/strict";
import { borderSample, matteImage, sharpen, scaledDimensions } from "../public/photoPixels.js";

test("the connected matte keeps isolated foreground whites, respects a sampled point and feathers the edge", () => {
  const bytes = Uint8ClampedArray.from(
    [
      255, 255, 255, 255, 255, 255, 0, 245, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 0, 255, 255, 255, 255,
      255, 255,
    ].flatMap((x) => [x, x, x, 255]),
  );
  const bg = borderSample(bytes, 5, 5);
  assert.deepEqual(bg, [255, 255, 255]);
  const matte = matteImage(bytes, 5, 5, bg, 5, 5);
  assert.equal(matte[3], 0);
  assert.equal(matte[4 * 12 + 3], 255);
  assert.equal(matte[4 * 6 + 3], 255);
  assert.equal(matteImage(bytes, 5, 5, bg, 5, 6, [2, 2])[4 * 12 + 3], 0);
  const edge = matteImage(bytes, 5, 5, bg, 5, 10);
  assert.equal(edge[4 * 7 + 3], 128);
  assert.equal(bytes[4 * 7 + 3], 255);
});
test("sharpening preserves opacity and flat tones, and bounds oversized output", () => {
  const bytes = Uint8ClampedArray.from([50, 50, 50, 255, 100, 100, 100, 255, 0, 0, 0, 0]);
  const result = sharpen(bytes, 3, 1, 100);
  assert(result[0] < 50);
  assert(result[4] > 100);
  assert.equal(result[11], 0);
  assert.deepEqual(sharpen(bytes, 3, 1, 0), bytes);
  assert.deepEqual(scaledDimensions(560, 315, "8k"), [7680, 4320]);
  assert.deepEqual(scaledDimensions(315, 560, "4k"), [2160, 3840]);
  assert.deepEqual(scaledDimensions(400, 400, "2k"), [2048, 2048]);
  assert.deepEqual(scaledDimensions(540, 720, 2), [1080, 1440]);
  assert.deepEqual(scaledDimensions(3000, 3000, 4), [4000, 4000]);
  assert.deepEqual(scaledDimensions(4096, 1024, 4), [6144, 1536]);
});
test("portrait matting follows full-resolution edges, keeps pre-existing transparency and does not mutate the source", () => {
  const width = 8,
    height = 5;
  const mask = Uint8Array.from({ length: width * height }, (_, i) => (i % width >= 4 ? 255 : 0));
  const data = Uint8ClampedArray.from([...mask].flatMap((a) => [a, 140, 140, 255]));
  const guide = portraitGuide({ width, height, data }, mask);
  const high = {
    width: width * 2,
    height,
    data: Uint8ClampedArray.from([...mask].flatMap((a) => [a, 140, 140, 255, a, 140, 140, 255])),
  };
  high.data[7 * 4] = 255;
  high.data[9 * 4 + 3] = 55;
  high.data[10 * 4 + 3] = 0;
  const before = high.data.slice();
  const matte = portraitPixels(high, guide, 0, 70);
  assert(matte[7 * 4 + 3] > 200);
  assert.equal(matte[3], 0);
  assert.equal(matte[9 * 4 + 3], 55);
  assert.equal(matte[10 * 4 + 3], 0);
  assert.deepEqual(high.data, before);
  assert.throws(() => portraitGuide(high, mask));
});
