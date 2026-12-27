// 下拉选项是标签。保留编号的前导零和百分号，也不要把以等号开头的标签当作公式执行。
import { formatRange, isFormulaCell, parseRange, parseRef } from "../shared/formula.js";
import { checkValidation, literalCell, validationAt } from "../shared/model.js";
import { listSignature } from "../shared/listCatalog.js";
import { areaTest } from "../shared/rangeIndex.js";
import { eachPresent } from "../shared/rows.js";
import type { Raw, Rect, Rule, Sheet, Style, Validation, Value } from "./types";

export { listSignature };

type List = Extract<Rule, { kind: "list" }>;

export function optionValue(label: string | null, style?: Style) {
  if (!label) return null;
  if (style?.nf === "@") return label;
  const n = Number(label);
  return Number.isFinite(n) && String(n) === label ? n : literalCell(label);
}

export function identicalLists(sheet: Sheet, target: Validation) {
  if (target.rule.kind !== "list") return [];
  const key = listSignature(target.rule);
  return sheet.validations.filter((v) => v.rule.kind === "list" &&
    (v.rule === target.rule || listSignature(v.rule) === key));
}

/** 多选改成单选时只处理确实选中了多项的格子。用户公式、无效文本和内部覆盖规则均原样保留。 */
export function firstSelections(
  sheet: Sheet,
  values: Record<string, Value>,
  ranges: string[],
  targets?: Validation[],
) {
  const changes: Record<string, Raw> = {};
  if (!sheet.validations.some(({ rule }) => rule.kind === "list" && rule.multiple)) return changes;
  const ids = targets && new Set(targets.map((v) => v.id));
  const contains = ids ? null : areaTest(ranges.map(parseRange));
  for (const ref in sheet.cells) {
    const raw = sheet.cells[ref];
    if (typeof raw !== "string" || !raw.includes(",")) continue;
    const { col, row } = parseRef(ref);
    if (contains && !contains(col, row)) continue;
    const entry: Validation | null = validationAt(sheet, col, row);
    if (entry?.rule.kind !== "list" || !entry.rule.multiple || (ids && !ids.has(entry.id))) continue;
    const style = sheet.styles[ref];
    const text = String(values[ref] ?? raw);
    if (isFormulaCell(raw, style) && literalCell(text) !== raw) continue;
    if (!text.includes(",") || !checkValidation(entry.rule, text)) continue;
    const first = optionValue(text.split(",", 1)[0].trim(), style);
    if (first != null) changes[ref] = first;
  }
  return changes;
}

/** 只换规则，不重写文本和公式。跳过不在选项中的词、原本就有效的单选值和筛选隐藏行。 */
export function multiSelectionPlan(sheet: Sheet, values: Record<string, Value>, areas: Rect[], hidden: Set<number>) {
  const groups = new Map<string, { rule: List; cols: Map<number, Set<number>> }>();
  const skipped = new Set<string>();
  for (const b of areas) {
    eachPresent(values, b, (ref: string, c: number, r: number) => {
      if (hidden.has(r)) return;
      const value = values[ref];
      if (typeof value !== "string" || !value.includes(",")) return;
      const rule: Rule | undefined = validationAt(sheet, c, r)?.rule;
      if (rule?.kind !== "list" || rule.multiple || checkValidation(rule, value)) return;
      const multi = { ...rule, multiple: true };
      if (rule.options.some((o) => o.value.includes(",")) || !checkValidation(multi, value)) {
        skipped.add(ref);
        return;
      }
      const key = listSignature(rule);
      const group = groups.get(key) ?? { rule: multi, cols: new Map<number, Set<number>>() };
      const rows = group.cols.get(c) ?? new Set<number>();
      rows.add(r);
      group.cols.set(c, rows);
      groups.set(key, group);
    });
  }
  let count = 0;
  const ops = Array.from(groups.values(), ({ rule, cols }) => {
    const ranges: string[] = [];
    for (const [c, rows] of cols) {
      count += rows.size;
      const sorted = Array.from(rows).sort((a, b) => a - b);
      for (let i = 0; i < sorted.length; i++) {
        const r0 = sorted[i];
        while (sorted[i + 1] === sorted[i] + 1) i++;
        ranges.push(formatRange({ c0: c, c1: c, r0, r1: sorted[i] }));
      }
    }
    return { type: "validation", sheet: sheet.id, rule, ranges };
  });
  return { ops, count, skipped: skipped.size };
}
