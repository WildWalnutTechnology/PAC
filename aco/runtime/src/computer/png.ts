/** PNG encoding and downscaling for Agent 电脑 screenshots (no native deps). */
import * as NodeZlib from "node:zlib";

import type { Framebuffer, FrameRegion } from "./rfb.ts";

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8);
  out.writeUInt32BE(NodeZlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** RGB PNG (alpha dropped: the desktop is opaque). */
export function encodePng(frame: Framebuffer): Buffer {
  const { width, height, rgba } = frame;
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  let source = 0;
  let target = 0;
  for (let y = 0; y < height; y++) {
    raw[target++] = 1; // Sub filter: compresses flat UI areas well
    let red = 0;
    let green = 0;
    let blue = 0;
    for (let x = 0; x < width; x++) {
      const r = rgba[source]!;
      const g = rgba[source + 1]!;
      const b = rgba[source + 2]!;
      raw[target++] = r - red;
      raw[target++] = g - green;
      raw[target++] = b - blue;
      red = r;
      green = g;
      blue = b;
      source += 4;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", NodeZlib.deflateSync(raw, { level: 6 })),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

/** Area-average downscale to `width` (keeps the aspect ratio). Returns the input when not smaller. */
export function downscale(frame: Framebuffer, width: number): Framebuffer {
  if (width >= frame.width || width <= 0) return frame;
  const scale = frame.width / width;
  const height = Math.max(1, Math.round(frame.height / scale));
  const out = new Uint8Array(width * height * 4);
  const columns = new Uint32Array(width + 1);
  for (let x = 0; x <= width; x++) columns[x] = Math.min(frame.width, Math.floor(x * scale));
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * scale);
    const y1 = Math.min(frame.height, Math.max(y0 + 1, Math.floor((y + 1) * scale)));
    // At typical desktop sizes each output pixel covers a 1x1, 1x2, 2x1 or 2x2
    // box. Repeat the single row/column to keep the exact rounded average.
    if (scale <= 2) {
      const src = frame.rgba;
      const top = y0 * frame.width * 4;
      const bottom = (y1 - 1) * frame.width * 4;
      let target = y * width * 4;
      for (let x = 0; x < width; x++) {
        const left = columns[x]! * 4;
        const right = (columns[x + 1]! - 1) * 4;
        const a = top + left;
        const b = top + right;
        const c = bottom + left;
        const d = bottom + right;
        out[target++] = (src[a]! + src[b]! + src[c]! + src[d]! + 2) >>> 2;
        out[target++] = (src[a + 1]! + src[b + 1]! + src[c + 1]! + src[d + 1]! + 2) >>> 2;
        out[target++] = (src[a + 2]! + src[b + 2]! + src[c + 2]! + src[d + 2]! + 2) >>> 2;
        out[target++] = 255;
      }
      continue;
    }
    for (let x = 0; x < width; x++) {
      const x0 = columns[x]!;
      const x1 = columns[x + 1]!;
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const source = (sy * frame.width + sx) * 4;
          r += frame.rgba[source]!;
          g += frame.rgba[source + 1]!;
          b += frame.rgba[source + 2]!;
          n++;
        }
      }
      const target = (y * width + x) * 4;
      out[target] = Math.round(r / n);
      out[target + 1] = Math.round(g / n);
      out[target + 2] = Math.round(b / n);
      out[target + 3] = 255;
    }
  }
  return { width, height, rgba: out };
}

export function clampRegion(frame: Pick<Framebuffer, "width" | "height">, region: FrameRegion) {
  const x = Math.max(0, Math.min(frame.width - 1, Math.floor(region.x)));
  const y = Math.max(0, Math.min(frame.height - 1, Math.floor(region.y)));
  const width = Math.max(1, Math.min(frame.width - x, Math.floor(region.width)));
  const height = Math.max(1, Math.min(frame.height - y, Math.floor(region.height)));
  return { x, y, width, height };
}

/** For other bridges which can only supply whole frames. */
export function crop(frame: Framebuffer, region: FrameRegion): Framebuffer {
  const { x, y, width, height } = clampRegion(frame, region);
  const out = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row++) {
    const start = ((y + row) * frame.width + x) * 4;
    out.set(frame.rgba.subarray(start, start + width * 4), row * width * 4);
  }
  return { width, height, rgba: out };
}
