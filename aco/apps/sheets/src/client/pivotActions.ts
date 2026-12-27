import { ui } from "./i18n";
import { refName } from "../shared/formula.js";
import { isDateFormat } from "../shared/format.js";
import { pivotColumn } from "../shared/pivotGroups.js";
import * as cmd from "./commands";
import type { Pivot, Sheet } from "./types";
import { toast } from "./ui";

const resolvePivot = (sheet: Sheet | undefined, id?: string) =>
  id ? sheet?.pivots?.find((v) => v.id === id) : sheet?.pivot;

export function updatePivot(ctx: cmd.Ctx, next: Pivot, expectedHeaders?: string[]) {
  const original = resolvePivot(ctx.sheet, next.id);
  const current = resolvePivot(ctx.ctl.sheet(ctx.sheet.id), next.id);
  if (!current || (current !== original && JSON.stringify(current) !== JSON.stringify(original))) {
    toast(ui("透视表已变化，请重新打开设置"), "info");
    return false;
  }
  const src = ctx.ctl.sheet(next.source.sheet);
  if (!src || !ctx.ctl.sourceReady(src, cmd.parseR(next.source.range))) {
    toast(src ? ui("跨表引用或网络数据尚未就绪，请检查引用状态") : ui("找不到数据源工作表"), "info");
    return false;
  }
  return cmd.dispatch(ctx, [{ type: "pivot", sheet: ctx.sheet.id, pivot: next, expectedHeaders, ...(next.id ? { id: next.id } : {}) }],
    { label: ui("更新数据透视表"), requireUnchanged: true });
}

// 字段列表、筛选菜单、分组入口使用相同的数据类型判断，跳过标题后的空行。
export function pivotFieldType(ctx: cmd.Ctx, pivot: Pivot, col: number | string) {
  if (typeof col === "string") return "number";
  const source = ctx.ctl.sheet(pivot.source.sheet);
  if (!source) return "text";
  const b = cmd.parseR(pivot.source.range);
  const values = ctx.ctl.valuesOf(source.id);
  const raw = pivotColumn(pivot, col);
  let numbers = 0, dates = 0, other = 0;
  for (let r = b.r0 + 1; r <= Math.min(b.r1, b.r0 + 100); r++) {
    const key = refName(raw, r), v = values[key];
    if (typeof v === "number") {
      numbers++;
      if (isDateFormat(source.styles[key]?.nf)) dates++;
    } else if (v != null && v !== "") other++;
  }
  if (numbers <= other) return "text";
  return dates * 2 >= numbers ? "date" : "number";
}
