import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeHttp from "node:http";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  VISITOR_HEADER,
  readVisitor,
  checkVersion,
  VersionConflictError,
  VersionedStore,
  createMcpServer,
  createSseHub,
} from "../src/index.js";

const { test } = NodeTest;
const assert = NodeAssert;
const { createServer } = NodeHttp;
const { mkdtemp, rm } = NodeFSP;
const { tmpdir } = NodeOS;
const { join } = NodePath;

test("readVisitor parses the gateway header", () => {
  const v = readVisitor({
    headers: { [VISITOR_HEADER]: JSON.stringify({ kind: "bot", id: "b1", label: "日报助手" }) },
  });
  assert.deepEqual(v, { kind: "bot", id: "b1", label: "日报助手" });
  const b64 = Buffer.from(JSON.stringify({ kind: "user", id: "u1", label: "你" })).toString(
    "base64",
  );
  assert.equal(readVisitor(b64)?.label, "你");
  assert.equal(readVisitor({ headers: {} }), null);
  assert.equal(readVisitor("{not json"), null);
  assert.equal(readVisitor(JSON.stringify({ kind: "root", id: "x" })), null);
  for (const mixed of [{ botId: "b1" }, { threadId: "t1" }, { agent: { driver: "test" } }]) {
    assert.equal(readVisitor(JSON.stringify({ kind: "user", id: "u1", ...mixed })), null);
  }
  assert.equal(
    readVisitor(new Headers({ [VISITOR_HEADER]: JSON.stringify({ kind: "thread", id: "t" }) }))
      ?.label,
    "t",
  );
});

test("checkVersion throws a conflict with the latest value", () => {
  checkVersion({ version: 3 }, 3);
  checkVersion({ version: 3 }, undefined);
  assert.throws(
    () => checkVersion({ version: 4, data: "x" }, 3),
    (error) =>
      error instanceof VersionConflictError &&
      error.latestVersion === 4 &&
      error.latest.data === "x",
  );
});

test("VersionedStore increments versions and rejects stale writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pac-sdk-"));
  try {
    const store = await new VersionedStore(dir).init();
    const a = await store.write("doc", 0, () => ({ text: "a" }), { updatedBy: "你" });
    assert.equal(a.version, 1);
    assert.equal(a.updatedBy, "你");
    const b = await store.write("doc", 1, (cur) => ({ text: cur.text + "b" }));
    assert.equal(b.version, 2);
    assert.equal(b.text, "ab");
    await assert.rejects(
      store.write("doc", 1, () => ({ text: "lost" })),
      (e) => e.code === "version_conflict" && e.latestVersion === 2,
    );
    // concurrent writers with the same expected version: exactly one wins
    const results = await Promise.allSettled([
      store.write("doc", 2, () => ({ text: "x" })),
      store.write("doc", 2, () => ({ text: "y" })),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal((await store.read("doc")).version, 3);
    assert.equal((await store.list()).length, 1);
    const updating = store.write("doc", 3, () => ({ text: "rescheduled" }));
    const staleDelete = store.remove("doc", 3);
    await updating;
    await assert.rejects(
      staleDelete,
      (e) => e instanceof VersionConflictError && e.latestVersion === 4,
    );
    assert.equal((await store.read("doc")).text, "rescheduled");
    await assert.rejects(store.write("../evil", undefined, () => ({})));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const asciiJson = (value) =>
  JSON.stringify(value).replace(
    /[\u0080-\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

function listen(handler) {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

test("MCP handler: initialize, tools/list, tools/call, errors", async () => {
  const mcp = createMcpServer({
    name: "test",
    version: "1.0.0",
    tools: [
      {
        name: "echo",
        description: "echo",
        inputSchema: { type: "object", properties: { text: { type: "string" } } },
        handler: (args, ctx) => ({ text: args.text, by: ctx.visitor?.label ?? null }),
      },
      {
        name: "conflict",
        description: "always conflicts",
        handler: () => {
          throw new VersionConflictError(1, 2, { v: 2 });
        },
      },
    ],
  });
  const server = await listen((req, res) => mcp.handle(req, res));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  const post = (body, headers = {}) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  try {
    const init = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    assert.equal(init.status, 200);
    assert.ok(init.headers.get("mcp-session-id"));
    assert.equal((await init.json()).result.serverInfo.name, "test");

    const note = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    assert.equal(note.status, 202);

    const list = await (await post({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ["echo", "conflict"],
    );

    const call = await (
      await post(
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "echo", arguments: { text: "hi" } },
        },
        // Header values must be ASCII: the gateway escapes non-ASCII as \uXXXX in JSON.
        { [VISITOR_HEADER]: asciiJson({ kind: "thread", id: "t1", label: "线程 A" }) },
      )
    ).json();
    assert.deepEqual(call.result.structuredContent, { text: "hi", by: "线程 A" });

    const conflict = await (
      await post({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "conflict" } })
    ).json();
    assert.equal(conflict.result.isError, true);
    assert.equal(conflict.result.structuredContent.latestVersion, 2);

    const unknown = await (await post({ jsonrpc: "2.0", id: 5, method: "nope" })).json();
    assert.equal(unknown.error.code, -32601);

    const bad = await fetch(url, { method: "POST", body: "{" });
    assert.equal(bad.status, 400);
    assert.equal((await fetch(url)).status, 405);

    const batch = await (
      await post([
        { jsonrpc: "2.0", id: 6, method: "ping" },
        { jsonrpc: "2.0", method: "notifications/x" },
      ])
    ).json();
    assert.equal(batch.length, 1);
  } finally {
    server.close();
  }
});

test("SSE hub publishes to matching topics", async () => {
  const hub = createSseHub({ heartbeatMs: 60_000 });
  const server = await listen((req, res) =>
    hub.handle(req, res, new URL(req.url, "http://x").searchParams.get("t") ?? "*"),
  );
  const controller = new AbortController();
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/?t=a`, {
      signal: controller.signal,
    });
    const reader = res.body.getReader();
    await reader.read(); // ": connected"
    hub.publish("b", "change", { n: 0 });
    hub.publish("a", "change", { n: 1 });
    const { value } = await reader.read();
    const text = new TextDecoder().decode(value);
    assert.match(text, /event: change\ndata: \{"n":1\}/);
    assert.doesNotMatch(text, /"n":0/);
  } finally {
    controller.abort();
    hub.close();
    server.close();
  }
});
