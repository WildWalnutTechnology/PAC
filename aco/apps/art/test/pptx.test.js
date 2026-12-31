import test from "node:test";
import assert from "node:assert/strict";
import { posix } from "node:path";
import { crc32 } from "node:zlib";
import { slidesPptx } from "../public/pptx.js";

const area = { x: -100, y: 20, w: 1280, h: 720 };
const title = { kind: "text", text: "Hello", x: 0, y: 70, w: 640, h: 100, fontSize: 32 };
const rect = { kind: "rect", ...area, color: "#ffffff" };
const mime = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

// Check the generated ZIP from its central directory, independently of the
// application's writer. Node's native CRC implementation also checks each part.
async function readDeck(blob) {
  assert.equal(blob.type, mime);
  const data = Buffer.from(await blob.arrayBuffer());
  const end = data.length - 22;
  assert.equal(data.readUInt32LE(end), 0x06054b50);
  const count = data.readUInt16LE(end + 10);
  const files = new Map();
  let position = data.readUInt32LE(end + 16);
  assert.equal(position + data.readUInt32LE(end + 12), end);
  for (let i = 0; i < count; i++) {
    assert.equal(data.readUInt32LE(position), 0x02014b50);
    assert.equal(data.readUInt16LE(position + 10), 0);
    const offset = data.readUInt32LE(position + 42);
    const n = data.readUInt16LE(position + 28);
    const name = data.toString("utf8", position + 46, position + 46 + n);
    const length = data.readUInt32LE(position + 24);
    assert(!files.has(name));
    assert.equal(data.readUInt32LE(offset), 0x04034b50);
    assert.equal(data.toString("utf8", offset + 30, offset + 30 + n), name);
    assert.equal(data.readUInt32LE(offset + 18), length);
    const start = offset + 30 + n;
    const part = data.subarray(start, start + length);
    assert.equal(crc32(part), data.readUInt32LE(position + 16));
    assert.equal(crc32(part), data.readUInt32LE(offset + 14));
    files.set(name, name.endsWith(".png") ? part : part.toString("utf8"));
    position += 46 + n;
  }
  assert.equal(position, end);
  const types = files.get("[Content_Types].xml");
  assert(types.includes(mime + ".main+xml"));
  for (const [name, value] of files) {
    if (name.endsWith(".rels")) {
      assert(!value.includes('TargetMode="External"'));
      const dir = posix.dirname(posix.dirname(name));
      for (const [, dest] of value.matchAll(/ Target="([^"]+)"/g))
        assert(files.has(posix.join(dir, dest)), `${name} points to ${dest}`);
    } else if (name.endsWith(".xml") && name !== "[Content_Types].xml") {
      assert(types.includes('PartName="/' + name + '"'));
    }
  }
  return files;
}

test("editable slides keep Unicode paragraphs, styling, offsets and the first page aspect ratio", async () => {
  const heading = {
    ...title,
    text: "  中文 & <Title>  \r\n第二行\u0000 😀",
    color: "#3568ab",
    name: '标题 "A"',
    bold: true,
    italic: true,
    align: "center",
    opacity: 0.7,
  };
  const portrait = { x: 2000, y: -80, w: 600, h: 800 };
  const deck = await readDeck(
    await slidesPptx(
      [
        {
          title: "A & B",
          area,
          nodes: [
            heading,
            { ...title, y: 240, angle: -5, flipX: true, font: "serif", text: "Rotated" },
            { ...title, text: "private", hidden: true },
            { ...title, text: "invisible", opacity: 0 },
          ],
        },
        { area: portrait, nodes: [{ ...title, ...portrait, text: "Portrait", align: "right" }] },
      ],
      { editable: true, title: "文稿 & <标题>", background: "#abbaed" },
    ),
  );
  const presentation = deck.get("ppt/presentation.xml");
  assert.match(presentation, /sldSz cx="12192000" cy="6858000"/);
  assert.match(presentation, /id="256" r:id="rId2".*id="257" r:id="rId3"/);
  assert.match(deck.get("docProps/core.xml"), /文稿 &amp; &lt;标题&gt;/);
  assert(deck.has("ppt/slideMasters/slideMaster1.xml"));
  assert(deck.has("ppt/slideLayouts/slideLayout1.xml"));
  assert(deck.has("ppt/theme/theme1.xml"));
  assert(![...deck.keys()].some((key) => key.startsWith("ppt/media/")));
  const first = deck.get("ppt/slides/slide1.xml");
  assert.match(first, /name="A &amp; B"/);
  assert.match(first, /name="标题 &quot;A&quot;"/);
  assert.match(first, /<a:t>  中文 &amp; &lt;Title&gt;  <\/a:t>/);
  assert.match(first, /<a:t>第二行 😀<\/a:t>/);
  assert.doesNotMatch(first, /private|invisible/);
  assert(!first.includes("\0"));
  assert.match(first, /<a:off x="952500" y="476250"\/><a:ext cx="6096000" cy="952500"/);
  assert.match(first, /sz="2400" b="1" i="1"/);
  assert.match(first, /<a:srgbClr val="3568AB"><a:alpha val="70000"/);
  assert.match(first, /<a:srgbClr val="ABBAED">/);
  assert.match(first, /algn="ctr"/);
  assert.match(first, /rot="-300000" flipH="1"/);
  assert.match(first, /typeface="Georgia"/);
  const second = deck.get("ppt/slides/slide2.xml");
  assert.match(second, /<a:off x="3524250" y="0"\/><a:ext cx="5143500" cy="6858000"/);
  assert.match(second, /algn="r"/);
});

function canvases(t, encode) {
  const surfaces = [];
  const previous = globalThis.document;
  t.after(() => {
    if (previous) globalThis.document = previous;
    else delete globalThis.document;
  });
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.match(url, /^icons\.json\?/);
    return Response.json({ Sparkle: [] });
  });
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, "canvas");
      const ops = [];
      const ctx = new Proxy(
        {},
        {
          get(target, method) {
            if (method === "measureText")
              return (s) => ({
                width: [...s].length * (target.font?.includes('"Arial"') ? 11 : 10),
              });
            return (...args) => ops.push([method, ...args]);
          },
        },
      );
      const canvas = {
        getContext: () => ctx,
        toBlob(callback, type) {
          assert.equal(type, "image/png");
          surfaces.push({ canvas, w: canvas.width, h: canvas.height, ops });
          const pixel = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "base64",
          );
          callback(encode ? encode() : new Blob([pixel], { type }));
        },
      };
      return canvas;
    },
  };
  return surfaces;
}

test("a mixed Chinese and English heading retains the canvas break inside a single editable text box", async (t) => {
  const surfaces = canvases(t);
  const text = "山与海 · PAC Art";
  const deck = await readDeck(
    await slidesPptx([{ area, nodes: [{ ...title, text, w: 120 }] }], { editable: true }),
  );
  const slide = deck.get("ppt/slides/slide1.xml");
  assert.equal(surfaces.length, 0);
  assert.equal(slide.match(/<p:sp>/g).length, 1);
  assert.match(slide, /<a:bodyPr wrap="none"/);
  assert.match(slide, /lang="zh-CN"[^>]*spc="-82"/);
  assert.match(slide, /<a:t>山与海 · PAC Ar<\/a:t><\/a:r><a:br\/><a:r>/);
  assert.deepEqual(
    Array.from(slide.matchAll(/<a:t>(.*?)<\/a:t>/g), (row) => row[1]),
    ["山与海 · PAC Ar", "t"],
  );
});

test("editable mode composites between text layers, clips partial text and releases each canvas", async (t) => {
  const surfaces = canvases(t);
  const nodes = [
    rect,
    { ...rect, kind: "ellipse", w: 30, h: 30 },
    title,
    { ...rect, x: 30, y: 80, w: 60, h: 25 },
    { ...title, y: 360, text: "Top" },
    { ...title, x: 1120, text: "clipped" },
  ];
  const deck = await readDeck(await slidesPptx([{ area, nodes }], { editable: true, scale: 2 }));
  const slide = deck.get("ppt/slides/slide1.xml");
  assert.deepEqual(
    Array.from(slide.matchAll(/<p:(pic|sp)>/g), (m) => m[1]),
    ["pic", "sp", "pic", "sp", "pic"],
  );
  assert.doesNotMatch(slide, /clipped/);
  assert.deepEqual(
    surfaces.map(({ w, h }) => [w, h]),
    [
      [2560, 1440],
      [120, 50],
      [120, 200],
    ],
  );
  assert(
    surfaces.every(
      ({ canvas, ops }) => !canvas.width && !canvas.height && !ops.some(([op]) => op === "fillRect"),
    ),
  );
  assert(surfaces[2].ops.some(([op, text]) => op === "fillText" && text === "clipped"));
  for (let i = 1; i <= 3; i++) {
    const png = deck.get("ppt/media/slide1-image" + i + ".png");
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    assert(slide.includes('r:embed="rId' + (i + 1) + '"'));
  }
});

test("flat mode makes one bitmap per page and does not include editable text", async (t) => {
  const surfaces = canvases(t);
  const deck = await readDeck(
    await slidesPptx(
      [
        { area, nodes: [rect, title] },
        { area, nodes: [title, { ...title, text: "hidden", hidden: true }] },
      ],
      { scale: 1.5 },
    ),
  );
  assert.equal(surfaces.length, 2);
  for (const [i, { ops, w, h }] of surfaces.entries()) {
    assert.deepEqual([w, h], [1920, 1080]);
    assert(ops.some(([op]) => op === "fillRect"));
    assert.deepEqual(
      ops.filter(([op]) => op === "fillText").map((row) => row[1]),
      ["Hello"],
    );
    const page = deck.get("ppt/slides/slide" + (i + 1) + ".xml");
    assert.match(page, /<p:pic>/);
    assert.doesNotMatch(page, /<p:sp>|Hello|hidden/);
  }
});

test("rejects invalid geometry, too many slides and oversized bitmaps before painting", async () => {
  const slide = { area, nodes: [title] };
  await assert.rejects(slidesPptx([]), /1 到 100/);
  await assert.rejects(slidesPptx(Array(101).fill(slide)), /100/);
  await assert.rejects(slidesPptx([slide], { scale: 0 }), /倍率/);
  await assert.rejects(slidesPptx([slide], { scale: 10 }), /尺寸过大/);
  await assert.rejects(slidesPptx([slide, { area: { ...area, w: NaN }, nodes: [] }]), /第 2 页/);
  await assert.rejects(slidesPptx([{ area, nodes: [{ ...title, w: -1 }] }]), /图层/);
  await assert.rejects(slidesPptx([slide], { background: '"/>' }), /背景色/);
  await assert.rejects(
    slidesPptx([{ area, nodes: [{ ...title, color: 'red"/>' }] }], { editable: true }),
    /文字/,
  );
});

test("oversized images are refused before reading any bytes and failures release canvas memory", async (t) => {
  let fail = false;
  const surfaces = canvases(t, () => (fail ? null : { size: 96 * 1024 * 1024 }));
  await assert.rejects(slidesPptx([{ area, nodes: [rect] }]), /第 1 页.*96 MB/);
  fail = true;
  await assert.rejects(slidesPptx([{ area, nodes: [rect] }]), /第 1 页.*减小尺寸/);
  assert(surfaces.every(({ canvas }) => !canvas.width && !canvas.height));
});
