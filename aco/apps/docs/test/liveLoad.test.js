import { test } from "node:test";
import assert from "node:assert/strict";

import { liveLoad } from "../src/client/liveLoad.ts";

const flush = () => new Promise((resolve) => setImmediate(resolve));

function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const page = new EventTarget();
  page.visibilityState = "visible";
  const previous = globalThis.document;
  globalThis.document = page;
  t.after(() => {
    globalThis.document = previous;
  });
  const events = new EventTarget();
  const requests = [];
  const shown = [];
  const live = liveLoad({
    load: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
    subscribe: (listener) => {
      events.addEventListener("tree", listener);
      return () => events.removeEventListener("tree", listener);
    },
    onData: (data) => shown.push(data),
    onFirstError: () => shown.push("empty"),
  });
  return {
    live,
    requests,
    shown,
    tick: (ms) => t.mock.timers.tick(ms),
    tree: () => events.dispatchEvent(new Event("tree")),
    show(state) {
      page.visibilityState = state;
      page.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

test("子页面列表：变更后马上刷新，没有变更时每分钟一次", (t) => {
  const { live, requests, tick, tree } = setup(t);
  assert.equal(requests.length, 1);
  tree();
  tree();
  tick(200);
  assert.equal(requests.length, 2);
  tick(3_600_000 - 200);
  assert.equal(requests.length, 62);
  live.stop();
  tree();
  tick(120_000);
  assert.equal(requests.length, 62);
});

test("子页面列表：页面隐藏时不请求，回来时刷新一次", (t) => {
  const { live, requests, tick, tree, show } = setup(t);
  tree();
  show("hidden");
  tree();
  tick(3_600_000);
  assert.equal(requests.length, 1);
  show("visible");
  assert.equal(requests.length, 2);
  live.stop();
});

test("子页面列表：旧响应不覆盖新响应，刷新失败保留已有列表", async (t) => {
  const { live, requests, shown } = setup(t);
  live.reload();
  requests[1].resolve("new");
  await flush();
  requests[0].resolve("old");
  live.reload();
  requests[2].reject(new Error("offline"));
  await flush();
  assert.deepEqual(shown, ["new"]);
  live.stop();
});

test("子页面列表：第一次加载失败时显示空列表", async (t) => {
  const { live, requests, shown } = setup(t);
  requests[0].reject(new Error("offline"));
  await flush();
  assert.deepEqual(shown, ["empty"]);
  live.stop();
});
