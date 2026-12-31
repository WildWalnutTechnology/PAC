import assert from "node:assert/strict";
import { test } from "node:test";
import { isBoardPhone } from "../src/client/phoneLayout.js";

test("phone layout follows an explicit iframe marker, not the width of a resized desktop", () => {
  assert.equal(isBoardPhone("Macintosh", "phone", 1024, false), true);
  assert.equal(isBoardPhone("Macintosh", null, 390, true), false);
  assert.equal(isBoardPhone("Windows", null, 390, false), false);
  assert.equal(isBoardPhone("Macintosh PAC-iPad/1", "phone", 390, true), false);
  assert.equal(isBoardPhone("iPad", null, 390, true), false);
});

test("legacy phones remain supported in both orientations", () => {
  assert.equal(isBoardPhone("Macintosh PAC-iPhone/1", null, 932, false), true);
  assert.equal(isBoardPhone("iPhone", null, 932, false), true);
  assert.equal(isBoardPhone("Android", null, 390, true), true);
  assert.equal(isBoardPhone("Android", null, 768, true), false);
});

test("only a valid phone screen can opt into the touch fallback", () => {
  for (const ua of ["Windows NT 10.0", "X11; Linux x86_64", "CrOS x86_64"]) {
    assert.equal(isBoardPhone(ua, null, 390, true), false, ua);
  }
  assert.equal(isBoardPhone("Android", null, 0, true), false);
  assert.equal(isBoardPhone("Android", null, 500, true), true);
  assert.equal(isBoardPhone("Android", null, 501, true), false);
  assert.equal(isBoardPhone("Android", null, 390, false), false);
});
