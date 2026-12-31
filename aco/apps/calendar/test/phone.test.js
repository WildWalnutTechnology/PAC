import { test } from "node:test";
import assert from "node:assert/strict";
import { coveredHour, durationLabel, isPhoneCalendar, searchEvents, timelineLayout } from "../public/phone.js";

test("iPhone owns navigation in portrait and landscape, narrow iPad and Mac windows do not", () => {
  assert.equal(isPhoneCalendar("Mozilla/5.0 (iPhone; CPU iPhone OS) PAC-iPhone/1.0", false), true);
  assert.equal(isPhoneCalendar("Mozilla/5.0 (Macintosh) PAC-iPhone/1.0", false), true);
  assert.equal(isPhoneCalendar("Mozilla/5.0 (iPad; CPU OS) PAC-iPad/1.0", true), false);
  assert.equal(isPhoneCalendar("Mozilla/5.0 (Macintosh) PAC-iPad/1.0", true), false);
  assert.equal(isPhoneCalendar("Mozilla/5.0 (Macintosh)", true), false);
  assert.equal(isPhoneCalendar("Mozilla/5.0 (Windows NT)", false), false);
});

test("only a valid phone screen can opt into the touch fallback", () => {
  for (const ua of ["Macintosh", "iPad", "Windows NT 10.0", "X11; Linux x86_64", "CrOS x86_64"]) {
    assert.equal(isPhoneCalendar(ua, true, null, 390), false, ua);
  }
  assert.equal(isPhoneCalendar("Android", true, null, 0), false);
  assert.equal(isPhoneCalendar("Android", true, null, 500), true);
  assert.equal(isPhoneCalendar("Android", true, null, 501), false);
  assert.equal(isPhoneCalendar("Android", false, null, 390), false);
});

test("the time badge replaces only the overlapping hour label", () => {
  assert.equal(coveredHour(0), 0);
  assert.equal(coveredHour(60), 1);
  assert.equal(coveredHour(82), null);
  assert.equal(coveredHour(98), null);
  assert.equal(coveredHour(111), 2);
  assert.equal(coveredHour(1439), null);
});

test("hour grid preserves offsets, short-event minimums and separate days", () => {
  assert.deepEqual(timelineLayout([]), []);
  const [first, second] = timelineLayout([
    { start: 0, end: 30, event: "continued" },
    { start: 14 * 60, end: 15 * 60, event: "meeting" },
  ]);
  assert.deepEqual(first, { event: "continued", lane: 0, top: 0, height: 44, columns: 1 });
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
  for (const start of [70, 95]) {
    const [first, second] = timelineLayout([
      { start: 60, end: 70 },
      { start, end: start + 10 },
    ]);
    assert.ok(first.top + first.height > second.top);
    assert.notEqual(first.lane, second.lane);
    assert.equal(first.columns, 2);
  }
});

test("the explicit layout works in a generic WebView while keeping the iPad shell", () => {
  assert.equal(isPhoneCalendar("Macintosh", false, "phone"), true);
  assert.equal(isPhoneCalendar("Macintosh PAC-iPad/1", false, "phone"), false);
  assert.equal(isPhoneCalendar("iPad", false, "phone"), false);
  assert.equal(isPhoneCalendar("Macintosh", false, "iphone"), false);
});

test("search includes overlapping events and excludes adjacent days in the fetched grid", () => {
  const dates = {
    eventStart: (event) => new Date(2026, 11, event.from),
    eventEnd: (event) => new Date(2026, 11, event.to),
  };
  const month = new Date(2026, 11, 1);
  const events = [
    { from: -2, to: 1, title: "PAC" },
    { from: -1, to: 2, location: "PAC" },
    { from: 1, to: 2, notes: "Build Pac" },
    { from: 30, to: 34, title: "开会" },
    { from: 32, to: 34, title: "PAC" },
  ];
  assert.deepEqual(searchEvents(events, " pac ", month, dates), events.slice(1, 3));
  assert.deepEqual(searchEvents(events, "", month, dates), events.slice(1, 4));
});

test("new appointments show local durations and inclusive all-day dates", () => {
  assert.equal(durationLabel("2026-12-31T23:00", "2027-01-01T00:30", false), "1 小时 30 分钟");
  assert.equal(durationLabel("2026-12-31", "2027-01-01", true), "共 2 天");
  assert.equal(durationLabel("2026-12-31", "2026-12-31", true), "共 1 天");
  assert.equal(durationLabel("2026-12-31", "", true), "");
  assert.match(durationLabel("2026-12-31T23:00", "2026-12-31T22:59", false), /结束时间/);
});
