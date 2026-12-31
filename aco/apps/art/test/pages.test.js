import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPage, deletePage, initPages, switchPage } from "../public/pageData.js";
import { projectsAt, validateProject } from "../src/projects.js";
import { artTools } from "../src/tools.js";
import manifest from "../pac-app.json" with { type: "json" };

const layer = { id: "card", kind: "rect", x: 4, y: 2, w: 120, h: 40 };
const thread = {
  id: "review",
  resolved: true,
  x: 504,
  y: -92,
  posts: [
    { id: "a", at: 10, text: "标题需要对齐" },
    { id: "b", at: 20, text: "已调整" },
  ],
};
const owner = { kind: "user", id: "owner", label: "Owner" };
const hub = { publish() {} };
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "pac-art-pages-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, store: await projectsAt(dir, hub) };
}

test("legacy projects keep layers, backgrounds, comments and in-flight targets across page switches", async (t) => {
  const { dir, store } = await fixture(t);
  const legacy = {
    id: "legacy",
    version: 1,
    title: "海报",
    nodes: [layer],
    background: "#112233",
    messages: [
      {
        id: "job",
        role: "assistant",
        text: "",
        job: { kind: "image", prompt: "sunrise", state: "pending", id: "pac-media-test" },
      },
    ],
  };
  await writeFile(join(dir, "legacy.json"), JSON.stringify(legacy));
  const doc = await store.read(legacy.id);
  doc.pages[0].comments.push(thread);
  const second = createPage(doc, randomUUID);
  switchPage(doc, second.id);
  assert.equal(doc.pageId, second.id);
  assert.equal(doc.background, "auto");
  assert.deepEqual(doc.nodes, []);
  assert.equal(doc.messages[0].pageId, "main");
  assert.throws(() => deletePage(doc, "main"));
  doc.nodes.push({ ...layer, id: "second" });
  const saved = await store.replace(doc.id, 1, doc, owner);
  assert.equal((await store.list())[0].count, 2);
  const restored = await (await projectsAt(dir, hub)).read(doc.id);
  assert.deepEqual(restored, saved);
  switchPage(restored, "main");
  assert.deepEqual(restored.nodes, [layer]);
  assert.equal(restored.background, "#112233");
  assert.deepEqual(restored.pages[0].comments, [thread]);
  assert.equal(restored.pages[0].nodes, undefined);
  const copy = createPage(restored, randomUUID, restored.pages[0]);
  assert.notEqual(copy.nodes[0].id, layer.id);
  copy.nodes[0].w = 24;
  assert.equal(restored.nodes[0].w, 120);
  deletePage(restored, copy.id);
  deletePage(restored, second.id);
  assert.throws(() => deletePage(restored, "main"));
  assert.equal(restored.pages.length, 1);
});

test("MCP edits and image placement target the requested page with project-wide version checks", async (t) => {
  const { store } = await fixture(t);
  const doc = await store.create(
    { title: "页面", nodes: [layer], messages: [{ id: "private", text: "草稿", role: "user" }] },
    owner,
  );
  const second = createPage(doc, randomUUID);
  second.comments.push(thread);
  await store.replace(doc.id, 1, doc, owner);
  const image = "a".repeat(64) + ".webp";
  const mcp = artTools(manifest, store, { put: async () => ({ id: image }) });
  const call = async (name, args = {}) =>
    (
      await mcp.dispatch(
        {
          id: 1,
          jsonrpc: "2.0",
          method: "tools/call",
          params: { name, arguments: { id: doc.id, pageId: second.id, ...args } },
        },
        { visitor: { kind: "thread", id: "t" } },
      )
    ).result;
  const read = (await call("project.read")).structuredContent;
  assert.equal(read.pageId, second.id);
  assert.deepEqual(read.nodes, []);
  assert.equal(read.pages.length, 2);
  assert(!("messages" in read));
  assert(!("comments" in read.pages[1]));
  assert.equal((await call("project.read", { pageId: "missing" })).isError, true);
  const upsert = [{ ...layer, id: "extra", x: 250 }];
  const result = await call("project.edit", { expectedVersion: 2, upsert });
  assert.equal(result.structuredContent.version, 3);
  assert.equal((await call("project.edit", { expectedVersion: 2, remove: ["extra"] })).isError, true);
  const inserted = await call("place_image", { expectedVersion: 3, base64: "YQ==" });
  assert.equal(inserted.structuredContent.version, 4);
  const updated = await store.read(doc.id);
  assert.equal(updated.pageId, doc.pageId);
  assert.deepEqual(updated.nodes, [layer]);
  assert.deepEqual(updated.pages[1].comments, [thread]);
  assert.equal(updated.pages[1].nodes[1].asset, image);
  assert.equal(updated.pages[1].nodes[1].x, 402);
  assert.deepEqual(updated.messages, doc.messages);
});

test("inactive pages and comment threads are validated before saving", () => {
  const doc = initPages({ title: "测试", nodes: [], messages: [], background: "auto" });
  const other = createPage(doc, randomUUID);
  other.nodes.push(layer);
  other.comments.push(thread);
  assert.doesNotThrow(() => validateProject(doc));
  for (const mutate of [
    (p) => {
      p.id = "main";
    },
    (p) => {
      p.nodes[0].x = Infinity;
    },
    (p) => {
      p.background = "orange";
    },
    (p) => {
      p.comments[0].y = NaN;
    },
    (p) => {
      p.comments[0].posts[1].text = "   ";
    },
    (p) => {
      p.comments[0].posts.push(thread.posts[0]);
    },
  ]) {
    const data = structuredClone(doc);
    mutate(data.pages[1]);
    assert.throws(() => validateProject(data), { status: 400 });
  }
});

test("a remote revision updates both canvases without changing the local tab or overwriting edits", async (t) => {
  const { store } = await fixture(t);
  const initial = await store.create({ title: "设计", nodes: [layer] }, owner);
  const other = createPage(initial, randomUUID);
  const doc = await store.replace(initial.id, 1, initial, owner);
  if (Object.getOwnPropertyDescriptor(globalThis, "localStorage")?.get)
    t.mock.getter(globalThis, "localStorage", () => ({ getItem: () => null }));
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.startsWith("icons.json?")) return Response.json({});
    assert.equal(url, "api/projects/" + doc.id);
    return Response.json(await store.read(doc.id));
  });
  const { session } = await import("../public/session.js");
  const changes = [];
  const local = session(doc, (event) => changes.push(event));
  t.after(local.close);
  const remote = await store.read(doc.id);
  switchPage(remote, other.id);
  remote.nodes.push({ ...layer, id: "remote" });
  remote.pages[0].comments.push(thread);
  await store.replace(remote.id, 2, remote, owner);
  await local.sync(3, () => false);
  assert.equal(doc.pageId, "main");
  assert.deepEqual(doc.nodes, [layer]);
  assert.equal(doc.pages[1].nodes[0].id, "remote");
  assert.deepEqual(doc.pages[0].comments, [thread]);
  assert.deepEqual(changes, ["reload"]);
  doc.nodes[0].x = 125;
  local.mark();
  await store.edit({ id: doc.id, expectedVersion: 3, title: "新版" }, owner);
  await local.sync(4, () => false);
  assert(local.conflict());
  assert.equal(doc.nodes[0].x, 125);
  await assert.rejects(local.flush(), /冲突/);
});

test("page snapshots survive restarts without leaking through project reads, conflicts or other pages", async (t) => {
  const { dir, store } = await fixture(t);
  let doc = await store.create(
    {
      title: "封面",
      nodes: [layer],
      pages: [
        { id: "main", title: "第一页", comments: [thread] },
        { id: "back", title: "封底", nodes: [], comments: [], background: "auto" },
      ],
    },
    owner,
  );
  const id = doc.id;
  doc = await store.edit({ id, expectedVersion: doc.version, upsert: [{ ...layer, x: 15 }] }, owner);
  assert.equal(doc._artHistory, undefined);
  const before = await store.history(id, "main", 1);
  assert.deepEqual(before, { nodes: [layer], background: "auto" });
  assert.equal(Object.hasOwn(before, "messages"), false);
  assert.equal(Object.hasOwn(before, "comments"), false);
  doc = await store.edit(
    { id, pageId: "back", expectedVersion: doc.version, upsert: [{ ...layer, id: "title" }] },
    owner,
  );
  assert.deepEqual(await store.history(id, "back", 2), { nodes: [], background: "auto" });
  await assert.rejects(
    () => store.history(id, "back", 1),
    (e) => e.status === 404,
  );
  await assert.rejects(
    () => store.replace(id, 1, doc, owner),
    (e) => e.code === "version_conflict" && e.latest._artHistory === undefined,
  );
  await assert.rejects(
    () => store.remove(id, 1),
    (e) => e.code === "version_conflict" && e.latest._artHistory === undefined,
  );
  switchPage(doc, "back");
  doc._artHistory = [{ data: "user cannot set this field" }];
  doc = await store.replace(id, doc.version, doc, owner);
  const restarted = await projectsAt(dir, hub);
  assert.equal((await restarted.read(id))._artHistory, undefined);
  assert.equal((await restarted.history(id, "main", null)).entries.length, 1);
  assert.deepEqual(await restarted.history(id, "main", 1), before);
  deletePage(doc, "main");
  doc = await restarted.replace(id, doc.version, doc, owner);
  await assert.rejects(
    () => restarted.history(id, "main", 1),
    (e) => e.status === 404,
  );
  doc.pages.push({ id: "main", title: "新建", nodes: [], comments: [], background: "auto" });
  doc = await restarted.replace(id, doc.version, doc, owner);
  assert.equal((await restarted.history(id, "main", null)).entries.length, 0);
  await restarted.remove(id, doc.version);
  await assert.rejects(
    () => restarted.history(id, "back", 2),
    (e) => e.status === 404,
  );
});
test("bounded canvas revision records skip metadata-only writes and retain the newest entries", async (t) => {
  const { store } = await fixture(t);
  let doc = await store.create({ nodes: [layer] }, owner);
  const { id } = doc;
  for (let i = 1; i <= 64; i++) {
    doc = await store.edit({ id, expectedVersion: doc.version, upsert: [{ ...layer, y: 10 + i }] }, owner);
  }
  doc = await store.replace(id, doc.version, { ...doc, title: "名称变更" }, owner);
  const history = await store.history(id, "main", null);
  assert.equal(history.version, 66);
  assert.equal(history.entries.length, 60);
  assert.equal(history.entries[0].version, 64);
  assert.equal(history.entries.at(-1).version, 5);
  assert.equal((await store.history(id, "main", 64)).nodes[0].y, 73);
});

test("single-layer revisions skip unrelated saves, stay on their page and never restore obsolete groups", async (t) => {
  const { store } = await fixture(t);
  const other = { ...layer, id: "other", color: "#313131" };
  const original = { ...layer, group: "first", color: "#aa5533" };
  let doc = await store.create(
    {
      nodes: [original, other],
      pages: [
        { id: "main", title: "正面", comments: [] },
        { id: "back", title: "反面", comments: [], nodes: [], background: "auto" },
      ],
    },
    owner,
  );
  const { id } = doc;
  const revise = async (changes) =>
    (doc = await store.edit({ id, expectedVersion: doc.version, upsert: [changes] }, owner));
  await revise({ ...other, x: 99 });
  await revise({ ...original, x: 14 });
  await revise({ ...original, x: 14, group: "second", hidden: true });
  await revise({ ...original, x: 14, group: "second", hidden: true, color: "#3355aa" });
  await revise({ ...other, x: 81 });
  const view = await store.history(id, "main", null, "card");
  assert.equal(view.version, doc.version);
  assert.deepEqual(
    view.entries.map((r) => [r.version, r.action, r.geometry]),
    [
      [4, "调整样式", [14, 2, 120, 40]],
      [2, "移动图层", [4, 2, 120, 40]],
    ],
  );
  const before = await store.history(id, "main", 2, "card");
  assert.deepEqual(before, { nodes: [original], background: "auto" });
  const { restoredLayer, layerContent } = await import("../public/versionedLayer.js");
  const current = doc.nodes.find((n) => n.id === "card");
  assert.deepEqual(restoredLayer(current, before.nodes[0]), { ...original, group: "second", hidden: true });
  assert.deepEqual(layerContent(original), { ...layer, color: "#aa5533" });
  await assert.rejects(() => store.history(id, "back", null, "card"), /图层/);
  await assert.rejects(() => store.history(id, "main", null, "bad id"), /检查/);
  await assert.rejects(() => store.history(id, "main", 2, "missing"), /图层/);
  assert.deepEqual((await store.history(id, "main", 2)).nodes.map((n) => n.id).sort(), ["card", "other"]);
});
