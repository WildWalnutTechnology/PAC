// 数据透视表（对齐飞书帮助中心：创建及使用数据透视表、了解字段、值的汇总与显示方式、展示配置、分组、
// 排序与筛选、计算字段）。结果写到透视表所在的工作表里。
//
// pivot = {
//   source: { sheet, range },               第一行是字段名
//   rows: [列号...], cols: [列号...],         非负数是绝对列号，负数是分组字段，计算字段用 "calc:名称"
//   values: [{ col, agg, show, name }],      agg 见 AGGS；show 见 SHOWS；name 可重命名
//   filters: { [列号]: 排除的值[] },
//   conds: { [列号]: { op, a, b } },         条件筛选（文本、数字、日期）
//   fieldOpts: { [列号]: { sort: { by: "label"|"value", order: "asc"|"desc" }, importedOrder: [标签...], date: "year"|"quarter"|"month"|"yearMonth"|"day", num: { start, end, step }, groups: [{ name, items }] } },
//   calc: [{ name, formula, mode: "sum"|"custom" }],   计算字段
//   display: { rowTotal, colTotal, subtotal, colSubtotal, repeat, stacked, repeatCols, valuesOnRows },
//   at: "A1"
// }

import { calculatedExpressionError, evaluateWorkbook, formatRange, indexToCol, isFormulaCell, parseRange, parseRef, refName } from "./formula.js";
import { formatCell, serialToDate } from "./format.js";
import { matchesCriteria, prepareCondition } from "./filter.js";
import { EditBudget } from "./editSize.js";
import { MAX_ROWS, MAX_COLS } from "./gridLimits.js";
import { eachPresent } from "./rows.js";
import { groupInterval, pivotColumn, validatePivotGroups } from "./pivotGroups.js";
import { pivotHeaderRows, pivotOffsets } from "./pivotLayout.js";

export const AGGS = {
  sum: "求和",
  counta: "计数",
  distinct: "去重计数",
  count: "数值计数",
  avg: "平均值",
  max: "最大值",
  min: "最小值",
  product: "乘积",
  stdev: "标准偏差",
  stdevp: "总体标准偏差",
  var: "方差",
  varp: "总体方差",
  median: "中位数",
};

export const SHOWS = {
  none: "无计算",
  total: "占总计的百分比",
  row: "占行汇总的百分比",
  col: "占列汇总的百分比",
  parentRow: "父行汇总的百分比",
  parentCol: "父列汇总的百分比",
  index: "指数",
};

const BLANK = "（空白）";
const collator = new Intl.Collator("zh-Hans-CN", { numeric: true });

// 手动顺序没有包含的新成员在界面和 Excel 缓存中必须按同一规则排列。
export function comparePivotLabels(a, b, valueA, valueB) {
  if (a === b) return 0;
  if (a === BLANK || b === BLANK) return a === BLANK ? 1 : -1;
  if (typeof valueA === "number" && typeof valueB === "number" && valueA !== valueB) return valueA - valueB;
  return collator.compare(a, b) || (a < b ? -1 : 1);
}

/** @returns {never} */
function invalid(message) {
  throw Object.assign(new Error(message), { status: 400, code: "bad_request" });
}

function text(v, nf) {
  if (v === null || v === undefined || v === "") return "";
  try {
    return formatCell(v, nf).text;
  } catch {
    return String(v);
  }
}

function aggregate(list, agg) {
  if (!list.length) return null;
  const nums = list.filter((v) => typeof v === "number");
  switch (agg) {
    case "counta":
      return list.filter((v) => v !== null && v !== undefined && v !== "").length;
    case "distinct":
      return new Set(list.filter((v) => v !== null && v !== undefined && v !== "").map(String)).size;
    case "count":
      return nums.length;
    case "avg":
      return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
    case "median": {
      if (!nums.length) return null;
      nums.sort((a, b) => a - b);
      const mid = Math.floor(nums.length / 2);
      return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
    }
    case "max":
      return nums.length ? nums.reduce((a, b) => Math.max(a, b)) : null;
    case "min":
      return nums.length ? nums.reduce((a, b) => Math.min(a, b)) : null;
    case "product":
      return nums.length ? nums.reduce((a, b) => a * b, 1) : null;
    case "stdev":
    case "stdevp":
    case "var":
    case "varp": {
      const divisor = nums.length - (agg.endsWith("p") ? 0 : 1);
      if (divisor <= 0) return null;
      const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
      const variance = nums.reduce((a, b) => a + (b - mean) ** 2, 0) / divisor;
      return agg.startsWith("stdev") ? Math.sqrt(variance) : variance;
    }
    default:
      return nums.reduce((a, b) => a + b, 0);
  }
}

/** 源区域的字段：[{ col, name }] */
export function pivotFields(source, srcSheet, values) {
  const b = parseRange(source.range);
  const out = [];
  for (let c = b.c0; c <= b.c1; c++) {
    const v = values[refName(c, b.r0)];
    out.push({ col: c, name: v === null || v === undefined || v === "" ? `列${c - b.c0 + 1}` : String(v) });
  }
  return out;
}

// 菜单和汇总共用同一批非空记录和分组标签。日期比较按整天算，结束日当天的时间也在范围内。
function sourceRows(pivot, b, values, nfOf, skip) {
  const byRow = new Map();
  eachPresent(values, { ...b, r0: b.r0 + 1 }, (ref, col, row) => {
    const value = values[ref];
    if (value == null || value === "") return;
    if (!byRow.has(row)) byRow.set(row, { row });
    byRow.get(row)[col] = value;
  });
  // 一次建好标签到分组名的索引，避免每一行重新扫描全部分组与元素。
  const labels = new Map();
  for (const [col, field] of Object.entries(pivot.fieldOpts ?? {})) {
    if (!field?.groups?.length) continue;
    const names = new Map();
    for (const group of field.groups) for (const item of group.items) if (!names.has(item)) names.set(item, group.name);
    labels.set(Number(col), names);
  }
  const key = (rec, col, grouped = true) => {
    const raw = pivotColumn(pivot, col);
    return keyFor(rec[raw] ?? null, nfOf(raw), grouped ? pivot.fieldOpts?.[col] : undefined, grouped ? labels.get(col) : undefined);
  };
  const criteria = [];
  for (const [col, items] of Object.entries(pivot.filters ?? {})) {
    if (Number(col) !== skip && items?.length) criteria.push({ col: Number(col), values: new Set(items) });
  }
  for (const [col, cond] of Object.entries(pivot.conds ?? {})) {
    if (Number(col) !== skip && cond?.op) criteria.push({ col: Number(col), cond: prepareCondition(cond) });
  }
  const matches = (rec) => criteria.every((crit) => {
    if (crit.values) return !crit.values.has(key(rec, crit.col).label);
    const v = crit.col < 0 ? key(rec, crit.col).label : rec[crit.col] ?? null;
    return matchesCriteria(v, crit);
  });
  return { byRow, matches, key };
}

/** 快速筛选按分组后的标签去重，元素分组编辑器则需要原始标签。 */
export function pivotFilterOptions(pivot, sheet, values, col, grouped = true) {
  const b = parseRange(pivot.source.range);
  const nfOf = (c) => sheet.styles?.[refName(c, b.r0 + 1)]?.nf;
  const { byRow, matches, key } = sourceRows(pivot, b, values, nfOf, col);
  const counts = new Map();
  for (const rec of byRow.values()) {
    const label = key(rec, col, grouped).label;
    counts.set(label, (counts.get(label) ?? 0) + Number(!grouped || matches(rec)));
  }
  const items = [], unavailable = [];
  for (const [label, count] of counts) {
    if (count) items.push([label, count]);
    else unavailable.push(label);
  }
  items.sort(([a], [b]) => collator.compare(a, b));
  return { items, unavailable };
}

/** 字段值 -> 分组后的标签和排序键（日期分组、数值区间分组、元素分组） */
function keyFor(v, nf, opt, labels) {
  if (opt?.date && typeof v === "number") {
    const d = serialToDate(v);
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    switch (opt.date) {
      case "year": return { label: `${y}年`, sort: y };
      case "quarter": return { label: `${y}年第${Math.ceil(m / 3)}季度`, sort: y * 10 + Math.ceil(m / 3) };
      case "month": return { label: `${m}月`, sort: m };
      case "yearMonth": return { label: `${y}年${m}月`, sort: y * 100 + m };
      default: return { label: `${y}/${m}/${d.getUTCDate()}`, sort: Math.floor(v) };
    }
  }
  if (opt?.num && typeof v === "number") return groupInterval(v, opt.num, opt.sourceCol !== undefined);
  const t = text(v, nf) || BLANK;
  if (labels?.has(t)) return { label: labels.get(t), sort: null };
  return { label: t, sort: typeof v === "number" ? v : null };
}

/** 识别单引号字段名（两个单引号表示名字里的撇号），保留双引号内的文字。 */
export function calculationParts(formula) {
  const text = String(formula ?? "").trim();
  const parts = [];
  let pos = 0;
  for (const token of text.matchAll(/"(?:[^"]|"")*"|'(?:[^']|'')*'|['"]/g)) {
    const [raw] = token;
    if (raw.length === 1) invalid("公式中的引号未闭合");
    if (raw[0] === '"') continue;
    parts.push(text.slice(pos, token.index), { name: raw.slice(1, -1).replaceAll("''", "'") });
    pos = token.index + raw.length;
  }
  parts.push(text.slice(pos));
  if (!text.startsWith("=")) parts.unshift("=");
  return parts;
}

export function calculationPlan(calc, fields) {
  const parts = calculationParts(calc.formula);
  const columns = [];
  const positions = new Map();
  for (const part of parts) {
    if (typeof part === "string" || positions.has(part.name)) continue;
    const hits = fields.filter((f) => f.name === part.name);
    if (!hits.length) invalid(`源数据中找不到「${part.name}」，请重新选择字段`);
    if (hits.length > 1) invalid(`源数据中有多个「${part.name}」，请先修改重复的列标题`);
    positions.set(part.name, indexToCol(columns.length));
    columns.push(hits[0].col);
  }
  const error = calculatedExpressionError(parts.map((p) => typeof p === "string" ? p : "(0)").join(""));
  if (error) invalid(error);
  if (!columns.length) invalid("请在公式中引用至少一个源数据字段");
  const custom = calc.mode === "custom";
  const expression = (length) => parts.map((part) => {
    if (typeof part === "string") return part;
    const label = positions.get(part.name);
    return custom ? `${label}1:${label}${length}` : `${label}1`;
  }).join("");
  return { columns, expression, custom };
}

function calcValue(plan, recs) {
  const cells = {};
  const styles = {};
  plan.columns.forEach((col, i) => {
    const letter = indexToCol(i);
    if (!plan.custom) {
      cells[letter + "1"] = recs.reduce((sum, rec) => sum + (typeof rec[col] === "number" ? rec[col] : 0), 0);
      return;
    }
    recs.forEach((rec, r) => {
      const v = rec[col];
      const key = letter + (r + 1);
      if (v !== null && v !== undefined) cells[key] = v;
      if (isFormulaCell(v)) styles[key] = { quotePrefix: true };
    });
  });
  const result = refName(plan.columns.length, 0);
  cells[result] = plan.expression(recs.length);
  try {
    const v = evaluateWorkbook([{ name: "S", cells, styles }]).values.S?.[result];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * 计算透视结果。返回 { cells, styles, rows, cols }（相对 A1 的绝对单元格）。
 */
export function computePivot(pivot, srcSheet, values, expectedHeaders = undefined) {
  return buildPivot(pivot, srcSheet, values, expectedHeaders);
}

function buildPivot(pivot, srcSheet, values, expectedHeaders, inspect = undefined) {
  if (!/^\$?[a-z]{1,3}\$?[1-9]\d{0,5}(:\$?[a-z]{1,3}\$?[1-9]\d{0,5})?$/i.test(pivot.source?.range)) invalid("数据透视表源范围不正确");
  const b = parseRange(pivot.source.range);
  if (b.c1 >= MAX_COLS || b.r1 >= MAX_ROWS) invalid("数据透视表源范围超出工作表上限");
  const fields = pivotFields(pivot.source, srcSheet, values);
  // 更换数据源与正式写入之间可能有协作者插入、移动或重命名列。不能把旧的对应关系套到新列上。
  if (expectedHeaders !== undefined && (!Array.isArray(expectedHeaders) || fields.length !== expectedHeaders.length ||
      fields.some((f, i) => f.name !== expectedHeaders[i]))) invalid("数据源列标题已变化，请重新匹配字段");
  const calcs = pivot.calc ?? [];
  const name = (c) => c < 0 ? pivot.fieldOpts[c].name :
    typeof c === "string" && c.startsWith("calc:") ? c.slice(5) : fields.find((f) => f.col === c)?.name ?? `列${Number(c) + 1}`;
  const nfOf = (c) => srcSheet.styles?.[refName(c, b.r0 + 1)]?.nf;
  const at = pivot.at ? parseRef(pivot.at) : { col: 0, row: 0 };
  const rowsF = pivot.rows ?? [];
  const colsF = pivot.cols ?? [];
  const valsF = pivot.values ?? [];
  const fo = pivot.fieldOpts ?? {};
  const disp = { rowTotal: true, colTotal: true, subtotal: false, repeat: false, ...(pivot.display ?? {}) };
  if (at.col >= MAX_COLS || at.row >= MAX_ROWS) invalid("数据透视表位置超出工作表上限");
  if (![rowsF, colsF, valsF, calcs].every(Array.isArray)) invalid("数据透视表字段不正确");
  const sourceColumn = (col) => Number.isInteger(col) && col >= b.c0 && col <= b.c1;
  validatePivotGroups(pivot, sourceColumn);
  const dimension = (col) => Number.isInteger(col) && sourceColumn(pivotColumn(pivot, col));
  const criteriaCols = Object.keys({ ...pivot.filters, ...pivot.conds }).map(Number);
  if (![...rowsF, ...colsF, ...criteriaCols].every(dimension) ||
      valsF.some((v) => !sourceColumn(v?.col) && !calcs.some((f) => "calc:" + f.name === v?.col))) {
    invalid("有透视字段超出数据源范围，请先移除相关字段");
  }
  if (valsF.some((v) => (v.agg != null && !Object.hasOwn(AGGS, v.agg)) || (v.show != null && !Object.hasOwn(SHOWS, v.show)))) {
    invalid("不支持的汇总方式或显示方式");
  }
  if (!valsF.length) {
    const ref = refName(at.col, at.row);
    const hint = rowsF.length || colsF.length ? "请在「值」中添加要汇总的字段" : "在右侧选择行、列和值字段，生成数据透视表";
    return { cells: { [ref]: hint }, styles: { [ref]: { fc: "#8f959e" } }, rows: 1, cols: 1 };
  }

  // 保留源行顺序和数组公式展开的行，不为整张空白区域建立矩阵。
  const { byRow, matches, key: dimensionKey } = sourceRows(pivot, b, values, nfOf);

  // 每组只计算一次标签和排序键。null 表示该方向的全部记录。
  const rowGroups = new Map();
  const colGroups = new Map();
  // Excel 可用数字或布尔值存储字段标签。分组和筛选仍使用统一的显示文本。
  const nativeLabels = disp.typedLabels || disp.emptyLabel ? new WeakMap() : null;
  const labelAt = (key, i) => nativeLabels?.get(key)?.[i] ?? key[i];
  const group = (rec, cols, groups) => {
    if (!cols.length) return null;
    const parts = cols.map((c) => dimensionKey(rec, c));
    const key = parts.map((part) => part.label);
    const id = JSON.stringify(key);
    let entry = groups.get(id);
    if (!entry) {
      entry = { key, sort: parts.map((part) => part.sort) };
      if (nativeLabels) nativeLabels.set(key, cols.map((c, i) => {
        const v = rec[c];
        if (c < 0 || fo[c]?.groups || fo[c]?.date || fo[c]?.num) return;
        if (v == null && key[i] === BLANK && typeof disp.emptyLabel === "string") return disp.emptyLabel;
        if (disp.typedLabels && (Number.isFinite(v) && String(v) === key[i] ||
            typeof v === "boolean" && String(v).toUpperCase() === key[i])) return v;
      }));
      groups.set(id, entry);
    }
    return entry.key;
  };
  const buckets = new Map();
  const bucketBudget = new EditBudget("透视表分组");
  const add = (rec, rk, ck) => {
    bucketBudget.add(1, 8);
    const id = JSON.stringify([rk, ck]);
    let bucket = buckets.get(id);
    if (!bucket) buckets.set(id, bucket = []);
    bucket.push(rec);
  };
  const byValue = (col) => fo[col]?.sort?.by === "value";
  const parentRows = valsF.some((v) => v.show === "parentRow");
  const parentCols = valsF.some((v) => v.show === "parentCol");
  const prefixes = (key, subtotals, parent) => {
    if (!key) return [null];
    const result = [key, null];
    if (subtotals || parent) {
      for (let i = key.length - 1; i > 0 && (subtotals || i === key.length - 1); i--) result.push(key.slice(0, i));
    }
    return result;
  };
  for (const r of [...byRow.keys()].sort((a, b) => a - b)) {
    const rec = byRow.get(r);
    if (!matches(rec)) continue;
    const rk = group(rec, rowsF, rowGroups);
    const ck = group(rec, colsF, colGroups);
    // 从明细计算父项，不能用子项之和代替中位数、去重计数或计算字段。
    const rowKeys = prefixes(rk, disp.subtotal, parentRows);
    const colKeys = prefixes(ck, disp.colSubtotal, parentCols);
    for (const row of rowKeys) for (const col of colKeys) add(rec, row, col);
    for (let i = 1; i < rowsF.length; i++) {
      if (!byValue(rowsF[i - 1]) || disp.subtotal || (parentRows && i === rowsF.length - 1)) continue;
      const parent = rk.slice(0, i);
      add(rec, parent, null);
      if (ck && fo[rowsF[i - 1]]?.sort?.group === ck.join(" / ")) add(rec, parent, ck);
    }
    for (let i = 1; i < colsF.length; i++) {
      if (byValue(colsF[i - 1]) && !disp.colSubtotal && !(parentCols && i === colsF.length - 1)) add(rec, null, ck.slice(0, i));
    }
  }
  const vfn = (v) => (v.col !== undefined && String(v.col).startsWith("calc:") ? calcs.find((c) => c.name === String(v.col).slice(5)) : null);
  const plans = new Map();
  for (const v of valsF) {
    const field = vfn(v);
    if (field && !plans.has(field)) plans.set(field, calculationPlan(field, fields));
  }
  // 同一值字段的分母和排序依据可复用，避免每输出一个百分比都重新遍历整张源表。
  const totals = new Map(valsF.map((v) => [v, new Map()]));
  const aggRaw = (rk, ck, v, sorting = false) => {
    const recs = buckets.get(JSON.stringify([rk, ck]));
    if (!recs) return null;
    const cache = sorting || !rk || !ck || rk.length < rowsF.length || ck.length < colsF.length ? totals.get(v) : null;
    if (cache?.has(recs)) return cache.get(recs);
    const calc = vfn(v);
    const value = calc ? calcValue(plans.get(calc), recs) : aggregate(recs.map((rec) => rec[v.col]), v.agg);
    cache?.set(recs, value);
    return value;
  };

  const columnByName = new Map();
  for (const { key } of colGroups.values()) columnByName.set(key.join(" / "), key);
  // 保留导入的手动排列。新标签排在原成员之后，显式的字段或值排序优先。
  const imported = new Map();
  for (const col of new Set([...rowsF, ...colsF])) {
    const field = fo[col];
    if (!field?.sort && field?.importedOrder?.length)
      imported.set(col, new Map(field.importedOrder.map((label, i) => [label, i])));
  }
  const collect = (cols, groups, axis) => {
    if (!cols.length) return [{ key: [] }];
    const list = [...groups.values()];
    list.sort((x, y) => {
      for (let i = 0; i < cols.length; i++) {
        const a = x.key[i], b = y.key[i];
        if (a === b) continue;
        const opt = fo[cols[i]]?.sort;
        const order = imported.get(cols[i]);
        let d = order ? (order.get(a) ?? order.size) - (order.get(b) ?? order.size) : 0;
        if (opt?.by === "value") {
          const measure = valsF[opt.valueIndex] ?? valsF[0];
          // 指定列被筛掉时回退到当前总计，不让排序跟着列位置改变。
          const group = columnByName.get(opt.group) ?? null;
          const value = (prefix) => axis === "row"
            ? aggRaw(prefix, group, measure, true) : aggRaw(null, prefix, measure, true);
          d = (value(x.key.slice(0, i + 1)) ?? -Infinity) - (value(y.key.slice(0, i + 1)) ?? -Infinity);
        }
        // 不同父级即使总额相同，也得先按父级标签排好，不能让子级交错、反复插入小计。
        if (!d) d = comparePivotLabels(a, b, x.sort[i], y.sort[i]);
        return opt?.order === "desc" ? -d : d;
      }
      return 0;
    });
    return list;
  };
  function axisKeys(cols, groups, axis, subtotal, total) {
    if (!cols.length) return [null];
    const leaves = collect(cols, groups, axis);
    const result = [];
    for (const [index, { key }] of leaves.entries()) {
      result.push(key);
      if (!subtotal) continue;
      const next = leaves[index + 1]?.key;
      let common = 0;
      while (next && next[common] === key[common] && common < key.length) common++;
      for (let n = cols.length - 1; n > common; n--) result.push(key.slice(0, n));
    }
    if (total) result.push(null);
    return result;
  }
  const rowKeys = axisKeys(rowsF, rowGroups, "row", disp.subtotal, disp.rowTotal);
  const colKeys = axisKeys(colsF, colGroups, "col", disp.colSubtotal, disp.colTotal);

  const budget = new EditBudget("数据透视表");
  const cells = {};
  const styles = {};
  const HEAD = { b: true, bg: "#e1eaff" };
  const TOTAL = { b: true, bg: "#f5f6f7" };
  const SUB = { b: true, bg: "#fafafa" };
  const put = (c, r, v, st) => {
    if (at.row + r >= MAX_ROWS || at.col + c >= MAX_COLS) invalid("数据透视表结果超出工作表上限，请缩小数据源或调整放置位置");
    const ref = refName(at.col + c, at.row + r);
    const present = v !== null && v !== undefined && v !== "";
    if (isFormulaCell(v)) st = { ...st, quotePrefix: true };
    budget.cell(ref, present ? v : undefined, st);
    if (present) cells[ref] = v;
    if (st) styles[ref] = st;
  };
  const valLabel = (v) => v.name || (vfn(v) ? name(v.col) : `${AGGS[v.agg] ?? "求和"}项:${name(v.col)}`);
  // 没有源格式时用常规格式（整数不带小数点）
  const valNf = (v) => {
    if (v.show === "index") return "0.00";
    if (v.show && v.show !== "none") return "0.00%";
    if (vfn(v)) return undefined;
    if (["count", "counta", "distinct"].includes(v.agg)) return "0";
    const nf = nfOf(v.col);
    return nf && !/[yd]/i.test(nf) ? nf : undefined;
  };

  const parent = (key) => key?.length > 1 ? key.slice(0, -1) : null;
  const shown = (rk, ck, v) => {
    const raw = aggRaw(rk, ck, v);
    if (raw === null || !v.show || v.show === "none") return raw;
    if (v.show === "index") {
      const grand = aggRaw(null, null, v);
      const divisor = aggRaw(rk, null, v) * aggRaw(null, ck, v);
      return grand !== null && divisor ? raw * grand / divisor : null;
    }
    const base = v.show === "parentRow" ? aggRaw(parent(rk), ck, v)
      : v.show === "parentCol" ? aggRaw(rk, parent(ck), v)
      : v.show === "row" ? aggRaw(rk, null, v)
      : v.show === "col" ? aggRaw(null, ck, v) : aggRaw(null, null, v);
    return base ? raw / base : null;
  };

  const { first, vertical, colStep, rowStep, colHeader } = pivotOffsets(pivot);
  const totalLabel = typeof disp.totalLabel === "string" && disp.totalLabel || "总计";
  const headerRows = pivotHeaderRows(pivot);
  const width = first + colStep * colKeys.length;
  const height = headerRows + rowStep * rowKeys.length;
  if (at.col + width > MAX_COLS || at.row + height > MAX_ROWS) invalid("数据透视表结果超出工作表上限，请减少行列字段或调整放置位置");
  budget.check(width * height);
  if (colsF.length) {
    for (let level = 0; level < headerRows - 1; level++) {
      const label = level === 0 && !vertical ? (valsF.length > 1 ? "值" : valLabel(valsF[0])) : null;
      for (let i = 0; i < first; i++) put(i, level, i === 0 ? label : null, HEAD);
    }
  }
  rowsF.forEach((c, i) => put(i, headerRows - 1, name(c), HEAD));
  if (vertical) put(first - 1, headerRows - 1, typeof disp.valueLabel === "string" ? disp.valueLabel : "值", HEAD);
  else if (!rowsF.length) put(0, headerRows - 1, "", HEAD);

  const writeLabels = (key, prev, count, repeat, draw) => {
    if (!key) {
      for (let i = 0; i < count; i++) draw(i, i === 0 ? totalLabel : null, TOTAL);
    } else if (key.length < count) {
      const index = key.length - 1;
      for (let i = index; i < count; i++) draw(i, i === index ? `${key[i]} 汇总` : null, SUB);
    } else {
      let same = !repeat && !!prev;
      key.forEach((k, i) => {
        same = same && prev[i] === k;
        draw(i, same ? null : labelAt(key, i));
      });
    }
  };

  let prevCol;
  let col = first;
  for (const ck of colKeys) {
    for (let index = 0; index < colStep; index++) {
      if (headerRows > 2) {
        writeLabels(ck, prevCol, colsF.length, disp.repeatCols, (i, label, style) => put(col, i, label, style ?? HEAD));
      } else if (colsF.length) {
        if (colHeader && col === first) put(col, 0, name(colsF[0]), HEAD);
        put(col, colHeader, ck ? (ck.length === 1 ? labelAt(ck, 0) : ck.join(" / ")) : totalLabel, HEAD);
      }
      if (!vertical && !colHeader) put(col, headerRows - 1, valLabel(valsF[index]), HEAD);
      col++;
      if (ck?.length === colsF.length) prevCol = ck;
    }
  }

  let row = headerRows, prevRow;
  for (const rk of rowKeys) {
    const rowStyle = !rk && rowsF.length ? TOTAL : rk && rk.length < rowsF.length ? SUB : undefined;
    for (let offset = 0; offset < rowStep; offset++) {
      if (!vertical || rowsF.length) {
        const rowFields = Math.max(1, rowsF.length);
        if (!rk && vertical && typeof disp.totalPrefix === "string") {
          put(0, row, disp.totalPrefix + valLabel(valsF[offset]), TOTAL);
        } else if (!offset || (disp.repeat && rk?.length === rowsF.length)) {
          writeLabels(rk, prevRow, rowFields, disp.repeat, (i, label, style) => put(i, row, label, style));
        } else if (rowStyle) {
          for (let i = 0; i < rowFields; i++) put(i, row, null, rowStyle);
        }
      }
      if (vertical && (rk || !rowsF.length || typeof disp.totalPrefix !== "string")) put(first - 1, row, valLabel(valsF[offset]), rowStyle);
      let c = first;
      for (const ck of colKeys) {
        const style = rowStyle ?? (!ck && colsF.length ? { b: true } : ck && ck.length < colsF.length ? SUB : undefined);
        for (let index = 0; index < colStep; index++) {
          const v = valsF[vertical ? offset : index];
          const value = shown(rk, ck, v);
          if (inspect && inspect.col === at.col + c && inspect.row === at.row + row) {
            const recs = buckets.get(JSON.stringify([rk, ck])) ?? [];
            inspect.detail = { rowLabels: rk ?? [], colLabels: ck ?? [], measure: valLabel(v), value, rows: recs.map((rec) => rec.row) };
          }
          put(c++, row, value, clean({ ...style, nf: valNf(v) }));
        }
      }
      row++;
    }
    prevRow = rk;
  }
  return { cells, styles, rows: height, cols: width };
}

function clean(st) {
  if (st.nf === undefined) delete st.nf;
  return Object.keys(st).length ? st : undefined;
}

export function pivotOutputRange(pivot, out) {
  const at = pivot.at ? parseRef(pivot.at) : { col: 0, row: 0 };
  return formatRange({ c0: at.col, r0: at.row, c1: at.col + Math.max(1, out.cols) - 1, r1: at.row + Math.max(1, out.rows) - 1 });
}

export function pivotAt(sheet, col, row) {
  const list = sheet.pivot ? [sheet.pivot] : sheet.pivots ?? [];
  return list.find((pivot) => {
    if (!pivot.out) return false;
    const b = parseRange(pivot.out);
    return col >= b.c0 && col <= b.c1 && row >= b.r0 && row <= b.r1;
  });
}

export function pivotValueAt(sheet, col, row) {
  const pivot = pivotAt(sheet, col, row);
  if (!pivot?.values?.length) return;
  const b = parseRange(pivot.out);
  if (col >= b.c0 + pivotOffsets(pivot).first && row >= b.r0 + pivotHeaderRows(pivot)) return pivot;
}

export function pivotChanged(sheet, pivot, out) {
  if (!pivot.out || pivotOutputRange(pivot, out) !== pivot.out ||
      Object.entries(out.cells).some(([k, v]) => sheet.cells[k] !== v)) return true;
  let changed = false;
  eachPresent(sheet.cells, parseRange(pivot.out), (ref) => { if (!(ref in out.cells)) changed = true; });
  return changed;
}

// 只按需取一个汇总格的来源，不把明细、行号或额外元数据写进工作簿。
export function pivotDetail(sheet, pivot, source, values, ref) {
  if (!source || source.hidden || source.id !== pivot.source.sheet) invalid("数据源不可用，请检查源工作表");
  /** @type {{col: number, row: number, detail?: {rowLabels: string[], colLabels: string[], measure: string, value: number | null, rows: number[]}}} */
  const inspect = parseRef(ref);
  const out = buildPivot(pivot, source, values, undefined, inspect);
  if (pivotChanged(sheet, pivot, out)) invalid("数据透视表与源数据不一致，请刷新后再查看明细");
  if (!inspect.detail) invalid("请选择数据透视表中的汇总值");
  return inspect.detail;
}
