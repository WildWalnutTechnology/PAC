// XLSX 只携带可复现布局的字段。工作簿标识、协作身份和本次查看状态均不跨文件传递。
import { isPivotLocale } from "../shared/pivotLabels.js";
import { createHash } from "node:crypto";
import { parseRange } from "../shared/formula.js";
import { prepareCondition } from "../shared/filter.js";
import { AGGS, SHOWS } from "../shared/pivot.js";
import { boundedRange } from "./xlsxFormatting.js";

export const pivotNS = "urn:pac:sheets:pivot:1";
export const excelAgg = new Map([
  ["sum", "sum"], ["avg", "average"], ["min", "min"], ["max", "max"], ["product", "product"],
  ["counta", "count"], ["count", "countNums"], ["stdev", "stdDev"], ["stdevp", "stdDevp"], ["var", "var"], ["varp", "varp"],
]);
export const excelShow = new Map([
  ["none", "normal"], ["total", "percentOfTotal"], ["row", "percentOfRow"], ["col", "percentOfCol"], ["index", "index"],
]);
export const signature = (text) => createHash("sha256").update(text).digest("hex");

export function pivotRange(ref) {
  const b = boundedRange(ref);
  if (!b) return;
  const full = parseRange(ref);
  if (full.c1 === b.c1 && full.r1 === b.r1) return b;
}

const label = (value) => typeof value === "string" && value.length <= 32767;
const optional = (check) => (value) => value == null || check(value);
const strings = (values) => Array.isArray(values) && values.every(label);
const fields = (values) => Array.isArray(values) && values.length <= 1000 && values.every(Number.isSafeInteger);
const invalid = () => { throw new Error("无法还原透视表字段"); };
function select(raw, keys) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) invalid();
  return Object.fromEntries(keys.filter((k) => Object.hasOwn(raw, k) && raw[k] != null).map((k) => [k, raw[k]]));
}

function byColumn(data, decode) {
  return Object.fromEntries(Object.entries(data ?? {}).map(([key, value]) => {
    if (!/^-?\d+$/.test(key) || !Number.isSafeInteger(+key)) invalid();
    return [key, decode(value)];
  }));
}

function option(raw) {
  const op = select(raw, ["sourceCol", "name", "date", "groups", "num", "sort", "importedOrder"]);
  if (op.importedOrder && !strings(op.importedOrder)) invalid();
  if (!optional(label)(op.name) || !optional(label)(op.date) || !optional(Number.isSafeInteger)(op.sourceCol)) invalid();
  if (op.num != null) {
    op.num = select(op.num, ["start", "end", "step"]);
    if (!Object.values(op.num).every(Number.isFinite)) invalid();
  }
  if (op.sort != null) {
    op.sort = select(op.sort, ["order", "by", "valueIndex", "group"]);
    const { by, order, valueIndex, group } = op.sort;
    if (!["label", "value"].includes(by) || !["asc", "desc"].includes(order) ||
        !optional(Number.isSafeInteger)(valueIndex) || !optional(label)(group)) invalid();
  }
  if (op.groups != null) op.groups = op.groups.map((g) => {
    if (!optional(label)(g.id) || !label(g.name) || !strings(g.items)) invalid();
    return select(g, ["id", "name", "items"]);
  });
  return op;
}

function term(raw) {
  const value = select(raw, ["op", "date", "a", "b"]);
  if (!label(value.op) || !Object.values(value).every((v) => ["boolean", "number", "string"].includes(typeof v))) invalid();
  return value;
}

// computePivot 会在这些基础类型检查后按源列、分组、计算字段与输出预算验证业务规则。
export function pivotConfig(raw) {
  const { rows = [], cols = [], values, display } = raw;
  if (!fields(rows) || !fields(cols) || !Array.isArray(values) || !values.length || values.length > 1000) invalid();
  const cfg = {
    ...(isPivotLocale(raw.locale) && { locale: raw.locale }),
    rows, cols, values: values.map((v) => {
      if (!Number.isSafeInteger(v.col) && !(label(v.col) && v.col.startsWith("calc:"))) invalid();
      if (!optional(label)(v.name) || !optional(label)(v.agg) || !optional(label)(v.show) ||
          !Object.hasOwn(AGGS, v.agg ?? "sum") || !Object.hasOwn(SHOWS, v.show ?? "none")) invalid();
      return select(v, ["col", "name", "agg", "show"]);
    }),
    filters: byColumn(raw.filters, (v) => strings(v) ? v : invalid()),
  };
  if (raw.conds) cfg.conds = byColumn(raw.conds, (v) => {
    const cond = term(v);
    if (v.second) { cond.second = term(v.second); cond.join = v.join === "or" ? "or" : "and"; }
    prepareCondition(cond);
    return cond;
  });
  if (raw.fieldOpts) cfg.fieldOpts = byColumn(raw.fieldOpts, option);
  if (raw.calc) cfg.calc = raw.calc.map((v) => {
    if (!label(v.name) || !label(v.formula) || (v.mode != null && !["sum", "custom"].includes(v.mode))) invalid();
    return select(v, ["name", "mode", "formula"]);
  });
  if (display) {
    cfg.display = select(display, ["rowTotal", "colTotal", "subtotal", "colSubtotal", "repeat", "stacked", "repeatCols",
      "openPanel", "autoFit", "valuesOnRows", "columnLabelsBelow", "reportFilter", "totalLabel", "valueLabel", "totalPrefix",
      "typedLabels", "emptyLabel"]);
    for (const [key, v] of Object.entries(cfg.display)) {
      if (key === "emptyLabel") {
        if (!emptyLabels.has(v)) invalid();
        continue;
      }
      if (["totalLabel", "valueLabel", "totalPrefix"].includes(key) ? !label(v) : typeof v !== "boolean") invalid();
    }
  }
  return cfg;
}

export const emptyLabels = new Set(["(blank)", "(empty)", "(空白)", "（空白）"]);
