import assert from "node:assert/strict";
import { test } from "node:test";
import { detectElements, extractElement, repairElements, textCandidate } from "../public/elementPixels.js";

function sample(pixel) {
  const width = 120,
    height = 80;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set(pixel(x, y) ?? [250, 250, 250, 255], (y * width + x) * 4);
  return { width, height, data };
}
const rect = (x, y) => x >= 10 && x < 40 && y >= 5 && y < 50;
const circle = (x, y) => (x - 81.5) ** 2 + (y - 39.5) ** 2 <= 400;
test("objects keep independent bounds and geometry, with selective background repair", () => {
  const sheet = sample((x, y) => (rect(x, y) ? [32, 48, 64, 255] : circle(x, y) ? [232, 24, 56, 255] : null));
  const { labels, parts } = detectElements(sheet);
  assert.deepEqual(
    parts.map((p) => [p.x, p.y, p.w, p.h, p.shape]),
    [
      [10, 5, 30, 45, { kind: "rect", color: "#203040" }],
      [62, 20, 40, 40, { kind: "ellipse", color: "#e81838" }],
    ],
  );
  const plate = repairElements(sheet, labels, [parts[0]]);
  assert.deepEqual(plate, sample((x, y) => (circle(x, y) ? [232, 24, 56, 255] : null)).data);
  const cut = extractElement(sheet, labels, parts[1]);
  assert.equal(cut.length, 40 * 40 * 4);
  assert.equal(cut[3], 0);
  assert.deepEqual(Array.from(cut.subarray(3280, 3284)), [232, 24, 56, 255]);
  assert.deepEqual(repairElements(sheet, labels, parts), sample(() => null).data);
});

test("white products on transparent sheets keep their alpha, texture and independent holes", () => {
  const sheet = sample((x, y) =>
    rect(x, y) ? [255, 255, 255, 196] : circle(x, y) ? [x, y, 120, 255] : [0, 0, 0, 0],
  );
  const { parts, labels } = detectElements(sheet);
  assert.equal(parts.length, 2);
  assert.ok(parts.every((p) => !p.shape));
  assert.equal(extractElement(sheet, labels, parts[0])[3], 196);
  assert.deepEqual(repairElements(sheet, labels, parts), new Uint8ClampedArray(sheet.data.length));
});

test("faint antialiased corners survive extraction without joining independent objects", () => {
  const sheet = sample((x, y) => {
    if (rect(x, y) || rect(x - 32, y)) {
      const corner = y === 5 && (x === 10 || x === 42);
      return [32, 48, 64, corner ? (x === 10 ? 1 : 8) : 255];
    }
    if (y === 20 && (x === 40 || x === 41)) return [32, 48, 64, 2];
    return [0, 0, 0, 0];
  });
  const { parts, labels } = detectElements(sheet);
  assert.equal(parts.length, 2);
  assert.ok(parts.every((part) => !part.shape));
  assert.equal(labels[20 * sheet.width + 40], parts[0].key);
  assert.equal(labels[20 * sheet.width + 41], parts[1].key);
  for (const selected of [[parts[0]], [parts[1]], parts]) {
    const restored = repairElements(sheet, labels, selected);
    if (selected.length === 2) assert.ok(restored.every((channel) => !channel));
    for (const part of selected) {
      const layer = extractElement(sheet, labels, part);
      for (let p = 0; p < part.w * part.h; p++) {
        if (!layer[p * 4 + 3]) continue;
        const target = (part.y + Math.floor(p / part.w)) * sheet.width + part.x + (p % part.w);
        assert.equal(restored[target * 4 + 3], 0);
        restored.set(layer.subarray(p * 4, p * 4 + 4), target * 4);
      }
    }
    assert.deepEqual(restored, sheet.data);
  }
});

test("a transparent corner is not filled in by automatic rectangle conversion", () => {
  const sheet = sample((x, y) =>
    rect(x, y) ? [32, 48, 64, x === 10 && y === 5 ? 1 : 255] : [0, 0, 0, 0],
  );
  const { parts, labels } = detectElements(sheet);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].shape, undefined);
  assert.equal(extractElement(sheet, labels, parts[0])[3], 1);
});

test("manual regions override overlapping pixels, transparent pixels never become extra layers", () => {
  const sheet = sample((x, y) => (rect(x, y) ? [64, 32, 48, 255] : null));
  const boxes = [
    { x: 0, y: 0, w: 0.5, h: 0.5 },
    { x: 0.25, y: 0.25, w: 0.5, h: 0.5 },
  ];
  const { parts, labels } = detectElements(sheet, { boxes });
  assert.equal(parts.filter((p) => p.manual).length, 2);
  assert.equal(labels[32 + 30 * 120], parts.at(-1).key);
  const lower = extractElement(sheet, labels, parts.at(-2));
  assert.equal(lower[(32 + 30 * 60) * 4 + 3], 0);
  assert.equal(lower[(12 + 30 * 60) * 4 + 3], 255);
  const empty = sample(() => [255, 255, 255, 0]);
  assert.equal(detectElements(empty, { boxes }).parts.length, 0);
  assert.throws(() => repairElements(sheet, new Int32Array(120 * 80).fill(1), [{ key: 1 }]), /背景/);
});

test("a busy design caps proposals by area and rejects a full-bleed background", () => {
  const sheet = sample((x, y) => (x % 12 < 6 && y % 10 < 5 ? [40, 90, 210, 255] : null));
  assert.equal(detectElements(sheet).parts.length, 16);
  assert.equal(detectElements(sheet, { portrait: sheet.data }).parts.length, 0);
});

test("large graphics stay independent when OCR groups them into a glyph", () => {
  const parts = [
    { shape: { kind: "rect" }, x: 10, y: 32, w: 42, h: 20, count: 840 },
    { shape: { kind: "ellipse" }, x: 63, y: 30, w: 22, h: 22, count: 380 },
  ];
  assert.equal(textCandidate({ value: "一", x: 0.08, y: 0.28, w: 0.82, h: 0.26 }, parts, 100, 100), false);
  assert.equal(textCandidate({ value: "一", x: 0.1, y: 0.08, w: 0.22, h: 0.08 }, parts, 100, 100), true);
  assert.equal(textCandidate({ value: "SUMMER", x: 0.1, y: 0.04, w: 0.65, h: 0.12 }, parts, 100, 100), true);
  assert.equal(textCandidate({ value: "_", x: 0.1, y: 0.1, w: 0.23, h: 0.06 }, parts, 100, 100), false);
});
test("manual and portrait layers have predictable alpha at the same pixel", () => {
  const sheet = sample((x, y) => (rect(x, y) ? [200, 165, 128, 230] : null));
  const { parts, labels } = detectElements(sheet);
  const portrait = sheet.data.slice();
  portrait[(5 * sheet.width + 10) * 4 + 3] = 78;
  assert.equal(extractElement(sheet, labels, parts[0], portrait)[3], 78);
  assert.equal(extractElement(sheet, labels, parts[0])[3], 230);
});
