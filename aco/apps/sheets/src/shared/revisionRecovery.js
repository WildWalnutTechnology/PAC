// 局部还原始终按相同工作表 ID 和地址对照。不依赖差异导航中截取的前一万项。
import { evaluateWorkbook, formatRange, isFormulaCell, parseRange } from "./formula.js";
import { checkValidation, listSourceValues, nonVisibleCols, nonVisibleRows, parseSelectionAddress, validationAt } from "./model.js";
import { validationSource } from "./namedRanges.js";
import { canEditProtection } from "./protection.js";
import { areaTest } from "./rangeIndex.js";
import { eachPresent } from "./rows.js";

export function revisionReader(sheets) {
  const ranges = new Map(), cache = new Map();
  let reader;
  const result = evaluateWorkbook(sheets, {
    onRules: (fn) => { reader = fn; },
    onSpill: (id, start, end) => {
      if (!ranges.has(id)) ranges.set(id, new Map());
      ranges.get(id).set(start, end);
    },
  });
  return (sheet) => {
    if (!cache.has(sheet.id)) {
      const values = { ...result.spills[sheet.name], ...result.values[sheet.name] };
      cache.set(sheet.id, { values, spills: ranges.get(sheet.id), reader });
    }
    return cache.get(sheet.id);
  };
}

function limits(sheet, state) {
  const hidden = nonVisibleRows(sheet, state.values, undefined, state.reader);
  const cols = nonVisibleCols(sheet);
  const merged = areaTest((sheet.merges ?? []).map((r) => parseRange(r)));
  const pivot = areaTest((sheet.pivots ?? []).map((p) => parseRange(p.out ?? p.at ?? "A1")));
  const spark = new Set((sheet.sparklines ?? []).map((s) => s.cell));
  const spill = areaTest(Array.from(state.spills ?? [], ([start, end]) => parseRange(start + ":" + end)));
  return (ref, c, r) => {
    if (sheet.pivot || pivot(c, r)) return "透视结果";
    if (spill(c, r) || (sheet.cells[ref] == null && Object.hasOwn(state.values, ref))) return "数组展开区域";
    if (merged(c, r)) return "合并单元格";
    if (spark.has(ref)) return "迷你图";
    const st = sheet.styles[ref];
    if (st?.img || st?.files?.length || st?.remind || st?.link || st?.runs?.length) return "含图片、附件、提醒、链接或富文本";
    if (hidden.has(r) || cols.has(c)) return "已隐藏或筛掉";
  };
}

export function revisionComparison(doc, historical, visitor, currentValues, previousValues) {
  const sheet = doc.sheets.find((s) => s.id === historical?.id);
  if (!sheet || sheet.hidden || historical.hidden) throw new Error("请在两个版本均可见的工作表中选择范围");
  const locked = !canEditProtection(doc, visitor, sheet.protectSheet);
  const blocked = areaTest((sheet.protected ?? []).filter((p) => !canEditProtection(doc, visitor, p)).map((p) => parseRange(p.range)));
  const live = limits(sheet, currentValues(sheet));
  const old = limits(historical, previousValues(historical));
  const sources = new Map();
  const resolve = (rule) => {
    if (rule.kind !== "list" || !rule.source) return rule;
    if (!sources.has(rule.source)) {
      const origin = validationSource(doc, sheet, rule.source);
      const labels = origin ? listSourceValues(origin.target, currentValues(origin.target).values, origin.bounds) : [];
      sources.set(rule.source, labels.map((value) => ({ value })));
    }
    return { ...rule, options: sources.get(rule.source) };
  };
  return (text, { blanks = false, formulas = false } = {}) => {
    const b = parseSelectionAddress(text, sheet);
    if (!b || b.r1 >= Math.min(sheet.rows, historical.rows) || b.c1 >= Math.min(sheet.cols, historical.cols))
      throw new Error("请输入两个版本中都存在的单元格或区域");
    const entries = [];
    const consider = (ref, c, r) => {
      const before = sheet.cells[ref] ?? null, after = historical.cells[ref] ?? null;
      const fromFormula = isFormulaCell(before, sheet.styles[ref]);
      const toFormula = isFormulaCell(after, historical.styles[ref]);
      if (before === after && fromFormula === toFormula) return;
      if (entries.length >= 10000) throw new Error("一次最多核对 10,000 个内容不同的单元格，请缩小范围");
      let reason = locked || blocked(c, r) ? "受保护" : live(ref, c, r) || old(ref, c, r);
      if (!reason && after == null && !blanks) reason = "历史为空白";
      if (!reason && (fromFormula || toFormula) && !formulas) reason = "包含公式";
      if (!reason && toFormula && sheet.styles[ref]?.nf === "@") reason = "当前为纯文本格式";
      if (!reason && toFormula && /\b(?:IMPORT(?:RANGE|HTML|XML|DATA|FEED)|IMAGE|WEBSERVICE)\s*\(/i.test(after))
        reason = "外部数据公式";
      if (!reason && after != null) {
        const rule = validationAt(sheet, c, r)?.rule;
        if (rule?.strict && (toFormula || !checkValidation(resolve(rule), after))) reason = "无法通过当前数据验证";
      }
      const literal = !toFormula && isFormulaCell(after) && sheet.styles[ref]?.nf !== "@";
      entries.push({ ref, c, r, before, after, fromFormula, toFormula, literal, reason });
    };
    eachPresent(historical.cells, b, consider);
    eachPresent(sheet.cells, b, (ref, c, r) => {
      if (!Object.hasOwn(historical.cells, ref)) consider(ref, c, r);
    });
    entries.sort((a, b) => a.r - b.r || a.c - b.c);
    return { sheet: sheet.id, range: formatRange(b), entries };
  };
}

export function revisionEdit(plan, excluded = new Set()) {
  const cells = {}, styles = {};
  for (const item of plan.entries) {
    if (item.reason || excluded.has(item.ref)) continue;
    cells[item.ref] = item.after;
    // 不能把历史里的等号开头文本当作公式执行。其他样式、评论和规则保持当前版本。
    if (item.literal) styles[item.ref] = { quotePrefix: true };
  }
  if (!Object.keys(cells).length) return null;
  return { type: "setCells", sheet: plan.sheet, cells, ...(Object.keys(styles).length ? { styles } : {}) };
}
