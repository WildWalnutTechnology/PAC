import { ui } from "./i18n";
import { remapPivotSource } from "../shared/dimensions.js";
import { formatRange, indexToCol, parseRange } from "../shared/formula.js";
import { calculationParts, calculationPlan } from "../shared/pivot.js";
import { pivotColumn } from "../shared/pivotGroups.js";
import type { Pivot, Rect } from "./types";

export type Field = { col: number; name: string };
export type Input = { key: string; col?: number; name?: string; label: string };
export type Mapping = Record<string, number | undefined>;

function unique(fields: Field[], name?: string) {
  if (!name) return;
  const hits = fields.filter((field) => field.name === name);
  return hits.length === 1 ? hits[0].col : undefined;
}

// 分组按底层源列匹配，计算字段则解析字段引用，保留双引号内的文字常量。
export function pivotInputs(pivot: Pivot, fields: Field[]): Input[] {
  const used = new Set<number>();
  for (const col of [...pivot.rows, ...pivot.cols, ...Object.keys({ ...pivot.filters, ...pivot.conds }).map(Number)]) {
    used.add(pivotColumn(pivot, col));
  }
  for (const v of pivot.values) if (typeof v.col === "number") used.add(v.col);
  const unknown = new Set<string>();
  for (const calc of pivot.calc ?? []) {
    for (const part of calculationParts(calc.formula)) {
      if (typeof part === "string") continue;
      const col = unique(fields, part.name);
      if (col === undefined) unknown.add(part.name);
      else used.add(col);
    }
  }
  const inputs: Input[] = [...used].sort((a, b) => a - b).map((col) => {
    const name = fields.find((f) => f.col === col)?.name;
    return { key: String(col), col, name, label: name ? indexToCol(col) + " · " + name : ui("原 {0} 列", indexToCol(col)) };
  });
  for (const name of unknown) inputs.push({ key: "ref:" + name, name, label: ui("公式 · {0}", name) });
  return inputs;
}

export function suggestFields(pivot: Pivot, inputs: Input[], next: Field[], inOrder: boolean): Mapping {
  const start = parseRange(pivot.source.range).c0;
  return Object.fromEntries(inputs.map(({ key, col, name }) => [key,
    inOrder && col !== undefined ? next[col - start]?.col : unique(next, name),
  ]));
}

export function matchPivotSource(pivot: Pivot, inputs: Input[], next: Field[], mapping: Mapping, sheet: string, area: Rect): Pivot {
  const assigned = new Set<number>();
  const names = new Map<string, string>();
  for (const { key, label, col, name } of inputs) {
    const field = next.find((item) => item.col === mapping[key]);
    if (!field) throw new Error(ui("请选择「{0}」对应的新列", label));
    if (col !== undefined) {
      if (assigned.has(field.col)) throw new Error(ui("不同源列不能同时对应「{0}」", field.name));
      assigned.add(field.col);
    }
    if (name) names.set(name, field.name);
  }
  // 已从区域移除的字段可能只留有旧排序偏好，不让它们占用新表中的列。
  const fieldOpts = Object.fromEntries(Object.entries(pivot.fieldOpts ?? {}).filter(([col]) => +col < 0 || mapping[col] !== undefined));
  const result = remapPivotSource({ ...pivot, fieldOpts }, formatRange(area), (col: number) => {
    if (mapping[col] === undefined) throw new Error(ui("还有字段未匹配"));
    return mapping[col];
  });
  result.source.sheet = sheet;
  if (pivot.calc) result.calc = pivot.calc.map((calc) => {
    const formula = calculationParts(calc.formula).map((part) =>
      typeof part === "string" ? part : "'" + (names.get(part.name) ?? part.name).replaceAll("'", "''") + "'").join("");
    const updated = { ...calc, formula };
    calculationPlan(updated, next);
    return updated;
  });
  return result;
}
