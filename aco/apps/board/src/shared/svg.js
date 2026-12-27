// Approximate server-side SVG renderer for board.export when no browser is
// open. Covers geometry shapes, text, arrow-lines (bound endpoints resolved
// via connection), freehand polylines, image placeholders and mind maps
// (shared editor layout with estimated font metrics). Rasterised with @resvg/resvg-js on the server.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { drawScene } from "@t3tools/pac-mindmap/art";
import { elementRect, mindScene } from "./elements.js";

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const FONT = "system-ui, 'PingFang SC', 'Noto Sans CJK SC', sans-serif";
const FS = 14;

function textOf(el) {
  const p = el?.text ?? el?.data?.topic;
  if (!p) return "";
  return (p.children ?? []).map((c) => c.text ?? "").join("");
}

function wrapText(text, maxChars) {
  const lines = [];
  let cur = "";
  for (const ch of String(text)) {
    const wide = /[⺀-鿿豈-﫿＀-￯　-〿]/.test(ch);
    const len = [...cur].reduce((w, c) => w + (/[⺀-鿿豈-﫿＀-￯　-〿]/.test(c) ? 1 : 0.62), 0) + (wide ? 1 : 0.62);
    if (len > maxChars && cur) { lines.push(cur); cur = ""; }
    cur += ch;
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [""];
}

function renderTextLines(text, cx, cy, color, fontSize = FS, anchor = "middle") {
  if (!text) return "";
  const lines = text.split("\n");
  const startY = cy - ((lines.length - 1) * fontSize * 1.3) / 2;
  return lines.map((ln, i) =>
    `<text x="${cx}" y="${startY + i * fontSize * 1.3}" font-family="${FONT}" font-size="${fontSize}" fill="${esc(color)}" text-anchor="${anchor}" dominant-baseline="central">${esc(ln)}</text>`
  ).join("");
}

function shapePath(shape, r) {
  const { x, y, width: w, height: h } = r;
  switch (shape) {
    case "ellipse": case "connector":
      return `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}"/>`;
    case "diamond": case "decision":
      return `<polygon points="${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}"/>`;
    case "triangle": case "merge":
      return `<polygon points="${x + w / 2},${y} ${x + w},${y + h} ${x},${y + h}"/>`;
    case "parallelogram": case "manualInput": {
      const o = Math.min(w * 0.2, 20);
      return `<polygon points="${x + o},${y} ${x + w},${y} ${x + w - o},${y + h} ${x},${y + h}"/>`;
    }
    case "trapezoid": case "preparation": {
      const o = Math.min(w * 0.2, 20);
      return `<polygon points="${x},${y} ${x + w},${y} ${x + w - o},${y + h} ${x + o},${y + h}"/>`;
    }
    case "data":
      return `<polygon points="${x + 10},${y} ${x + w},${y} ${x + w - 10},${y + h} ${x},${y + h}"/>`;
    case "database": case "storedData":
      return `<path d="M ${x} ${y + 8} a ${w / 2} 8 0 0 1 ${w} 0 v ${h - 16} a ${w / 2} 8 0 0 1 ${-w} 0 z M ${x} ${y + 8} a ${w / 2} 8 0 0 0 ${w} 0"/>`;
    case "roundRectangle": case "terminal":
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.min(12, h / 3)}"/>`;
    default:
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}"/>`;
  }
}

function renderGeometry(el, byId) {
  const r = elementRect(el);
  const stroke = el.strokeColor ?? "#1e1e1e";
  const strokeWidth = el.strokeWidth ?? 2;
  const text = textOf(el);
  if (el.shape === "text") {
    const lines = wrapText(text, 30);
    return lines.map((ln, i) =>
      `<text x="${r.x}" y="${r.y + 14 + i * FS * 1.3}" font-family="${FONT}" font-size="${FS}" fill="${esc(stroke)}">${esc(ln)}</text>`
    ).join("");
  }
  const fill = el.fill ?? "none";
  const path = shapePath(el.shape, r).replace("/>", ` fill="${esc(fill)}" stroke="${esc(stroke)}" stroke-width="${strokeWidth}"/>`);
  const wrapped = el.text ? wrapText(text, Math.max(4, r.width / FS)).slice(0, 4).join("\n") : "";
  return path + renderTextLines(wrapped, r.x + r.width / 2, r.y + r.height / 2, "#1e1e1e");
}

// Explicit arrowhead polygon (resvg's marker support mis-orients them):
// a filled triangle at `tip` pointing along p1→tip direction.
function arrowhead(tip, from, size, color) {
  const dx = tip[0] - from[0], dy = tip[1] - from[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return "";
  const ux = dx / len, uy = dy / len;
  const px = -uy, py = ux; // perpendicular
  const bx = tip[0] - ux * size, by = tip[1] - uy * size;
  const p1 = [bx + px * size * 0.45, by + py * size * 0.45];
  const p2 = [bx - px * size * 0.45, by - py * size * 0.45];
  return `<polygon points="${tip[0]},${tip[1]} ${p1[0]},${p1[1]} ${p2[0]},${p2[1]}" fill="${esc(color)}"/>`;
}

function renderArrowLine(el, byId) {
  let pts = el.points ?? [];
  const boundPoint = (h) => {
    const bound = h?.boundId ? byId.get(h.boundId) : null;
    if (!bound) return null;
    const r = elementRect(bound);
    const c = h.connection ?? [0.5, 0.5];
    return [r.x + r.width * c[0], r.y + r.height * c[1]];
  };
  const sp = boundPoint(el.source) ?? pts[0];
  const tp = boundPoint(el.target) ?? pts[pts.length - 1];
  if (!sp || !tp) return "";
  const stroke = el.strokeColor ?? "#1e1e1e";
  const sw = el.strokeWidth ?? 2;
  let d;
  // polyline points used for arrowhead direction (last/first non-zero segment)
  let poly = [sp, tp];
  // outward normal of a normalized connection port ([0.5,1]→down etc.)
  const portNormal = (h, toward) => {
    const c = h?.connection;
    if (c && (Math.abs(c[0] - 0.5) > 0.01 || Math.abs(c[1] - 0.5) > 0.01)) {
      return [c[0] > 0.5 ? 1 : c[0] < 0.5 ? -1 : 0, c[1] > 0.5 ? 1 : c[1] < 0.5 ? -1 : 0];
    }
    // no port info: face the other endpoint, dominant axis first
    const dx = toward[0] - (h === el.source ? sp : tp)[0];
    const dy = toward[1] - (h === el.source ? sp : tp)[1];
    return Math.abs(dx) >= Math.abs(dy) ? [Math.sign(dx) || 1, 0] : [0, Math.sign(dy) || 1];
  };
  if (el.shape === "elbow") {
    const STUB = 24;
    const sn = portNormal(el.source, tp);
    const tn = portNormal(el.target, sp);
    const e1 = [sp[0] + sn[0] * STUB, sp[1] + sn[1] * STUB]; // leave source along its port normal
    const e2 = [tp[0] + tn[0] * STUB, tp[1] + tn[1] * STUB]; // approach target along its port normal
    if (sn[1] !== 0) {
      // source exits vertically: vertical leg to e2's row, then across, then into the port
      poly = [sp, e1, [e1[0], e2[1]], e2, tp];
    } else {
      // source exits horizontally
      poly = [sp, e1, [e2[0], e1[1]], e2, tp];
    }
    // collapse zero-length segments
    poly = poly.filter((p, i) => i === 0 || Math.hypot(p[0] - poly[i - 1][0], p[1] - poly[i - 1][1]) > 1e-6);
    d = poly.map((p, i) => `${i ? "L" : "M"} ${p[0]} ${p[1]}`).join(" ");
  } else if (el.shape === "curve") {
    const mx = (sp[0] + tp[0]) / 2;
    poly = [sp, [mx, sp[1]], [mx, tp[1]], tp];
    d = `M ${sp[0]} ${sp[1]} C ${mx} ${sp[1]}, ${mx} ${tp[1]}, ${tp[0]} ${tp[1]}`;
  } else {
    d = `M ${sp[0]} ${sp[1]} L ${tp[0]} ${tp[1]}`;
  }
  const nonZero = poly.filter((p, i) => i === 0 || Math.hypot(p[0] - poly[i - 1][0], p[1] - poly[i - 1][1]) > 1e-6);
  const headSize = 10 + sw;
  const endHead = el.target?.marker && el.target.marker !== "none" && nonZero.length >= 2
    ? arrowhead(tp, nonZero[nonZero.length - 2], headSize, stroke) : "";
  const startHead = el.source?.marker && el.source.marker !== "none" && nonZero.length >= 2
    ? arrowhead(sp, nonZero[1], headSize, stroke) : "";
  const label = (el.texts ?? []).map((t) => (t.text?.children ?? []).map((c) => c.text ?? "").join("")).filter(Boolean).join(" ");
  const labelSvg = label
    ? `<text x="${(sp[0] + tp[0]) / 2}" y="${(sp[1] + tp[1]) / 2 - 6}" font-family="${FONT}" font-size="${FS - 2}" fill="${esc(stroke)}" text-anchor="middle">${esc(label)}</text>`
    : "";
  return { defs: "", body: `<path d="${d}" fill="none" stroke="${esc(stroke)}" stroke-width="${sw}"/>${endHead}${startHead}${labelSvg}` };
}

export function renderBoardSvg(children, { title } = {}) {
  const byId = new Map((children ?? []).map((e) => [e.id, e]));
  const defs = [];
  const parts = [];
  const boxes = [];
  for (const el of children ?? []) {
    if (!el) continue;
    if (el.type === "arrow-line") {
      const out = renderArrowLine(el, byId);
      if (out) { defs.push(out.defs); parts.push(out.body); boxes.push(bboxOfPoints(el.points)); }
    } else if (el.type === "mind" || el.type === "mindmap") {
      const { scene, bounds, dx, dy } = mindScene(el);
      parts.push(renderToStaticMarkup(createElement("g", {
        fontFamily: FONT, transform: `translate(${dx} ${dy})`,
      }, drawScene(createElement, scene, false))));
      boxes.push(bounds);
    } else if (el.type === "image") {
      const r = elementRect(el);
      parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" fill="#f1f3f5" stroke="#adb5bd" stroke-dasharray="6 4"/>`);
      parts.push(`<text x="${r.x + r.width / 2}" y="${r.y + r.height / 2}" font-family="${FONT}" font-size="${FS}" fill="#868e96" text-anchor="middle">图片</text>`);
      boxes.push(r);
    } else if (el.type === "freehand") {
      const pts = el.points ?? [];
      if (pts.length > 1) {
        const d = pts.map((p, i) => `${i ? "L" : "M"} ${p[0]} ${p[1]}`).join(" ");
        parts.push(`<path d="${d}" fill="none" stroke="${esc(el.strokeColor ?? "#1e1e1e")}" stroke-width="${el.strokeWidth ?? 2}"/>`);
        boxes.push(bboxOfPoints(pts));
      }
    } else if (el.type === "geometry" || el.points) {
      parts.push(renderGeometry(el, byId));
      boxes.push(elementRect(el));
    }
  }
  if (!boxes.length) {
    return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="100%" height="100%" fill="white"/><text x="320" y="180" font-family="${FONT}" font-size="${FS}" fill="#adb5bd" text-anchor="middle">${esc(title ?? "空画板")}</text></svg>`, width: 640, height: 360 };
  }
  const minX = Math.min(...boxes.map((b) => b.x)) - 24;
  const minY = Math.min(...boxes.map((b) => b.y)) - 24;
  const maxX = Math.max(...boxes.map((b) => b.x + b.width)) + 24;
  const maxY = Math.max(...boxes.map((b) => b.y + b.height)) + 24;
  const width = Math.ceil(maxX - minX), height = Math.ceil(maxY - minY);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${minX} ${minY} ${width} ${height}"><defs>${defs.join("")}</defs><rect x="${minX}" y="${minY}" width="${width}" height="${height}" fill="white"/>${parts.join("")}</svg>`;
  return { svg, width, height };
}

function bboxOfPoints(pts) {
  const xs = (pts ?? []).map((p) => p[0]), ys = (pts ?? []).map((p) => p[1]);
  if (!xs.length) return { x: 0, y: 0, width: 0, height: 0 };
  const x0 = Math.min(...xs), y0 = Math.min(...ys);
  return { x: x0, y: y0, width: Math.max(...xs) - x0, height: Math.max(...ys) - y0 };
}
