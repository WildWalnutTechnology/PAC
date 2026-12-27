import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, access, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Mirror, sanitizeName } from "../src/server/mirror.js";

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
