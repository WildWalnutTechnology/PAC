import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";

import * as NodeFSP from "node:fs/promises";
import { appLinkBase, createPacAppBridge, printOnDevice } from "../src/browser.js";

NodeTest.it("works as the standalone pac-bridge.js served by Calendar", async () => {
  const source = await NodeFSP.readFile(new URL("../src/browser.js", import.meta.url), "utf8");
  const bridge = await import("data:text/javascript," + encodeURIComponent(source));
  NodeAssert.equal(typeof bridge.createPacAppBridge, "function");
  NodeAssert.equal(printOnDevice(null, { mode: "print", name: "example", css: "" }), false);
});

NodeTest.describe("createPacAppBridge", () => {
  NodeTest.it("opens only a typed application source during user activation", () => {
    const posted = [];
    const activation = { isActive: false };
    const navigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { userActivation: activation },
    });
    globalThis.window = {
      parent: { postMessage: (msg) => posted.push(msg) },
      addEventListener() {},
      removeEventListener() {},
    };
    try {
      const bridge = createPacAppBridge({ appId: "pac.docs" });
      const source = {
        appId: "pac.sheets",
        id: "book1",
        revision: 7,
        sheetId: "a",
        range: "B2:C4",
      };
      NodeAssert.equal(bridge.openSource(source), false);
      activation.isActive = true;
      for (const bad of [
        { appId: "pac.terminal" },
        { id: "../secret" },
        { id: "https://other.test" },
        { revision: -1 },
        { range: "A1:INVALID" },
        { sheetId: undefined },
        { range: "A1?x=y" },
      ]) {
        NodeAssert.equal(bridge.openSource({ ...source, ...bad }), false);
      }
      NodeAssert.equal(
        bridge.openSource({ ...source, text: "do not forward", url: "/private" }),
        true,
      );
      NodeAssert.deepEqual(posted, [{ type: "pac:open-source", target: source }]);
      bridge.dispose();
      const context = createPacAppBridge({ appId: "pac.docs", debounceMs: 0 });
      context.reportContext({ target: "doc-1" });
      context.reportContext({});
      context.dispose();
      NodeAssert.deepEqual(posted.slice(1), [
        { type: "pac.app.context", appId: "pac.docs", target: "doc-1" },
        { type: "pac.app.context", appId: "pac.docs" },
      ]);
    } finally {
      delete globalThis.window;
      if (navigator) Object.defineProperty(globalThis, "navigator", navigator);
      else delete globalThis.navigator;
    }
  });

  NodeTest.it(
    "posts pac.app.ready, debounced pac.app.context, pac.app.askAgent, and handles pac.app.navigate",
    (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const posted = [];
      const listeners = new Set();
      const fakeParent = {
        postMessage: (msg) => posted.push(msg),
      };
      globalThis.window = {
        parent: fakeParent,
        addEventListener: (_type, fn) => listeners.add(fn),
        removeEventListener: (_type, fn) => listeners.delete(fn),
      };
      try {
        const bridge = createPacAppBridge({ appId: "pac.paper", debounceMs: 10 });
        NodeAssert.equal(bridge.announceReady({ navigate: true }), true);
        NodeAssert.deepEqual(posted.at(-1), {
          type: "pac.app.ready",
          appId: "pac.paper",
          navigate: true,
        });

        bridge.reportContext({ target: "doc-1", title: "Home", page: "Page 1" });
        bridge.reportContext({ target: "doc-2", title: "Pricing", page: "Page 2" });
        t.mock.timers.tick(30);
        // Debounced: only the latest context is sent.
        const contextMsgs = posted.filter((m) => m.type === "pac.app.context");
        NodeAssert.equal(contextMsgs.length, 1);
        NodeAssert.equal(contextMsgs[0].target, "doc-2");
        NodeAssert.equal(contextMsgs[0].title, "Pricing");

        bridge.reportContext({ target: "doc-1" });
        bridge.reportContext({ target: "doc-2", title: "Pricing", page: "Page 2" });
        t.mock.timers.tick(30);
        NodeAssert.equal(posted.filter((m) => m.type === "pac.app.context").length, 1);

        bridge.askAgent({ prompt: "Adjust spacing", target: "doc-2" });
        NodeAssert.deepEqual(posted.at(-1), {
          type: "pac.app.askAgent",
          appId: "pac.paper",
          prompt: "Adjust spacing",
          target: "doc-2",
        });

        const navigated = [];
        bridge.onNavigate((target) => navigated.push(target));
        for (const fn of listeners) {
          fn({ source: fakeParent, data: { type: "pac.app.navigate", target: "doc-9" } });
        }
        NodeAssert.deepEqual(navigated, ["doc-9"]);
        bridge.dispose();
      } finally {
        delete globalThis.window;
      }
    },
  );
});

NodeTest.it("does not share a frame, tunnel, login ticket, or path session", () => {
  const base = (url, embedded = false) => {
    const page = { location: new URL(url) };
    page.parent = embedded ? {} : page;
    return appLinkBase("pac.docs", page);
  };
  for (const url of [
    "http://127.0.0.1:12345/pac/app/pac.docs/~s/expires/",
    "https://127.0.0.2/",
    "https://[::1]/",
    "https://docs.localhost./",
    "https://example.org/pac/app/pac.docs/~s/expires/",
    "https://example.org/~s/expires/",
  ])
    NodeAssert.equal(base(url), "pac.docs");
  NodeAssert.equal(base("https://example.org/ticket/", true), "pac.docs");
  NodeAssert.equal(
    base("https://example.org/docs/?ticket=private#selection"),
    "https://example.org/docs/",
  );
});
