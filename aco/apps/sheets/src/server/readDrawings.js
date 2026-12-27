// 图片只读压缩包内嵌的数据。图表只解析同表有限矩形，不发起网络请求。
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { chartOptionsProblem, CHART_LABELS, normalizeChartRange, validChartSnapshot } from "../shared/charts.js";
import { parseSelectionAddress } from "../shared/addresses.js";
import { parseRange, refName } from "../shared/formula.js";
import { embeddedSize, pictureSize, validImageSize } from "../shared/imageSource.js";
import { MAX_COLS, MAX_ROWS } from "../shared/gridLimits.js";
import { uid } from "../shared/model.js";
import { partLinks, scan } from "./xlsxArchive.js";
import { chartDefinition, readLiteralChart, readNativeChart } from "./readChart.js";
import { recoverChartObject } from "./chartObjectName.js";
import { readCellPictures } from "./readCellPictures.js";

const LIMIT = 20 * 1024 * 1024;
const EMU = 9525;

async function readAnchors(entry) {
  const anchors = [], stack = [];
  let current, field, parent;
  await scan(entry, (tag, a) => {
    parent = stack.at(-1);
    stack.push(tag);
    if (["oneCellAnchor", "twoCellAnchor", "absoluteAnchor"].includes(tag)) {
      current = { tag, from: {}, to: {}, config: "" };
      return;
    }
    if (!current) return;
    if (tag === "cNvPr" && ["nvGrpSpPr", "nvGraphicFramePr"].includes(parent) &&
        stack.at(-4) === current.tag && a.name?.startsWith("PAC Sheets ")) current.name = a.name;
    if (tag === "cNvPr" && parent === "nvPicPr" && stack.at(-4) === current.tag) {
      current.pictureName = a.name?.slice(0, 160);
    }
    if (parent === current.tag) {
      if (tag === "ext") current.ext = { w: Number(a.cx) / EMU, h: Number(a.cy) / EMU };
      if (tag === "pos") current.pos = { x: Number(a.x) / EMU, y: Number(a.y) / EMU };
    }
    if (["from", "to"].includes(parent) && ["col", "row", "colOff", "rowOff"].includes(tag)) {
      field = { point: current[parent], key: tag, text: "" };
    } else if (tag === "blip" && a["r:embed"]) current.image = a["r:embed"];
    else if (tag === "chart" && a["r:id"]) current.chart = a["r:id"];
    else if (tag === "sheetChart" && a["xmlns:pac"] === "urn:pac:sheets:chart:1" && parent === "ext") {
      field = { key: tag, text: "" };
    }
  }, (tag) => {
    stack.pop();
    if (field && field.key === tag) {
      if (field.point) field.point[tag] = Number(field.text);
      else if (current && field.text.length < 262144) current.config = field.text;
      field = null;
    }
    if (current && current.tag === tag) {
      if (current.image || current.chart || current.config || current.name) anchors.push(current);
      current = null;
    }
  }, (str) => { if (field) field.text += str; }, LIMIT);
  return anchors;
}

function screenBox(anchor, axes) {
  const point = (p) => {
    if (![p.col, p.row].every((n) => Number.isInteger(n) && n >= 0) || p.col >= 16384 || p.row >= 1048576) return null;
    return { x: axes.x.pixel(p.col, p.colOff), y: axes.y.pixel(p.row, p.rowOff) };
  };
  const tl = anchor.pos ?? point(anchor.from);
  if (!tl) return null;
  const br = point(anchor.to);
  const ext = anchor.ext ?? (br && { w: br.x - tl.x, h: br.y - tl.y });
  if (!ext || ![tl.x, tl.y, ext.w, ext.h].every(Number.isFinite) || Math.max(tl.x, tl.y) > 1e9 ||
      Math.max(ext.w, ext.h) > 32768 || ext.w < 0 || ext.h < 0) return null;
  return { x: Math.max(0, tl.x), y: Math.max(0, tl.y), w: Math.max(1, ext.w), h: Math.max(1, ext.h) };
}

function cellPicture(anchor, merges) {
  const { from, to, pictureName = "" } = anchor;
  const inside = (p) => Number.isInteger(p.row) && Number.isInteger(p.col) &&
    p.row >= 0 && p.row < MAX_ROWS && p.col >= 0 && p.col < MAX_COLS;
  if (!inside(from) || /^PAC Sheets 浮动图片 \d+$/.test(pictureName)) return null;
  const marked = /^PAC Sheets 单元格图片 \d+ \(([A-Z]{1,3}\d{1,6})(?:, (\d+(?:\.\d+)?)x(\d+(?:\.\d+)?))?\)$/.exec(pictureName);
  const size = marked && { w: Number(marked[2]), h: Number(marked[3]) };
  const imgSize = validImageSize(size) ? size : null;
  const sameCell = from.col === to.col && from.row === to.row;
  // 图片居中时，实际左上角可能落在合并区域中间。只有锚点仍在此区域内才沿用原来的主格。
  const merge = marked && merges.get(marked[1]);
  if (merge) {
    const within = (p) => p.col >= merge.c0 && p.col <= merge.c1 && p.row >= merge.r0 && p.row <= merge.r1;
    if (within(from) && (within(to) || !inside(to))) return { ref: marked[1], imgSize };
  }
  if (sameCell || (marked && !inside(to))) return { ref: refName(from.col, from.row), imgSize };
  return null;
}

function readConfig(json, host, sheets) {
  if (!json) return null;
  try {
    const { type, title = "", range, options = {}, native, snapshot, source } = JSON.parse(json);
    const sheet = source === undefined ? host : sheets.find((s) => s.name === source);
    if (!sheet || (snapshot && sheet !== host)) return null;
    if (typeof type !== "string" || !Object.hasOwn(CHART_LABELS, type) || typeof title !== "string" ||
        chartOptionsProblem(options) || (range !== "" && !normalizeChartRange(range, sheet))) return null;
    if (snapshot && (range || !validChartSnapshot(snapshot))) return null;
    return { saved: { type, range: normalizeChartRange(range, sheet), title, options, ...(snapshot && { snapshot }),
      ...(sheet !== host && { sourceSheet: sheet.id }) }, native };
  } catch {
    return null;
  }
}

async function loadImage(entry, left) {
  const ext = entry.name.split(".").at(-1).toLowerCase().replace("jpg", "jpeg");
  const chunks = [];
  let length = 0;
  await pipeline(entry.nodeStream(), new Writable({
    write(chunk, encoding, done) {
      length += chunk.length;
      if (length > left) return done(new Error("Excel 内嵌图片超出上限"));
      chunks.push(chunk);
      done();
    },
  }));
  return "data:image/" + ext + ";base64," + Buffer.concat(chunks).toString("base64");
}

async function readNotes(entry, sheet) {
  const authors = [];
  const at = new Date().toISOString();
  let tagName, note;
  await scan(entry, (tag, a) => {
    tagName = tag;
    if (tag === "author") authors.push("");
    if (tag === "comment" && a.ref && /^\$?[A-Z]+\$?\d+$/i.test(a.ref)) {
      const b = parseSelectionAddress(a.ref, sheet);
      if (b) note = { ref: refName(b.c0, b.r0), text: "", author: authors[Number(a.authorId)] || "导入" };
    }
  }, (tag) => {
    tagName = null;
    if (tag === "comment" && note) {
      const { ref, author, text } = note;
      if (text) sheet.comments[ref] = { id: uid("t"), items: [{ id: uid("m"), author, text, at }] };
      note = null;
    }
  }, (str) => {
    if (tagName === "t" && note) note.text += str;
    if (tagName === "author") authors[authors.length - 1] += str;
  }, LIMIT);
}

export async function readDrawings(pkg, refs, sheets, imageAxes) {
  const cache = new Map();
  let left = 64 * 1024 * 1024;
  const load = async (img) => {
    if (img?.kind !== "image") return;
    const entry = pkg.get(img.path);
    if (!entry) return;
    if (!cache.has(img.path)) cache.set(img.path, await loadImage(entry, Math.min(left, LIMIT)));
    const src = cache.get(img.path);
    // 重复使用同一张图片也会在最终工作簿中逐格保存。
    left -= src.length;
    if (left < 0) throw new Error("Excel 图片内容过多");
    return src;
  };
  await readCellPictures(pkg, refs, sheets, load);
  for (const sheet of sheets) {
    const ref = refs.get(sheet.name);
    if (!ref) continue;
    const resources = await partLinks(pkg, ref.path);
    for (const part of resources.values()) if (part.kind === "comments") await readNotes(pkg.get(part.path), sheet);
    const drawing = resources.get(ref.id);
    if (drawing?.kind !== "drawing") continue;
    const anchors = await readAnchors(pkg.get(drawing.path));
    const links = await partLinks(pkg, drawing.path);
    const axes = imageAxes(sheet);
    const merges = new Map(sheet.merges.map((m) => [m.split(":")[0], parseRange(m)]));
    const parsed = new Map();
    for (const anchor of anchors) {
      const box = screenBox(anchor, axes);
      if (!box) continue;
      const growToFit = () => {
        const col = axes.x.anchor(box.x + box.w, MAX_COLS)[0];
        const row = axes.y.anchor(box.y + box.h, MAX_ROWS)[0];
        sheet.cols = Math.max(sheet.cols, Math.min(MAX_COLS, col + 1));
        sheet.rows = Math.max(sheet.rows, Math.min(MAX_ROWS, row + 1));
      };
      const chart = links.get(anchor.chart);
      if (chart?.kind === "chart" || (!anchor.chart && (anchor.config || anchor.name))) {
        const original = readConfig(anchor.config, sheet, sheets);
        let config = original?.saved;
        if ((!config || original?.native) && chart) {
          if (!parsed.has(chart.path)) parsed.set(chart.path, await chartDefinition(pkg.get(chart.path)));
          config = readNativeChart(parsed.get(chart.path), sheet, config, original?.native, sheets);
        }
        if (!config && anchor.name) {
          const native = chart && parsed.get(chart.path);
          if (!anchor.chart || native) config = recoverChartObject(anchor.name, sheet, native);
        }
        if (!config && chart) config = readLiteralChart(parsed.get(chart.path), sheet);
        if (config && !chartOptionsProblem(config.options)) {
          sheet.charts.push({ id: uid("c"), ...config, ...box });
          growToFit();
        }
        continue;
      }
      const src = await load(links.get(anchor.image));
      if (!src) continue;
      const cell = cellPicture(anchor, merges);
      if (cell && sheet.cells[cell.ref] == null && !sheet.styles[cell.ref]?.img) {
        const { ref } = cell;
        const natural = !cell.imgSize && embeddedSize(src);
        const imgSize = cell.imgSize ?? (natural && pictureSize(natural.w, natural.h));
        sheet.styles[ref] = { ...sheet.styles[ref], img: src, ...(imgSize && { imgSize }) };
        sheet.cols = Math.max(sheet.cols, anchor.from.col + 1);
        sheet.rows = Math.max(sheet.rows, anchor.from.row + 1);
      } else {
        sheet.images.push({ id: uid("i"), src, ...box });
        growToFit();
      }
    }
  }
}
