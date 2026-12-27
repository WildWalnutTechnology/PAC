import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { beforeEach, test } from "node:test";
import { createAnalytics, webPreferenceKey } from "../shared/pac-analytics/src/index.ts";

// Exercise the real stateless SDK with a dummy token. Never contact a live project.
const token = "phc_" + "t".repeat(32);
const requests = [];
const storage = new Map();
const browser = {};
Object.defineProperties(globalThis, {
  window: { value: new EventTarget(), configurable: true },
  navigator: { value: browser, configurable: true },
  localStorage: {
    value: {
      get length() {
        return storage.size;
      },
      key: (index) => [...storage.keys()][index] ?? null,
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    configurable: true,
  },
});
globalThis.fetch = async (url, options) => {
  requests.push({ url, options, body: JSON.parse(options.body) });
  return Response.json({ status: 1 });
};
await import("../shared/pac-analytics/src/posthog.ts");
const events = () => requests.flatMap(({ body }) => body.batch);

beforeEach(() => {
  requests.length = 0;
  storage.clear();
  delete browser.doNotTrack;
  delete browser.globalPrivacyControl;
});

test("a new web profile starts once after policy approval and sends only declared fields", async () => {
  const analytics = createAnalytics("web", token, "1.2.3");
  assert.equal(analytics.initializeDefault(false), false);
  assert.equal(storage.size, 0);
  assert.equal(analytics.initializeDefault(true), true);
  const id = analytics.grant();
  assert.ok(id);
  assert.equal(analytics.initializeDefault(true), false);
  assert.equal(createAnalytics("web", token).grant(), id);
  const usage = analytics.scoped(() => true, "private-app");
  usage.page("files");
  usage.page("/private-path");
  usage.action("bot_send_started");
  usage.action("private-action");
  usage.action("desktop_search_result_opened");
  const done = usage.measure("bot_send");
  done("success");
  done("failure");
  await setImmediate();
  const sent = events();
  assert.deepEqual(
    sent.map(({ event }) => event),
    ["pac_page_viewed", "pac_bot_send_started", "pac_bot_send"],
  );
  assert.equal(sent[0].properties.page, "files");
  assert.equal(sent[2].properties.result, "success");
  assert.ok(sent[2].properties.duration_ms >= 0);
  for (const { properties, distinct_id } of sent) {
    assert.equal(distinct_id, id);
    assert.equal(properties.surface, "web");
    assert.equal(properties.distribution, "community");
    assert.equal(properties.app_version, "1.2.3");
    assert.equal(properties.$process_person_profile, false);
    assert.equal(properties.$geoip_disable, true);
    const allowed = new Set([
      "$lib",
      "$lib_version",
      "$geoip_disable",
      "$process_person_profile",
      "surface",
      "distribution",
      "app_version",
      "page",
      "result",
      "duration_ms",
    ]);
    assert.deepEqual(
      Object.keys(properties).filter((key) => !allowed.has(key)),
      [],
    );
  }
  for (const { url, options, body } of requests) {
    assert.equal(new URL(url).origin, "https://us.i.posthog.com");
    assert.equal(options.credentials, "omit");
    assert.equal(options.referrerPolicy, "no-referrer");
    assert.equal(body.api_key, token);
    assert.deepEqual(Object.keys(body).sort(), ["api_key", "batch", "sent_at"]);
    assert.deepEqual(Object.keys(body.batch[0]).sort(), [
      "distinct_id",
      "event",
      "properties",
      "timestamp",
      "uuid",
    ]);
    assert.doesNotMatch(options.body, /private-|\$current_url|\$referrer|app_kind/);
  }
});

test("opt-out erases the ID, survives reload, and cancels pending reports across tabs", async () => {
  const first = createAnalytics("web", token);
  first.initializeDefault(true);
  const id = first.grant();
  const usage = first.scoped(() => true);
  usage.page("files");
  const done = usage.measure("file_upload");
  const second = createAnalytics("web", token);
  assert.equal(second.enable(false), true);
  assert.deepEqual([...storage], [[webPreferenceKey, "off"]]);
  const reopened = createAnalytics("web", token);
  assert.equal(reopened.initializeDefault(true), false);
  assert.equal(first.grant(), null);
  usage.page("desktop");
  assert.equal(reopened.enable(true), true);
  assert.notEqual(first.grant(), id);
  done("success");
  await setImmediate();
  assert.equal(requests.length, 0);
});

test("a legacy visit without an ID and invalid preferences never silently enroll", () => {
  storage.set("pac:web:visit:old", "/pac/files");
  const returning = createAnalytics("web", token);
  assert.equal(returning.initializeDefault(true), false);
  assert.equal(returning.grant(), null);
  assert.equal(storage.get(webPreferenceKey), "off");
  storage.clear();
  storage.set(webPreferenceKey, "invalid");
  const invalid = createAnalytics("web", token);
  assert.equal(invalid.initializeDefault(true), false);
  assert.equal(invalid.grant(), null);
});

test("browser privacy signals, blocked storage, missing tokens and workspace revocation stop events", async () => {
  assert.equal(createAnalytics("web", "").initializeDefault(true), false);
  const analytics = createAnalytics("web", token);
  for (const [key, value] of [
    ["doNotTrack", "1"],
    ["globalPrivacyControl", true],
  ]) {
    browser[key] = value;
    assert.equal(analytics.initializeDefault(true), false);
    assert.equal(analytics.enable(true), false);
    delete browser[key];
  }
  assert.equal(storage.size, 0);
  analytics.initializeDefault(true);
  let permitted = true;
  const usage = analytics.scoped(() => permitted);
  usage.page("files");
  permitted = false;
  await setImmediate();
  permitted = true;
  browser.doNotTrack = "1";
  usage.page("files");
  delete browser.doNotTrack;
  browser.globalPrivacyControl = true;
  usage.action("workspace_opened");
  delete browser.globalPrivacyControl;
  const save = localStorage.setItem;
  try {
    localStorage.setItem = () => {
      throw new Error("Storage denied");
    };
    assert.equal(analytics.enable(false), false);
    assert.equal(analytics.grant(), null);
    usage.action("workspace_opened");
  } finally {
    localStorage.setItem = save;
  }
  await setImmediate();
  assert.equal(requests.length, 0);
});
