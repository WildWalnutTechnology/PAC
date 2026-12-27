import { formulaTokens, isFormulaCell, quoteSheetName } from "../shared/formula.js";
import { nameAddress, validRangeName } from "../shared/namedRanges.js";
import { escapeXml } from "./chartXml.js";
import { absoluteRange } from "./nameArchive.js";

// 只解析文件内有绝对工作表名、绝对端点、单一矩形的 cell-range-address。
function addressOf(text, byName) {
  const part = /^\$(?:'((?:[^']|'')+)'|([^.'#$:\s]+))\.(\$[a-z]{1,3}\$\d{1,7})(?::\.(\$[a-z]{1,3}\$\d{1,7}))?$/i.exec(text);
  if (!part) return null;
  const name = part[1]?.replaceAll("''", "'") ?? part[2];
  return absoluteRange(byName.get(name.toLowerCase()), part[3] + (part[4] ? ":" + part[4] : ""));
}

export function restoreOdsNames(names, sheets, report) {
  names.restore(sheets, addressOf, report);
  // Calc 会把 Sheet!Unit_Price 写成 Sheet.Unit_Price。等所有名称都读完再转换，
  // 只处理实际存在的局部名称，保留字符串、函数和普通带点号的名称。
  const scoped = new Map();
  for (const { name, owner } of names.entries.values()) {
    if (owner) scoped.set((owner.name + "." + name).toUpperCase(), quoteSheetName(owner.name) + "!" + name);
  }
  if (!scoped.size) return;
  for (const sheet of sheets) for (const [cell, formula] of Object.entries(sheet.cells)) {
    if (!isFormulaCell(formula, sheet.styles[cell]) || !formula.includes(".")) continue;
    let cursor = 0, out = "";
    for (const token of formulaTokens(formula)) {
      if (token.type !== "name" || token.sheet != null) continue;
      const replacement = scoped.get(token.v);
      if (replacement) {
        out += formula.slice(cursor, token.start) + replacement;
        cursor = token.end;
      }
    }
    if (cursor) sheet.cells[cell] = out + formula.slice(cursor);
  }
}

export function odsNames(sheets) {
  const groups = new Map();
  for (const sheet of sheets) for (const item of sheet.namedRanges ?? []) {
    if (!validRangeName(item.name)) continue;
    const prefix = "$'" + sheet.name.replaceAll("'", "''") + "'.";
    const start = ' table:name="' + escapeXml(item.name) + '" table:base-cell-address="' + escapeXml(prefix) + '$A$1"';
    let xml;
    const ref = nameAddress(item.range, sheet);
    if (ref) {
      const parts = ref.replace(/[A-Z]+|\d+/g, (v) => "$" + v).split(":");
      if (/^[A-Z]+:[A-Z]+$/.test(ref)) {
        parts[0] += "$1";
        parts[1] += "$1048576";
      } else if (/^\d+:\d+$/.test(ref)) {
        parts[0] = "$A" + parts[0];
        parts[1] = "$XFD" + parts[1];
      }
      xml = "<table:named-range" + start + ' table:cell-range-address="' + escapeXml(prefix + parts.join(":.")) + '"/>';
    } else xml = "<table:named-expression" + start + ' table:expression="of:=#REF!"/>';
    const key = item.scope ?? "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(xml);
  }
  return (scope = "") => groups.has(scope) ? "<table:named-expressions>" + groups.get(scope).join("") + "</table:named-expressions>" : "";
}
