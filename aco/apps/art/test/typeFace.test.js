import assert from "node:assert/strict";
import test from "node:test";
import {
  createTypeFont,
  defaultTypeFace,
  faceAxes,
  fontFamily,
  prepareTypeFaces,
  releasePreview,
  validTypeFace,
} from "../public/typeFace.js";
import { validateProject } from "../src/projects.js";

test("only a compact, self-contained type design is accepted on editable text layers", () => {
  const face = { ...defaultTypeFace, name: "设计字体".repeat(8) };
  assert(validTypeFace(face));
  assert(Buffer.byteLength(JSON.stringify(face)) < 512);
  for (const field of Object.keys(face)) {
    const copy = { ...face };
    delete copy[field];
    assert(!validTypeFace(copy));
  }
  for (const [field, [lo, hi]] of Object.entries(faceAxes)) {
    for (const value of [lo, hi]) assert(validTypeFace({ ...face, [field]: value }));
    for (const value of [lo - 1, hi + 1, lo + 0.5, NaN, Infinity, String(lo), null])
      assert(!validTypeFace({ ...face, [field]: value }));
  }
  for (const invalid of [
    null,
    undefined,
    [],
    Object.create(face),
    { ...face, v: 2 },
    { ...face, image: "data:bad" },
    ...["", " leading", "\tbad", "x\u202e", "x".repeat(33)].map((name) => ({ ...face, name })),
  ]) {
    assert(!validTypeFace(invalid));
    assert.throws(() => createTypeFont(invalid));
  }
  const layer = { id: "text1", kind: "text", x: 0, y: 0, w: 300, h: 92, text: "Studio 字体", typeFace: face };
  const project = { title: "试排", nodes: [layer] };
  const copy = JSON.parse(JSON.stringify(validateProject(project)));
  assert.deepEqual(copy.nodes[0].typeFace, face);
  assert.throws(() => validateProject({ ...project, nodes: [{ ...layer, kind: "rect" }] }));
  assert.throws(() =>
    validateProject({ ...project, nodes: [{ ...layer, typeFace: { ...face, src: "font.ttf" } }] }),
  );
});

function parseFont(face) {
  const bytes = Buffer.from(createTypeFont(face));
  assert.equal(bytes.readUInt32BE(0), 0x10000);
  assert.equal(bytes.length % 4, 0);
  let sum = 0;
  for (let p = 0; p < bytes.length; p += 4) sum = (sum + bytes.readUInt32BE(p)) >>> 0;
  assert.equal(sum, 0xb1b0afba);
  const tables = {};
  for (let i = 0; i < bytes.readUInt16BE(4); i++) {
    const p = 12 + i * 16;
    const name = bytes.toString("ascii", p, p + 4);
    const offset = bytes.readUInt32BE(p + 8),
      length = bytes.readUInt32BE(p + 12);
    assert.equal(offset % 4, 0);
    assert(offset + length <= bytes.length);
    tables[name] = bytes.subarray(offset, offset + length);
  }
  return tables;
}

test("TrueType covers every printable ASCII code with valid contours and leaves CJK to fallback", () => {
  const { glyf, loca, hmtx, head, hhea, maxp, cmap } = parseFont(defaultTypeFace);
  assert.equal(head.readUInt32BE(12), 0x5f0f3cf5);
  assert.equal(head.readUInt16BE(18), 1000);
  assert.equal(head.readUInt16BE(50), 1);
  assert.equal(hhea.readUInt16BE(34), 96);
  assert.equal(maxp.readUInt16BE(4), 96);
  assert.equal(hmtx.length, 96 * 4);
  assert.equal(loca.length, 97 * 4);
  assert.equal(loca.readUInt32BE(96 * 4), glyf.length);
  const sub = cmap.subarray(cmap.readUInt32BE(8));
  assert.equal(sub.readUInt16BE(0), 4);
  assert.equal(sub.readUInt16BE(6), 4);
  assert.equal(sub.readUInt16BE(14), 126);
  assert.equal(sub.readUInt16BE(16), 65535);
  assert.equal(sub.readUInt16BE(20), 32);
  const shapes = new Set();
  for (let cp = 32; cp <= 126; cp++) {
    const glyph = cp + sub.readInt16BE(24);
    const start = loca.readUInt32BE(glyph * 4),
      end = loca.readUInt32BE(glyph * 4 + 4);
    assert(hmtx.readUInt16BE(glyph * 4) > 0);
    if (cp === 32) {
      assert.equal(start, end);
      continue;
    }
    const contour = glyf.subarray(start, end);
    const count = contour.readUInt16BE(0);
    assert(count > 0 && count <= maxp.readUInt16BE(8));
    const n = contour.readUInt16BE(8 + count * 2) + 1;
    assert(n >= 3 && n <= maxp.readUInt16BE(6));
    const flags = 12 + count * 2;
    assert.equal(contour.readUInt16BE(flags - 2), 0);
    assert(contour.length >= flags + 5 * n);
    for (const axis of [0, 1]) {
      let x = 0,
        min = Infinity,
        max = -Infinity;
      for (let i = 0; i < n; i++) {
        x += contour.readInt16BE(flags + n + axis * 2 * n + i * 2);
        min = Math.min(min, x);
        max = Math.max(max, x);
      }
      assert.equal(min, contour.readInt16BE(2 + axis * 2));
      assert.equal(max, contour.readInt16BE(6 + axis * 2));
    }
    shapes.add(contour.toString("hex"));
  }
  assert.equal(shapes.size, 94);
});

test("all six controls alter the drawn outlines, while a library rename preserves them", () => {
  const original = parseFont(defaultTypeFace).glyf;
  for (const [axis, [min, max]] of Object.entries(faceAxes)) {
    const low = parseFont({ ...defaultTypeFace, [axis]: min });
    const high = parseFont({ ...defaultTypeFace, [axis]: max });
    assert(!low.glyf.equals(high.glyf), axis);
  }
  assert.deepEqual(createTypeFont(defaultTypeFace), createTypeFont({ ...defaultTypeFace, name: "New name" }));
  assert(original.length > 0);
});

test("font registration deduplicates styles, awaits export, and only releases previews", async (t) => {
  const fonts = new Set();
  let finish;
  const loaded = new Promise((resolve) => {
    finish = resolve;
  });
  class Face {
    constructor(family, source, descriptors) {
      this.family = family;
      this.source = source;
      this.descriptors = descriptors;
      this.loaded = loaded;
    }
    load() {
      return this.loaded;
    }
  }
  const prior = { document: globalThis.document, FontFace: globalThis.FontFace };
  Object.assign(globalThis, { document: { fonts }, FontFace: Face });
  t.after(() => Object.assign(globalThis, prior));
  const node = { kind: "text", typeFace: { ...defaultTypeFace, name: 'name", serif' } };
  assert.equal(fontFamily({}, "system-ui"), "system-ui");
  const family = fontFamily(node, "system-ui");
  assert.match(family, /^"PACType[\d-]+", system-ui$/);
  assert.equal(fontFamily({ typeFace: defaultTypeFace }, "system-ui"), family);
  assert.equal(fonts.size, 1);
  const bold = { ...node, bold: true, italic: true };
  let ready = false;
  const job = prepareTypeFaces([node, bold, node]).then(() => {
    ready = true;
  });
  await Promise.resolve();
  assert(!ready);
  assert.equal(fonts.size, 2);
  assert.deepEqual([...fonts][1].descriptors, { weight: "700", style: "italic" });
  assert.notDeepEqual([...fonts][0].source, [...fonts][1].source);
  finish();
  await job;
  assert(ready);
  releasePreview(defaultTypeFace, [node]);
  assert.equal(fonts.size, 2);
  releasePreview(defaultTypeFace, []);
  assert.equal(fonts.size, 1);
});

test("local keyword rules, reference stroke measurements and saved-library limits work offline", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    assert(url.startsWith("icons.json?"));
    return Response.json({});
  });
  const { styleFromPrompt, referenceStyle, savedTypeFaces } = await import("../public/typeStudio.js");
  const design = styleFromPrompt("窄体，粗体，左斜，无衬线，圆角");
  assert(validTypeFace(design));
  assert(
    design.width < 100 &&
      design.weight > 100 &&
      design.slant < 0 &&
      design.serif === 0 &&
      design.round === 100,
  );
  assert.deepEqual(design, styleFromPrompt("窄体，粗体，左斜，无衬线，圆角"));
  const swatch = (thickness, light = false) => {
    const width = 100,
      height = 100;
    const data = new Uint8ClampedArray(width * height * 4).fill(light ? 0 : 255);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        data[i + 3] = 255;
        if (
          y >= 10 &&
          y < 90 &&
          ((x >= 20 && x < 20 + thickness) ||
            (x >= 75 - thickness && x < 75) ||
            (x >= 20 && x < 75 && y >= 47 && y < 53))
        )
          data.fill(light ? 255 : 0, i, i + 3);
      }
    return { width, height, data };
  };
  const thin = referenceStyle(swatch(5));
  const thick = referenceStyle(swatch(15));
  assert(thick.weight > thin.weight && thick.contrast > thin.contrast);
  assert.deepEqual(thick, referenceStyle(swatch(15, true)));
  const transparent = swatch(15, true);
  for (let i = 0; i < transparent.data.length; i += 4) transparent.data[i + 3] = transparent.data[i];
  assert.deepEqual(thick, referenceStyle(transparent));
  assert.equal(styleFromPrompt("", thick).weight, thick.weight);
  assert.equal(styleFromPrompt("thin", thick).weight, 45);
  assert.throws(
    () => referenceStyle({ width: 12, height: 12, data: new Uint8ClampedArray(576) }),
    /清晰笔画/,
  );
  const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let value = JSON.stringify([
    { ...design, asset: "never stored" },
    ...Array.from({ length: 35 }, (_, i) => ({ ...design, name: "Style " + i })),
  ]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => value } });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, "localStorage", prior);
    else delete globalThis.localStorage;
  });
  assert.equal(savedTypeFaces().length, 30);
  assert.equal(savedTypeFaces()[0].name, "Style 0");
  value = "not JSON";
  assert.deepEqual(savedTypeFaces(), []);
});
