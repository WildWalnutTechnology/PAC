import { ui } from "./i18n.js";
import React, { memo } from "react";
import { textMeasure, type Scene } from "./layout.js";
import { wrap } from "./geometry.js";
import { label, themes } from "./model.js";
import { safeFilename, triggerBlobDownload } from "./io.js";
import { drawScene } from "./art.js";
import type { Notice } from "./ui.js";

const pad = 32;

export const Drawing = memo(function Drawing({ scene, dark, svg }: {
  scene: Scene; dark: boolean; svg: React.RefObject<SVGSVGElement | null>;
}) {
  const root = scene.boxes[0].item;
  const x = scene.left - pad, y = scene.top - pad;
  const w = scene.width + pad * 2, h = scene.height + pad * 2;
  return (
    <svg ref={svg} className="mm-drawing" aria-hidden="true" width={w} height={h}
      style={{ left: x, top: y }} viewBox={[x, y, w, h].join(" ")}>
      <title>{label(root)}</title>
      {drawScene(React.createElement, scene, dark)}
    </svg>
  );
});

// Export the whole visible outline, including rows outside the scrolling viewport.
export function outlineDrawing(scene: Scene, dark: boolean) {
  const root = scene.boxes[0].item;
  const palette = themes[root.pacTheme ?? "colorful"].colors;
  const measure = textMeasure();
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  function append(tag: string, attrs: Record<string, string | number>, text?: string) {
    const el = document.createElementNS(svg.namespaceURI, tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
    if (text !== undefined) el.textContent = text;
    svg.appendChild(el);
  }
  const width = 720;
  const muted = dark ? "#a3a9b4" : "#697587";
  let y = pad;
  for (const box of scene.boxes) {
    const { item, depth, weight } = box;
    const note = item.pacNote;
    const size = note?.size ?? (depth ? 15 : 21);
    const x = pad + 20 + Math.min(depth * 24, 360);
    const maxWidth = width - x - pad;
    const title = (note?.icon ? note.icon + " " : "") + label(item);
    const ink = box.muted ? muted : note?.color ?? (dark && !note?.highlight ? "#edf0f5" : "#232936");
    const decoration = [note?.underline && "underline", note?.done && "line-through"].filter(Boolean).join(" ");
    append("circle", { cx: x - 14, cy: y + size * .68, r: 3.5, fill: box.muted ? muted : palette[box.color % palette.length] });
    for (const line of wrap(title, maxWidth, (text) => measure(text, size, weight))) {
      if (note?.highlight && !box.muted) append("rect", { x, y, height: size + 6, width: measure(line, size, weight) + 2, fill: note.highlight });
      append("text", { x, y: y + size, "font-size": size, "font-weight": weight, "text-decoration": decoration || "none",
        "font-style": note?.italic ? "italic" : "normal", fill: ink, "xml:space": "preserve" }, line);
      y += size + 7;
    }
    if (note?.description) {
      for (const line of wrap(note.description, maxWidth, (t) => measure(t, 13, 400))) {
        append("text", { x, y: y + 13, "font-size": 13, fill: muted }, line);
        y += 19;
      }
    }
    for (const edge of item.pacRelations ?? []) {
      const target = scene.byId.get(edge.to);
      if (!target) continue;
      const relation = (edge.label ? edge.label + " " : "") + (edge.arrow === "both" ? "↔ " : edge.arrow === "none" ? "— " : "→ ");
      for (const line of wrap(relation + label(target.item), maxWidth, (t) => measure(t, 12, 400))) {
        append("text", { x, y: y + 12, "font-size": 12, fill: muted }, line);
        y += 18;
      }
    }
    if (note?.picture) {
      const w = Math.min(note.picture.width, maxWidth);
      const h = w / note.picture.width * note.picture.height;
      append("image", { x, y: y + 4, width: w, height: h, href: note.picture.src });
      y += h + 6;
    }
    y += depth ? 9 : 14;
  }
  svg.setAttribute("viewBox", "0 0 " + width + " " + (y + pad));
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(y + pad));
  return svg;
}

// 只导出绘图层，不包含选框、工具条、画布偏移或当前缩放。
export async function exportMap(svg: SVGSVGElement, name: string, format: "png" | "svg", dark: boolean, toast: Notice) {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute("font-family", getComputedStyle(svg.isConnected ? svg : document.body).fontFamily);
  copy.removeAttribute("aria-hidden");
  copy.setAttribute("role", "img");
  copy.removeAttribute("style");
  copy.removeAttribute("class");
  const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  const { x, y, width, height } = svg.viewBox.baseVal;
  rect.setAttribute("x", String(x));
  rect.setAttribute("y", String(y));
  rect.setAttribute("width", String(width));
  rect.setAttribute("height", String(height));
  rect.setAttribute("fill", dark ? "#1a1a1a" : "#ffffff");
  copy.prepend(rect);
  const vector = new Blob([new XMLSerializer().serializeToString(copy)], { type: "image/svg+xml;charset=utf-8" });
  const filename = `${safeFilename(name, ui("思维导图")).slice(0, 80)}.${format}`;
  if (format === "svg") {
    triggerBlobDownload(vector, filename);
    toast(ui("已开始下载 SVG"));
    return;
  }
  const url = URL.createObjectURL(vector);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(3, 8192 / Math.max(width, height), Math.sqrt(16e6 / (width * height)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(width * scale));
    canvas.height = Math.max(1, Math.ceil(height * scale));
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    if (!png) throw new Error("PNG export failed");
    triggerBlobDownload(png, filename);
    toast(ui("已开始下载 PNG"));
  } finally {
    URL.revokeObjectURL(url);
  }
}
