import assert from "node:assert/strict";
import { test } from "node:test";
import { arrange, arrangeBlocks, snapMove } from "../public/alignment.js";

test("edge and centre guides use screen tolerance, constrain motion and retain all matching neighbours", () => {
  const base = { x: 10, y: 20, w: 110, h: 60 };
  const targets = [
    { x: 180, y: 100, w: 150, h: 80 },
    { x: 180, y: 240, w: 150, h: 80 },
  ];
  const result = snapMove(base, targets, 58, 91, 2);
  assert.equal(result.x, 60);
  assert.equal(result.y, 90);
  assert.deepEqual(result.guides, [
    { axis: "y", line: 180, from: 100, to: 320 },
    { axis: "x", line: 140, from: 70, to: 330 },
  ]);
  assert.deepEqual(snapMove(base, targets, 57, 86, 2), { x: 57, y: 86, guides: [] });
  assert.equal(snapMove(base, targets, 57, 86, 1, true).x, 0);
  assert.equal(snapMove(base, targets, 59, 7, 2, true).y, 0);
});

test("alignment moves the selected frame contents once, leaves locked items alone and keeps a group together", () => {
  const nodes = [
    { kind: "frame", id: "frame", x: 10, y: 20, w: 100, h: 100 },
    { kind: "text", id: "label", x: 30, y: 40, w: 80, h: 20 },
    { kind: "text", id: "lock", x: 20, y: 50, w: 80, h: 20, locked: true },
    { kind: "text", id: "next", group: "a", x: 210, y: 130, w: 10, h: 10 },
    { kind: "text", id: "next2", group: "a", x: 250, y: 150, w: 30, h: 20 },
    { kind: "text", id: "last", x: 500, y: 60, w: 50, h: 40 },
  ];
  const measure = (items) => {
    const x = Math.min(...items.map((n) => n.x)),
      y = Math.min(...items.map((n) => n.y));
    return {
      x,
      y,
      w: Math.max(...items.map((n) => n.x + n.w)) - x,
      h: Math.max(...items.map((n) => n.y + n.h)) - y,
    };
  };
  const process = (action) => {
    const blocks = arrangeBlocks(
      nodes,
      nodes,
      measure,
      (f, n) => n.x >= f.x && n.x < f.x + f.w && n.y >= f.y && n.y < f.y + f.h,
    );
    assert.equal(blocks.length, 3);
    arrange(blocks, action);
  };
  process("space-x");
  assert.deepEqual(
    nodes.map((n) => n.x),
    [10, 30, 20, 270, 310, 500],
  );
  process("align-bottom");
  assert.deepEqual(
    nodes.map((n) => n.y),
    [70, 90, 50, 130, 150, 130],
  );
  process("align-x");
  assert.deepEqual(
    nodes.map((n) => n.x),
    [230, 250, 20, 245, 285, 255],
  );
});
