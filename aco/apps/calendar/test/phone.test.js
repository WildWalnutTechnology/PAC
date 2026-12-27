import { test } from "node:test";
import assert from "node:assert/strict";
import { isPhoneCalendar, timelineLayout } from "../public/phone.js";

test("iPhone owns navigation in portrait and landscape, narrow iPad and Mac windows do not", () => {
  assert.equal(isPhoneCalendar("Mozilla/5.0 (iPhone; CPU iPhone OS) PAC-iPhone/1.0", false), true);
  assert.equal(isPhoneCalendar("Mozilla/5.0 (Macintosh) PAC-iPhone/1.0", false), true);
  assert.equal(isPhoneCalendar("Mozilla/5.0 (iPad; CPU OS) PAC-iPad/1.0", true), false);
  assert.equal(isPhoneCalendar("Mozilla/5.0 (Macintosh) PAC-iPad/1.0", true), false);
  assert.equal(isPhoneCalendar("Mozilla/5.0 (Macintosh)", true), false);
  assert.equal(isPhoneCalendar("Mozilla/5.0 (Windows NT)", false), false);
});

test("hour grid preserves offsets, short-event minimums and separate days", () => {
  assert.deepEqual(timelineLayout([]), []);
  const [first, second] = timelineLayout([
    { start: 0, end: 30, event: "continued" },
    { start: 14 * 60, end: 15 * 60, event: "meeting" },
  ]);
  assert.deepEqual(first, { event: "continued", lane: 0, top: 0, height: 36, columns: 1 });
  assert.deepEqual(second, { event: "meeting", lane: 0, top: 938, height: 67, columns: 1 });
});

test("overlaps retain independent lanes and reuse space after the last collision", () => {
  const slots = timelineLayout([
    { start: 0, end: 180 },
    { start: 0, end: 60 },
    { start: 30, end: 90 },
    { start: 60, end: 120 },
    { start: 180, end: 240 },
  ]);
  assert.deepEqual(slots.map((item) => item.lane), [0, 1, 2, 1, 0]);
  assert.deepEqual(slots.map((item) => item.columns), [3, 3, 3, 3, 1]);
});

test("two small, adjacent events do not obscure each other's tap targets", () => {
  const [first, second] = timelineLayout([
    { start: 60, end: 70 },
    { start: 70, end: 80 },
  ]);
  assert.ok(first.top + first.height > second.top);
  assert.notEqual(first.lane, second.lane);
  assert.equal(first.columns, 2);
});
