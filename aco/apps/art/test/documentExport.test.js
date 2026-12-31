import assert from "node:assert/strict";
import test from "node:test";
import { defaultTypeFace } from "../public/typeFace.js";

const sample = Uint8Array.of(255, 216, 0, 128, 10, 129, 229, 255, 217);
const area = { x: -20, y: 10, w: 640, h: 400 };
const heading = { kind: "text", x: 0, y: 30, w: 520, h: 84, text: "中文标题", fontSize: 40 };
const asset = "a".repeat(64) + ".webp";
const picture = { kind: "image", x: 560, y: 20, w: 120, h: 70, asset, crop: [0.5, 0, 0.5, 1] };

// Exercise the same canvas calls as the browser, with deterministic binary payloads
// so PDF stream lengths and byte offsets can be verified without a rendering package.
async function setup(t, payload = sample) {
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.match(url, /^icons\.json\?names=/);
    return Response.json({});
  });
  const canvases = [],
    images = [];
  const old = { document: globalThis.document, Image: globalThis.Image };
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  globalThis.Image = class {
    naturalWidth = 200;
    naturalHeight = 100;
    set src(url) {
      images.push(url);
      queueMicrotask(() => this.onload());
    }
  };
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, "canvas");
      const calls = [];
      const ctx = {
        measureText(text) {
          return {
            width: [...text].length * 10,
            actualBoundingBoxAscent: this.textBaseline === "middle" ? 16 : 29,
          };
        },
      };
      for (const op of [
        "save",
        "restore",
        "translate",
        "scale",
        "rotate",
        "rect",
        "clip",
        "beginPath",
        "roundRect",
        "fill",
        "fillText",
        "drawImage",
      ]) {
        ctx[op] = (...args) => calls.push([op, ...args]);
      }
      ctx.fillRect = (...args) => calls.push(["background", ctx.fillStyle, ...args]);
      const canvas = {
        calls,
        getContext: () => ctx,
        toBlob(done, type, quality) {
          Object.assign(this, {
            widthAtExport: this.width,
            heightAtExport: this.height,
            type,
            quality,
          });
          done(payload === null ? null : new Blob([payload], { type }));
        },
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  return { ...(await import("../public/documentExport.js")), canvases, images };
}

test("PDF pages use independent physical sizes, encoded Chinese labels and exact binary stream offsets", async (t) => {
  const { slidesPdf, canvases, images } = await setup(t);
  const slides = [
    { title: "横版", area, nodes: [heading, picture, { ...heading, text: "私密", hidden: true }] },
    {
      title: "竖版",
      area: { x: 45, y: 95, w: 360, h: 500 },
      nodes: [{ kind: "rect", x: 50, y: 100, w: 200, h: 300 }],
    },
  ];
  const original = structuredClone(slides);
  const blob = await slidesPdf(slides, { title: "示例 ✨", scale: 2, background: "auto" });
  assert.equal(blob.type, "application/pdf");
  assert.deepEqual(slides, original);
  const pdf = Buffer.from(await blob.arrayBuffer()).toString("latin1");
  assert(pdf.startsWith("%PDF-1.4\n"));
  assert(pdf.includes("/Title <feff" + Buffer.from("示例 ✨", "utf16le").swap16().toString("hex") + ">"));
  assert(pdf.includes("/P <feff" + Buffer.from("竖版", "utf16le").swap16().toString("hex") + ">"));
  assert.equal(pdf.match(/\/Type \/Page\b/g).length, 2);
  assert(pdf.includes("/Count 2 /Kids [4 0 R 7 0 R]"));
  assert(pdf.includes("/MediaBox [0 0 480 300]"));
  assert(pdf.includes("/MediaBox [0 0 270 375]"));
  assert(pdf.includes("/Width 1280 /Height 800"));
  assert(pdf.includes("/Width 720 /Height 1000"));
  assert.equal(pdf.match(/\/Filter \/DCTDecode/g).length, 2);
  const xref = Number(pdf.match(/startxref\n(\d+)\n%%EOF\n$/)[1]);
  const lines = pdf.slice(xref).split("\n");
  assert.deepEqual(lines.slice(0, 3), ["xref", "0 10", "0000000000 65535 f "]);
  for (let i = 1; i < 10; i++) {
    const offset = Number(lines[i + 2].slice(0, 10));
    assert(pdf.startsWith(i + " 0 obj\n", offset));
  }
  const streams = [...pdf.matchAll(/\/Length (\d+) >>\nstream\n/g)];
  assert.equal(streams.length, 4);
  for (const [i, m] of streams.entries()) {
    const start = m.index + m[0].length;
    const body = pdf.slice(start, start + Number(m[1]));
    if (i % 2 === 0) assert.deepEqual(Buffer.from(body, "latin1"), Buffer.from(sample));
    else assert.match(body, / cm\n\/Im Do\nQ\n$/);
    assert.match(pdf.slice(start + body.length), /^\n?endstream/);
  }
  assert.equal(canvases.length, 2);
  assert(
    canvases.every((c) => c.type === "image/jpeg" && c.quality >= 0.94 && c.width === 0 && c.height === 0),
  );
  assert.deepEqual(canvases[0].calls[0], ["background", "#ffffff", 0, 0, 1280, 800]);
  assert.deepEqual(
    canvases[0].calls.filter((c) => c[0] === "fillText").map((c) => c[1]),
    ["中文标题"],
  );
  assert.deepEqual(images, ["api/assets/" + asset]);
});

test("offline HTML preserves selectable text, vector layout, transformations, embedded fonts and only visible image crops", async (t) => {
  const { layoutHtml, canvases, images } = await setup(t);
  const title = '项目 </title><script>bad()</script> & "中文"';
  const slides = [
    {
      area,
      title,
      nodes: [
        {
          ...heading,
          align: "center",
          bold: true,
          italic: true,
          typeFace: defaultTypeFace,
          angle: 5,
          flipX: true,
          text: '汉字 & <img src="x">',
        },
        { ...heading, hidden: true, text: "隐藏层" },
        { ...heading, x: 9000, text: "外部文字" },
        { kind: "ellipse", x: 0, y: 20, w: 60, h: 60, color: "#aabbcc" },
        {
          kind: "path",
          x: 0,
          y: 20,
          w: 80,
          h: 65,
          points: [
            [0, 0],
            [0.5, 1],
            [1, 0],
          ],
        },
        picture,
      ],
    },
    { nodes: [{ ...heading, text: "一二三四五六", w: 35, h: 130 }] },
  ];
  const html = await layoutHtml(slides, { title, scale: 2, background: "#fafafa" });
  assert.match(html.type, /^text\/html/);
  const doc = await html.text();
  assert.match(doc, /default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:/);
  assert.match(doc, /&lt;\/title&gt;&lt;script&gt;bad\(\)&lt;\/script&gt;/);
  assert.match(doc, /汉字 &amp; &lt;img src=&quot;x&quot;&gt;/);
  assert.doesNotMatch(doc, /<(?:script|iframe|link|img|object)\b|隐藏层|外部文字|api\/assets/);
  assert.equal(doc.match(/<svg /g).length, 2);
  assert(doc.includes('viewBox="-20 10 640 400"'));
  assert(doc.includes('fill="#fafafa"'));
  assert(doc.includes("rotate(5) scale(-1 1)"));
  assert(doc.includes('text-anchor="middle"'));
  assert(doc.includes('<tspan x="260" y="38.2"'));
  assert(!doc.includes("dominant-baseline"));
  assert(doc.includes(">一二三</tspan>") && doc.includes(">四五六</tspan>"));
  assert(doc.includes("<ellipse") && doc.includes('points="0,0 40,65 80,0"'));
  assert(doc.includes("data:font/ttf;base64,"));
  assert(doc.includes('href="data:image/webp;base64,' + Buffer.from(sample).toString("base64") + '"'));
  assert.deepEqual(images, ["api/assets/" + asset]);
  const c = canvases.find((c) => c.type === "image/webp");
  assert.deepEqual([c.widthAtExport, c.heightAtExport], [120, 140]);
  assert.deepEqual(c.calls.find((call) => call[0] === "drawImage").slice(2, 6), [100, 0, 100, 100]);
});

test("invalid, unsafe and oversized documents fail before any media is loaded", async (t) => {
  const { slidesPdf, layoutHtml, images, canvases } = await setup(t);
  const slide = { nodes: [picture], area };
  for (const generate of [slidesPdf, layoutHtml]) {
    for (const invalid of [
      [],
      Array(101).fill(slide),
      [{ nodes: [] }],
      [{ nodes: [{ ...heading, hidden: true }] }],
      [slide, { nodes: [{ ...picture, asset: "https://example.org/image.jpg" }] }],
      [{ nodes: [{ ...picture, crop: [0.5, 0, 0.7, 1] }] }],
      [{ nodes: [{ ...heading, color: "url(https://example.org/)" }] }],
      [{ nodes: [{ ...heading, angle: '1" onload="bad()' }] }],
      [{ nodes: [{ ...heading, kind: "script" }] }],
      [{ ...slide, area: { ...area, w: NaN } }],
      [{ ...slide, area: { ...area, h: 0 } }],
      [{ ...slide, area: { ...area, w: 20000 } }],
      Array(10).fill({ ...slide, area: { x: 0, y: 0, w: 3000, h: 2500 } }),
    ])
      await assert.rejects(generate(invalid));
    await assert.rejects(generate([slide], { scale: 0 }));
    await assert.rejects(generate([slide], { background: "url(https://example.org/)" }));
  }
  const large = { x: 0, y: 0, w: 3000, h: 2500 };
  await assert.rejects(
    layoutHtml([{ area: large, nodes: Array(10).fill({ ...picture, ...large }) }]),
    /图片总尺寸/,
  );
  assert.equal(images.length, 0);
  assert.equal(canvases.length, 0);
});

test("an encoding failure releases the page canvas and aborts the remaining slides", async (t) => {
  const { slidesPdf, canvases, images } = await setup(t, null);
  await assert.rejects(slidesPdf([{ nodes: [heading] }, { nodes: [picture] }]), /导出失败/);
  assert.equal(canvases.length, 1);
  assert.deepEqual([canvases[0].width, canvases[0].height], [0, 0]);
  assert.equal(images.length, 0);
});

test("offline media spanning several base64 chunks survives a binary round trip", async (t) => {
  const bytes = new Uint8Array(3 * 1024 * 1024 + 7);
  bytes.set(sample, bytes.length - sample.length);
  const { layoutHtml } = await setup(t, bytes);
  const html = await layoutHtml([{ nodes: [picture], area }]);
  const url = (await html.text()).match(/href="data:image\/webp;base64,([^"]+)"/)[1];
  assert.deepEqual(Buffer.from(url, "base64"), Buffer.from(bytes));
});
