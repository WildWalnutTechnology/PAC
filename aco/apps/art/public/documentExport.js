import { validShapeStyle, hasBorder, shapeMarkup } from "./shape.js";
import { esc } from "./common.js";
import { bounds, raster, toBlob, tracedSvg } from "./render.js";
import { fonts, paragraphRows, textFont } from "./textLayout.js";
import { createTypeFont, prepareTypeFaces, validTypeFace } from "./typeFace.js";

const maxBytes = 128 * 1024 ** 2;
const maxPixels = 256 * 1024 ** 2;
const color = (value) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
const decimal = (n) => Number(n.toFixed(4));
const pixels = (area, scale) => Math.ceil(area.w * scale) * Math.ceil(area.h * scale);

function check(ok, message = "请检查导出页面的图层和尺寸。") {
  if (!ok) throw Error(message);
}

function checkNode(n) {
  check(["rect", "frame", "ellipse", "path", "line", "text", "image", "video"].includes(n.kind));
  check(
    [n.x, n.y, n.w, n.h, n.angle ?? 0, n.opacity ?? 1, n.radius ?? 0, n.stroke ?? 3].every(Number.isFinite),
  );
  check(validShapeStyle(n) && n.w > 0 && n.h > 0 && (n.color === undefined || color(n.color)));
  check((n.radius ?? 0) >= 0 && (n.stroke ?? 0) >= 0 && (n.opacity ?? 1) >= 0 && (n.opacity ?? 1) <= 1);
  if (n.typeFace !== undefined) check(n.kind === "text" && validTypeFace(n.typeFace));
  if (n.kind === "text") {
    check(typeof n.text === "string" && n.text.length <= 8000);
    check(Number.isFinite(n.fontSize ?? 48) && (n.fontSize ?? 48) > 0);
    check(Object.hasOwn(fonts, n.font ?? "sans"));
  }
  if (n.kind === "path") {
    check(Array.isArray(n.points) && n.points.length <= 8192 && n.points.length >= 2);
    check(
      n.points.every(
        (p) => Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(v) && v >= 0 && v <= 1),
      ),
    );
  }
  if (n.kind === "image" || n.kind === "video") {
    const valid =
      n.kind === "image" ? /^[a-f0-9]{64}\.(png|jpg|webp|gif)$/ : /^[a-f0-9]{64}\.(mp4|webm|mov)$/;
    check(typeof n.asset === "string" && valid.test(n.asset), "导出仅支持项目内的图片和视频。");
    if (n.vector)
      check(
        n.kind === "image" &&
          Number.isInteger(n.vector.colors) &&
          n.vector.colors >= 2 &&
          n.vector.colors <= 32 &&
          typeof n.vector.smooth === "boolean",
      );
    if (n.crop)
      check(
        n.kind === "image" &&
          Array.isArray(n.crop) &&
          n.crop.length === 4 &&
          n.crop.every((value) => Number.isFinite(value) && value >= 0 && value <= 1) &&
          n.crop[2] > 0 &&
          n.crop[3] > 0 &&
          n.crop[0] + n.crop[2] <= 1.000001 &&
          n.crop[1] + n.crop[3] <= 1.000001,
        "图片裁切区域无效。",
      );
    if (n.kind === "video") check(typeof n.id === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(n.id));
  }
}

function prepare(slides, { title = "PAC Art", scale = 2, background = "auto" } = {}) {
  check(Array.isArray(slides) && slides.length > 0, "请先选择要导出的页面。");
  check(slides.length <= 100, "每次最多导出 100 页。");
  check(Number.isFinite(scale) && scale > 0, "请检查导出倍率。");
  check(background === "auto" || color(background), "请检查页面背景色。");
  check(typeof title === "string" && title.length <= 512, "请检查文档标题。");
  let total = 0;
  const pages = slides.map((slide, i) => {
    // exportDesign can prepend a background to a full 600-layer page.
    check(Array.isArray(slide?.nodes) && slide.nodes.length <= 601);
    const nodes = slide.nodes.filter((n) => n && !n.hidden && n.opacity !== 0);
    check(nodes.length, "第 " + (i + 1) + " 页没有可见图层。");
    nodes.forEach(checkNode);
    const area = slide.area ?? bounds(nodes);
    check([area.x, area.y, area.w, area.h].every(Number.isFinite) && area.w >= 1 && area.h >= 1);
    const count = pixels(area, scale);
    total += count;
    check(
      count <= 32_000_000 && Math.max(area.w, area.h) * scale <= 16384 && total <= maxPixels,
      "导出尺寸过大，请减少页面或降低倍率。",
    );
    const name = slide.title || "第 " + (i + 1) + " 页";
    check(typeof name === "string" && name.length <= 512, "请检查页面标题。");
    return structuredClone({ nodes, area, title: name });
  });
  return { pages, title, scale, background: background === "auto" ? "#ffffff" : background };
}

// Blob sizes count encoded bytes, including embedded JPEGs and non-ASCII text.
// Appending one page at a time avoids retaining a stack of large canvases.
class Output {
  parts = [];
  size = 0;
  write(...parts) {
    const chunk = new Blob(parts);
    this.size += chunk.size;
    check(this.size <= maxBytes, "文档超过 128 MB，请减少页面或降低倍率。");
    this.parts.push(chunk);
  }
  finish(type) {
    return new Blob(this.parts, { type });
  }
}

async function encode(nodes, area, scale, background, mime) {
  const canvas = await raster(nodes, { area, scale, background });
  try {
    const blob = await toBlob(canvas, mime);
    check(
      blob.size > 0 && (blob.type === mime || (mime === "image/webp" && blob.type === "image/png")),
      "当前浏览器不支持此图片格式。",
    );
    return { blob, width: canvas.width, height: canvas.height };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function pdfText(value) {
  let hex = "feff";
  for (let i = 0; i < value.length; i++) hex += value.charCodeAt(i).toString(16).padStart(4, "0");
  return "<" + hex + ">";
}

export async function slidesPdf(slides, options) {
  const { pages, title, scale, background } = prepare(slides, options);
  const out = new Output();
  const offsets = [0];
  function object(...body) {
    const id = offsets.length;
    offsets.push(out.size);
    out.write(id + " 0 obj\n", ...body, "\nendobj\n");
  }
  out.write("%PDF-1.4\n%", Uint8Array.of(0xe2, 0xe3, 0xcf, 0xd3), "\n");
  const labels = pages.map((page, i) => i + " << /P " + pdfText(page.title) + " >>");
  const kids = pages.map((_, i) => 4 + i * 3 + " 0 R");
  object("<< /Type /Catalog /Pages 2 0 R /PageLabels << /Nums [" + labels.join(" ") + "] >> >>");
  object("<< /Type /Pages /Count " + pages.length + " /Kids [" + kids.join(" ") + "] >>");
  object("<< /Title " + pdfText(title) + " /Creator (PAC Art) >>");

  for (const { nodes, area } of pages) {
    const { blob, width, height } = await encode(nodes, area, scale, background, "image/jpeg");
    // Logical CSS pixels become PDF points. The export multiplier only changes resolution.
    const units = Math.min(72 / 96, 14400 / Math.max(area.w, area.h));
    const w = decimal(area.w * units),
      h = decimal(area.h * units);
    const id = offsets.length;
    const stream = "q\n" + w + " 0 0 " + h + " 0 0 cm\n/Im Do\nQ\n";
    object(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R >>`,
    );
    object(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${blob.size} >>\nstream\n`,
      blob,
      "\nendstream",
    );
    object(`<< /Length ${stream.length} >>\nstream\n`, stream, "endstream");
  }
  const xref = out.size;
  out.write(
    "xref\n0 " + offsets.length + "\n0000000000 65535 f \n",
    offsets
      .slice(1)
      .map((offset) => String(offset).padStart(10, "0") + " 00000 n \n")
      .join(""),
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
  );
  return out.finish("application/pdf");
}

// Chunk boundaries are multiples of three so concatenating base64 adds no internal padding.
function base64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  const parts = [];
  for (let i = 0; i < bytes.length; i += 12288)
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 12288))));
  return parts.join("");
}

function embeddedFonts(pages, out) {
  const families = new Map();
  for (const { nodes } of pages)
    for (const node of nodes) {
      if (!node.typeFace) continue;
      // Use the same weight and slant adjustments as the live typeface preview.
      const face = { ...node.typeFace };
      if (node.bold) face.weight = Math.min(155, face.weight + 38);
      if (node.italic) face.slant = Math.min(18, face.slant + 12);
      const key = JSON.stringify([face, !!node.bold, !!node.italic]);
      if (!families.has(key)) {
        const name = "PAC" + families.size;
        out.write(
          `@font-face{font-family:${name};font-weight:${node.bold ? 700 : 400};font-style:${node.italic ? "italic" : "normal"};src:url(data:font/ttf;base64,${base64(createTypeFont(face))}) format("truetype")}\n`,
        );
        families.set(key, name);
      }
      node.exportFont = families.get(key);
    }
}

function svgText(n, id, ctx) {
  const size = n.fontSize ?? 48;
  const weight = n.bold ? 700 : 400,
    style = n.italic ? "italic" : "normal";
  const fallback = fonts[n.font ?? "sans"];
  const family = n.typeFace ? n.exportFont + ", " + fallback : fallback;
  ctx.font = textFont(n);
  // SVG readers disagree about dominant-baseline on positioned tspans. Convert
  // the canvas middle baseline to an explicit alphabetic position instead.
  ctx.textBaseline = "alphabetic";
  const ascent = ctx.measureText("Hg").actualBoundingBoxAscent;
  ctx.textBaseline = "middle";
  const shift = ascent - ctx.measureText("Hg").actualBoundingBoxAscent;
  const baseline = shift > 0 ? shift : size * 0.34;
  const anchor = n.align === "center" ? "middle" : n.align === "right" ? "end" : "start";
  const x = anchor === "middle" ? n.w / 2 : anchor === "end" ? n.w : 0;
  const lines = [];
  let y = size * 0.63;
  // Keep the same measured line breaks as render.drawText. textLength preserves
  // each line's width when a different machine uses a different fallback font.
  function line(text) {
    if (text) {
      const width = decimal(ctx.measureText(text).width);
      const length = width > 0 ? ` textLength="${width}" lengthAdjust="spacingAndGlyphs"` : "";
      lines.push(`<tspan x="${x}" y="${decimal(y + baseline)}"${length}>${esc(text)}</tspan>`);
    }
    y += size * 1.25;
  }
  for (const paragraph of n.text.split("\n")) {
    for (const part of paragraphRows(ctx, paragraph, n.w)) {
      line(part);
      if (y - size * 0.63 >= n.h) break;
    }
    if (y - size * 0.63 >= n.h) break;
  }
  return `<clipPath id="${id}"><rect width="${n.w}" height="${n.h}"/></clipPath>
  <text clip-path="url(#${id})" text-anchor="${anchor}" font-family="${esc(family)}" font-size="${size}" font-weight="${weight}" font-style="${style}">${lines.join("")}</text>`;
}

function svgLayer(n, id, ctx, vector) {
  const { w, h } = n;
  const ink = n.color ?? (n.kind === "frame" ? "#ffffff" : "#161619");
  const transform = `translate(${n.x + w / 2} ${n.y + h / 2}) rotate(${n.angle ?? 0}) scale(${n.flipX ? -1 : 1} ${n.flipY ? -1 : 1}) translate(${-w / 2} ${-h / 2})`;
  let shape;
  if (vector) {
    // Only application-generated paths are included. The input is a palette
    // PNG, never SVG supplied by an upload or an Agent.
    shape = vector.replace(
      /width="\d+" height="\d+"/,
      'width="' + w + '" height="' + h + '" preserveAspectRatio="none"',
    );
  } else if (n.kind === "text") shape = svgText(n, id, ctx);
  else if (n.kind === "line" || n.kind === "path") {
    const coords =
      n.kind === "line"
        ? [
            [0, 0],
            [1, 1],
          ]
        : n.points;
    const points = coords.map(([x, y]) => decimal(x * w) + "," + decimal(y * h)).join(" ");
    shape = `<polyline points="${points}" fill="none" stroke="${ink}" stroke-width="${n.stroke || 3}" stroke-linejoin="round" stroke-linecap="round"/>`;
  } else if (hasBorder(n)) shape = shapeMarkup(n);
  else if (n.kind === "ellipse") {
    shape = `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2}" ry="${h / 2}"/>`;
  } else {
    shape = `<rect width="${w}" height="${h}" rx="${Math.min(n.radius ?? 0, w / 2, h / 2)}"/>`;
  }
  return `<g transform="${transform}" opacity="${n.opacity ?? 1}" fill="${ink}">${shape}</g>\n`;
}

function intersection(box, area) {
  const x = Math.max(box.x, area.x),
    y = Math.max(box.y, area.y);
  return {
    x,
    y,
    w: Math.min(box.x + box.w, area.x + area.w) - x,
    h: Math.min(box.y + box.h, area.y + area.h) - y,
  };
}

export function layoutHtml(slides, options) {
  return layoutDocument(slides, options, false);
}
export function layoutSvg(slides, options) {
  return layoutDocument(slides, options, true);
}
async function layoutDocument(slides, options, standalone) {
  const { pages, title, scale, background } = prepare(slides, options);
  if (standalone) check(pages.length === 1, "SVG 每次只导出一页。");
  // Count overlapping image layers separately before allocating any canvases.
  let mediaPixels = 0;
  for (const page of pages) {
    page.nodes = page.nodes.filter((n) => {
      const box = intersection(bounds([n]), page.area);
      if (box.w <= 0 || box.h <= 0) return false;
      if (n.kind === "image" || n.kind === "video") {
        mediaPixels += pixels(box, scale);
        check(mediaPixels <= maxPixels, "图片总尺寸过大，请减少图层或降低倍率。");
        n.exportArea = box;
      }
      return true;
    });
  }
  const out = new Output();
  const width = Math.max(...pages.map((page) => page.area.w));
  if (standalone) {
    const { x, y, w, h } = pages[0].area;
    out.write(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(w * scale)}" height="${Math.ceil(h * scale)}" viewBox="${x} ${y} ${w} ${h}"><title>${esc(title)}</title><style>text{white-space:pre}`,
    );
  } else
    out.write(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
body{margin:0;background:#eeeef0}
main{max-width:${width}px;margin:auto}
svg{display:block;width:100%;height:auto;overflow:hidden}
svg+svg{margin-top:16px}
text{white-space:pre;user-select:text;cursor:text}
image{pointer-events:none}
@media print{body{background:white}svg{break-inside:avoid;max-height:100vh}svg+svg{break-before:page;margin:0}}
`);
  embeddedFonts(pages, out);
  out.write(standalone ? "</style>\n" : "</style></head><body><main>\n");
  const ctx = document.createElement("canvas").getContext("2d");
  for (const [p, page] of pages.entries()) {
    const { nodes, area } = page;
    const { x, y, w, h } = area;
    await prepareTypeFaces(nodes);
    if (!standalone)
      out.write(
        `<svg role="group" aria-label="${esc(page.title)}" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}">\n`,
      );
    if (!standalone || (options?.background && options.background !== "auto"))
      out.write(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${background}"/>\n`);
    for (const [i, n] of nodes.entries()) {
      if (n.kind !== "image" && n.kind !== "video") {
        out.write(svgLayer(n, `p${p}t${i}`, ctx));
        continue;
      }
      // Only embed the visible crop, never the original asset or its URL.
      const box = n.exportArea;
      if (n.vector && !n.crop) {
        const full = bounds([n]);
        if (Math.abs(full.w - box.w) < 1e-6 && Math.abs(full.h - box.h) < 1e-6) {
          out.write(svgLayer(n, "", ctx, await tracedSvg(n)));
          continue;
        }
      }
      const { blob } = await encode([n], box, scale, undefined, standalone ? "image/png" : "image/webp");
      check(out.size + Math.ceil(blob.size / 3) * 4 <= maxBytes, "文档超过 128 MB，请减少页面或降低倍率。");
      out.write(
        `<image x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" preserveAspectRatio="none" href="data:${blob.type};base64,`,
      );
      const block = 3 * 1024 * 1024;
      for (let start = 0; start < blob.size; start += block) {
        const part = blob.slice(start, start + block);
        out.write(base64(new Uint8Array(await part.arrayBuffer())));
      }
      out.write('"/>\n');
    }
    out.write("</svg>\n");
  }
  if (standalone) return out.finish("image/svg+xml;charset=utf-8");
  out.write("</main></body></html>");
  return out.finish("text/html;charset=utf-8");
}
