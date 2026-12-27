// Excel (.xlsx)、CSV 与 TSV 的导入导出。

import ExcelJS from "exceljs";
import { csvLayout, csvRows } from "../shared/parseCsv.js";
import { csvFieldValue, parseImportOptions, SEPARATORS } from "../shared/textImport.js";
import { MAX_COLS, MAX_ROWS } from "../shared/gridLimits.js";
import { embeddedSize, pictureSize, validImageSize } from "../shared/imageSource.js";

import { evaluateWorkbook, imageFromValue, isError, isFormulaCell, parseRange, parseRef, refName, renameSheetInFormula } from "../shared/formula.js";
import { formatValue, serialToDate } from "../shared/format.js";
import { literalCell, newSheet, normalizeWorkbook, uid, validationAt, DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT } from "../shared/model.js";
import { argb, hexOf, writeConditionalFormats } from "./xlsxFormatting.js";
import { officeLink } from "./officeLinks.js";
import { readWorkbookRules, validationWriter, writeWorkbook } from "./xlsxValidation.js";
import { workbookParts } from "./xlsxArchive.js";
import { exportedFormula, importedFormula } from "./xlsxArrays.js";
import { arrayResults, restoreArrays } from "./arrayResults.js";
import { exportViews } from "./xlsxViews.js";
import { exportFilter } from "./xlsxFilters.js";
import { readNamedRanges, workbookNames } from "./xlsxNames.js";
import { restorePivots } from "./readPivots.js";
import { readDrawings } from "./readDrawings.js";

const PX_PER_CHAR = 7.5; // Excel 列宽单位 ≈ 字符数
const PT_PER_PX = 0.75;
const EMU_PER_PX = 9525;

const BORDER_TO_X = { thin: "thin", medium: "medium", thick: "thick", dashed: "dashed", dotted: "dotted", double: "double" };
const BORDER_FROM_X = { thin: "thin", hair: "thin", medium: "medium", thick: "thick", dashed: "dashed", mediumDashed: "dashed", dotted: "dotted", double: "double" };

// ------------------------------------------------------------ 导出

// 保留合法的名字，再为超长、含特殊字符或重名的工作表分配不冲突的 Excel 名字。
function excelNames(sheets) {
  const names = new Map();
  const taken = new Set(["history"]);
  const clean = (s, limit) => s.replace(/[*?:/\\[\]\x00-\x1f]/g, "_").slice(0, limit)
    .replace(/[\uD800-\uDBFF]$/, "").replace(/^'+|'+$/g, "") || "Sheet";
  for (const { id, name } of sheets) {
    if (name !== clean(name, 31) || taken.has(name.toLowerCase())) continue;
    names.set(id, name);
    taken.add(name.toLowerCase());
  }
  for (const { id, name } of sheets) {
    if (names.has(id)) continue;
    let candidate = clean(name, 31);
    for (let i = 2; taken.has(candidate.toLowerCase()); i++) {
      const suffix = " " + i;
      candidate = clean(name, 31 - suffix.length) + suffix;
    }
    names.set(id, candidate);
    taken.add(candidate.toLowerCase());
  }
  return names;
}

// 图片使用相对于锚点单元格的 EMU 偏移。行列可以有不同尺寸，按需缓存前缀和。
function imageAxis(sizes, fallback, limit) {
  const starts = [0];
  const extend = () => starts.push(starts.at(-1) + (sizes[starts.length - 1] || fallback));
  return {
    anchor(px, max = limit) {
      const pos = Math.max(0, px);
      while (starts.length <= max && starts.at(-1) <= pos) extend();
      let lo = 0, hi = Math.min(max, starts.length - 1);
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (starts[mid] > pos) hi = mid;
        else lo = mid;
      }
      return [lo, Math.round((pos - starts[lo]) * EMU_PER_PX)];
    },
    pixel(index, offset) {
      const i = Math.min(limit, Math.max(0, index));
      while (starts.length <= i) extend();
      return Math.round(starts[i] + (offset || 0) / EMU_PER_PX);
    },
  };
}

function imageAxes(sheet) {
  return {
    x: imageAxis(sheet.colWidths, DEFAULT_COL_WIDTH, 16384),
    y: imageAxis(sheet.rowHeights, DEFAULT_ROW_HEIGHT, 1048576),
  };
}

function embedImage(wb, ws, names, src, range, cell) {
  const type = /^data:image\/(png|jpe?g|gif);base64,/i.exec(src);
  if (!type) return;
  const extension = type[1].toLowerCase().replace("jpg", "jpeg");
  const id = wb.addImage({ base64: src, extension });
  ws.addImage(id, { ...range, editAs: cell ? "twoCell" : "oneCell" });
  const label = cell ? "单元格图片" : "浮动图片";
  names.push("PAC Sheets " + label + " " + (names.length + 1) + (cell ? " (" + cell + ")" : ""));
}

function embedCellImage(wb, ws, names, axes, bounds, ref, style) {
  const { c0, r0, c1, r1 } = bounds;
  const x = axes.x.pixel(c0), y = axes.y.pixel(r0);
  const width = Math.max(1, axes.x.pixel(c1 + 1) - x);
  const height = Math.max(1, axes.y.pixel(r1 + 1) - y);
  const pad = Math.min(3, width / 4, height / 4);
  const natural = embeddedSize(style.img);
  const size = validImageSize(style.imgSize) ? style.imgSize : natural && pictureSize(natural.w, natural.h);
  const ratio = natural ?? size ?? { w: width, h: height };
  const scale = Math.min((width - 2 * pad) / ratio.w, (height - 2 * pad) / ratio.h);
  const w = ratio.w * scale, h = ratio.h * scale;
  const left = x + (style.ha === "left" ? pad : style.ha === "right" ? width - w - pad : (width - w) / 2);
  const top = y + (height - h) / 2;
  const point = (x, y) => {
    const [nativeCol, nativeColOff] = axes.x.anchor(x);
    const [nativeRow, nativeRowOff] = axes.y.anchor(y);
    return { nativeCol, nativeColOff, nativeRow, nativeRowOff };
  };
  const label = ref + (size ? ", " + size.w + "x" + size.h : "");
  embedImage(wb, ws, names, style.img, { tl: point(left, top), br: point(left + w, top + h) }, label);
}

export async function toXlsx(doc, opts = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "PAC Sheets";
  wb.created = new Date(doc.createdAt ?? Date.now());
  const names = excelNames(doc.sheets);
  const renamed = doc.sheets.filter((s) => names.get(s.id) !== s.name);
  const translate = (formula) => renamed.reduce((f, s) => renameSheetInFormula(f, s.name, names.get(s.id)), formula);
  const arraySheets = new Set();
  let evaluate;
  const { values, spills, ends } = arrayResults(doc.sheets, {
    ...opts,
    onRules(reader) {
      evaluate = reader;
      opts.onRules?.(reader);
    },
  });
  const hyperlinks = new Map(), drawings = [], controls = new Map(), filters = new Map(), sparklines = new Map(), views = new Map();
  // 图表所在工作表可以先于明细表出现。等全部工作表输出并确定 Excel 名称后再写图表部件。
  const chartSources = new Map();
  const linked = new Set(doc.sheets.flatMap((s) => (s.charts ?? []).map((c) => c.sourceSheet).filter(Boolean)));
  for (const sheet of doc.sheets) {
    const ws = wb.addWorksheet(names.get(sheet.id), {
      state: sheet.hidden ? "hidden" : "visible",
      properties: {
        tabColor: sheet.color ? { argb: argb(sheet.color) } : undefined,
        defaultColWidth: DEFAULT_COL_WIDTH / PX_PER_CHAR,
        defaultRowHeight: DEFAULT_ROW_HEIGHT * PT_PER_PX,
      },
      views: [
        {
          state: sheet.frozen.rows || sheet.frozen.cols ? "frozen" : "normal",
          xSplit: sheet.frozen.cols || undefined,
          ySplit: sheet.frozen.rows || undefined,
          showGridLines: sheet.gridlines !== false,
        },
      ],
    });
    if (sheet.sparklines?.length) sparklines.set(ws.id, sheet.sparklines);
    const vals = values[sheet.name] ?? {};
    const axes = imageAxes(sheet);
    const imageNames = [];
    const merged = new Map(sheet.merges.map((m) => [m.split(":")[0], m]));
    for (const [c, w] of Object.entries(sheet.colWidths)) ws.getColumn(Number(c) + 1).width = w / PX_PER_CHAR;
    for (const c of sheet.hiddenCols) ws.getColumn(c + 1).hidden = true;
    for (const [r, h] of Object.entries(sheet.rowHeights)) ws.getRow(Number(r) + 1).height = h * PT_PER_PX;
    for (const r of sheet.hiddenRows) ws.getRow(r + 1).hidden = true;
    const hasCheckbox = sheet.validations.some((v) => v.rule.kind === "checkbox");
    const refs = new Set([...Object.keys(sheet.cells), ...Object.keys(sheet.styles), ...Object.keys(spills[sheet.name] ?? {})]);
    for (const ref of refs) {
      const cell = ws.getCell(ref);
      const raw = sheet.cells[ref];
      const st = sheet.styles[ref] ?? {};
      if (hasCheckbox && typeof vals[ref] === "boolean") {
        const { col, row } = parseRef(ref);
        if (validationAt(sheet, col, row)?.rule.kind === "checkbox") {
          if (!controls.has(ws.id)) controls.set(ws.id, new Set());
          controls.get(ws.id).add(ref);
        }
      }
      if (isFormulaCell(raw, st) && /^="=(?:[^"]|"")*"$/.test(raw)) {
        cell.value = raw.slice(2, -1).replaceAll('""', '"');
      } else if (isFormulaCell(raw, st)) {
        const result = imageFromValue(vals[ref]) ? "[图片]" : vals[ref];
        const formula = exportedFormula(translate(raw), ref, ends.get(sheet.id)?.get(ref));
        if (formula.shareType === "array") arraySheets.add(ws.id);
        cell.value = { ...formula, result: isError(result) ? { error: result } : result ?? undefined };
      } else if (raw !== undefined) {
        if (typeof raw === "number" && st.nf && /[ymdh]/i.test(st.nf.replace(/\[[^\]]*\]|"[^"]*"/g, ""))) cell.value = serialToDate(raw);
        else cell.value = raw;
      } else if (spills[sheet.name]?.[ref] !== undefined) {
        const result = spills[sheet.name][ref];
        cell.value = imageFromValue(result) ? "[图片]" : isError(result) ? { error: result } : result;
      }
      if (st.nf) cell.numFmt = st.nf;
      const font = {};
      if (st.b) font.bold = true;
      if (st.i) font.italic = true;
      if (st.u) font.underline = true;
      if (st.s) font.strike = true;
      if (st.fc) font.color = { argb: argb(st.fc) };
      if (st.fs) font.size = st.fs;
      if (st.ff) font.name = st.ff;
      if (Object.keys(font).length) cell.font = font;
      if (st.bg) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(st.bg) } };
      const al = {};
      if (st.ha) al.horizontal = st.ha;
      if (st.va) al.vertical = st.va === "middle" ? "middle" : st.va;
      if (st.wrap === "wrap") al.wrapText = true;
      if (st.rot) al.textRotation = st.rot;
      if (st.vt) al.textRotation = "vertical";
      if (Object.keys(al).length) cell.alignment = al;
      const border = {};
      for (const [k, side] of [["bt", "top"], ["bb", "bottom"], ["bl", "left"], ["br", "right"]]) {
        if (st[k]) border[side] = { style: BORDER_TO_X[st[k].s] ?? "thin", color: { argb: argb(st[k].c) } };
      }
      if (Object.keys(border).length) cell.border = border;
      if (st.link) {
        const link = officeLink(doc, st.link, names);
        if (link) {
          if (!hyperlinks.has(ws.id)) hyperlinks.set(ws.id, []);
          hyperlinks.get(ws.id).push([ref, link]);
        }
      }
      // 局部格式 → Excel 富文本
      if (st.runs?.length && typeof raw === "string" && !isFormulaCell(raw, st)) {
        const cuts = [...new Set([0, raw.length, ...st.runs.flatMap((r) => [r.start, r.end])])].filter((x) => x >= 0 && x <= raw.length).sort((a, b) => a - b);
        const richText = [];
        for (let i = 0; i < cuts.length - 1; i++) {
          const part = raw.slice(cuts[i], cuts[i + 1]);
          if (!part) continue;
          let rs = {};
          for (const r of st.runs) if (cuts[i] >= r.start && cuts[i + 1] <= r.end) rs = { ...rs, ...r };
          const f = { ...(cell.font ?? {}) };
          if ("b" in rs) f.bold = !!rs.b;
          if ("i" in rs) f.italic = !!rs.i;
          if ("u" in rs) f.underline = !!rs.u;
          if ("s" in rs) f.strike = !!rs.s;
          if (rs.fc) f.color = { argb: argb(rs.fc) };
          richText.push({ text: part, font: f });
        }
        cell.value = { richText };
      }
      if (st.img) {
        embedCellImage(wb, ws, imageNames, axes, parseRange(merged.get(ref) ?? ref), ref, st);
      }
    }
    for (const m of sheet.merges) ws.mergeCells(m);
    for (const img of sheet.images) {
      if (![img.x, img.y, img.w, img.h].every(Number.isFinite) || img.w <= 0 || img.h <= 0) continue;
      const [nativeCol, nativeColOff] = axes.x.anchor(img.x);
      const [nativeRow, nativeRowOff] = axes.y.anchor(img.y);
      embedImage(wb, ws, imageNames, img.src, {
        tl: { nativeCol, nativeColOff, nativeRow, nativeRowOff }, ext: { width: img.w, height: img.h },
      });
    }
    if (sheet.charts?.length || linked.has(sheet.id)) {
      chartSources.set(sheet.id, { sheet, name: ws.name, values: spills[sheet.name] ? { ...spills[sheet.name], ...vals } : vals });
    }
    if (sheet.charts?.length || imageNames.length) {
      drawings.push({ sheet, axes, ws, imageNames, evaluate, chartSources });
    }
    for (const [ref, thread] of Object.entries(sheet.comments)) {
      ws.getCell(ref).note = thread.items.map((m) => {
        const images = m.images?.length ? `[图片 × ${m.images.length}]` : "";
        return `${m.author}：${[m.text, images].filter(Boolean).join(" ")}`;
      }).join("\n");
    }
    writeConditionalFormats(sheet, ws, translate);
    if (sheet.filter || sheet.filterViews?.length) {
      const values = { ...spills[sheet.name], ...vals };
      if (sheet.filterViews?.length) views.set(ws.id, exportViews(sheet, values, evaluate));
      const filter = exportFilter(sheet, ws, values, evaluate);
      if (filter) filters.set(ws.id, filter);
    }
  }
  const writeValidations = validationWriter(wb, doc, names);
  for (const sheet of doc.sheets) writeValidations(sheet, wb.getWorksheet(names.get(sheet.id)));
  const pivots = doc.sheets.some((s) => s.pivot || s.pivots?.length) ? { sheets: doc.sheets, names, values, spills } : null;
  const definedNames = workbookNames(doc.sheets, names);
  return writeWorkbook(wb, { drawings, hyperlinks, arraySheets, controls, filters, sparklines, views, pivots, definedNames });
}

function csvField(text) {
  return /[",\t\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(doc, sheetId, opts = {}) {
  const sheet = doc.sheets.find((s) => s.id === sheetId || s.name === sheetId) ?? doc.sheets[0];
  const { values, spills } = evaluateWorkbook(doc.sheets, opts);
  const vals = { ...(spills[sheet.name] ?? {}), ...(values[sheet.name] ?? {}) };
  const separator = opts.delimiter === "\t" ? "\t" : ",";
  let r1 = -1;
  let c1 = -1;
  // 按行存放实际值。即使只在很远的列里有一项，也不必逐格拼出空引用。
  const rows = new Map();
  for (const [ref, v] of Object.entries(vals)) {
    if (v == null || v === "") continue;
    const { col, row } = parseRef(ref);
    if (!rows.has(row)) rows.set(row, []);
    rows.get(row)[col] = csvField(imageFromValue(v) ? "[图片]" : formatValue(v, sheet.styles[ref]?.nf));
    r1 = Math.max(r1, row);
    c1 = Math.max(c1, col);
  }
  const lines = [], empty = separator.repeat(Math.max(0, c1));
  for (let r = 0; r <= r1; r++) {
    const row = rows.get(r);
    if (row) row.length = c1 + 1;
    lines.push(row ? row.join(separator) : empty);
  }
  return "\uFEFF" + lines.join("\r\n");
}

// ------------------------------------------------------------ 导入

function excelValue(v) {
  if (v === null || v === undefined) return { raw: undefined };
  if (v instanceof Date) {
    const serial = (v.getTime() - Date.UTC(1899, 11, 30)) / 86400000;
    return { raw: Math.round(serial * 86400) / 86400 };
  }
  if (typeof v === "object") {
    if (v.formula || v.sharedFormula) return { raw: v.formula ? importedFormula(`=${v.formula}`) : undefined, result: v.result };
    if (v.richText) {
      let pos = 0;
      const runs = [];
      for (const t of v.richText) {
        const f = t.font ?? {};
        const r = { start: pos, end: pos + t.text.length };
        if (f.bold) r.b = true;
        if (f.italic) r.i = true;
        if (f.underline) r.u = true;
        if (f.strike) r.s = true;
        const fc = hexOf(f.color);
        if (fc && fc !== "#000000") r.fc = fc;
        if (Object.keys(r).length > 2) runs.push(r);
        pos += t.text.length;
      }
      return { raw: v.richText.map((t) => t.text).join(""), runs };
    }
    if (v.hyperlink) return { raw: v.text?.richText ? v.text.richText.map((t) => t.text).join("") : String(v.text ?? v.hyperlink), link: v.hyperlink };
    if (v.error) return { raw: v.error };
    return { raw: String(v) };
  }
  return { raw: v };
}

export async function fromXlsx(buffer, report = {}) {
  const wb = new ExcelJS.Workbook();
  const parts = await workbookParts(buffer);
  await wb.xlsx.load(parts.cells, { ignoreNodes: ["dataValidations", "drawing", "hyperlinks"] });
  const sheets = [];
  const arrays = [], literals = new Set();
  wb.eachSheet((ws) => {
    const sheet = newSheet(ws.name, uid("s"));
    if (ws.state && ws.state !== "visible") sheet.hidden = true;
    const view = ws.views?.[0];
    if (view?.state === "frozen") sheet.frozen = { rows: view.ySplit ?? 0, cols: view.xSplit ?? 0 };
    if (view?.showGridLines === false) sheet.gridlines = false;
    const tab = hexOf(ws.properties?.tabColor);
    if (tab) sheet.color = tab;
    ws.columns?.forEach((col, i) => {
      if (col.width) sheet.colWidths[i] = Math.round(col.width * PX_PER_CHAR);
      if (col.hidden) sheet.hiddenCols.push(i);
    });
    // eachRow(includeEmpty) 会补建所有空白行，eachCell 却会跳过只有格式的空格。
    for (const row of ws.findRows(1, ws.rowCount)) {
      if (!row) continue;
      const r = row.number - 1;
      if (row.height) sheet.rowHeights[r] = Math.round(row.height / PT_PER_PX);
      if (row.hidden) sheet.hiddenRows.push(r);
      for (const { address: ref } of row.model?.cells ?? []) {
        const cell = ws.getCell(ref);
        if (cell.isMerged && cell.master !== cell) continue;
        const value = cell.value;
        if (value?.shareType === "array" && value.formula && value.ref?.includes(":")) {
          arrays.push({ sheet, anchor: ref, range: value.ref });
        }
        const { raw, link, runs } = excelValue(value?.sharedFormula ? { formula: cell.formula } : value);
        if (raw !== undefined && raw !== "") {
          sheet.cells[ref] = value?.formula || value?.sharedFormula || cell.numFmt === "@" ? raw : literalCell(raw);
          if (sheet.cells[ref] !== raw) literals.add(sheet.id + "/" + ref);
        }
        const st = {};
        if (cell.numFmt && cell.numFmt !== "General") st.nf = cell.numFmt;
        const f = cell.font ?? {};
        if (f.bold) st.b = true;
        if (f.italic) st.i = true;
        if (f.underline) st.u = true;
        if (f.strike) st.s = true;
        const fc = hexOf(f.color);
        if (fc && fc !== "#000000") st.fc = fc;
        if (f.size && f.size !== 11 && f.size !== 10) st.fs = f.size;
        if (f.name && f.name !== "Calibri") st.ff = f.name;
        const fill = cell.fill;
        if (fill?.type === "pattern" && fill.pattern === "solid") {
          const bg = hexOf(fill.fgColor);
          if (bg) st.bg = bg;
        }
        const al = cell.alignment ?? {};
        if (["left", "center", "right"].includes(al.horizontal)) st.ha = al.horizontal;
        if (["top", "middle", "bottom"].includes(al.vertical)) st.va = al.vertical;
        if (al.wrapText) st.wrap = "wrap";
        for (const [k, side] of [["bt", "top"], ["bb", "bottom"], ["bl", "left"], ["br", "right"]]) {
          const b = cell.border?.[side];
          if (b?.style) st[k] = { s: BORDER_FROM_X[b.style] ?? "thin", c: hexOf(b.color) ?? "#1f2329" };
        }
        if (link) st.link = link;
        if (runs?.length) st.runs = runs;
        if (al.textRotation === "vertical") st.vt = true;
        else if (typeof al.textRotation === "number" && al.textRotation) st.rot = al.textRotation > 90 ? 90 - al.textRotation : al.textRotation;
        if (Object.keys(st).length) sheet.styles[ref] = st;
      }
    }
    const merges = ws.model?.merges ?? [];
    sheet.merges = merges.filter((m) => m.includes(":"));
    if (ws.autoFilter) {
      const af = typeof ws.autoFilter === "string" ? ws.autoFilter : `${ws.autoFilter.from}:${ws.autoFilter.to}`;
      try {
        parseRange(af);
        sheet.filter = { range: af, criteria: {} };
      } catch {}
    }
    sheets.push(sheet);
  });
  if (!sheets.length) throw new RangeError("工作簿中没有可读取的工作表");
  await readNamedRanges(parts.zip, sheets, report);
  restoreArrays(sheets, arrays, { literals });
  const result = normalizeWorkbook({ sheets }).sheets;
  const drawings = await readWorkbookRules(parts.zip, result, wb);
  await readDrawings(parts, drawings, result, imageAxes);
  if (parts.zip.file("xl/vbaProject.bin")) report.macros = true;
  await restorePivots(parts.zip, result, drawings, report);
  return result;
}

export function fromCsv(text, name = "Sheet1", delimiter, options) {
  const sheet = newSheet(name.replace(/[\\/?*[\]:]/g, "_"), uid("s"));
  const config = parseImportOptions(options);
  const layout = csvLayout(text, SEPARATORS[config.separator] ?? delimiter);
  const columns = new Set(config.columns);
  let r = 0;
  const widths = [];
  for (const row of csvRows(layout.text, layout.delimiter, MAX_COLS, true)) {
    if (r >= MAX_ROWS) throw new RangeError("数据超过 " + MAX_ROWS + " 行，请拆分文件后导入");
    for (let c = 0; c < row.length; c++) {
      const field = row[c];
      if (!field) continue;
      const ref = refName(c, r);
      const { value, nf } = csvFieldValue(field, config.text || columns.has(c));
      if (value == null) continue;
      sheet.cells[ref] = nf === "@" ? value : literalCell(value);
      if (nf) sheet.styles[ref] = { nf };
      if (r < 200 && widths[c] !== 320) {
        let length = 0;
        for (const ch of field) {
          length += ch.charCodeAt(0) > 255 ? 2 : 1;
          if (length >= 44) break;
        }
        widths[c] = Math.min(320, Math.max(widths[c] ?? DEFAULT_COL_WIDTH, length * 7 + 16));
      }
    }
    r++;
  }
  widths.forEach((width, c) => { if (width > DEFAULT_COL_WIDTH) sheet.colWidths[c] = width; });
  return normalizeWorkbook({ sheets: [sheet] }).sheets;
}
