import { ui, sheetError } from "./i18n";
import { EditBudget } from "../shared/editSize.js";
import { formatCell, parseInput } from "../shared/format.js";
import { isFormulaCell, parseRange, refName } from "../shared/formula.js";
import { MAX_COLS, checkValidation, validationAt } from "../shared/model.js";
import { eachPresent } from "../shared/rows.js";
import type { Raw, Rect, Sheet, Value } from "./types";

export const SEPARATORS = [
  [",", ui("逗号")], ["，", ui("中文逗号")], [";", ui("分号")], ["；", ui("中文分号")],
  [" ", ui("空格")], ["\t", ui("制表符")], ["|", ui("竖线")], ["、", ui("顿号")],
  ["/", ui("斜杠")], ["-", ui("短横线")], ["\n", ui("换行符")],
] as const;
export const SPLIT_TYPES = { auto: ui("常规"), text: ui("纯文本"), number: ui("数字"), date: ui("日期"), skip: ui("不导入此列") };
export type SplitType = keyof typeof SPLIT_TYPES;

export function guessSeparator(values: Record<string, Value>, area: Rect, hidden: Set<number>) {
  if (area.c0 !== area.c1) return "";
  const seen = new Map<string, number>();
  let sampled = 0;
  for (let r = area.r0; r <= area.r1 && sampled < 100; r++) {
    if (hidden.has(r)) continue;
    const text = values[refName(area.c0, r)];
    if (!text || typeof text !== "string") continue;
    sampled++;
    for (const [sep] of SEPARATORS) if (text.includes(sep)) seen.set(sep, (seen.get(sep) ?? 0) + 1);
  }
  return [...seen].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

// 字面分隔符支持多字符，双引号包裹的内容可以含分隔符和转义引号。
export function splitFields(text: string, sep: string, collapse: boolean) {
  if (!sep) throw new Error(ui("请输入分隔符"));
  const fields: string[] = [];
  let quoted = false, previous = false, field = "";
  for (let i = 0; i < text.length;) {
    if (!quoted && text.startsWith(sep, i)) {
      if (!previous || !collapse) fields.push(field.trim());
      if (fields.length >= MAX_COLS) throw new Error(ui("分列结果超过工作表列数上限，请调整分隔符"));
      previous = true;
      field = "";
      i += sep.length;
      continue;
    }
    previous = false;
    if (text[i] === '"' && (quoted || !field.trim())) {
      if (quoted && text[i + 1] === '"') { field += '"'; i += 2; continue; }
      quoted = !quoted;
      i++;
    } else field += text[i++];
  }
  if (quoted) throw new Error(ui("存在未闭合的双引号，请检查源数据"));
  fields.push(field.trim());
  return fields;
}

function converted(text: string, type: SplitType = "auto") {
  // 分列是从已有数据中提取文字，不应把等号字段当作新公式执行。
  if (type === "text" || text.startsWith("=") || (type === "auto" && /^0\d+$/.test(text))) {
    return { value: text || null, nf: "@" };
  }
  const { value, nf } = parseInput(text);
  if (typeof value === "string" && value.startsWith("=")) return { value, nf: "@" };
  if (typeof value === "number" && !Number.isFinite(value)) return { value: text, nf: "@" };
  if (type === "date") return { value, nf: "yyyy-mm-dd" };
  if (type === "number") return { value, nf: "0.00" };
  return { value: value ?? null, nf: nf ?? null };
}

export type SplitPlan = {
  cells: Record<string, Raw | null>;
  styles: Record<string, { nf?: string | null; runs?: null }>;
  preview: { row: number; fields: string[] }[];
  fields: number;
  width: number;
  rows: number;
  overwrites: number;
  formulas: number;
  error?: string;
};

export function planSplit(sheet: Sheet, values: Record<string, Value>, area: Rect, hidden: Set<number>,
  sep: string, collapse: boolean, types: Record<number, SplitType>, spills?: Map<string, string>): SplitPlan {
  const plan: SplitPlan = { cells: {}, styles: {}, preview: [], fields: 0, width: 0, rows: 0, overwrites: 0, formulas: 0 };
  const budget = new EditBudget(ui("分列"));
  const fail = (error: string) => ({ ...plan, error });
  if (!sep) return fail(ui("请输入分隔符"));
  if (area.c0 !== area.c1) return fail(ui("请选择单列数据"));
  try {
    for (let r = area.r0; r <= area.r1; r++) {
      if (hidden.has(r)) continue;
      const source = refName(area.c0, r), value = values[source];
      if (typeof value !== "string" || !value.includes(sep)) continue;
      const fields = splitFields(value, sep, collapse);
      if (fields.length < 2) continue;
      plan.fields = Math.max(plan.fields, fields.length);
      const preview: string[] = [];
      const sample = plan.preview.length < 12;
      let width = 0;
      for (const [i, text] of fields.entries()) {
        if (types[i] === "skip") {
          if (sample) preview.push(text);
          continue;
        }
        const c = area.c0 + width++;
        const { value: next, nf } = converted(text, types[i]);
        if (sample) preview.push(formatCell(next, nf).text);
        if (c >= MAX_COLS) { plan.error = ui("结果超出工作表范围，请减少导入列"); continue; }
        const ref = refName(c, r);
        if (sheet.validations.length) {
          const rule = validationAt(sheet, c, r)?.rule;
          if (rule?.strict && !checkValidation(rule, next)) plan.error ??= ui("{0} 不符合数据验证要求", ref);
        }
        if (c > area.c0 && sheet.cells[ref] !== undefined) plan.overwrites++;
        const current = sheet.styles[ref];
        plan.cells[ref] = next;
        if ((current?.nf ?? null) !== nf || current?.runs) plan.styles[ref] = { nf, ...(current?.runs && { runs: null }) };
        budget.cell(ref, next, plan.styles[ref]);
      }
      if (sample) plan.preview.push({ row: r, fields: preview });
      if (width) {
        plan.rows++;
        plan.width = Math.max(plan.width, width);
        if (isFormulaCell(sheet.cells[source], sheet.styles[source])) plan.formulas++;
      }
    }
    if (!plan.fields) return fail(ui("没有找到可分列的内容，请调整分隔符或范围"));
    if (!plan.width) return fail(ui("请至少保留一列数据"));
    const check = (range: string, reason: string) => {
      const b = parseRange(range);
      if (b.c1 < area.c0 || b.c0 >= area.c0 + plan.width || b.r1 < area.r0 || b.r0 > area.r1) return;
      eachPresent(plan.cells, b, () => { plan.error ??= reason; });
    };
    for (const m of sheet.merges) check(m, ui("结果与合并单元格重叠，请先取消合并"));
    spills?.forEach((end, start) => { if (start !== end) check(start + ":" + end, ui("分列范围包含数组结果，请调整范围")); });
    return plan;
  } catch (error) {
    return fail(error instanceof Error ? sheetError(error.message) : ui("无法分列"));
  }
}
