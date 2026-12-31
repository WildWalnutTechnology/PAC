import assert from "node:assert/strict";
import test from "node:test";
import {
  adjustPixels,
  automaticLight,
  fillMask,
  gifWriter,
  selectRegion,
  separateColors,
  tracePaths,
  vectorSVG,
} from "../public/imagePixels.js";

test("color layers partition the nontransparent pixels without changing their RGB or alpha", () => {
  const data = Uint8ClampedArray.of(240, 25, 5, 22, 8, 200, 232, 255, 240, 25, 5, 255, 0, 0, 0, 0);
  const { labels, palette } = separateColors(data, 8);
  assert.deepEqual(palette, [
    [240, 25, 5],
    [8, 200, 232],
  ]);
  assert.deepEqual([...labels], [0, 1, 0, 255]);
  const copy = data.slice();
  adjustPixels(copy, {
    brightness: 0,
    contrast: 0,
    saturation: -100,
    warmth: 0,
    tint: 0,
    shadows: 0,
    highlights: 0,
  });
  assert.equal(copy[0], copy[1]);
  assert.equal(copy[0], copy[2]);
  assert.equal(copy[3], 22);
  assert.equal(copy[15], 0);
});

test("vector tracing keeps holes transparent and disconnected shapes separate", () => {
  const labels = Uint8Array.of(1, 1, 1, 1, 0, 1, 1, 1, 1);
  assert.equal(tracePaths(labels, 3, 3, 1), "M0 0h3v3h-3zM1 1v1h1v-1z");
  assert.equal(tracePaths(Uint8Array.of(1, 0, 0, 1), 2, 2, 1), "M0 0h1v1h-1zM1 1h1v1h-1z");
  const svg = vectorSVG(Uint8Array.of(0, 0, 0, 0, 37, 25, 221, 255), 2, 1, 3, 80, 40);
  assert.match(svg, /width="80" height="40" viewBox="0 0 2 1"/);
  assert.match(svg, /fill="rgb\(37,25,221\)" d="M1 0h1v1h-1z"/);
  assert.equal((svg.match(/<path/g) ?? []).length, 1);
});

test("magic wand stops at intervening edges and respects tolerance", () => {
  const row = Uint8ClampedArray.of(
    255,
    255,
    255,
    255,
    250,
    250,
    250,
    255,
    60,
    90,
    20,
    255,
    255,
    255,
    255,
    255,
  );
  assert.deepEqual([...selectRegion(row, 4, 1, [0], 4)], [1, 0, 0, 0]);
  assert.deepEqual([...selectRegion(row, 4, 1, [0], 5)], [1, 1, 0, 0]);
  assert.deepEqual([...selectRegion(row, 4, 1, [0, 3], 5)], [1, 1, 0, 1]);
});

test("content fill does not change the original, wrap rows, or paint outside the selection", () => {
  const data = Uint8ClampedArray.of(15, 20, 25, 255, 25, 50, 75, 255, 255, 0, 0, 255, 35, 40, 45, 255);
  const filled = fillMask(data, 2, 2, Uint8Array.of(0, 0, 1, 0));
  assert.deepEqual(Array.from(filled.subarray(8, 12)), [25, 30, 35, 255]);
  assert.equal(data[8], 255);
  assert.deepEqual(filled.slice(0, 8), data.slice(0, 8));
  assert.deepEqual(filled.slice(12), data.slice(12));
  assert.throws(() => fillMask(data, 2, 2, Uint8Array.of(1, 1, 1, 1)), /背景/);
});

// Decode the emitted LZW stream from the same point of view as an image
// reader. The encoder's dictionary is one symbol ahead of the decoder.
function decodedIndices(stream) {
  const dictionary = Array.from({ length: 256 }, (_, i) => [i]);
  const indices = [];
  let bits = 9,
    pos = 0,
    last;
  while (pos < stream.length * 8) {
    let code = 0;
    for (let j = 0; j < bits; j++, pos++) code |= ((stream[pos >> 3] >> (pos % 8)) & 1) << j;
    if (code === 256) {
      bits = 9;
      dictionary.length = 258;
      last = null;
      continue;
    }
    if (code === 257) return indices;
    const next = code === dictionary.length ? [...last, last[0]] : dictionary[code];
    if (last && dictionary.length < 4096) dictionary.push([...last, next[0]]);
    if (dictionary.length === 1 << bits && bits < 12) bits++;
    indices.push(...next);
    last = next;
  }
  assert.fail("missing GIF end code");
}

test("GIF frames retain timing and dimensions across sub-blocks and dictionary resets", async () => {
  const width = 200,
    height = 120;
  const gif = gifWriter(width, height, 180, true);
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 255 : (i * 239) ^ (i >> 5) ^ (i >> 12);
  const inputs = [data, data.slice().reverse()];
  for (const pixels of inputs) gif.frame(pixels);
  const blob = gif.blob();
  assert.equal(blob.type, "image/gif");
  const bytes = Buffer.from(await blob.arrayBuffer());
  assert.equal(bytes.toString("ascii", 0, 6), "GIF89a");
  assert.equal(bytes.readUInt16LE(6), width);
  assert.equal(bytes.readUInt16LE(8), height);
  assert(bytes.includes("NETSCAPE2.0"));
  let i = 32;
  for (let frame = 0; frame < 2; frame++) {
    assert.deepEqual([...bytes.subarray(i, i + 4)], [33, 249, 4, 9]);
    assert.equal(bytes.readUInt16LE(i + 4), 18);
    assert.equal(bytes[i + 8], 44);
    i += 8 + 10 + 768;
    assert.equal(bytes[i++], 8);
    const blocks = [];
    while (bytes[i]) {
      blocks.push(bytes.subarray(i + 1, i + 1 + bytes[i]));
      i += 1 + bytes[i];
    }
    assert.equal(bytes[i++], 0);
    const decoded = decodedIndices(Buffer.concat(blocks));
    assert.deepEqual(Uint8Array.from(decoded), separateColors(inputs[frame], 255, 128).labels);
  }
  assert.equal(i, bytes.length - 1);
  assert.equal(bytes[i], 59);
});

test("photo exposure acts on linear light, vibrance favors muted colors and vignette leaves the center unchanged", () => {
  const data = Uint8ClampedArray.of(128, 128, 128, 107, 0, 0, 0, 23);
  adjustPixels(data, { exposure: 1 });
  assert.deepEqual([...data], [176, 176, 176, 107, 0, 0, 0, 23]);
  const hues = Uint8ClampedArray.of(120, 100, 100, 120, 255, 0, 0, 255);
  adjustPixels(hues, { vibrance: 100 });
  assert(hues[0] > 120 && hues[1] < 100 && hues[1] === hues[2]);
  assert.deepEqual(hues.slice(4), Uint8ClampedArray.of(255, 0, 0, 255));
  const frame = new Uint8ClampedArray(21 * 21 * 4).fill(190);
  adjustPixels(frame, { vignette: 95 }, 21);
  assert(frame[0] < 20);
  assert.equal(frame[0], frame.at(-4));
  assert.equal(frame[(10 * 21 + 10) * 4], 190);
  assert.equal(frame[3], 190);
});

test("automatic light ignores transparent and flat pixels, gently lifts shadows and protects highlights", () => {
  const gray = (values) => Uint8ClampedArray.from(values.flatMap((x) => [x, x, x, 255]));
  assert.deepEqual(automaticLight(gray([88, 88])), {});
  assert.deepEqual(automaticLight([0, 0, 0, 0]), {});
  const dark = gray([2, 18, 38, 44, 64]);
  const settings = automaticLight(dark);
  assert(settings.exposure > 0 && settings.exposure <= 0.8);
  assert(settings.shadows > 0 && settings.contrast > 0 && settings.sharpness > 0);
  assert.deepEqual(automaticLight([...dark, 255, 220, 170, 0]), settings);
  const whites = automaticLight(gray([134, 211, 229, 237, 250]));
  assert(whites.highlights < 0 && whites.exposure < 0);
});
