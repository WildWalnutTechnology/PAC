import type { Sheet } from "./types";
export { literalCell } from "../shared/model.js";

type CellInfo = { literal: boolean; multiline: string[]; usesVisibility: boolean; usesImports: boolean };
const info = new WeakMap<Sheet["cells"], CellInfo>();

// 对原先没有公式或换行符的表，普通输入和清空都不会产生新依赖。
// 只复用无特殊内容的结果，遇到公式、空字符串或多行值仍走完整扫描。
export function reusePlainCells(before: Sheet["cells"], after: Sheet["cells"]) {
  const known = info.get(before);
  if (known?.literal && !known.multiline.length) info.set(after, known);
}

export function plainValues(values: unknown) {
  if (values == null) return true;
  if (typeof values !== "object") return false;
  for (const value of Object.values(values)) {
    if (typeof value === "string" && (!value || value.startsWith("=") || value.includes("\n"))) return false;
  }
  return true;
}

/** 单元格映射按写时复制。计算和自动行高共用一次扫描，改样式、冻结、筛选时可直接复用。 */
export function cellInfo(cells: Sheet["cells"]) {
  const cached = info.get(cells);
  if (cached) return cached;
  const result: CellInfo = { literal: true, multiline: [], usesVisibility: false, usesImports: false };
  for (const ref of Object.keys(cells)) {
    const raw = cells[ref];
    if (raw == null || raw === "") result.literal = false;
    if (typeof raw !== "string") continue;
    if (raw.length > 1 && raw.startsWith("=")) {
      result.literal = false;
      if (/\b(SUBTOTAL|AGGREGATE)\s*\(/i.test(raw)) result.usesVisibility = true;
      if (/\bIMPORTRANGE\s*\(/i.test(raw)) result.usesImports = true;
    }
    if (raw.includes("\n")) result.multiline.push(ref);
  }
  info.set(cells, result);
  return result;
}
