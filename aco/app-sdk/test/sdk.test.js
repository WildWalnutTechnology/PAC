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
  ProjectedStore,
  VersionedStore,
  createMcpServer,
  createSseHub,
} from "../src/index.js";

const { test } = NodeTest;
const assert = NodeAssert;
const { createServer } = NodeHttp;
const { mkdir, mkdtemp, rename, rm, stat, utimes, writeFile } = NodeFSP;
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

test("VersionedStore compacts old records without losing edit receipts", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pac-sdk-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = await new VersionedStore(dir).init();
  const file = store.pathFor("doc");
  const receipt = { id: "a".repeat(32), version: 1 };
  const original = { version: 1, title: "a\nb", items: [{ text: "你好" }] };
  await writeFile(file, JSON.stringify({ ...original, _pacEdit: receipt }, null, 2));
  assert.deepEqual(await store.read("doc"), original);
  const updatedBy = { kind: "user", id: "owner" };
  const saved = await store.write("doc", 1, (doc) => doc, { keepEdit: true, updatedBy });
  const encoded = await NodeFSP.readFile(file, "utf8");
  assert.equal(encoded, JSON.stringify({ ...saved, _pacEdit: receipt }));
  assert.deepEqual(await store.read("doc"), {
    ...original,
    version: 2,
    updatedAt: saved.updatedAt,
    updatedBy,
  });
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

// A projected store that reports which files each list read, next to what list() returns.
async function projected(t, project, dir) {
  if (!dir) {
    dir = await mkdtemp(join(tmpdir(), "pac-sdk-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
  }
  const store = await new ProjectedStore(dir, project).init();
  const read = store.read.bind(store);
  const reads = [];
  store.read = (key) => (reads.push(key), read(key));
  const check = async () => {
    reads.length = 0;
    const got = await store.listProjected();
    const used = reads.splice(0).sort();
    assert.deepEqual(got, (await store.list()).map(project));
    reads.length = 0;
    return used;
  };
  return { dir, store, reads, check };
}

const summary = (doc) => ({ title: doc.title, version: doc.version, by: doc.updatedBy });

// Files count as settled two seconds after their last change. Move the clock, not the test.
function later(t, ms = 5_000) {
  const now = Date.now;
  t.after(() => (Date.now = now));
  Date.now = () => now() + ms;
}

test("ProjectedStore reads only changed files and otherwise lists like list()", async (t) => {
  const { dir, store, check } = await projected(t, summary);
  assert.deepEqual(await check(), []);
  for (const key of ["b", "a", "c"]) {
    const doc = () => ({ title: key, body: "x" });
    await store.write(key, 0, doc, { updatedBy: { id: "one" } });
  }
  // Just written: read every time, in case a file changes again within one timestamp tick.
  assert.deepEqual(await check(), ["a", "b", "c"]);
  assert.deepEqual(await check(), ["a", "b", "c"]);
  later(t);
  assert.deepEqual(await check(), ["a", "b", "c"]);
  assert.deepEqual(await check(), []);

  await store.write("a", 1, (doc) => ({ ...doc, title: "A" }));
  assert.deepEqual(await check(), ["a"]);
  assert.deepEqual(await check(), []);
  await store.remove("b", 1);
  assert.deepEqual(await check(), []);

  // Another process replaces, rewrites in place, renames, deletes and adds files.
  const other = await new VersionedStore(dir).init();
  await other.write("a", 2, (doc) => ({ ...doc, title: "B" }));
  assert.deepEqual(await check(), ["a"]);
  const path = store.pathFor("c");
  const before = await stat(path);
  await writeFile(path, JSON.stringify({ ...(await store.read("c")), title: "C" }));
  await utimes(path, before.atime, before.mtime); // Same size and, as far as a tool can, same time.
  assert.equal((await stat(path)).size, before.size);
  assert.deepEqual(await check(), ["c"]);
  await rename(path, store.pathFor("d"));
  assert.deepEqual(await check(), ["d"]);
  await rm(store.pathFor("d"));
  await other.write("e", 0, () => ({ title: "e" }));
  await utimes(store.pathFor("e"), 1, 1); // A restored backup carries an old time.
  assert.deepEqual(await check(), ["e"]);

  // Files that are not documents, and a restart.
  await writeFile(join(dir, "a.json.1.tmp"), "{");
  await writeFile(store.pathFor("null"), "null");
  assert.deepEqual(await check(), ["null"]);
  assert.deepEqual(await (await projected(t, summary, dir)).check(), ["a", "e", "null"]);

  // The folder disappears and comes back with a document of the same name.
  await rm(dir, { recursive: true });
  assert.deepEqual(await check(), []);
  await mkdir(dir);
  await other.write("a", 0, () => ({ title: "new" }));
  assert.deepEqual(await check(), ["a"]);
});

test("ProjectedStore sees a same-size rewrite within one timestamp tick", async (t) => {
  const { store, check } = await projected(t, summary);
  const path = store.pathFor("doc");
  for (const title of "abcdefghij") {
    await writeFile(path, JSON.stringify({ title, version: 1 }));
    assert.deepEqual(await check(), ["doc"]);
  }
});

test("ProjectedStore fails like list() and recovers", async (t) => {
  const { dir, store, check } = await projected(t, summary);
  await store.write("good", 0, () => ({ title: "good" }));
  later(t);
  await check();
  const same = async () => {
    const expected = await store.list().then(assert.fail, (error) => error);
    for (let i = 0; i < 2; i++) {
      await assert.rejects(store.listProjected(), (error) => {
        assert.deepEqual(
          [error.name, error.code, error.message],
          [expected.name, expected.code, expected.message],
        );
        return true;
      });
    }
  };
  await writeFile(store.pathFor("bad"), '{"title":');
  await same();
  await writeFile(store.pathFor("bad"), '{"title":"fixed"}');
  assert.deepEqual(await check(), ["bad"]);
  await writeFile(join(dir, "not a key.json"), "{}");
  await same();
  await rm(join(dir, "not a key.json"));
  await mkdir(join(dir, "folder.json"));
  await same();
  await rm(join(dir, "folder.json"), { recursive: true });
  assert.deepEqual(await check(), []);
});

test("ProjectedStore keeps nothing stale when a file changes during a list", async (t) => {
  const { store } = await projected(t, (doc) => doc.version);
  await store.write("doc", 0, () => ({}));
  later(t);
  const read = store.read;
  store.read = async (key) => {
    store.read = read;
    const old = await read(key);
    await store.write(key, 1, () => ({}));
    return old;
  };
  await store.listProjected();
  assert.deepEqual(await store.listProjected(), [2]);
  const lists = [];
  for (let version = 2; version < 12; version++) {
    lists.push(store.listProjected());
    await store.write("doc", version, () => ({}));
    lists.push(store.listProjected());
  }
  await Promise.all(lists);
  assert.deepEqual(await store.listProjected(), [12]);
});

test("ProjectedStore protects and bounds what it keeps", async (t) => {
  const { store, check } = await projected(t, summary);
  const title = "x".repeat(5 * 1024 * 1024);
  for (const key of ["a", "b", "c", "d"]) {
    await store.write(key, 0, () => ({ title }), { updatedBy: { id: "one" } });
  }
  later(t);
  assert.equal((await check()).length, 4);
  const [left] = await check();
  assert.deepEqual(await check(), [left], "the one that does not fit is read every time");
  const list = await store.listProjected();
  assert.throws(() => (list[0].by.id = "changed"), TypeError);
  list.length = 0;
  assert.deepEqual(await check(), [left]);
  const other = ["a", "b", "c", "d"].find((key) => key !== left);
  await store.remove(other, 1);
  assert.deepEqual(await check(), [left], "a deleted file gives its room back");
  assert.deepEqual(await check(), []);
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
