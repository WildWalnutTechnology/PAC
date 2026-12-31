import { bounds, layerName, raster } from "./render.js";

// A PSD v1 RGB document. Budget for the composite, optional background and all
// clipped layer pixels before decoding any assets. The working set is two canvases
// plus a small readback band; encoded data is kept as composable Blob parts.
const maxArea = 16 * 1024 * 1024;
const maxPixels = 3 * maxArea;
const maxEdge = 16384;
const bandPixels = 128 * 1024;

function plan(nodes, area, scale, background) {
  if (!nodes.length) throw Error("请先选择需要导出的图层。");
  if (nodes.length > 600) throw Error("PSD 图层过多，请分批导出。");
  const box = area ?? bounds(nodes);
  if (![box.x, box.y, box.w, box.h, scale].every(Number.isFinite) || box.w <= 0 || box.h <= 0 || scale <= 0)
    throw Error("导出范围或倍率无效。");
  const width = Math.ceil(box.w * scale),
    height = Math.ceil(box.h * scale);
  if (!width || !height || width > maxEdge || height > maxEdge || width * height > maxArea)
    throw Error("PSD 画布过大，单边最多 16,384 像素，总面积最多 16,777,216 像素。请降低倍率或缩小选区。");
  const fill = background && background !== "auto" && background !== "transparent";
  let pixels = width * height * (fill ? 2 : 1);
  const layers = [];
  for (const node of nodes) {
    const b = bounds([node]);
    const left = Math.max(0, Math.floor((b.x - box.x) * scale));
    const top = Math.max(0, Math.floor((b.y - box.y) * scale));
    const right = Math.min(width, Math.ceil((b.x + b.w - box.x) * scale));
    const bottom = Math.min(height, Math.ceil((b.y + b.h - box.y) * scale));
    if (![left, top, right, bottom].every(Number.isFinite)) throw Error("图层坐标无效。");
    if (left >= right || top >= bottom) continue;
    const w = right - left,
      h = bottom - top;
    pixels += w * h;
    if (pixels > maxPixels) throw Error("PSD 图层总面积过大，请减少叠加的图层或降低倍率。");
    // Anchor every layer to the same pixel grid, even for fractional scale and
    // rotated nodes. Quantizing the world origin first introduces visible seams.
    layers.push({
      node: { ...node },
      left,
      top,
      w,
      h,
      area: { x: box.x + left / scale, y: box.y + top / scale, w: w / scale, h: h / scale },
    });
  }
  if (!layers.length) throw Error("导出范围内没有图层。");
  return { width, height, fill, layers };
}

function words(...values) {
  const view = new DataView(new ArrayBuffer(values.length * 2));
  values.forEach((v, i) => view.setUint16(i * 2, v));
  return view.buffer;
}
function longs(...values) {
  const view = new DataView(new ArrayBuffer(values.length * 4));
  values.forEach((v, i) => view.setUint32(i * 4, v));
  return view.buffer;
}
function section(...parts) {
  const data = new Blob(parts);
  return new Blob([longs(data.size), data]);
}

// PackBits works independently on each row of each channel. Repeat packets use
// two bytes. Odd-sized literal packets also occupy an even number of bytes, so
// readers that align each channel to a word boundary need no special padding.
function packRow(data, start, end, out, offset) {
  let i = start;
  while (i < end) {
    if (i + 8 < end && data[i] === data[i + 4] && data[i] === data[i + 8]) {
      const stop = Math.min(end, i + 128 * 4);
      let next = i + 12;
      while (next < stop && data[next] === data[i]) next += 4;
      out[offset++] = 257 - (next - i) / 4;
      out[offset++] = data[i];
      i = next;
    } else {
      const marker = offset++;
      const stop = Math.min(end, i + 127 * 4);
      do {
        out[offset++] = data[i];
        i += 4;
      } while (i < stop && !(i + 8 < end && data[i] === data[i + 4] && data[i] === data[i + 8]));
      if ((offset - marker) % 2) {
        offset--;
        i -= 4;
      }
      out[marker] = offset - marker - 2;
    }
  }
  return offset;
}

async function encode(canvas, w, h, checkpoint) {
  const ctx = canvas.getContext("2d");
  const planes = Array.from({ length: 4 }, () => ({
    sizes: new DataView(new ArrayBuffer(2 * h)),
    parts: [],
  }));
  const rows = Math.min(h, Math.max(1, Math.floor(bandPixels / w)));
  const scratch = new Uint8Array(rows * w * 2);
  for (let y = 0; y < h; y += rows) {
    const count = Math.min(rows, h - y);
    const { data } = ctx.getImageData(0, y, w, count);
    for (let c = 0; c < 4; c++) {
      let length = 0;
      const plane = planes[c];
      for (let line = 0; line < count; line++) {
        const start = line * w * 4 + c;
        const before = length;
        length = packRow(data, start, start + w * 4, scratch, length);
        plane.sizes.setUint16(2 * (y + line), length - before);
      }
      // Blob snapshots only this range; the same scratch space can encode G, B, A.
      plane.parts.push(new Blob([scratch.subarray(0, length)]));
    }
    await checkpoint();
  }
  return planes.map((p) => ({ sizes: p.sizes.buffer, data: new Blob(p.parts) }));
}

function layerExtra(name, index) {
  const title = String(name || "Layer " + index)
    .replace(/\p{Cc}/gu, " ")
    .slice(0, 160);
  const legacy = /^[ -~]+$/.test(title) ? title : "Layer " + index;
  const pascal = new Uint8Array(Math.ceil((1 + legacy.length) / 4) * 4);
  pascal[0] = legacy.length;
  for (let i = 0; i < legacy.length; i++) pascal[i + 1] = legacy.charCodeAt(i);
  // The legacy Pascal name is ASCII. 'luni' carries the full UTF-16BE title,
  // counting code units so non-BMP characters survive a round trip.
  const units = new DataView(new ArrayBuffer(Math.ceil(title.length / 2) * 4));
  for (let i = 0; i < title.length; i++) units.setUint16(i * 2, title.charCodeAt(i));
  return section(longs(0, 0), pascal, "8BIMluni", section(longs(title.length), units.buffer));
}
function layerRecord(planes, rect, index) {
  const { left, top, w, h, node } = rect;
  const channels = planes.map((p) => new Blob([words(1), p.sizes, p.data]));
  const ids = [0, 1, 2, -1];
  const record = new Blob([
    longs(top, left, top + h, left + w),
    words(4),
    ...channels.flatMap((channel, i) => [words(ids[i]), longs(channel.size)]),
    "8BIMnorm",
    Uint8Array.of(Math.round((node.opacity ?? 1) * 255), 0, node.hidden ? 2 : 0, 0),
    layerExtra(layerName(node), index),
  ]);
  return { record, channels };
}

export async function layeredPsd(nodes, { area, scale = 1, background } = {}) {
  const { width, height, fill, layers } = plan(nodes, area, scale, background);
  let last = performance.now();
  async function checkpoint() {
    if (performance.now() - last < 10) return;
    if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
    else await new Promise((resolve) => setTimeout(resolve, 0));
    last = performance.now();
  }
  const composite = document.createElement("canvas");
  composite.width = width;
  composite.height = height;
  const ctx = composite.getContext("2d", { willReadFrequently: true });
  const entries = [];
  try {
    if (!ctx) throw Error("无法建立 PSD 画布，请降低倍率后重试。");
    if (fill) {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, width, height);
      entries.push(
        layerRecord(
          await encode(composite, width, height, checkpoint),
          {
            node: { name: "背景" },
            left: 0,
            top: 0,
            w: width,
            h: height,
          },
          1,
        ),
      );
    }
    // Both PAC and PSD store layers bottom first. Save opacity as an editable
    // layer property, keeping the source alpha intact even when opacity is zero.
    for (const rect of layers) {
      const { node, left, top, w, h } = rect;
      const canvas = await raster([{ ...node, opacity: 1, hidden: false }], { area: rect.area, scale });
      try {
        if (!node.hidden) {
          ctx.globalAlpha = node.opacity ?? 1;
          ctx.drawImage(canvas, 0, 0, w, h, left, top, w, h);
        }
        entries.push(layerRecord(await encode(canvas, w, h, checkpoint), rect, entries.length + 1));
      } finally {
        canvas.width = canvas.height = 1;
      }
    }
    const merged = await encode(composite, width, height, checkpoint);
    // A negative layer count marks the fourth composite channel as transparency.
    // Layer RLE headers accompany each plane; the merged image has one shared
    // compression code followed by all four row-length tables, then all payloads.
    const info = section(
      words(-entries.length),
      ...entries.map((e) => e.record),
      ...entries.flatMap((e) => e.channels),
    );
    return new Blob(
      [
        "8BPS",
        words(1, 0, 0, 0, 4),
        longs(height, width),
        words(8, 3),
        longs(0, 0),
        section(info, longs(0)),
        words(1),
        ...merged.map((p) => p.sizes),
        ...merged.map((p) => p.data),
      ],
      { type: "image/vnd.adobe.photoshop" },
    );
  } finally {
    composite.width = composite.height = 1;
  }
}
