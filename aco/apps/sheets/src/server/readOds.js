// 流式读取表格内容。空白尾行经常覆盖上百万行，用坐标跳过，不展开空白矩形。
import { formatRange, refName, shiftFormula } from "../shared/formula.js";
import { serialFromParts } from "../shared/format.js";
import { MAX_COLS, MAX_ROWS } from "../shared/gridLimits.js";
import { literalCell, newSheet, normalizeWorkbook, uid } from "../shared/model.js";
import { scan } from "./xlsxArchive.js";
import { externalLink, fromOfficeLocation } from "../shared/links.js";
import { ImportedNames } from "./nameArchive.js";
import { restoreOdsNames } from "./odsNames.js";
import { readFormula } from "./odsFormula.js";
import { restoreArrays } from "./arrayResults.js";

export const ODS_MIME = "application/vnd.oasis.opendocument.spreadsheet";
const tooLarge = () => { throw new RangeError("工作簿内容或重复单元格过多，请拆分后导入"); };
const color = (v) => /^#[a-f\d]{6}$/i.test(v);
const link = (v) => v?.startsWith("#") || externalLink(v);

function count(value) {
  if (value === undefined) return 1;
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 10000000) tooLarge();
  return Number(value);
}

function matrixRange(attrs, col, row) {
  const width = attrs["table:number-matrix-columns-spanned"];
  const height = attrs["table:number-matrix-rows-spanned"];
  if (!/^\d{1,6}$/.test(width) || !/^\d{1,6}$/.test(height)) return;
  const w = Number(width), h = Number(height);
  if (w * h <= 1 || col + w > MAX_COLS || row + h > MAX_ROWS) return;
  return refName(col, row) + ":" + refName(col + w - 1, row + h - 1);
}

function pixels(size) {
  const m = /^(\d+(?:\.\d+)?)(cm|mm|in|pt|px)$/.exec(size);
  if (!m) return;
  const n = Math.round(+m[1] * ({ cm: 96 / 2.54, mm: 96 / 25.4, in: 96, pt: 96 / 72, px: 1 })[m[2]]);
  if (n > 0 && n <= 4096) return n;
}

function properties(style, a) {
  if (a["fo:font-weight"] === "bold") style.b = true;
  if (a["fo:font-style"] === "italic") style.i = true;
  if (a["style:text-underline-style"] === "solid") style.u = true;
  if (a["style:text-line-through-style"] === "solid") style.s = true;
  if (color(a["fo:color"])) style.fc = a["fo:color"];
  if (color(a["fo:background-color"])) style.bg = a["fo:background-color"];
  if (a["fo:wrap-option"] === "wrap") style.wrap = "wrap";
  const align = a["fo:text-align"];
  if (["start", "end", "center", "left", "right"].includes(align)) style.ha = align === "start" ? "left" : align === "end" ? "right" : align;
  if (["top", "middle", "bottom"].includes(a["style:vertical-align"])) style.va = a["style:vertical-align"];
  const size = /^(\d+(?:\.\d+)?)pt$/.exec(a["fo:font-size"]);
  if (size && +size[1] >= 6 && +size[1] <= 96) style.fs = +size[1];
}

function typedValue(a, text, style) {
  switch (a["office:value-type"]) {
    case "boolean": return ["true", "1"].includes(a["office:boolean-value"]);
    case "percentage": case "float": case "currency": {
      if (a["office:value-type"] === "percentage") style.nf ??= "0.00%";
      const value = Number(a["office:value"]);
      if (Number.isFinite(value)) return value;
      break;
    }
    case "date": {
      const m = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d):(\d\d(?:\.\d+)?))?/.exec(a["office:date-value"]);
      if (!m) break;
      const [y, month, day, h, min, sec] = m.slice(1).map((v) => Number(v ?? 0));
      style.nf ??= m[4] ? "yyyy-mm-dd hh:mm:ss" : "yyyy-mm-dd";
      return serialFromParts(y, month, day) + (h * 3600 + min * 60 + sec) / 86400;
    }
    case "time": {
      const m = /^(-?)P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(a["office:time-value"]);
      if (!m || !Number.isFinite(Number(m[5] ?? 0))) break;
      style.nf ??= "hh:mm:ss";
      const [days, hours, minutes, seconds] = m.slice(2).map((v) => Number(v ?? 0));
      return (m[1] ? -1 : 1) * (days + (hours * 3600 + minutes * 60 + seconds) / 86400);
    }
  }
  return a["office:string-value"] ?? text;
}

export async function readOds(zip, report = {}) {
  const names = new ImportedNames();
  const arrays = [], literals = new Set();
  let hasInternalLinks = false;
  let readingNames = false;
  const sheets = [], styles = new Map(), formats = new Map();
  let style, numeric, sheet, row = 0, col = 0, colIndex = 0, rowCount = 1;
  let cell, paragraph, annotation, creator, inBook = false, tables = 0;
  let stored = 0, characters = 0, dimensions = 0;
  const at = new Date().toISOString();
  function dimension(isRow, start, n, attrs) {
    const hidden = ["collapse", "filter"].includes(attrs["table:visibility"]);
    const size = styles.get(attrs["table:style-name"])?.size;
    if (!hidden && !size) return;
    const end = Math.min(isRow ? MAX_ROWS : MAX_COLS, start + n);
    dimensions += Math.max(0, end - start);
    if (dimensions > 500000) tooLarge();
    for (let i = start; i < end; i++) {
      if (hidden) (isRow ? sheet.hiddenRows : sheet.hiddenCols).push(i);
      if (size) (isRow ? sheet.rowHeights : sheet.colWidths)[i] = size;
    }
  }
  function place({ a, text, href, notes }, n) {
    const source = styles.get(a["table:style-name"]);
    const st = { ...source?.cell };
    if (formats.has(source?.format)) st.nf = formats.get(source.format);
    if (href) {
      st.link = href;
      if (href.startsWith("#")) hasInternalLinks = true;
    }
    const formula = readFormula(a["table:formula"]);
    const value = typedValue(a, text, st);
    const width = count(a["table:number-columns-spanned"]), height = count(a["table:number-rows-spanned"]);
    const merge = width > 1 || height > 1;
    const blank = !formula && value === "" && !notes.length && !merge && !href;
    const hasStyle = !!Object.keys(st).length;
    if (blank && (!hasStyle || n * rowCount > 10000 || col + n > MAX_COLS || row + rowCount > MAX_ROWS)) return;
    if (col + n + width - 1 > MAX_COLS || row + rowCount + height - 1 > MAX_ROWS) {
      throw new RangeError("数据超过单张工作表的 " + MAX_ROWS + " 行或 " + MAX_COLS + " 列，请拆分文件后导入");
    }
    if (merge && (width > 1 && n > 1 || height > 1 && rowCount > 1)) throw new RangeError("文件包含重叠的合并单元格");
    stored += n * rowCount;
    characters += n * rowCount * ((formula ?? String(value)).length + notes.reduce((total, note) => total + note.text.length, 0));
    if (stored > 800000 || characters > 32 * 1024 * 1024) tooLarge();
    if (formula && !merge && n === 1 && rowCount === 1) {
      const range = matrixRange(a, col, row);
      if (range) arrays.push({ sheet, anchor: refName(col, row), range, digest: a["pac:matrix-cache"] });
    }
    for (let r = row; r < row + rowCount; r++) {
      for (let c = col; c < col + n; c++) {
        const ref = refName(c, r);
        if (formula) sheet.cells[ref] = r === row && c === col ? formula : shiftFormula(formula, r - row, c - col);
        else if (value !== "") {
          sheet.cells[ref] = literalCell(value);
          if (sheet.cells[ref] !== value) literals.add(sheet.id + "/" + ref);
        }
        if (hasStyle) sheet.styles[ref] = { ...st };
        if (merge) sheet.merges.push(formatRange({ r0: r, c0: c, r1: r + height - 1, c1: c + width - 1 }));
        if (notes.length) sheet.comments[ref] = { id: uid("t"), items: notes.map((note) => ({ ...note, id: uid("m"), at })) };
      }
    }
    sheet.cols = Math.max(sheet.cols, col + n + width - 1);
    sheet.rows = Math.max(sheet.rows, row + rowCount + height - 1);
  }

  function open(tag, a) {
    if (tag === "style") style = { name: a["style:name"], cell: {}, format: a["style:data-style-name"] };
    else if (style && tag.endsWith("-properties")) {
      properties(style.cell, a);
      if (tag === "table-properties") style.hidden = a["table:display"] === "false";
      if (tag === "table-column-properties") style.size = pixels(a["style:column-width"]);
      if (tag === "table-row-properties") style.size = pixels(a["style:row-height"]);
    } else if (tag === "date-style" || tag === "time-style") {
      numeric = { name: a["style:name"], date: tag === "date-style" };
      formats.set(numeric.name, numeric.date ? "yyyy-mm-dd" : "hh:mm:ss");
    } else if (numeric?.date && tag === "hours") formats.set(numeric.name, "yyyy-mm-dd hh:mm:ss");
    else if (tag === "number-style" || tag === "percentage-style") numeric = { name: a["style:name"], percent: tag === "percentage-style" };
    else if (numeric && tag === "number") {
      const decimals = Math.min(15, Math.max(0, Number(a["number:decimal-places"]) || 0));
      formats.set(numeric.name, (a["number:grouping"] === "true" ? "#,##0" : "0") +
        (decimals ? "." + "0".repeat(decimals) : "") + (numeric.percent ? "%" : ""));
    }
    if (tag === "spreadsheet") inBook = true;
    if (!inBook) return;
    if (tag === "named-expressions" && tables <= 1 && !cell) readingNames = true;
    if (readingNames && (tag === "named-range" || tag === "named-expression")) {
      const address = tag === "named-range" ? a["table:cell-range-address"] : a["table:expression"] === "of:=#REF!" ? "#REF!" : "";
      names.add(a["table:name"], sheet, address);
    }
    if (tag === "table" && ++tables === 1) {
      if (sheets.length >= 500) tooLarge();
      sheet = newSheet(a["table:name"] || "Sheet" + (sheets.length + 1));
      if (styles.get(a["table:style-name"])?.hidden) sheet.hidden = true;
      sheets.push(sheet);
      row = colIndex = 0;
    }
    if (!sheet || tables !== 1) return;
    if (tag === "table-column") {
      const n = count(a["table:number-columns-repeated"]);
      dimension(false, colIndex, n, a);
      colIndex += n;
    } else if (tag === "table-row") {
      col = 0;
      rowCount = count(a["table:number-rows-repeated"]);
      dimension(true, row, rowCount, a);
    } else if (tag === "covered-table-cell") col += count(a["table:number-columns-repeated"]);
    else if (tag === "table-cell") cell = { a, text: "", notes: [] };
    else if (cell) {
      if (tag === "annotation") annotation = { text: "", author: "" };
      if (tag === "creator" && annotation) creator = true;
      if (tag === "p") paragraph = "";
      if (paragraph !== undefined) {
        if (tag === "a" && link(a["xlink:href"])) cell.href = a["xlink:href"];
        if (tag === "s") {
          const spaces = count(a["text:c"]);
          if (spaces + paragraph.length > 1048576) tooLarge();
          paragraph += " ".repeat(spaces);
        }
        if (tag === "tab") paragraph += "\t";
        if (tag === "line-break") paragraph += "\n";
      }
    }
  }
  function close(tag) {
    if (tag === "style" && style) { styles.set(style.name, style); style = undefined; }
    if (["number-style", "percentage-style", "date-style", "time-style"].includes(tag)) numeric = undefined;
    if (tag === "named-expressions") readingNames = false;
    if (tag === "spreadsheet") inBook = false;
    if (!inBook || !sheet) return;
    if (tag === "table") {
      if (--tables === 0) sheet = undefined;
      return;
    }
    if (tables !== 1) return;
    if (tag === "table-row") row += rowCount;
    if (!cell) return;
    if (tag === "creator") creator = false;
    if (tag === "p" && paragraph !== undefined) {
      const dest = annotation ?? cell;
      dest.text += (dest.hasParagraph ? "\n" : "") + paragraph;
      dest.hasParagraph = true;
      paragraph = undefined;
    }
    if (tag === "annotation") {
      if (annotation?.text) cell.notes.push({ text: annotation.text, author: annotation.author || "导入" });
      annotation = undefined;
    }
    if (tag === "table-cell") {
      const n = count(cell.a["table:number-columns-repeated"]);
      place(cell, n);
      col += n;
      cell = undefined;
    }
  }
  await scan(zip.file("styles.xml"), open, close);
  await scan(zip.file("content.xml"), open, close, (text) => {
    if (creator && annotation) annotation.author += text;
    else if (paragraph !== undefined && tables === 1) paragraph += text;
  });
  if (!sheets.length) throw new RangeError("文件中没有可读取的工作表");
  if (sheets.every((s) => s.hidden)) sheets[0].hidden = false;
  restoreOdsNames(names, sheets, report);
  if (hasInternalLinks) for (const owner of sheets) for (const style of Object.values(owner.styles)) {
    if (!style.link?.startsWith("#")) continue;
    const target = fromOfficeLocation(sheets, owner, style.link, true);
    if (target) style.link = target;
    else delete style.link;
  }
  restoreArrays(sheets, arrays, { verifyValues: true, literals });
  return normalizeWorkbook({ sheets }).sheets;
}
