import assert from "node:assert/strict";
import test from "node:test";

async function writer(t) {
  t.mock.method(globalThis, "fetch", async (url) => {
    assert(url.startsWith("icons.json?"));
    return Response.json({});
  });
  return (await import("../public/psd.js")).layeredPsd;
}

// The fixture supplies known RGBA strips to the actual render.js canvas path
// without requiring a graphics dependency on the server's Node test runner.
function surfaces(t, pixel) {
  const original = globalThis.document;
  const list = [],
    draws = [];
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, "canvas");
      const index = list.length;
      const ctx = {
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        scale() {},
        beginPath() {},
        roundRect() {},
        fillRect() {},
        fill() {
          assert.equal(this.globalAlpha, 1);
        },
        drawImage(_canvas, ...args) {
          draws.push([this.globalAlpha, ...args]);
        },
        getImageData(x, y, w, h) {
          const data = new Uint8ClampedArray(w * h * 4);
          for (let j = 0; j < h; j++)
            for (let i = 0; i < w; i++) data.set(pixel(index, i + x, j + y), 4 * (j * w + i));
          return { data };
        },
      };
      const canvas = { getContext: () => ctx };
      list.push(canvas);
      return canvas;
    },
  };
  t.after(() => {
    globalThis.document = original;
  });
  return { list, draws };
}

// Parse the sections independently, checking lengths and decompressing every
// row rather than checking only the Photoshop magic number.
async function read(blob) {
  assert.equal(blob.type, "image/vnd.adobe.photoshop");
  const file = Buffer.from(await blob.arrayBuffer());
  let pos = 0;
  function take(size) {
    const data = file.subarray(pos, pos + size);
    pos += size;
    assert.equal(data.length, size);
    return data;
  }
  const u16 = () => take(2).readUInt16BE();
  const i16 = () => take(2).readInt16BE();
  const u32 = () => take(4).readUInt32BE();
  const end = () => u32() + pos;
  const literal = (s) => assert.equal(take(s.length).toString("ascii"), s);
  const lengths = (h) => Array.from({ length: h }, u16);
  function unpack(w, rows) {
    const result = Buffer.alloc(w * rows.length);
    let out = 0;
    for (const size of rows) {
      const until = pos + size;
      const next = out + w;
      while (pos < until) {
        const code = file.readInt8(pos++);
        if (code >= 0) {
          take(code + 1).copy(result, out);
          out += code + 1;
        } else if (code !== -128) {
          result.fill(file[pos++], out, out + 1 - code);
          out += 1 - code;
        }
      }
      assert.equal(pos, until);
      assert.equal(out, next);
    }
    return result;
  }
  literal("8BPS");
  assert.equal(u16(), 1);
  take(6);
  assert.equal(u16(), 4);
  const height = u32(),
    width = u32();
  assert.equal(u16(), 8);
  assert.equal(u16(), 3);
  take(u32());
  take(u32());
  const maskEnd = end(),
    infoEnd = end(),
    count = i16();
  assert(count < 0);
  const layers = Array.from({ length: -count }, () => {
    const top = u32(),
      left = u32(),
      bottom = u32(),
      right = u32();
    assert.equal(u16(), 4);
    const channels = Array.from({ length: 4 }, () => ({ id: i16(), size: u32() }));
    assert.deepEqual(
      channels.map((c) => c.id),
      [0, 1, 2, -1],
    );
    literal("8BIMnorm");
    const [opacity, , flags] = take(4);
    const extraEnd = end();
    take(u32());
    take(u32());
    const legacy = file[pos];
    take(Math.ceil((legacy + 1) / 4) * 4);
    literal("8BIMluni");
    const nameEnd = end();
    const name = String.fromCharCode(...Array.from({ length: u32() }, u16));
    assert(nameEnd - pos <= 2);
    take(nameEnd - pos);
    assert.equal(pos, extraEnd);
    return { opacity, flags, name, channels, box: [left, top, right, bottom] };
  });
  for (const {
    channels,
    box: [left, top, right, bottom],
  } of layers) {
    for (const channel of channels) {
      const until = pos + channel.size;
      assert.equal(u16(), 1);
      channel.pixels = unpack(right - left, lengths(bottom - top));
      assert.equal(pos, until);
    }
  }
  assert.equal(pos, infoEnd);
  take(u32());
  assert.equal(pos, maskEnd);
  assert.equal(u16(), 1);
  const merged = Array.from({ length: 4 }, () => lengths(height)).map((rows) => unpack(width, rows));
  assert.equal(pos, file.length);
  return { width, height, layers, merged };
}

const rect = { kind: "rect", name: "Canvas", x: -7, y: -9, w: 8, h: 7 };
test("PSD preserves UTF-16 names, visibility, editable opacity, negative positions and scaled clipping", async (t) => {
  const layeredPsd = await writer(t);
  const { list, draws } = surfaces(t, (index, x, y) => [index, x, y, 240 - x]);
  const nodes = [
    rect,
    { ...rect, name: "主图 🌱", x: 2, y: -4, w: 15, h: 12, opacity: 0.5 },
    { ...rect, hidden: true, opacity: 0 },
    { ...rect, x: -100 },
  ];
  const original = structuredClone(nodes);
  const doc = await read(
    await layeredPsd(nodes, { area: { x: -5, y: -6, w: 20, h: 10 }, scale: 0.5, background: "auto" }),
  );
  assert.deepEqual(nodes, original);
  assert.deepEqual([doc.width, doc.height], [10, 5]);
  assert.deepEqual(
    doc.layers.map((l) => l.name),
    ["Canvas", "主图 🌱", "Canvas"],
  );
  assert.deepEqual(
    doc.layers.map((l) => l.box),
    [
      [0, 0, 3, 2],
      [3, 1, 10, 5],
      [0, 0, 3, 2],
    ],
  );
  assert.deepEqual(
    doc.layers.map((l) => l.opacity),
    [255, 128, 0],
  );
  assert.equal(doc.layers[2].flags & 2, 2);
  assert.deepEqual(draws, [
    [1, 0, 0, 3, 2, 0, 0, 3, 2],
    [0.5, 0, 0, 7, 4, 3, 1, 7, 4],
  ]);
  assert.deepEqual(
    doc.layers[1].channels.map((c) => c.pixels.at(-1)),
    [2, 6, 3, 234],
  );
  assert.deepEqual(
    doc.merged.map((c) => c.at(-1)),
    [0, 9, 4, 231],
  );
  assert(list.every((c) => c.width === 1 && c.height === 1));
});

test("PackBits handles long runs, short literals, and strip boundaries with a separate background", async (t) => {
  const layeredPsd = await writer(t);
  const sample = (index, x, y) => [(x + y + index) % 256, x < 129 ? 83 : x % 2, x % 5 < 3 ? 3 : x, y % 256];
  surfaces(t, sample);
  const w = 257,
    h = 519;
  const doc = await read(await layeredPsd([{ ...rect, w, h }], { background: "#334455" }));
  assert.deepEqual(
    doc.layers.map((l) => l.name),
    ["背景", "Canvas"],
  );
  for (const [index, planes] of [
    [0, doc.merged],
    [1, doc.layers[1].channels.map((c) => c.pixels)],
  ]) {
    for (const y of [0, 1, 508, 509, 510, h - 1])
      for (let x = 0; x < w; x++)
        assert.deepEqual(
          planes.map((p) => p[y * w + x]),
          sample(index, x, y),
        );
  }
});

test("large, empty and invalid exports fail before any image or canvas allocation", async (t) => {
  const layeredPsd = await writer(t);
  const { list } = surfaces(t, () => assert.fail("unexpected image read"));
  await assert.rejects(layeredPsd([]), /选择/);
  await assert.rejects(layeredPsd([rect], { scale: 0 }), /倍率/);
  await assert.rejects(layeredPsd([rect], { scale: NaN }), /倍率/);
  await assert.rejects(layeredPsd([rect], { area: { x: 200, y: 50, w: 4, h: 6 } }), /范围内/);
  await assert.rejects(layeredPsd([{ ...rect, w: 17000 }]), /画布过大/);
  await assert.rejects(layeredPsd([{ ...rect, w: 4096, h: 4097 }]), /画布过大/);
  await assert.rejects(layeredPsd(Array(3).fill({ ...rect, w: 4096, h: 4096 })), /总面积/);
  assert.equal(list.length, 0);
});

test("PSD releases both temporary canvases if pixel readback fails", async (t) => {
  const layeredPsd = await writer(t);
  const { list } = surfaces(t, () => {
    throw Error("readback failed");
  });
  await assert.rejects(layeredPsd([rect]), /readback failed/);
  assert.equal(list.length, 2);
  assert(list.every((c) => c.width === 1 && c.height === 1));
});
