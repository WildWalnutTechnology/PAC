// 预览与提交调用同一个转换函数。替换显示文本时，不能把公式、格式化后的数字或只读结果误写成常量。
import { EditBudget, MAX_OPS_BYTES } from "./editSize.js";
import { isFormulaCell, parseRange, refName } from "./formula.js";
import { parseInput } from "./format.js";
import { validationSource } from "./namedRanges.js";
import { checkValidation, listSourceValues, shiftRuns, validationAt } from "./model.js";
import { canEditProtection } from "./protection.js";
import { areaTest } from "./rangeIndex.js";
import { searchText } from "./search.js";

export const hitKey = (m) => m.sheetId + "!" + refName(m.c, m.r);

/** @param {Function} [valuesOf] 获取引用列表所在工作表的当前计算值。 */
export function replacementFor(doc, visitor, sources, pattern, mode, regex, rep, valuesOf) {
  const current = new Map();
  const resolve = (sheet, rule) => {
    if (rule?.kind !== "list" || !rule.source || !valuesOf) return rule;
    const key = sheet.id + "!" + rule.source;
    if (!current.has(key)) {
      const source = validationSource(doc, sheet, rule.source);
      const labels = source ? listSourceValues(source.target, valuesOf(source.target), source.bounds) : [];
      current.set(key, labels.map((value) => ({ value })));
    }
    return { ...rule, options: current.get(key) };
  };
  const re = new RegExp(pattern.source, pattern.flags + "g");
  const access = new Map();
  for (const { sheet } of sources.values()) {
    const locked = !canEditProtection(doc, visitor, sheet.protectSheet);
    const blocked = areaTest((sheet.protected ?? []).filter((p) => !canEditProtection(doc, visitor, p)).map((p) => parseRange(p.range)));
    const result = areaTest((sheet.pivots ?? []).map((p) => parseRange(p.out ?? p.at ?? "A1")));
    access.set(sheet.id, (c, r) => sheet.pivot || result(c, r) ? "透视结果" : locked || blocked(c, r) ? "受保护" : undefined);
  }
  return (m) => {
    const { sheet, values } = sources.get(m.sheetId);
    const ref = refName(m.c, m.r);
    const raw = sheet.cells[ref];
    const st = sheet.styles[ref];
    const reason = access.get(m.sheetId)(m.c, m.r);
    if (reason) return { reason };
    if (raw == null) return { reason: "数组结果" };
    if (st?.img || st?.files?.length) return { reason: "图片或附件" };
    const formula = isFormulaCell(raw, st);
    if (mode === "display" && formula) return { reason: "公式结果" };
    const text = String(raw);
    if (typeof raw === "number" && mode !== "raw" && searchText(sheet, values, ref) !== text)
      return { reason: "格式化数值" };
    if (!pattern.test(text)) return { reason: "仅显示值匹配" };
    let next;
    try {
      let length = text.length;
      next = regex ? text.replace(re, rep) : text.replace(re, (match) => {
        length += rep.length - match.length;
        if (length > MAX_OPS_BYTES) throw new RangeError();
        return rep;
      });
    } catch {
      return { reason: "替换内容过长", invalid: true };
    }
    if (next === text) return { reason: "内容相同" };
    // 不把文本编号、日期形状的标签或等号开头的原文重新推断为数字、日期或公式。
    const unparsed = (typeof raw === "string" && !formula) || st?.nf === "@" || st?.quotePrefix;
    const value = unparsed ? next || null : parseInput(next).value ?? null;
    const keepFormula = formula && isFormulaCell(value);
    if (value === raw && !st?.quotePrefix) return { reason: "内容相同" };
    const rule = validationAt(sheet, m.c, m.r)?.rule;
    if (rule?.strict && !keepFormula && !checkValidation(resolve(sheet, rule), value))
      return { next, invalid: true, reason: "不符合数据验证要求" };
    const patch = {};
    // 替换普通文本不执行新公式，仍可继续把等号开头的内容当作原文查找、编辑和导出。
    if (!keepFormula && st?.nf !== "@" && isFormulaCell(value)) patch.quotePrefix = true;
    if (st?.runs?.length) patch.runs = typeof value === "string" && !keepFormula ? shiftRuns(st.runs, text, value) : [];
    return { next, value, patch: Object.keys(patch).length ? patch : undefined };
  };
}

export function replacementPlan(matches, change, exclude) {
  const bySheet = new Map();
  const budget = new EditBudget("替换");
  let count = 0, skipped = 0, excluded = 0;
  for (const [index, hit] of matches.entries()) {
    if (exclude.has(hitKey(hit))) { excluded++; continue; }
    const item = change(hit);
    if (item.invalid) return { error: { index, reason: item.reason } };
    if (item.value === undefined) { skipped++; continue; }
    const ref = refName(hit.c, hit.r);
    budget.cell(ref, item.value, item.patch);
    let target = bySheet.get(hit.sheetId);
    if (!target) {
      target = { cells: {}, styles: {} };
      bySheet.set(hit.sheetId, target);
    }
    target.cells[ref] = item.value;
    if (item.patch) target.styles[ref] = item.patch;
    count++;
  }
  const ops = [...bySheet].map(([sheet, data]) => ({ type: "setCells", sheet, ...data }));
  return { ops, count, skipped, excluded };
}
