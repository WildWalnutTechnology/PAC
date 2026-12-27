import { ui } from "./i18n";
import { parseRange, parseRef, refName } from "../shared/formula.js";
import { pivotColumns, pivotHeaderRows, pivotOffsets } from "../shared/pivotLayout.js";
import type { Pivot, PivotFieldOptions, PivotSort, Sheet } from "./types";
import type { MenuItem } from "./ui";

export type Zone = "rows" | "cols" | "values" | "filters";
export type PivotDrag = { pivot: Pivot; col: number | string; zone?: Zone; idx?: number };
export type PivotHeader = { pivot: Pivot; col: number; c: number; r: number; label: string };

export function pivotHeaders(sheet: Sheet) {
  const headers = new Map<string, PivotHeader>();
  for (const pivot of sheet.pivot ? [sheet.pivot] : sheet.pivots ?? []) {
    if (!pivot.values?.length) continue;
    const { col: start, row } = parseRef(pivot.at ?? "A1");
    const r = row + pivotHeaderRows(pivot) - 1;
    for (const [i, col] of (pivot.rows ?? []).entries()) {
      const c = start + i, ref = refName(c, r);
      headers.set(ref, { pivot, col, c, r, label: String(sheet.cells[ref] ?? "") });
    }
  }
  return headers;
}

// 多个值或多列交叉汇总时，先选择排序依据。使用列标题，改变显示顺序后仍指向原分类。
export function pivotSortItems(sheet: Sheet, pivot: Pivot, field: number, set: (sort: PivotSort | undefined) => void): MenuItem[] {
  const current = pivot.fieldOpts?.[field]?.sort;
  const imported = !!pivot.fieldOpts?.[field]?.importedOrder?.length;
  const { col: start, row } = parseRef(pivot.at ?? "A1");
  const { first, vertical } = pivotOffsets(pivot);
  const r = row + pivotHeaderRows(pivot) - 1;
  const groups: string[] = [];
  if (pivot.cols.length && pivot.values.length && pivot.rows.includes(field)) {
    const end = pivot.out ? parseRange(pivot.out).c1 : sheet.cols - 1;
    const columns = pivotColumns(pivot, end - start + 1, (c: number, i: number) => sheet.cells[refName(start + c, row + i)]);
    for (const { key, subtotal } of columns) {
      if (!subtotal && key.length && key[0]) groups.push(key.join(" / "));
    }
  }
  const items: MenuItem[] = [];
  if (imported) items.push({ label: ui("按原表顺序"), checked: !current, onClick: () => set(undefined) });
  for (const order of ["asc", "desc"] as const) {
    items.push({ label: order === "asc" ? ui("按字段升序") : ui("按字段降序"),
      checked: current ? current.by === "label" && current.order === order : !imported && order === "asc",
      onClick: () => set({ by: "label", order }) });
  }
  for (const order of ["asc", "desc"] as const) {
    const label = order === "asc" ? ui("按值升序") : ui("按值降序");
    const selected = current?.by === "value" && current.order === order;
    const choice = (name: string, valueIndex: number, group?: string): MenuItem => ({
      label: name, checked: selected && (current?.valueIndex ?? 0) === valueIndex && current?.group === group,
      onClick: () => set({ by: "value", order, valueIndex, group }),
    });
    const choices = (index: number) => [choice(ui("总计"), index), ...groups.map((g) => choice(g, index, g))];
    if (pivot.values.length > 1) {
      items.push({ label, checked: selected, submenu: pivot.values.map((v, i) => {
        const ref = vertical ? refName(start + first - 1, r + 1 + i) : refName(start + first + i, r);
        const name = String(sheet.cells[ref] ?? v.name ?? ui("值 {0}", (i + 1)));
        return groups.length ? { label: name, submenu: choices(i) } : choice(name, i);
      }) });
    } else if (groups.length) items.push({ label, checked: selected, submenu: choices(0) });
    else items.push({ label, checked: selected, disabled: !pivot.values.length, onClick: () => set({ by: "value", order }) });
  }
  return items;
}

// 排序绑定值字段，交换顺序或移除另一个汇总项不能让排序悄悄指向不同的值。
export function withPivotValues(pivot: Pivot, values: Pivot["values"]): Pivot {
  if (!pivot.fieldOpts) return { ...pivot, values };
  const fieldOpts: Record<string, PivotFieldOptions> = { ...pivot.fieldOpts };
  for (const [col, field] of Object.entries(fieldOpts)) {
    if (field.sort?.by !== "value") continue;
    const index = values.indexOf(pivot.values[field.sort.valueIndex ?? 0]);
    fieldOpts[col] = { ...field, sort: index < 0 ? undefined : { ...field.sort, valueIndex: index } };
  }
  return { ...pivot, values, fieldOpts };
}

// 插入点是拖动开始前的缝隙编号，移走原字段后须按所在侧校正。
export function orderPivotField(pivot: Pivot, zone: Zone, index: number, gap: number): Pivot {
  if (zone === "filters") return pivot;
  const order = pivot[zone].map((_, i) => i);
  const to = gap > index ? gap - 1 : gap;
  if (to === index || index < 0 || index >= order.length || to < 0 || to >= order.length) return pivot;
  order.splice(to, 0, ...order.splice(index, 1));
  if (zone === "values") return withPivotValues(pivot, order.map((i) => pivot.values[i]));
  return { ...pivot, [zone]: order.map((i) => pivot[zone][i]) };
}
