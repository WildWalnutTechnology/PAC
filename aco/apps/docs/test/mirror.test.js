import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, access, readdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Collab } from "../src/server/collab.js";
import { DocEvents } from "../src/server/docEvents.js";
import { DocsService } from "../src/server/docs.js";
import { Mirror, sanitizeName } from "../src/server/mirror.js";
import { DocStore } from "../src/server/store.js";

function fixture(metas, markdowns = {}) {
  const dir = mkdtemp(join(tmpdir(), "mirror-"));
  const data = mkdtemp(join(tmpdir(), "mirror-data-"));
  return Promise.all([dir, data]).then(async ([mirrorDir, dataDir]) => {
    const assetsDir = join(dataDir, "assets");
    await mkdir(assetsDir, { recursive: true });
    const store = {
      docsDir: join(dataDir, "docs"),
      assetsDir,
      list: () => metas,
      get: (id) => metas.find((m) => m.id === id),
      children: (pid) => metas.filter((m) => m.parentId === pid),
    };
    const docs = { fullMarkdown: async (id) => markdowns[id] ?? `# ${id}` };
    return { mirrorDir, store, docs };
  });
}

const meta = (id, title, parentId = null, order = 0) => ({ id, title, parentId, order });

test("sanitizeName strips forbidden chars and falls back", () => {
  assert.equal(sanitizeName('a/b\\c:d*e?"f<g>h|i'), "abcdefghi");
  assert.equal(sanitizeName("  hi  "), "hi");
  assert.equal(sanitizeName(""), "无标题");
  assert.equal(sanitizeName("x".repeat(120)).length, 80);
});

test("mirror writes nested tree with folders, dedupes sibling names", async () => {
  const { mirrorDir, store, docs } = await fixture([
    meta("a", "指南"),
    meta("b", "指南"), // 同级重名 → 指南 (2)
    meta("c", "子页", "a"),
    meta("d", "子/页", "a"),
  ]);
  const m = new Mirror({ dir: mirrorDir, store, docs });
  await m.init();
  assert.equal(await readFile(join(mirrorDir, "指南.md"), "utf8"), "# a");
  assert.equal(await readFile(join(mirrorDir, "指南 (2).md"), "utf8"), "# b");
  assert.equal(await readFile(join(mirrorDir, "指南/子页.md"), "utf8"), "# c");
  assert.equal(await readFile(join(mirrorDir, "指南/子页.md"), "utf8"), "# c");
  const names = await readdir(join(mirrorDir, "指南"));
  assert.ok(names.includes("子页.md"));
  const notice = await readFile(join(mirrorDir, "说明.md"), "utf8");
  assert.match(notice, /自动生成/);
});

test("rename/delete cleans up only indexed files; external edits survive", async () => {
  const metas = [meta("a", "旧名"), meta("b", "另一篇")];
  const { mirrorDir, store, docs } = await fixture(metas);
  const m = new Mirror({ dir: mirrorDir, store, docs });
  await m.init();
  // 外部改动：换标题后，被改的文件留着，新内容写到旁边的 (文档).md。
  await writeFile(join(mirrorDir, "旧名.md"), "hand edit");
  metas[0] = meta("a", "新名");
  await m.resync();
  assert.equal(await readFile(join(mirrorDir, "新名.md"), "utf8"), "# a");
  // 旧名.md 被外部改过 —— resync 后索引里没有它，但文件也不能被删：它还在。
  // （换名后旧路径不在新集合里；hash 不匹配 → 保留。）
  await access(join(mirrorDir, "旧名.md"));
  // 删除文档 b → 它的文件被清掉。
  metas.splice(1, 1);
  await m.resync();
  await assert.rejects(access(join(mirrorDir, "另一篇.md")));
  await access(join(mirrorDir, "旧名.md")); // 外部文件依然不动
});

test("assets are copied and links + mentions rewritten relative", async () => {
  const { mirrorDir, store, docs } = await fixture(
    [meta("a", "上", null, 0), meta("b", "下", "a", 0)],
    {
      a: "![p](api/assets/pic.png) 见 [[doc:b|下页]]",
      b: "hi",
    },
  );
  await writeFile(join(store.assetsDir, "pic.png"), "PNG");
  const m = new Mirror({ dir: mirrorDir, store, docs });
  await m.init();
  const md = await readFile(join(mirrorDir, "上/下.md"), "utf8").catch(() => "");
  const top = await readFile(join(mirrorDir, "上.md"), "utf8");
  assert.match(top, /!\[p\]\(\.\/_assets\/pic\.png\)/);
  assert.match(top, /\[下页\]\(\.\/上\/下\.md\)/);
  assert.equal(await readFile(join(mirrorDir, "_assets/pic.png"), "utf8"), "PNG");
});

test("mirror disabled when dir is missing", async () => {
  const { store, docs } = await fixture([meta("a", "x")]);
  const m = new Mirror({ dir: join(tmpdir(), "no-such-mirror-dir-xyz"), store, docs });
  await m.init();
  assert.equal(m.enabled, false);
  await m.resync(); // no throw
});

test("targetDocId maps mirror paths back to docs", async () => {
  const { mirrorDir, store, docs } = await fixture([meta("a", "指南"), meta("c", "子页", "a")]);
  const m = new Mirror({ dir: mirrorDir, store, docs });
  await m.init();
  assert.equal(m.targetDocId("~/文档/指南.md"), "a");
  assert.equal(m.targetDocId("文档/指南.md"), "a");
  assert.equal(m.targetDocId(`${mirrorDir}/指南/子页.md`), "c");
  assert.equal(m.targetDocId("~/文档/不存在.md"), null);
  assert.equal(m.targetDocId("~/其他/文件.md"), null);
  assert.equal(m.targetDocId("~/其他/指南.md"), null);
});

test("文件夹只作为镜像目录，嵌套路径始终留在镜像内", async () => {
  const { mirrorDir, store, docs } = await fixture([
    { ...meta("a", "项目资料"), isFolder: true },
    { ...meta("b", "..", "a"), isFolder: true },
    meta("c", "计划", "b"),
  ]);
  const mirror = new Mirror({ dir: mirrorDir, store, docs });
  await mirror.init();
  assert.equal(await readFile(join(mirrorDir, "项目资料/无标题/计划.md"), "utf8"), "# c");
  assert.ok(!(await readdir(mirrorDir)).includes("项目资料.md"));
});

// 记录每轮渲染了哪些文档；flush 立刻跑完已排队的一轮，不等 1 秒防抖。
async function tracked(metas, markdowns) {
  const { mirrorDir, store, docs } = await fixture(metas, markdowns);
  const rendered = [];
  const hooks = {};
  const m = new Mirror({
    dir: mirrorDir,
    store,
    docs: {
      fullMarkdown: async (id) => {
        rendered.push(id);
        await hooks.onRender?.(id);
        return docs.fullMarkdown(id);
      },
    },
    log: { warn() {} },
  });
  await m.init();
  const flush = async () => {
    clearTimeout(m.timer);
    rendered.length = 0;
    await m.syncPending();
    return [...rendered];
  };
  const read = (path) => readFile(join(mirrorDir, path), "utf8");
  return { m, mirrorDir, store, hooks, flush, read };
}

test("a content save renders only that document and keeps the other files", async () => {
  const markdowns = { a: "one", b: "two", c: "three" };
  const { m, store, flush, read } = await tracked(
    [meta("a", "甲"), meta("b", "乙"), meta("c", "丙", "b")],
    markdowns,
  );
  markdowns.a = "one!";
  m.schedule("a");
  assert.deepEqual(await flush(), ["a"]);
  assert.equal(await read("甲.md"), "one!");
  assert.equal(await read("乙.md"), "two");
  assert.equal(await read("乙/丙.md"), "three");
  assert.deepEqual([...m.index.keys()].sort(), ["甲.md", "乙.md", "乙/丙.md"].sort());
  assert.deepEqual(JSON.parse(await readFile(m.indexFile, "utf8")), Object.fromEntries(m.index));
  // 树变化和不带参数的 resync 仍是全量。
  m.schedule("a");
  m.schedule();
  assert.deepEqual((await flush()).sort(), ["a", "b", "c"]);
  assert.deepEqual(await flush(), []);
  assert.equal(store.list().length, 3);
});

test("external edits survive passes for the same and for other documents", async () => {
  const markdowns = { a: "one", b: "two" };
  const { m, mirrorDir, flush, read } = await tracked([meta("a", "甲"), meta("b", "乙")], markdowns);
  await writeFile(join(mirrorDir, "甲.md"), "hand edit");
  // 改的是另一篇：甲不动，索引仍记得原哈希。
  m.schedule("b");
  await flush();
  assert.equal(await read("甲.md"), "hand edit");
  markdowns.a = "one!";
  m.schedule("a");
  await flush();
  assert.equal(await read("甲.md"), "hand edit");
  assert.equal(await read("甲 (文档).md"), "one!");
  // 成对的两个条目都要跟着别的文档的对齐一起保留。
  markdowns.b = "two!";
  m.schedule("b");
  assert.deepEqual(await flush(), ["b"]);
  assert.equal(await read("甲.md"), "hand edit");
  assert.equal(await read("甲 (文档).md"), "one!");
  markdowns.a = "one!!";
  m.schedule("a");
  await flush();
  assert.equal(await read("甲.md"), "hand edit");
  assert.equal(await read("甲 (文档).md"), "one!!");
  // 外部文件删掉后回到原名。
  await unlink(join(mirrorDir, "甲.md"));
  m.schedule("a");
  await flush();
  assert.equal(await read("甲.md"), "one!!");
  await assert.rejects(access(join(mirrorDir, "甲 (文档).md")));
});

test("an external edit at a path taken over by another document survives", async () => {
  const metas = [meta("a", "甲"), meta("b", "乙")];
  const { m, mirrorDir, flush, read } = await tracked(metas, { a: "one", b: "two" });
  await writeFile(join(mirrorDir, "甲.md"), "hand edit");
  metas[0] = meta("a", "丙");
  metas[1] = meta("b", "甲");
  m.schedule();
  await flush();
  for (const id of ["a", "b"]) {
    m.schedule(id);
    assert.deepEqual(await flush(), [id]);
    assert.equal(await read("甲.md"), "hand edit");
  }
});

test("an edit that arrives during a pass is written by the next one", async () => {
  const markdowns = { a: "one", b: "two" };
  const { m, hooks, flush, read } = await tracked([meta("a", "甲"), meta("b", "乙")], markdowns);
  hooks.onRender = () => {
    hooks.onRender = undefined;
    m.schedule("b");
  };
  markdowns.b = "two!";
  m.schedule("a");
  assert.deepEqual(await flush(), ["a"]);
  assert.equal(await read("乙.md"), "two");
  assert.deepEqual(await flush(), ["b"]);
  assert.equal(await read("乙.md"), "two!");
});

test("a changed title makes a content save a full pass", async () => {
  const metas = [meta("a", "甲"), meta("b", "乙")];
  const { m, mirrorDir, flush, read } = await tracked(metas, { a: "one", b: "[[doc:a|甲]]" });
  assert.equal(await read("乙.md"), "[甲](./甲.md)");
  metas[0] = meta("a", "新名");
  m.schedule("a");
  assert.deepEqual((await flush()).sort(), ["a", "b"]);
  assert.equal(await read("新名.md"), "one");
  assert.equal(await read("乙.md"), "[甲](./新名.md)");
  await assert.rejects(access(join(mirrorDir, "甲.md")));
});

test("failed documents and failed passes are retried without losing external edits", async () => {
  const markdowns = { a: "one", b: "two" };
  const { m, mirrorDir, hooks, flush, read } = await tracked([meta("a", "甲"), meta("b", "乙")], markdowns);
  await writeFile(join(mirrorDir, "甲.md"), "hand edit");
  hooks.onRender = () => {
    throw new Error("disk");
  };
  m.schedule("a");
  await flush();
  hooks.onRender = undefined;
  assert.deepEqual(await flush(), ["a"]);
  assert.equal(await read("甲.md"), "hand edit");
  assert.equal(await read("甲 (文档).md"), "one");

  const { docPaths } = m;
  m.docPaths = () => {
    throw new Error("broken");
  };
  m.schedule("b");
  await assert.rejects(flush());
  m.docPaths = docPaths;
  assert.deepEqual(await flush(), ["b"]);
});

test("assets are copied again only when missing or of another size", async () => {
  const { m, mirrorDir, store, flush, read } = await tracked([meta("a", "甲")], { a: "![p](api/assets/pic.png)" });
  await writeFile(join(store.assetsDir, "pic.png"), "PNG");
  m.schedule("a");
  await flush();
  assert.equal(await read("_assets/pic.png"), "PNG");
  await writeFile(join(mirrorDir, "_assets/pic.png"), "P");
  m.schedule("a");
  await flush();
  assert.equal(await read("_assets/pic.png"), "PNG");
  await writeFile(join(mirrorDir, "_assets/pic.png"), "GIF");
  m.schedule("a");
  await flush();
  assert.equal(await read("_assets/pic.png"), "GIF");
});

test("a document's markdown does not depend on the documents it embeds", async () => {
  const store = new DocStore(await mkdtemp(join(tmpdir(), "mirror-docs-")));
  await store.init();
  const docs = new DocsService(store, new Collab(store), new DocEvents(() => true), null, () => {});
  const user = { kind: "user", id: "u", label: "u" };
  const source = await docs.create({ title: "源", markdown: "旧内容" }, user);
  const { blocks } = await docs.readDoc(source.id);
  const host = await docs.create(
    {
      title: "引用",
      markdown: `::synced{docId="${source.id}" blockId="${blocks[0].id}"}\n\n::subpages{}\n\n[[doc:${source.id}|源]]`,
    },
    user,
  );
  const types = (await docs.docJson(host.id)).content.map((n) => n.type);
  assert.ok(types.includes("syncedBlock") && types.includes("subpagesBlock"), types.join());
  const before = await docs.fullMarkdown(host.id);
  assert.ok(!before.includes("旧内容"));
  await docs.update({ id: source.id, title: "新标题" }, user);
  await docs.create({ title: "子页", parentId: host.id, markdown: "x" }, user);
  await docs.collab.editDoc(source.id, user, ({ doc }) => doc.type.schema.nodeFromJSON({
    type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "新内容" }] }],
  }));
  assert.match(await docs.fullMarkdown(source.id), /新内容/);
  assert.equal(await docs.fullMarkdown(host.id), before);
});
