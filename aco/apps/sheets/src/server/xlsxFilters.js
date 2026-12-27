// Excel 的值筛选记录允许列表，PAC 记录排除的显示文本。普通条件用原生 XML；
// 同列组合规则超出 Excel 表达范围时写出当前允许值，并保留可忽略的 PAC 规则。
import { colorLookup } from "../shared/condition.js";
import { createHash } from "node:crypto";
import { filterEntries, matchesCriteria, prepareCondition, relativeDates } from "../shared/filter.js";
import { formatValue, isDateFormat, serialToDate } from "../shared/format.js";
import { evaluateWorkbook, formatRange, parseRange, refName } from "../shared/formula.js";
import { filterHiddenRows, filterSettings, uid } from "../shared/model.js";
import { escapeXml as xml } from "./chartXml.js";
import { scan } from "./xlsxArchive.js";
import { absolute, argb, boundedRange, excelOperator, hexOf, pacOperator } from "./xlsxFormatting.js";

const flag = (v) => v === "1" || v === "true";
const dynamic = new Set(Object.keys(relativeDates).filter((op) => !op.startsWith("last7") && !op.startsWith("last30")));
const dateKeys = ["year", "month", "day", "hour", "minute", "second"];
const dateParts = (d) => [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()];
const rawText = (v) => typeof v === "boolean" ? (v ? "1" : "0") : String(v ?? "");
const display = (sheet) => (v, ref) => formatValue(v, sheet.styles[ref]?.nf);
const fingerprint = (node) => createHash("sha256").update(JSON.stringify(node)).digest("hex");

function customTerm({ op, a, b, date }) {
  if (op === "empty" || op === "notEmpty") return [[op === "empty" ? "eq" : "neq", ""]];
  if (op === "between" || op === "notBetween" || (date && (op === "eq" || op === "neq"))) {
    const lo = Math.min(a, b ?? a), hi = Math.max(a, b ?? a);
    const inside = op === "between" || op === "eq";
    return inside ? [["gte", lo], [date ? "lt" : "lte", date ? hi + 1 : hi]]
      : [["lt", lo], [date ? "gte" : "gt", date ? hi + 1 : hi]];
  }
  if (date && (op === "lte" || op === "gt")) return [[op === "lte" ? "lt" : "gte", a + 1]];
  const value = String(a).replace(/[~*?]/g, "~$&");
  if (op === "contains" || op === "notContains") return [[op === "contains" ? "eq" : "neq", "*" + value + "*"]];
  if (op === "startsWith") return [["eq", value + "*"]];
  if (op === "endsWith") return [["eq", "*" + value]];
  return [[op, value]];
}

function nativeColumn(sheet, bounds, col, crit, raw, values, evaluate, asList = false) {
  if (!asList && !crit.values?.size && !crit.color && crit.cond) {
    if (!raw.cond.second && raw.cond.date && dynamic.has(raw.cond.op)) return { dynamic: raw.cond.op };
    const terms = customTerm(crit.cond);
    if (crit.cond.second) terms.push(...customTerm(crit.cond.second));
    const and = crit.cond.second ? crit.cond.join !== "or" : !["neq", "notBetween"].includes(crit.cond.op);
    if (terms.length <= 2) return { and: terms.length > 1 && and, terms: terms.map(([op, v]) => [op, String(v)]) };
  }
  if (crit.color && !crit.cond && !crit.values?.size && /^#[a-f0-9]{6}$/i.test(crit.color.value)) {
    return { color: { kind: crit.color.kind, value: crit.color.value.toLowerCase() } };
  }
  const allowed = new Set(), dates = new Set();
  const colors = crit.color?.conditional ? colorLookup(sheet, values, evaluate) : undefined;
  let blank = false;
  for (let row = bounds.r0 + 1; row <= Math.min(sheet.rows - 1, bounds.r1); row++) {
    const ref = refName(col, row), v = values[ref], st = sheet.styles[ref];
    if (!matchesCriteria(v, crit, formatValue(v, st?.nf), colors ? colors(ref) : st)) continue;
    if (v == null || v === "") blank = true;
    else if (typeof v === "number" && isDateFormat(st?.nf) && Number.isFinite(serialToDate(v).getTime())) {
      dates.add(dateParts(serialToDate(v)).slice(0, 3).join("-"));
    } else allowed.add(rawText(v));
  }
  return { blank, allowed: [...allowed], dates: [...dates] };
}

export function filterColumns(sheet, filter, values, evaluate, shared = false) {
  const b = parseRange(filter.range), columns = [];
  const entries = filterEntries(filter, b).filter(({ crit }) => crit.values?.size || crit.cond || crit.color);
  for (const { col, crit } of entries) {
    const original = filter.criteria[col];
    let node = nativeColumn(sheet, b, col, crit, original, values, evaluate);
    // Calc 24 无法将同一列的“或”同其他列组合另存，会丢弃筛选。有限选值可跨软件保留当前结果。
    if (shared && entries.length > 1 && node.terms?.length === 2 && !node.and) {
      const list = nativeColumn(sheet, b, col, crit, original, values, evaluate, true);
      if (list.allowed.length + list.dates.length <= 10000) node = list;
    }
    columns.push({ id: col - b.c0, node, original });
  }
  return columns;
}

export function exportFilter(sheet, ws, values, evaluate) {
  if (!sheet.filter) return;
  ws.autoFilter = sheet.filter.range;
  const columns = filterColumns(sheet, sheet.filter, values, evaluate, true);
  if (!columns.length) return;
  const manual = new Set(sheet.hiddenRows);
  const hidden = filterHiddenRows(sheet, values, display(sheet), evaluate);
  for (const row of hidden) {
    if (manual.has(row)) hidden.delete(row);
    else ws.getRow(row + 1).hidden = true;
  }
  return { columns, hidden };
}

// Calc 依靠每张表独立的隐藏名称恢复筛选范围，同一工作簿可以有多个同名的局部名称。
export async function writeDefinedNames(zip, worksheets, names) {
  worksheets.forEach((ws, index) => {
    if (!ws.autoFilter) return;
    const b = boundedRange(ws.autoFilter);
    if (!b) return;
    const ref = "'" + ws.name.replaceAll("'", "''") + "'!" + absolute(b);
    names.push('<definedName name="_xlnm._FilterDatabase" localSheetId="' + index + '" hidden="1">' + xml(ref) + "</definedName>");
  });
  if (!names.length) return;
  const path = "xl/workbook.xml", workbook = await zip.file(path).async("string");
  zip.file(path, workbook.includes("</definedNames>")
    ? workbook.replace("</definedNames>", () => names.join("") + "</definedNames>")
    : workbook.replace("</sheets>", () => "</sheets><definedNames>" + names.join("") + "</definedNames>"));
}

// 追加颜色筛选所用的差异样式，条件格式已引用的 dxfId 不变。
export async function filterColors(zip, filters) {
  const keys = new Map();
  for (const { columns } of filters.values()) {
    for (const { node } of columns) if (node.color) keys.set(node.color.kind + node.color.value, node.color);
  }
  const indices = new Map();
  if (!keys.size) return indices;
  const path = "xl/styles.xml", style = await zip.file(path).async("string");
  const result = style.replace(/<dxfs count="(\d+)"(?:\/>|>([\s\S]*?)<\/dxfs>)/, (_, count, existing) => {
    let body = existing ?? "";
    for (const [key, { kind, value }] of keys) {
      indices.set(key, Number(count) + indices.size);
      body += "<dxf>" + colorStyle(kind, value) + "</dxf>";
    }
    return '<dxfs count="' + (Number(count) + keys.size) + '">' + body + "</dxfs>";
  });
  zip.file(path, result);
  return indices;
}

export function colorStyle(kind, value) {
  const rgb = argb(value);
  return kind === "fc" ? '<font><color rgb="' + rgb + '"/></font>' :
    '<fill><patternFill patternType="solid"><fgColor rgb="' + rgb + '"/><bgColor rgb="' + rgb + '"/></patternFill></fill>';
}

export function nodeXml(node, colors) {
  if (node.dynamic) return '<dynamicFilter type="' + xml(node.dynamic) + '"/>';
  if (node.color) {
    const { kind, value } = node.color;
    return '<colorFilter dxfId="' + (colors?.get(kind + value) ?? 0) + '" cellColor="' + (kind === "bg" ? 1 : 0) + '"/>';
  }
  if (node.terms) {
    const body = node.terms.map(([op, v]) => '<customFilter operator="' + excelOperator.get(op) + '" val="' + xml(v) + '"/>').join("");
    return "<customFilters" + (node.and ? ' and="1"' : "") + ">" + body + "</customFilters>";
  }
  const dates = node.dates.map((v) => {
    const [year, month, day] = v.split("-");
    return '<dateGroupItem year="' + year + '" month="' + month + '" day="' + day + '" dateTimeGrouping="day"/>';
  }).join("");
  return "<filters" + (node.blank ? ' blank="1"' : "") + ">" +
    node.allowed.map((v) => '<filter val="' + xml(v) + '"/>').join("") + dates + "</filters>";
}

export function criterionAttr(node, original) {
  const extra = JSON.stringify({ source: original, signature: fingerprint(node) });
  return extra.length <= 1048576 ? ' pac:criterion="' + xml(extra) + '"' : "";
}

export function writeFilter(xmlText, filter, colors) {
  xmlText = xmlText.includes("<sheetPr") ? xmlText.replace("<sheetPr", '<sheetPr filterMode="1"')
    : xmlText.replace(/<worksheet [^>]+>/, (tag) => tag + '<sheetPr filterMode="1"/>');
  const columns = filter.columns.map(({ id, node, original }) => {
    const attr = criterionAttr(node, original);
    return '<filterColumn colId="' + id + '"' + attr + ">" + nodeXml(node, colors) + "</filterColumn>";
  });
  return xmlText.replace(/<autoFilter ref="([^"]+)"\/>/, (_, ref) => '<autoFilter ref="' + ref + '" pac:rows="1">' +
    columns.join("") + "</autoFilter>").replace(/<row r="(\d+)"[^>]*\bhidden="1"[^>]*>/g, (tag, row) =>
      filter.hidden.has(Number(row) - 1) ? tag.replace("<row ", '<row pac:filtered="1" ') : tag);
}

// 与验证和绘图共用工作表 XML 的一次流式扫描，只收集标准筛选节点。
export function filterReader(allowEmpty = false) {
  const columns = [], hidden = new Set();
  let area, active = false, marked = false, column;
  function open(tag, a, pac) {
    if (tag === "row" && pac && flag(a["pac:filtered"]) && flag(a.hidden)) hidden.add(Number(a.r) - 1);
    if (tag === "autoFilter" && !area) {
      area = boundedRange(a.ref);
      marked = pac && flag(a["pac:rows"]);
      active = !!area;
    }
    if (!active) return;
    if (tag === "filterColumn") {
      const id = Number(a.colId);
      if (!Number.isInteger(id) || id < 0 || id > area.c1 - area.c0 || columns.length >= 1000) return;
      column = { col: area.c0 + id };
      columns.push(column);
      const data = a["pac:criterion"];
      if (pac && data && data.length <= 1048576) {
        try { column.extra = JSON.parse(data); } catch { /* 标准字段仍可用 */ }
      }
    }
    if (!column) return;
    if (tag === "filters") column.node = { blank: flag(a.blank), allowed: [], dates: [] };
    if (tag === "filter" && a.val != null) column.node?.allowed?.push(a.val);
    if (tag === "dateGroupItem" && column.node?.dates) {
      const n = dateKeys.indexOf(a.dateTimeGrouping) + 1;
      const parts = dateKeys.slice(0, n).map((key) => Number(a[key]));
      if (n && parts.every(Number.isInteger)) column.node.dates.push(parts.join("-"));
    }
    if (tag === "customFilters") column.node = { and: flag(a.and), terms: [] };
    if (tag === "customFilter") column.node?.terms?.push([pacOperator.get(a.operator || "equal"), a.val ?? ""]);
    if (tag === "dynamicFilter" && dynamic.has(a.type)) column.node = { dynamic: a.type };
    if (tag === "colorFilter") column.dxf = { index: Number(a.dxfId), kind: a.cellColor == null || flag(a.cellColor) ? "bg" : "fc" };
  }
  function close(tag) {
    if (tag === "filterColumn") column = null;
    if (tag === "autoFilter") active = false;
  }
  return { open, close, result: () => area && (columns.length || allowEmpty) ? { columns, area, hidden, marked } : null };
}

export function readColor(entry, tag, a) {
  if (!entry || !["color", "fgColor", "bgColor"].includes(tag)) return;
  const color = hexOf({ argb: a.rgb, theme: a.theme });
  if (color && (tag !== "bgColor" || !entry.bg)) entry[tag === "color" ? "fc" : "bg"] = color;
}

async function readColors(zip) {
  const colors = [];
  let entry;
  await scan(zip.file("xl/styles.xml"), (tag, a) => {
    if (tag === "dxf") { entry = {}; colors.push(entry); }
    readColor(entry, tag, a);
  }, (tag) => { if (tag === "dxf") entry = null; });
  return colors;
}

function nativeTerm([op, value]) {
  if (!op || op === "between" || op === "notBetween") return;
  if (op !== "eq" && op !== "neq") return { op, a: value };
  if (value === "") return { op: op === "eq" ? "empty" : "notEmpty" };
  const wildcard = value.replace(/~[~?*]/g, "x");
  const first = wildcard.startsWith("*"), last = wildcard.endsWith("*");
  const end = value.length - Number(last);
  if (/[?*]/.test(wildcard.slice(Number(first), end))) return;
  const a = value.slice(Number(first), end).replace(/~([~?*])/g, "$1");
  if (!first && !last) return { op, a };
  if (!a) return { op: op === "eq" ? "notEmpty" : "empty" };
  if (first && last) return { op: op === "eq" ? "contains" : "notContains", a };
  if (op === "eq") return { op: first ? "endsWith" : "startsWith", a };
}

function nativeCriteria(node, sheet, col, b, values) {
  if (node.dynamic) return { cond: { op: node.dynamic, date: true } };
  if (node.color) return { color: node.color };
  if (node.terms) {
    if (!node.terms.length || node.terms.length > 2) return;
    const [first, second] = node.terms.map(nativeTerm);
    if (!first || node.terms.length === 2 && !second) return;
    const cond = second ? { ...first, join: node.and ? "and" : "or", second } : first;
    try { prepareCondition(cond); } catch { return; }
    return { cond };
  }
  const allowed = new Set(node.allowed), dates = new Set(node.dates), excluded = new Set();
  const formatted = display(sheet);
  for (let r = b.r0 + 1; r <= Math.min(sheet.rows - 1, b.r1); r++) {
    const ref = refName(col, r);
    const value = values[ref], label = formatted(value, ref);
    if (value == null || value === "") {
      if (!node.blank) excluded.add("");
      continue;
    }
    if (allowed.has(rawText(value)) || allowed.has(label)) continue;
    if (dates.size && typeof value === "number") {
      const parts = dateParts(serialToDate(value));
      if (parts.some((_, i) => dates.has(parts.slice(0, i + 1).join("-")))) continue;
    }
    excluded.add(label);
  }
  return { values: [...excluded] };
}

export async function restoreFilters(zip, sheets, drawings) {
  let colors, results, budget = 5000000;
  for (const sheet of sheets) {
    const { filter, views = [] } = drawings.get(sheet.name) ?? {};
    if (!filter && !views.length) continue;
    let values;
    const getValues = () => {
      results ??= evaluateWorkbook(sheets);
      return values ??= { ...results.spills[sheet.name], ...results.values[sheet.name] };
    };
    const decode = async ({ area, columns }) => {
      const range = formatRange(area), criteria = {};
      for (const { col, node: original, dxf, extra, inline } of columns) {
        let node = original;
        if (dxf) {
          if (!inline) colors ??= await readColors(zip);
          const value = (inline ?? colors?.[dxf.index])?.[dxf.kind];
          if (value) node = { color: { kind: dxf.kind, value } };
        }
        if (!node) continue;
        // 其他编辑器若改过标准条件，丢弃旧的显示选项，避免覆盖新筛选。
        if (extra?.source && extra.signature === fingerprint(node)) {
          try {
            criteria[col] = filterSettings({ range, criteria: { [col]: extra.source } }).criteria[col];
            continue;
          } catch { /* 不采纳格式错误的扩展 */ }
        }
        if (node.allowed && (budget -= Math.min(sheet.rows - 1, area.r1) - Math.min(sheet.rows - 1, area.r0)) < 0) continue;
        const decoded = nativeCriteria(node, sheet, col, area, node.allowed && getValues());
        if (decoded) criteria[col] = decoded;
      }
      return { range, criteria };
    };
    if (filter?.columns.length) {
      const data = await decode(filter);
      if (Object.keys(data.criteria).length) {
        sheet.filter = data;
        // 手动隐藏的行要在清除筛选后继续隐藏。外部文件只有一个 hidden 位，按条件推断。
        if (sheet.hiddenRows.length) {
          const excluded = filter.marked ? filter.hidden : filterHiddenRows(sheet, getValues(), display(sheet));
          sheet.hiddenRows = sheet.hiddenRows.filter((r) => !excluded.has(r));
        }
      }
    }
    for (const view of views) sheet.filterViews.push({ id: uid("fv"), name: view.name, ...await decode(view) });
  }
}
