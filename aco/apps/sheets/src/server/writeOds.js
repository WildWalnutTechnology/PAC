// 写出可移植的 ODF 工作簿。只访问实际单元格和结构边界，大片空白、合并区域使用重复计数。
import JSZip from "jszip";
import { imageFromValue, isFormulaCell, parseRange, parseRef, refName } from "../shared/formula.js";
import { literalCell } from "../shared/model.js";
import { arrayResults, matrixDigest } from "./arrayResults.js";
import { formatValue, isDateFormat, serialToDate } from "../shared/format.js";
import { escapeXml as xml, XML } from "./chartXml.js";
import { ODS_MIME } from "./readOds.js";
import { officeLink } from "./officeLinks.js";
import { odsNames } from "./odsNames.js";
import { readFormula, writeFormula } from "./odsFormula.js";

const prefix = "urn:oasis:names:tc:opendocument:xmlns:";
const namespaces = ["office", "table", "text", "style", "of", "fo", "number"].map((name) => {
  const suffix = { of: "of", fo: "xsl-fo-compatible", number: "datastyle" }[name] ?? name;
  return ' xmlns:' + name + '="' + prefix + suffix + (name === "of" ? ':1.2"' : ':1.0"');
}).join("") + ' xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pac="urn:pac:sheets:1"';
const manifest = XML + '<manifest:manifest xmlns:manifest="' + prefix + 'manifest:1.0" manifest:version="1.3">' +
  '<manifest:file-entry manifest:full-path="/" manifest:media-type="' + ODS_MIME + '" manifest:version="1.3"/>' +
  '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>';
const date = '<number:year number:style="long"/><number:text>-</number:text><number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/>';
const time = '<number:hours number:style="long"/><number:text>:</number:text><number:minutes number:style="long"/><number:text>:</number:text><number:seconds number:style="long"/>';
const defaults = '<number:date-style style:name="date">' + date + '</number:date-style>' +
  '<number:date-style style:name="datetime">' + date + '<number:text> </number:text>' + time + '</number:date-style>' +
  '<number:time-style style:name="time">' + time + '</number:time-style>' +
  '<style:style style:name="hidden" style:family="table"><style:table-properties table:display="false"/></style:style>';
const attr = (name, value) => value == null || value === false ? "" : " " + name + '="' + xml(value) + '"';
const repeated = (axis, n) => n > 1 ? attr("table:number-" + axis + "-repeated", n) : "";
const styleName = (name) => attr("table:style-name", name);

function styleRegistry() {
  const styles = new Map();
  function define(body) {
    if (!styles.has(body)) styles.set(body, "s" + styles.size);
    return styles.get(body);
  }
  function dimension(axis, size) {
    if (!(size > 0)) return "";
    return styleName(define('style:family="table-' + axis + '"><style:table-' + axis + '-properties style:' + axis +
      (axis === "row" ? '-height' : '-width') + '="' + Number(size) * 0.75 + 'pt"/></style:style>'));
  }
  const numbers = new Map();
  function format(nf) {
    if (!nf) return;
    if (isDateFormat(nf)) return /[dy]/i.test(nf) ? (/[hs]/i.test(nf) ? "datetime" : "date") : "time";
    const m = /^(#,##)?0(?:\.(0{1,15}))?(%)?$/.exec(nf);
    if (!m) return;
    if (!numbers.has(nf)) {
      const name = "n" + numbers.size, tag = m[3] ? "percentage-style" : "number-style";
      const num = '<number:number number:min-integer-digits="1" number:decimal-places="' + (m[2]?.length || 0) +
        '"' + attr("number:grouping", m[1] && "true") + '/>';
      const body = "<number:" + tag + attr("style:name", name) + ">" + num + (m[3] ? "<number:text>%</number:text>" : "") + "</number:" + tag + ">";
      numbers.set(nf, { name, body });
    }
    return numbers.get(nf).name;
  }
  function cell(st, nf) {
    const textProps = attr("fo:font-weight", st.b && "bold") + attr("style:font-weight-asian", st.b && "bold") +
      attr("fo:font-style", st.i && "italic") + attr("style:font-style-asian", st.i && "italic") +
      attr("style:font-size-asian", st.fs && st.fs + "pt") +
      attr("style:text-underline-style", st.u && "solid") + attr("style:text-line-through-style", st.s && "solid") +
      attr("fo:font-size", st.fs && st.fs + "pt") + attr("fo:color", st.fc);
    const cellProps = attr("fo:background-color", st.bg) + attr("style:vertical-align", st.va) +
      attr("fo:wrap-option", st.wrap === "wrap" && "wrap");
    if (!textProps && !cellProps && !st.ha && !nf) return "";
    const align = st.ha === "left" ? "start" : st.ha === "right" ? "end" : "center";
    return styleName(define('style:family="table-cell"' + attr("style:data-style-name", nf) + ">" +
      (cellProps ? "<style:table-cell-properties" + cellProps + "/>" : "") +
      (st.ha ? '<style:paragraph-properties fo:text-align="' + align + '"/>' : "") +
      (textProps ? "<style:text-properties" + textProps + "/>" : "") + "</style:style>"));
  }
  const render = () => defaults + [...numbers.values()].map((n) => n.body).join("") +
    [...styles].map(([body, name]) => '<style:style style:name="' + name + '" ' + body).join("");
  return { dimension, cell, format, render };
}

function paragraph(text, link) {
  const linked = /^(?:https?:\/\/|mailto:|#)/i.test(link);
  // Calc 会丢弃链接内部的空格、换行和制表符节点。让这些节点和链接平级。
  const pieces = xml(text).split(/( +|\t|\r\n?|\n)/g);
  return "<text:p>" + pieces.map((part) => {
    if (!part) return "";
    if (part[0] === " ") return '<text:s text:c="' + part.length + '"/>';
    if (part === "\t") return "<text:tab/>";
    if (/^[\r\n]/.test(part)) return "</text:p><text:p>";
    return linked ? '<text:a xlink:type="simple"' + attr("xlink:href", link) + ">" + part + "</text:a>" : part;
  }).join("") + "</text:p>";
}

function writeCell(doc, sheet, ref, value, span, styles) {
  const raw = sheet.cells[ref], st = sheet.styles[ref] ?? {};
  const nf = styles.format(st.nf);
  let attrs = styles.cell(st, nf) + span;
  if (imageFromValue(value)) value = "[图片]";
  else if (isFormulaCell(raw, st) && !/^="=(?:[^"]|"")*"$/.test(raw)) {
    attrs += attr("table:formula", writeFormula(raw));
  }
  if (typeof value === "boolean") attrs += ' office:value-type="boolean"' + attr("office:boolean-value", String(value));
  else if (typeof value === "number" && Number.isFinite(value)) {
    const d = (nf === "date" || nf === "datetime") && serialToDate(value);
    if (d && Number.isFinite(d.getTime())) {
      attrs += ' office:value-type="date"' + attr("office:date-value", d.toISOString().slice(0, value % 1 ? -1 : 10));
    } else if (nf === "time" && value >= 0) {
      attrs += ' office:value-type="time"' + attr("office:time-value", "PT" + Math.round(value * 86400000) / 1000 + "S");
    } else attrs += attr("office:value-type", /%$/.test(st.nf) ? "percentage" : "float") + attr("office:value", value);
  } else if (value != null) attrs += ' office:value-type="string"';
  let content = "";
  for (const item of sheet.comments[ref]?.items ?? []) {
    content += "<office:annotation><dc:creator>" + xml(item.author) + "</dc:creator>" + paragraph(item.text) + "</office:annotation>";
  }
  if (value != null) content += paragraph(formatValue(value, st.nf), st.link && officeLink(doc, st.link));
  return "<table:table-cell" + attrs + (content ? ">" + content + "</table:table-cell>" : "/>");
}

function* matrixValues(values, start, end) {
  for (let r = start.row; r <= end.row; r++) for (let c = start.col; c <= end.col; c++) {
    if (r === start.row && c === start.col) continue;
    const key = refName(c, r), value = values[key];
    if (value !== "" && value != null) yield [key, literalCell(value)];
  }
}

function writeSheet(doc, sheet, values, styles, names, ends) {
  const rows = new Map(), changes = new Map();
  const add = (row, item) => {
    if (!rows.has(row)) rows.set(row, new Map());
    if (item) rows.get(row).set(item.col, item);
  };
  const event = (r, item) => {
    if (!changes.has(r)) changes.set(r, []);
    changes.get(r).push(item);
    add(r);
  };
  let lastCol = 0;
  for (const collection of [values, sheet.styles, sheet.comments]) {
    for (const ref of Object.keys(collection)) {
      const { col, row } = parseRef(ref);
      add(row, { col, ref });
      lastCol = Math.max(lastCol, col);
    }
  }
  for (const [anchor, end] of ends ?? []) {
    const start = parseRef(anchor), last = parseRef(end);
    const formula = readFormula(writeFormula(sheet.cells[anchor]));
    const digest = matrixDigest(anchor, end, formula, matrixValues(values, start, last));
    const span = attr("table:number-matrix-columns-spanned", last.col - start.col + 1) +
      attr("table:number-matrix-rows-spanned", last.row - start.row + 1) + attr("pac:matrix-cache", digest);
    add(start.row, { col: start.col, ref: anchor, span });
  }
  for (const range of sheet.merges) {
    const { c0, c1, r0, r1 } = parseRange(range);
    lastCol = Math.max(lastCol, c1);
    const span = attr("table:number-columns-spanned", c1 - c0 + 1) + attr("table:number-rows-spanned", r1 - r0 + 1);
    add(r0, { col: c0, ref: refName(c0, r0), span });
    if (c1 > c0) add(r0, { col: c0 + 1, covered: c1 - c0 });
    if (r1 > r0) {
      event(r0 + 1, { col: c0, covered: c1 - c0 + 1 });
      event(r1 + 1, { col: c0 });
    }
  }
  const hiddenRows = new Set(sheet.hiddenRows), hiddenCols = new Set(sheet.hiddenCols);
  for (const r of [...hiddenRows, ...Object.keys(sheet.rowHeights)]) add(Number(r));
  for (const c of [...hiddenCols, ...Object.keys(sheet.colWidths)]) lastCol = Math.max(lastCol, Number(c));
  const output = ["<table:table" + attr("table:name", sheet.name) + styleName(sheet.hidden && "hidden") + ">"];
  let previous = "", repeat = 0;
  function emitColumn() {
    if (repeat) output.push("<table:table-column" + previous + repeated("columns", repeat) + "/>");
  }
  for (let c = 0; c <= lastCol; c++) {
    const properties = styles.dimension("column", sheet.colWidths[c]) + attr("table:visibility", hiddenCols.has(c) && "collapse");
    if (previous !== properties) { emitColumn(); previous = properties; repeat = 0; }
    repeat++;
  }
  emitColumn();
  const active = new Map();
  function line(items) {
    let cursor = 0, text = "";
    for (const { col, ref, span, covered } of items.sort((a, b) => a.col - b.col || (b.covered ?? 0) - (a.covered ?? 0))) {
      if (col < cursor) continue;
      if (col > cursor) text += "<table:table-cell" + repeated("columns", col - cursor) + "/>";
      text += covered ? "<table:covered-table-cell" + repeated("columns", covered) + "/>"
        : writeCell(doc, sheet, ref, values[ref], span ?? "", styles);
      cursor = col + (covered ?? 1);
    }
    return text;
  }
  let cursor = 0;
  for (const r of [...rows.keys()].sort((a, b) => a - b)) {
    if (r > cursor) output.push("<table:table-row" + repeated("rows", r - cursor) + ">" + line([...active.values()]) + "</table:table-row>");
    for (const change of changes.get(r) ?? []) {
      if (change.covered) active.set(change.col, change);
      else active.delete(change.col);
    }
    const props = styles.dimension("row", sheet.rowHeights[r]) + attr("table:visibility", hiddenRows.has(r) && "collapse");
    output.push("<table:table-row" + props + ">" + line([...active.values(), ...rows.get(r).values()]) + "</table:table-row>");
    cursor = r + 1;
  }
  if (!cursor) output.push("<table:table-row><table:table-cell/></table:table-row>");
  return output.join("") + names + "</table:table>";
}

export async function toOds(doc, opts = {}) {
  const styles = styleRegistry(), { values, spills, ends } = arrayResults(doc.sheets, opts);
  const names = odsNames(doc.sheets);
  const tables = doc.sheets.map((s) => writeSheet(doc, s, { ...spills[s.name], ...values[s.name] }, styles, names(s.id), ends.get(s.id)));
  const zip = new JSZip();
  zip.file("mimetype", ODS_MIME, { compression: "STORE" });
  zip.file("content.xml", XML + '<office:document-content office:version="1.3"' + namespaces + ">" +
    "<office:automatic-styles>" + styles.render() + "</office:automatic-styles><office:body><office:spreadsheet>" +
    tables.join("") + names() + "</office:spreadsheet></office:body></office:document-content>");
  zip.file("META-INF/manifest.xml", manifest);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
