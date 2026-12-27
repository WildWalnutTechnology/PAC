import { calendarUnits } from "../shared/fillSeries.js";
import { calendarRange } from "../shared/fill.js";
import type { Rect, Sheet } from "./types";
import type { SheetLayout } from "./layout";

export { computeFill, defaultFillMode } from "../shared/fill.js";
export type FillMode = "series" | "copy" | "format" | "noformat" | keyof typeof calendarUnits;

export function fillModes(sheet: Sheet, src: Rect, hidden: Set<number>): [FillMode, string][] {
  const options: [FillMode, string][] = [["copy", "复制单元格"], ["series", "以序列方式填充"],
    ["format", "仅填充格式"], ["noformat", "不带格式填充"]];
  if (calendarRange(sheet, src, hidden)) options.push(...Object.entries(calendarUnits) as [FillMode, string][]);
  return options;
}

// 双击优先跟随左列，没有左邻数据时再尝试右列和下方已有数据。
export function autoFillEnd(layout: SheetLayout, src: Rect) {
  for (const c of [src.c0 - 1, src.c1 + 1, src.c0]) {
    if (c < 0 || c >= layout.sheet.cols) continue;
    let end = src.r1;
    for (let r = end + 1; r < layout.sheet.rows; r++) {
      if (layout.filterHidden.has(r)) continue;
      if (layout.isEmpty(c, r)) break;
      end = r;
    }
    if (end > src.r1) return end;
  }
  return src.r1;
}
