import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanReference, referenceList, safeLink } from "../public/referenceData.js";
import { validateProject, projectsAt } from "../src/projects.js";
import { outputPresets, aspectFor, validOutput, outputLabel, renderOutput } from "../public/output.js";

const ref = { type: "image", source: "asset", asset: "b".repeat(64) + ".webp", title: "样品" };
const link = { source: "link", type: "link", title: "作品", url: "https://example.org/item" };
test("project references preserve only safe, correctly typed metadata and files", () => {
  assert.deepEqual(cleanReference({ ...ref, unknown: true }), ref);
  assert.deepEqual(cleanReference({ ...link }), link);
  assert.deepEqual(cleanReference({ ...ref, source: "connector", url: link.url }), {
    ...ref,
    source: "connector",
    url: link.url,
  });
  for (const url of [
    "file:///tmp/x",
    "https://a:b@example.net/public",
    "data:image/svg+xml,xxx",
    "javascript:foo()",
    "//example.net",
    "https://example.com/\n",
  ]) {
    assert(!safeLink(url));
    assert.throws(() => cleanReference({ ...link, url }));
  }
  for (const invalid of [
    null,
    { ...ref, type: "audio" },
    { ...ref, type: "video" },
    { ...ref, source: "constructor" },
    { ...ref, asset: "sample.png" },
    { ...ref, type: "font", value: "" },
    { ...ref, type: "color", value: "var(--red)" },
  ])
    assert.throws(() => cleanReference(invalid));
  assert.throws(() => referenceList([ref, ref]));
  assert.throws(() => referenceList(Array(241).fill(link)));
  assert.throws(
    () =>
      validateProject({
        title: "项目",
        nodes: [],
        references: [ref, { ...link, url: "data:text/html,hello" }],
      }),
    (e) => e.status === 400,
  );
});
test("project references are saved with versions and survive an older single-page client update", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "art-ref-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = await projectsAt(dir, { publish() {} });
  const owner = { kind: "user", id: "source", label: "Source" };
  const references = [ref, link];
  const doc = await store.create({ title: "海报", references }, owner);
  await store.replace(doc.id, doc.version, { title: "作品", nodes: [], messages: [] }, owner);
  const saved = await store.read(doc.id);
  assert.deepEqual(saved.references, references);
  await assert.rejects(store.replace(doc.id, doc.version, { ...doc, references: [] }, owner));
  await store.replace(doc.id, saved.version, { ...saved, references: [] }, owner);
  assert.deepEqual((await store.read(doc.id)).references, []);
});
test("desktop image presets, nearest model ratio and local encoding respect dimensions", async () => {
  for (const [label, w, h] of outputPresets) {
    const output = { w, h, quality: "自动" };
    assert(validOutput(output));
    if (w) assert(outputLabel({ output, count: 2 }).includes(label));
  }
  for (const [w, h] of [
    [0, 64],
    [64, 0],
    [-1, 1024],
    [4097, 64],
    [64, 64.4],
    [NaN, 1024],
    [1024, Infinity],
    ["640", 480],
  ])
    assert(!validOutput({ w, h, quality: "高" }));
  assert(!validOutput({ w: 1024, h: 1024, quality: "high" }));
  assert(!validOutput({ w: 64, h: 64, quality: "高", extra: true }));
  assert.equal(aspectFor(900, 600, ["4:3", "16:9", "1:1"]), "4:3");
  assert.equal(aspectFor(1024, 0, ["1:1"]), "");
  assert.equal(aspectFor(256, 512, ["1:1", "9:16"]), "9:16");
  const blob = new Blob(["media"]);
  assert.equal(await renderOutput(blob, { w: 0, h: 0, quality: "自动" }), blob);
  await assert.rejects(renderOutput(blob, { w: 0, h: 1, quality: "自动" }));
});
