// 名称跟随它引用的数据表存储。scope 缺省时全簿可用，否则只在对应的工作表 ID 下解析。
import { intersects, listSource, parseSelectionAddress } from "./addresses.js";
import { formatRange, formulaTokens, indexToCol, quoteSheetName } from "./formula.js";

export const MAX_NAMES = 4096;
export const NAME_HINT = "名称以文字或下划线开头，可包含数字和句点，不能使用单元格地址、空格或保留字";

export function validRangeName(name) {
  return typeof name === "string" && name.length <= 255 && /^[\p{L}_][\p{L}\p{N}\p{M}_.]*$/u.test(name) &&
    !/^(?:全选|true|false|r|c|r\d*c\d*|[a-z]{1,3}\d+|_xl(?:nm|pm|fn|ws|udf)\..*)$/i.test(name);
}

export function nameAddress(input, sheet) {
  if (typeof input !== "string" || input.length > 80 || input.trim() === "全选") return "";
  const text = input.trim().toUpperCase();
  const b = parseSelectionAddress(text, sheet);
  if (!b) return "";
  if (/^\$?[A-Z]+:\$?[A-Z]+$/.test(text)) return indexToCol(b.c0) + ":" + indexToCol(b.c1);
  if (/^\$?\d+:\$?\d+$/.test(text)) return (b.r0 + 1) + ":" + (b.r1 + 1);
  return formatRange(b);
}

export function namedEntries(sheets) {
  return sheets.flatMap((sheet) => (sheet.namedRanges ?? []).map((item) => ({ sheet, item })));
}

// 与公式引擎的查找顺序相同。显式写出工作表前缀时只找该表的局部名称。
export function findName(sheets, activeId, text) {
  if (typeof text !== "string" || text.length > 600) return null;
  const tokens = formulaTokens(text.trim());
  if (tokens.length !== 1 || tokens[0].type !== "name") return null;
  const token = tokens[0];
  const scope = token.sheet == null ? activeId : sheets.find((s) => s.name.toLowerCase() === token.sheet.toLowerCase())?.id;
  if (token.sheet != null && scope == null) return null;
  let global;
  for (const sheet of sheets) for (const item of sheet.namedRanges ?? []) {
    if (item.name.toUpperCase() !== token.v) continue;
    if (scope != null && item.scope === scope) return { sheet, item };
    if (!item.scope && token.sheet == null) global = { sheet, item };
  }
  return global ?? null;
}

export function nameReference(entry) {
  return quoteSheetName(entry.sheet.name) + "!" + entry.item.range;
}

// 下拉列表引用名称时保留名称本身，改指向后与公式取同一批数据。
export function validationSource(doc, sheet, input) {
  return listSource(doc, sheet, input) ?? namedSource(doc, sheet.id, input);
}

// 跨工作簿没有活动工作表，传 null 时裸名称只查找全簿定义。
export function namedSource(doc, activeId, input) {
  const entry = findName(doc.sheets, activeId, input);
  if (!entry) return null;
  const { item, sheet: target } = entry;
  const bounds = parseSelectionAddress(item.range, target);
  if (!bounds) return null;
  const scope = item.scope && doc.sheets.find((s) => s.id === item.scope);
  const prefix = scope && input.includes("!") ? quoteSheetName(scope.name) + "!" : "";
  return { target, bounds, source: prefix + item.name, named: item, scope };
}

// 不扫描数据。只比对引用新来源所在工作表的规则，并按名称作用域排除被本表名称遮蔽的全簿名称。
function overlapsList(entries, sheet, name, owner, area, removing = false) {
  const scope = owner?.id;
  const key = name.toUpperCase();
  const shadowed = !scope && entries.some((e) => e.item.scope === sheet.id && e.item.name.toUpperCase() === key);
  const seen = new Map();
  for (const { range, rule } of sheet.validations ?? []) {
    const source = rule.kind === "list" && rule.source;
    if (!source || typeof source !== "string" || source.length > 600) continue;
    if (!seen.has(source)) {
      const tokens = formulaTokens(source.trim());
      const token = tokens[0];
      const matches = tokens.length === 1 && token.type === "name" && token.v === key &&
        (token.sheet == null ? !shadowed && (!scope || sheet.id === scope)
          : !removing && !!owner && owner.name.toLowerCase() === token.sheet.toLowerCase());
      seen.set(source, matches);
    }
    if (seen.get(source)) {
      const applied = parseSelectionAddress(range, sheet);
      if (applied && intersects(area, applied)) return true;
    }
  }
  return false;
}

export function namePlan(sheets, sheet, input) {
  const { action, scope } = input;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!validRangeName(name)) return { error: NAME_HINT };
  if (!["add", "update", "remove"].includes(action)) return { error: "请选择新建、更新或删除名称" };
  if (scope != null && (typeof scope !== "string" || !sheets.some((s) => s.id === scope))) return { error: "名称作用域不存在" };
  const entries = namedEntries(sheets);
  const previous = entries.find((e) => (e.item.scope ?? null) === (scope ?? null) && e.item.name.toUpperCase() === name.toUpperCase());
  if (action === "add") {
    if (previous) return { error: "作用域内已有同名区域" };
    if (entries.length >= MAX_NAMES) return { error: "工作簿的名称数量已达上限" };
  } else if (!previous || previous.item.hidden || (action === "remove" && previous.sheet !== sheet)) {
    return { error: "名称已变化或无法修改，请重新核对" };
  }
  const range = action !== "remove" && nameAddress(input.range, sheet);
  if (action !== "remove" && !range) return { error: "请指定一个有效的连续区域，例如 B2:B10 或 B:B" };
  const next = range ? { name: previous?.item.name ?? name, range, ...(scope ? { scope } : {}) } : null;
  const owner = scope && sheets.find((s) => s.id === scope);
  if (next && overlapsList(entries, sheet, name, owner, parseSelectionAddress(range, sheet)))
    return { error: "新区域和引用该名称的下拉列表交叉，请调整其中一个范围" };
  if (!next && scope) {
    const fallback = entries.find((e) => !e.item.scope && e.item.name.toUpperCase() === name.toUpperCase());
    const area = fallback?.sheet.id === scope && parseSelectionAddress(fallback.item.range, fallback.sheet);
    if (area && overlapsList(entries, fallback.sheet, name, owner, area, true))
      return { error: "删除后同名的工作簿区域和下拉列表交叉，请先调整下拉列表" };
  }
  return { previous, next };
}
