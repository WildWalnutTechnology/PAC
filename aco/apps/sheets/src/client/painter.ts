import { ui } from "./i18n";
import { EditBudget, jsonBytes } from "../shared/editSize.js";
import { refName } from "../shared/formula.js";
import { formatOnly, MAX_COLS, MAX_ROWS } from "../shared/model.js";
import { eachPresent } from "../shared/rows.js";
import type { Rect, Sheet, Style } from "./types";

export type Paint = {
  width: number;
  height: number;
  sticky: boolean;
  entries: { x: number; y: number; style: Style }[];
};

function visibleRows(start: number, end: number, hidden: Set<number>) {
  const rows: number[] = [];
  for (let r = start; r <= end; r++) if (!hidden.has(r)) rows.push(r);
  return rows;
}

// 保存原选区的尺寸和非空样式。空白也是图案的一部分，涂到已有格式上时要擦除。
export function capturePaint(sheet: Sheet, src: Rect, hidden: Set<number>, sticky: boolean): Paint {
  const rows = hidden.size ? visibleRows(src.r0, src.r1, hidden) : null;
  const positions = rows && new Map(rows.map((r, i) => [r, i]));
  const entries: Paint["entries"] = [];
  eachPresent(sheet.styles, src, (ref: string, c: number, r: number) => {
    const y = positions ? positions.get(r) : r - src.r0;
    if (y === undefined) return;
    const style = formatOnly(sheet.styles[ref]);
    if (style) entries.push({ x: c - src.c0, y, style });
  });
  return { width: src.c1 - src.c0 + 1, height: rows?.length ?? src.r1 - src.r0 + 1, sticky, entries };
}

export function paintStyles(sheet: Sheet, dest: Rect, hidden: Set<number>, paint: Paint) {
  const { width, height, entries } = paint;
  if (height <= 0 || width <= 0) throw new Error(ui("选区内没有可见单元格"));
  const { c0, r0 } = dest;
  const c1 = Math.max(dest.c1, c0 + width - 1);
  if (c1 >= MAX_COLS) throw new Error(ui("格式刷超出工作表列数上限"));
  const rows = hidden.size ? visibleRows(r0, dest.r1, hidden) : null;
  let r1 = dest.r1;
  if (rows) {
    while (rows.length < height && r1 + 1 < MAX_ROWS) {
      r1++;
      if (!hidden.has(r1)) rows.push(r1);
    }
  } else r1 = Math.max(dest.r1, r0 + height - 1);
  const count = rows?.length ?? r1 - r0 + 1;
  if (count < height || r1 >= MAX_ROWS) throw new Error(ui("格式刷超出工作表行数上限"));
  const budget = new EditBudget(ui("格式刷"));
  const styles: Record<string, Style | null> = {};
  for (const { x, y, style } of entries) {
    const repeats = Math.ceil((c1 - c0 + 1 - x) / width) * Math.ceil((count - y) / height);
    budget.add(repeats, 6 + jsonBytes(style));
  }
  for (const { x, y, style } of entries) {
    for (let i = y; i < count; i += height) {
      const r = rows ? rows[i] : r0 + i;
      for (let c = c0 + x; c <= c1; c += width) styles[refName(c, r)] = style;
    }
  }
  eachPresent(sheet.styles, { c0, c1, r0, r1 }, (ref: string, _c: number, r: number) => {
    if (!hidden.has(r)) styles[ref] = formatOnly(styles[ref], sheet.styles[ref]);
  });
  return { styles, r1, c1 };
}
