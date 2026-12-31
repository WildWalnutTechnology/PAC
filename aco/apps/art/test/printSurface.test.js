import { test } from "node:test";
import assert from "node:assert/strict";
import {
  surfaceMatrix,
  surfacePoint,
  guessSurface,
  transferPrint,
  validSurface,
} from "../public/printSurface.js";

const square = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ],
  fit = { rotation: 0, scale: 100, x: 0, y: 0 };
test("a perspective print maps every corner exactly and refuses flipped or degenerate planes", () => {
  for (const points of [
    square,
    [
      [0.2, 0.1],
      [0.95, 0.3],
      [0.8, 0.72],
      [0.36, 0.89],
    ],
    [
      [0.05, 0.06],
      [0.8, 0.02],
      [0.999, 0.38],
      [0.04, 0.64],
    ],
  ]) {
    assert(validSurface(points));
    const matrix = surfaceMatrix(points);
    points.forEach(([x, y], i) => {
      const [u, v] = surfacePoint(matrix, x, y);
      assert(Math.abs(u - square[i][0]) < 1e-10 && Math.abs(v - square[i][1]) < 1e-10);
    });
  }
  for (const q of [
    square.slice().reverse(),
    [square[0], square[2], square[1], square[3]],
    square.map(() => [0.5, 0.5]),
    [[-1, 0], ...square.slice(1)],
  ]) {
    assert(!validSurface(q));
    assert.throws(() => surfaceMatrix(q));
  }
});
test("flat prints preserve alpha, rotations and transparent margins without colored fringes", () => {
  const src = [255, 0, 0, 255, 0, 255, 0, 255, 255, 0, 255, 0, 0, 0, 255, 255];
  const image = { width: 2, height: 2, data: Uint8ClampedArray.from(src) };
  const output = new Uint8ClampedArray(16);
  transferPrint(output, 2, 2, image, square, fit);
  assert.deepEqual([...output], [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 0, 0, 0, 0, 255, 255]);
  const large = new Uint8ClampedArray(4 * 8 * 8);
  transferPrint(large, 8, 8, image, square, fit);
  const edge = large.slice(4 * 8 * 4, 4 * 8 * 4 + 4);
  assert.deepEqual([...edge], [255, 0, 0, 96]);
  const rotated = new Uint8ClampedArray(16);
  transferPrint(rotated, 2, 2, image, square, { ...fit, rotation: 90 });
  assert.deepEqual(rotated.slice(4, 8), Uint8ClampedArray.of(255, 0, 0, 255));
});
test("guessSurface locates an off-center product, with an editable default on a blank photo", () => {
  const w = 90,
    h = 90,
    photo = new Uint8ClampedArray(w * h * 4).fill(255);
  assert(validSurface(guessSurface(photo, w, h)));
  for (let y = 13; y < 70; y++) for (let x = 3; x < 48; x++) photo.set([58, 75, 100, 255], (y * w + x) * 4);
  const q = guessSurface(photo, w, h);
  assert(validSurface(q));
  assert(q.every(([x, y]) => x > 3 / w && x < 48 / w && y > 13 / h && y < 70 / h));
});
