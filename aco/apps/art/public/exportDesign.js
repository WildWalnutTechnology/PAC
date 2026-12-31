import { download } from "./common.js";
import { bounds, exportRaster, layerName } from "./render.js";

export const formats = [
  ["image/png", "PNG"],
  ["image/jpeg", "JPEG"],
  ["image/webp", "WebP"],
  ["svg", "SVG"],
  ["psd", "PSD · 分层文件"],
  ["pdf", "PDF"],
  ["pptx", "PPTX"],
  ["pptx-text", "PPTX · 可编辑文字"],
  ["html", "HTML · 离线版式"],
];
const documents = new Set(["pdf", "html", "pptx", "pptx-text"]);
const notes = {
  svg: "保留文字、形状和完整的矢量路径。照片、裁剪后的图片与视频帧以 PNG 内嵌。",
  psd: "每个可见对象导出为单独的位图图层。",
  pdf: "版式按图片写入 PDF，倍率决定图片的清晰度。",
  pptx: "每页保留完整画面，按第一页的比例居中。",
  "pptx-text": "保留可编辑文字，其他图层按原有顺序合成图片。缺少字体的设备可能替换字形。",
  html: "图片与文字嵌入离线网页，不依赖外部链接。",
};
export function exportGroups(doc, canvas, picked) {
  const visible = canvas.visible();
  const groups = [];
  const make = (nodes, title, area, background = doc.background) => ({
    nodes,
    title,
    background,
    area: area || bounds(nodes),
  });
  const frameSlide = (frame) =>
    make(
      visible.filter((n) => n === frame || canvas.contained(frame, n)),
      layerName(frame),
      bounds([frame]),
    );
  if (picked.length) {
    const single = picked.length === 1 && picked[0].kind === "frame";
    groups.push({
      id: "picked",
      label: "选中内容",
      slides: [single ? frameSlide(picked[0]) : make(picked, doc.title)],
    });
  }
  if (visible.length) groups.push({ id: "all", label: "整个画布", slides: [make(visible, doc.title)] });
  const selection = picked.filter((n) => n.kind === "frame");
  const frames = selection.length > 1 ? selection : visible.filter((n) => n.kind === "frame");
  if (frames.length > 1)
    groups.push({
      id: "frames",
      label: selection.length > 1 ? "选中画板，每个画板一页" : "当前画板，每个画板一页",
      slides: frames.map(frameSlide),
    });
  const pages = doc.pages.flatMap((page) => {
    const source = page.id === doc.pageId ? doc : page;
    const nodes = source.nodes.filter((n) => !n.hidden);
    return nodes.length ? [make(nodes, page.title, undefined, source.background)] : [];
  });
  if (pages.length > 1 || (!visible.length && pages.length))
    groups.push({ id: "pages", label: "所有非空页面", slides: pages });
  return groups;
}
export function exportSummary(slides, type, scale) {
  const { w, h } = slides[0].area;
  const info = [
    (slides.length > 1 ? slides.length + " 页 · 首页 " : "") +
      Math.ceil(w * scale) +
      " × " +
      Math.ceil(h * scale) +
      " px",
  ];
  if (notes[type]) info.push(notes[type]);
  if (slides.some((s) => s.nodes.some((n) => n.kind === "video")))
    info.push("视频导出当前帧，原片可从图层下载。");
  return info.join(" · ");
}
export function singlePageFormat(type) {
  return !documents.has(type);
}

// Keep each page's own background when exporting a project containing pages
// with different colors. A single-page document uses the exporter's fill.
function documentPages(slides) {
  return slides.map((s) => {
    if (!s.background || s.background === "auto") return s;
    return { ...s, nodes: [{ ...s.area, kind: "rect", color: s.background }, ...s.nodes] };
  });
}
export async function renderDesign({ slides, type, scale, title }, active) {
  const [{ nodes, area, background }] = slides;
  if (type.startsWith("image/")) {
    return exportRaster(nodes, title, type, {
      scale,
      area,
      background: type === "image/jpeg" && background === "auto" ? "#ffffff" : background,
    });
  }
  const opts = { scale, title, background: "auto" };
  let blob;
  if (type === "svg") {
    const { layoutSvg } = await import("./documentExport.js");
    blob = await layoutSvg(slides, { ...opts, background: background ?? "auto" });
  } else if (type === "psd") {
    const { layeredPsd } = await import("./psd.js");
    blob = await layeredPsd(nodes, { area, scale, background });
  } else if (type === "pdf" || type === "html") {
    const { slidesPdf, layoutHtml } = await import("./documentExport.js");
    blob = await (type === "pdf" ? slidesPdf : layoutHtml)(documentPages(slides), opts);
  } else if (type === "pptx" || type === "pptx-text") {
    const { slidesPptx } = await import("./pptx.js");
    blob = await slidesPptx(documentPages(slides), { ...opts, editable: type === "pptx-text" });
  } else throw Error("请选择导出格式。");
  if (!active()) return;
  const url = URL.createObjectURL(blob);
  download(url, title + "." + (type === "pptx-text" ? "pptx" : type));
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
