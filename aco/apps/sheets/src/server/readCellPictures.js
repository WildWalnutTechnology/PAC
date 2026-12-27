// Excel 365 的「置于单元格」保存为富值，而 WPS DISPIMG 通过公式里的名称找图。
// 每一级都按索引或关系 ID 解析。缺项不允许顺移猜图，也不访问外部 URL。
import { isFormulaCell, parseRef } from "../shared/formula.js";
import { MAX_COLS, MAX_ROWS } from "../shared/gridLimits.js";
import { embeddedSize, pictureSize } from "../shared/imageSource.js";
import { partLinks, scan } from "./xlsxArchive.js";

const LIMIT = 16 * 1024 * 1024;
const index = (v) => typeof v === "string" && /^\d{1,7}$/.test(v.trim()) ? Number(v) : -1;
function relation(attrs, name) {
  if (attrs["r:" + name]) return attrs["r:" + name];
  const key = Object.keys(attrs).find((k) => k.endsWith(":" + name));
  return key && attrs[key];
}

async function valueMetadata(entry) {
  const types = [null], future = [], values = [null];
  let mode, record;
  await scan(entry, (tag, a) => {
    if (tag === "metadataType") types.push(a.name);
    if (tag === "futureMetadata" && a.name === "XLRICHVALUE") mode = "future";
    if (tag === "valueMetadata") mode = "values";
    if (tag === "bk" && mode) record = -1;
    if (record == null) return;
    if (mode === "future" && tag === "rvb") record = index(a.i);
    if (mode === "values" && tag === "rc" && types[index(a.t)] === "XLRICHVALUE") record = index(a.v);
  }, (tag) => {
    if (tag === "bk" && mode) {
      (mode === "future" ? future : values).push(record);
      record = undefined;
    }
    if (tag === "futureMetadata" || tag === "valueMetadata") mode = undefined;
  }, null, LIMIT);
  // vm 与 rc.t 从 1 开始，rc.v 与 rvb.i 从 0 开始。
  return (vm) => future[values[vm]];
}

async function richStructures(entry) {
  const structures = [];
  let keys, local;
  await scan(entry, (tag, a) => {
    if (tag === "s") {
      keys = [];
      local = a.t === "_localImage";
    }
    if (keys && tag === "k") keys.push(a.t === "i" ? a.n : null);
  }, (tag) => {
    if (tag === "s" && keys) {
      structures.push(local ? keys.indexOf("_rvRel:LocalImageIdentifier") : -1);
      keys = null;
    }
  }, null, LIMIT);
  return structures;
}

async function richImages(parts, paths) {
  const sheetMetadata = parts.get(paths.get("sheetMetadata"));
  const structures = parts.get(paths.get("rdRichValueStructure"));
  const records = parts.get(paths.get("rdRichValue"));
  const relations = paths.get("richValueRel");
  if (!sheetMetadata || !structures || !records || !relations) return () => null;

  const mapping = await valueMetadata(sheetMetadata);
  const positions = await richStructures(structures);
  const images = await partLinks(parts, relations);
  const links = [];
  await scan(parts.get(relations), (tag, a) => {
    if (tag === "rel") links.push(images.get(relation(a, "id")));
  }, null, null, LIMIT);
  const values = [];
  let position = -1, key = 0, text, selected;
  await scan(records, (tag, a) => {
    if (tag === "rv") {
      position = positions[index(a.s)] ?? -1;
      key = 0;
      selected = undefined;
    }
    if (tag === "v" && position === key++) text = "";
  }, (tag) => {
    if (tag === "v" && text != null) {
      selected = links[index(text)];
      text = undefined;
    }
    if (tag === "rv") values.push(selected);
  }, (s) => { if (text != null && text.length < 16) text += s; }, LIMIT);
  return (vm) => values[mapping(vm)];
}

async function wpsImages(parts, path) {
  const result = new Map();
  // 有些 WPS 文件没有声明 workbook 级关系，只在固定位置保存图片索引。
  const entry = parts.get(path ?? "xl/cellimages.xml");
  if (!entry) return result;
  const links = await partLinks(parts, entry.name);
  let picture;
  await scan(entry, (tag, a) => {
    if (tag === "pic") picture = {};
    if (!picture) return;
    if (tag === "cNvPr") picture.name = a.name;
    if (tag === "blip") picture.link = links.get(relation(a, "embed"));
  }, (tag) => {
    if (tag !== "pic" || !picture) return;
    const { name, link } = picture;
    if (name && name.length <= 256) {
      const previous = result.get(name);
      result.set(name, result.has(name) && previous?.path !== link?.path ? null : link);
    }
    picture = null;
  }, null, LIMIT);
  return result;
}

async function attach(sheet, key, link, load) {
  if (link?.kind !== "image" || sheet.styles[key]?.img) return;
  const { col, row } = parseRef(key);
  if (col < 0 || col >= MAX_COLS || row < 0 || row >= MAX_ROWS) return;
  const src = await load(link);
  const size = src && embeddedSize(src);
  if (!size) return;
  // 确认本地位图有效后，才替换原占位错误或 DISPIMG 公式。
  delete sheet.cells[key];
  sheet.styles[key] = { ...sheet.styles[key], img: src, imgSize: pictureSize(size.w, size.h) };
  sheet.cols = Math.max(sheet.cols, col + 1);
  sheet.rows = Math.max(sheet.rows, row + 1);
}

export async function readCellPictures(parts, sheetParts, sheets, load) {
  const hasRich = sheets.some((s) => sheetParts.get(s.name)?.richCells?.size);
  if (!hasRich && !parts.get("xl/cellimages.xml") && !parts.get("xl/cellImages.xml")) return;
  const paths = new Map();
  for (const { kind, path } of (await partLinks(parts, "xl/workbook.xml")).values()) paths.set(kind, path);
  const rich = hasRich && await richImages(parts, paths);
  const wps = await wpsImages(parts, paths.get("cellImage") ?? (parts.get("xl/cellImages.xml") ? "xl/cellImages.xml" : undefined));
  for (const sheet of sheets) {
    if (rich) for (const [key, vm] of sheetParts.get(sheet.name)?.richCells ?? []) {
      if (sheet.cells[key] === "#VALUE!") await attach(sheet, key, rich(vm), load);
    }
    if (!wps.size) continue;
    for (const key of Object.keys(sheet.cells)) {
      const raw = sheet.cells[key];
      if (!isFormulaCell(raw, sheet.styles[key])) continue;
      const match = /^=\s*(?:_xlfn\.)?(?:_xlws\.)?DISPIMG\s*\(\s*"([^"]{1,256})"\s*(?:[,;]\s*(?:0|1|TRUE|FALSE)\s*)?\)\s*$/i.exec(raw);
      if (match) await attach(sheet, key, wps.get(match[1]), load);
    }
  }
}
