import assert from "node:assert/strict";
import { before, test } from "node:test";
import { switchPage } from "../public/pageData.js";

let cameraWindow, mapLayout, worldPoint, projectFiles, filterFiles;
before(async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.match(url, /^icons\.json\?/);
    return Response.json({});
  });
  ({ cameraWindow, mapLayout, worldPoint, projectFiles, filterFiles } =
    await import("../public/overview.js"));
});

const image = "a".repeat(64) + ".webp";
const video = "b".repeat(64) + ".mp4";
const uploaded = "c".repeat(64) + ".png";
const edited = "d".repeat(64) + ".gif";
const historical = "e".repeat(64) + ".jpg";

function example() {
  return {
    pageId: "first",
    nodes: [
      { kind: "image", asset: image, name: "图像 A" },
      { kind: "image", asset: uploaded, name: "用户图片", prompt: "图层也可以有提示词" },
    ],
    pages: [
      { id: "first", title: "首页" },
      {
        id: "second",
        title: "尾页",
        nodes: [
          { kind: "image", asset: image, name: "副本" },
          { kind: "video", asset: video, name: "产品特写", hidden: true },
          { kind: "image", asset: edited, name: "调色" },
        ],
      },
    ],
    references: [{ type: "image", source: "file", asset: uploaded, title: "参考 PNG" }],
    messages: [
      { role: "user", pageId: "first", refs: [uploaded] },
      {
        role: "assistant",
        pageId: "first",
        result: image,
        job: { kind: "image", state: "completed", prompt: "Sunrise", endedAt: 12 },
      },
      {
        role: "assistant",
        pageId: "second",
        result: video,
        refs: [image],
        job: { kind: "video", state: "completed", prompt: "Pan", endedAt: 16 },
      },
      {
        role: "assistant",
        pageId: "second",
        result: image,
        job: { kind: "image", state: "completed", prompt: "Sunrise", endedAt: 14 },
      },
    ],
  };
}

test("project files deduplicate results across pages and keep referenced uploads and other media separate", () => {
  const doc = example(),
    snapshot = structuredClone(doc);
  const rows = projectFiles(doc);
  assert.deepEqual(doc, snapshot);
  assert.equal(rows.length, 4);
  assert.deepEqual(
    filterFiles(rows).map((r) => r.asset),
    [video, image],
  );
  assert.equal(rows[0].title, "产品特写");
  assert.equal(rows[1].time, 14);
  assert.equal(rows[1].title, "图像 A");
  assert.deepEqual(new Set(rows[1].pages), new Set(["first", "second"]));
  assert.deepEqual(
    filterFiles(rows, { source: "imported" }).map((r) => r.title),
    ["参考 PNG"],
  );
  assert.deepEqual(
    filterFiles(rows, { source: "canvas" }).map((r) => r.asset),
    [edited],
  );
  switchPage(doc, "second");
  assert.deepEqual(projectFiles(doc), rows);
});

test("file scope combines page, type, title and case-insensitive prompt search", () => {
  const rows = projectFiles(example());
  assert.deepEqual(filterFiles(rows, { page: "first", kind: "video" }), []);
  assert.deepEqual(
    filterFiles(rows, { kind: "image", search: " sunRISE ", page: "second" }).map((r) => r.asset),
    [image],
  );
  assert.deepEqual(
    filterFiles(rows, { search: "特写" }).map((r) => r.asset),
    [video],
  );
  assert.deepEqual(
    filterFiles(rows, { search: "尾页" }).map((r) => r.asset),
    [video, image],
  );
  assert.deepEqual(
    filterFiles(rows, { source: "imported", search: "png" }).map((r) => r.asset),
    [uploaded],
  );
});

test("a result survives layer and original page deletion, without promoting a pending job or a user upload", () => {
  const doc = example();
  doc.nodes = [];
  doc.pages.pop();
  doc.messages.push(
    { role: "assistant", result: historical },
    { role: "assistant", result: edited, job: { kind: "video", state: "pending" } },
    { role: "assistant", result: uploaded, job: { kind: "chat", state: "completed" } },
    { role: "user", result: uploaded },
    { role: "assistant", result: "../not-an-asset.png" },
  );
  const rows = filterFiles(projectFiles(doc));
  assert.deepEqual(
    rows.map((row) => row.asset),
    [video, image, historical],
  );
  assert.deepEqual(rows[0].pages, []);
  assert.equal(rows[1].title, "Sunrise");
  assert.deepEqual(projectFiles({ nodes: [], messages: [] }), []);
});

test("map projection includes all objects and the camera at very different positions and zoom levels", () => {
  const art = { x: -1200, y: -423, w: 2400, h: 655 };
  for (const camera of [
    { x: 320, y: -80, z: 2 },
    { x: 8800, y: 42, z: 0.025 },
    { x: -128100, y: 7500, z: 8 },
  ]) {
    const view = cameraWindow(camera, 960, 640);
    assert.equal(view.x * camera.z + camera.x, 0);
    assert.equal(view.y * camera.z + camera.y, 0);
    assert.equal(view.w * camera.z, 960);
    assert.equal(view.h * camera.z, 640);
    const layout = mapLayout(art, view, 224, 145);
    for (const rect of [art, view]) {
      for (const x of [rect.x, rect.x + rect.w])
        for (const y of [rect.y, rect.y + rect.h]) {
          const px = layout.x + x * layout.scale;
          const py = layout.y + y * layout.scale;
          assert.ok(px > 10 && px < 214 && py > 10 && py < 135);
          const point = worldPoint(layout, px, py);
          assert.ok(Math.abs(point.x - x) < 1e-7 && Math.abs(point.y - y) < 1e-7);
        }
    }
  }
});

test("a drag keeps the grab offset in world units while the camera moves", () => {
  const camera = { x: 140, y: -80, z: 2 };
  const view = cameraWindow(camera, 800, 500);
  const basis = mapLayout({ x: -900, y: -120, w: 1640, h: 960 }, view, 224, 145);
  const start = worldPoint(basis, 77, 93),
    end = worldPoint(basis, 110, 106);
  const center = { x: view.x + view.w / 2, y: view.y + view.h / 2 };
  const target = { x: end.x - (start.x - center.x), y: end.y - (start.y - center.y) };
  assert.ok(Math.abs((target.x - center.x) * basis.scale - 33) < 1e-7);
  assert.ok(Math.abs((target.y - center.y) * basis.scale - 13) < 1e-7);
});

test("generated files retain the model original, playable result and returned frame with searchable receipt", () => {
  const doc = example();
  const lastFrame = "f".repeat(64) + ".png";
  const last = doc.messages.at(-1);
  Object.assign(last, { id: "receipt", original: historical });
  last.job.mediaModel = "gemini-nano-banana-3";
  const clip = doc.messages.at(-2);
  Object.assign(clip, { id: "movie", lastFrame });
  clip.job.mediaModel = "happywan-prime";
  const rows = projectFiles(doc);
  const [item] = filterFiles(rows, { search: "Nano Banana" });
  assert.equal(item.messageId, last.id);
  assert.equal(item.original, historical);
  assert.equal(item.asset, image);
  assert.deepEqual(filterFiles(rows, { search: "gemini-nano-banana-3" }), [item]);
  const [frame] = filterFiles(rows, { search: "HappyWan Prime", kind: "image" });
  assert.equal(frame.messageId, clip.id);
  assert.equal(frame.asset, lastFrame);
  assert.match(frame.title, /尾帧/);
  assert.deepEqual(frame.pages, ["second"]);
  clip.lastFrame = "../unsafe.png";
  last.original = "../other.jpg";
  const safe = projectFiles(doc);
  assert(!safe.some((row) => row.original || row.frame));
});
