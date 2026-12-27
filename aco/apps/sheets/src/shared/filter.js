// 界面、筛选视图、透视表与 SUBTOTAL 使用相同的条件。按值筛选保存的是要排除的显示文本。
import { dateToSerial, parseInput, serialFromParts, serialToDate } from "./format.js";

export const relativeDates = {
  today: "今天", yesterday: "昨天", tomorrow: "明天",
  thisWeek: "本周", lastWeek: "上周", nextWeek: "下周",
  thisMonth: "本月", lastMonth: "上月", nextMonth: "下月",
  last7Days: "最近 7 天", last30Days: "最近 30 天",
};
const numericOps = new Set(["gt", "gte", "lt", "lte", "between", "notBetween"]);
const textOps = new Set(["contains", "notContains", "startsWith", "endsWith"]);
const invalid = () => {
  throw Object.assign(new Error("筛选条件或日期范围不正确"), { code: "bad_request", status: 400 });
};

function localDay() {
  const now = new Date();
  return Math.floor(dateToSerial(new Date(now.getTime() - now.getTimezoneOffset() * 60000)));
}

// 本周从周一开始。最近 N 天包括今天，不将日期条件固化为保存当天的区间。
export function relativeRange(op, today) {
  if (op === "today") return [today, today];
  if (op === "yesterday") return [today - 1, today - 1];
  if (op === "tomorrow") return [today + 1, today + 1];
  if (op === "last7Days" || op === "last30Days") return [today - (op === "last7Days" ? 6 : 29), today];
  const d = serialToDate(today);
  if (op.endsWith("Week")) {
    const start = today - (d.getUTCDay() + 6) % 7 + (op === "thisWeek" ? 0 : op === "lastWeek" ? -7 : 7);
    return [start, start + 6];
  }
  const month = d.getUTCMonth() + (op === "thisMonth" ? 1 : op === "lastMonth" ? 0 : 2);
  return [serialFromParts(d.getUTCFullYear(), month, 1), serialFromParts(d.getUTCFullYear(), month + 1, 0)];
}

function prepareTerm(term, date, today) {
  const { op, a, b } = term;
  if (op === "empty" || op === "notEmpty") return { op };
  if (date && Object.hasOwn(relativeDates, op)) {
    const [first, last] = relativeRange(op, today ?? localDay());
    return { op: "between", date: true, a: first, b: last };
  }
  if (!numericOps.has(op) && op !== "eq" && op !== "neq" && (date || !textOps.has(op))) invalid();
  const convert = (value) => {
    if (!["number", "string"].includes(typeof value) || !String(value).trim()) invalid();
    if (!date && !numericOps.has(op)) return value;
    const n = typeof value === "number" ? value : parseInput(value).value;
    if (!Number.isFinite(n)) invalid();
    return date ? Math.floor(n) : n;
  };
  return { op, a: convert(a), b: op === "between" || op === "notBetween" ? convert(b) : undefined, date };
}

export function prepareCondition(cond, today) {
  if (cond.join != null && !["and", "or"].includes(cond.join)) invalid();
  if (cond.second != null && (!cond.second?.op || cond.second.second != null)) invalid();
  const first = prepareTerm(cond, !!cond.date, today);
  return cond.second ? { ...first, join: cond.join, second: prepareTerm(cond.second, !!cond.date, today) } : first;
}

export function filterEntries(filter, bounds, today) {
  const entries = [];
  for (const [key, raw] of Object.entries(filter.criteria ?? {})) {
    const col = Number(key);
    if (!Number.isInteger(col) || col < bounds.c0 || col > bounds.c1) continue;
    const crit = { ...raw };
    if (crit.values) crit.values = new Set(crit.values);
    if (crit.cond) {
      // 旧文件可能含已失效的条件，只忽略这部分，保留按值和颜色筛选。
      try { crit.cond = prepareCondition(crit.cond, today); } catch { delete crit.cond; }
    }
    entries.push({ col, crit });
  }
  return entries;
}

function matchTerm(value, term) {
  const { op, a, b } = term;
  const empty = value == null || value === "";
  if (op === "empty") return empty;
  if (op === "notEmpty") return !empty;
  if (term.date && typeof value !== "number" || empty && numericOps.has(op)) return false;
  const v = term.date ? Math.floor(value) : value;
  if (numericOps.has(op)) {
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(n)) return false;
    switch (op) {
      case "gt": return n > a;
      case "gte": return n >= a;
      case "lt": return n < a;
      case "lte": return n <= a;
      case "between": return n >= Math.min(a, b) && n <= Math.max(a, b);
      case "notBetween": return n < Math.min(a, b) || n > Math.max(a, b);
    }
  }
  const s = String(v ?? "").toLowerCase();
  const needle = String(a ?? "").toLowerCase();
  switch (op) {
    case "eq":
    case "neq": {
      const equal = typeof v === "number" && Number.isFinite(Number(a)) ? v === Number(a) : s === needle;
      return op === "eq" ? equal : !equal;
    }
    case "contains": return s.includes(needle);
    case "notContains": return !s.includes(needle);
    case "startsWith": return s.startsWith(needle);
    case "endsWith": return s.endsWith(needle);
    default: return true;
  }
}

export function matchesCriteria(v, crit, text, style) {
  if (crit.values instanceof Set ? crit.values.has(text ?? "") : crit.values?.includes(text ?? "")) return false;
  if (crit.color) {
    const cur = (crit.color.kind === "fc" ? style?.fc : style?.bg) ?? "";
    if ((cur || "none").toLowerCase() !== String(crit.color.value || "none").toLowerCase()) return false;
  }
  const cond = crit.cond;
  if (!cond) return true;
  const first = matchTerm(v, cond);
  if (!cond.second) return first;
  return cond.join === "or" ? first || matchTerm(v, cond.second) : first && matchTerm(v, cond.second);
}
