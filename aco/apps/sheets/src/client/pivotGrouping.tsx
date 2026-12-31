import { ui } from "./i18n";
import { parseRange, refName } from "../shared/formula.js";
import { pivotFields, pivotFilterOptions } from "../shared/pivot.js";
import { pivotHeaderRows, pivotOffsets } from "../shared/pivotLayout.js";
import { clearPivotGroup, DATE_GROUPS, groupFields, pivotColumn, withPivotGroup } from "../shared/pivotGroups.js";
import type { Ctx } from "./commands";
import { pivotFieldType, updatePivot } from "./pivotActions";
import type { PivotHeader } from "./pivotFields";
import { ElementGroupDialog, NumberGroupDialog } from "./PivotGroupDialog";
import type { Pivot, PivotFieldOptions } from "./types";
import { promptDialog, showDialog, type MenuItem } from "./ui";

type GroupHeader = PivotHeader & { column?: boolean };
type DateGroup = NonNullable<PivotFieldOptions["date"]>;

export function pivotFieldAt(ctx: Ctx, c: number, r: number): GroupHeader | undefined {
  const row = [...ctx.layout.pivotHeaders.values()].find((h) =>
    h.c === c && r >= h.r && (!h.pivot.out || r <= parseRange(h.pivot.out).r1));
  if (row) return row;
  // 旧版合并成一行的多层标题不能按斜线拆分用户文字。
  for (const pivot of ctx.sheet.pivot ? [ctx.sheet.pivot] : ctx.sheet.pivots ?? []) {
    if (!pivot.out || !pivot.cols.length || pivotHeaderRows(pivot) <= pivot.cols.length || !pivot.values.length) continue;
    const b = parseRange(pivot.out);
    const { first, colStep, colHeader } = pivotOffsets(pivot);
    const last = b.c1 - (pivot.display?.colTotal === false ? 0 : colStep);
    if (r < b.r0 + colHeader || r >= b.r0 + colHeader + pivot.cols.length || c < b.c0 + first || c > last) continue;
    const col = pivot.cols[r - b.r0 - colHeader];
    const src = ctx.ctl.sheet(pivot.source.sheet);
    if (!src) continue;
    const label = pivot.fieldOpts?.[col]?.name ??
      pivotFields(pivot.source, src, ctx.ctl.valuesOf(src.id), pivot.locale).find((f) => f.col === col)?.name;
    return { pivot, col, c, r, label: label ?? ui("列字段"), column: true };
  }
}

// 仅取当前字段的可见标签，支持按 ⌘/Ctrl 多选。排除行列总计与分类小计。
function selectedLabels(ctx: Ctx, header: GroupHeader) {
  const { pivot, column, c, r } = header;
  if (!pivot.out) return [];
  const b = parseRange(pivot.out);
  const { first, colStep, rowStep } = pivotOffsets(pivot);
  const labels = new Set<string>();
  const take = (x: number, y: number) => {
    const key = refName(x, y), value = ctx.sheet.cells[key];
    if (value != null && value !== "" && ctx.sheet.styles[key]?.bg !== "#fafafa") labels.add(String(value));
  };
  for (const area of ctx.sel.ranges) {
    if (column && area.r0 <= r && area.r1 >= r) {
      const last = b.c1 - (pivot.display?.colTotal === false ? 0 : colStep);
      for (let x = Math.max(b.c0 + first, area.c0); x <= Math.min(last, area.c1); x++) {
        if (ctx.layout.cols.visible(x)) take(x, r);
      }
    } else if (!column && area.c0 <= c && area.c1 >= c) {
      const last = b.r1 - (pivot.display?.rowTotal === false ? 0 : rowStep);
      for (let y = Math.max(r + 1, area.r0); y <= Math.min(last, area.r1); y++) {
        if (ctx.layout.rows.visible(y)) take(c, y);
      }
    }
  }
  return [...labels];
}

function uniqueName(names: string[], proposed: string) {
  const base = proposed.slice(0, 72);
  if (!names.includes(base)) return base;
  let n = 2;
  while (names.includes(base + n)) n++;
  return base + n;
}

function fieldSetup(ctx: Ctx, pivot: Pivot, col: number) {
  const src = ctx.ctl.sheet(pivot.source.sheet)!;
  const fields = pivotFields(pivot.source, src, ctx.ctl.valuesOf(src.id), pivot.locale);
  const raw = pivotColumn(pivot, col);
  const label = fields.find((f) => f.col === raw)?.name ?? ui("字段");
  const names = [...fields.map((f) => f.name), ...groupFields(pivot).filter((f) => f.col !== col).map((f) => f.name),
    ...(pivot.calc ?? []).map((f) => f.name)];
  return { src, names, label };
}

function setGroup(ctx: Ctx, pivot: Pivot, col: number, options: PivotFieldOptions) {
  return updatePivot(ctx, withPivotGroup(pivot, col, options));
}

function rename(ctx: Ctx, pivot: Pivot, col: number, group?: string) {
  const opt = pivot.fieldOpts?.[col];
  if (!opt) return;
  const { names } = fieldSetup(ctx, pivot, col);
  const used = new Set(group ? (opt.groups ?? []).map((g) => g.name).filter((n) => n !== group) : names);
  if (group) {
    const src = ctx.ctl.sheet(pivot.source.sheet)!;
    const assigned = new Set(opt.groups?.flatMap((g) => g.items));
    for (const [label] of pivotFilterOptions(pivot, src, ctx.ctl.valuesOf(src.id), col, false).items) {
      if (!assigned.has(label)) used.add(label);
    }
  }
  void promptDialog({
    title: group ? ui("重命名分组") : ui("重命名分组字段"), value: group ?? opt.name,
    validate: (v) => !v.trim() ? ui("名称不能为空") : used.has(v.trim()) ? ui("名称已存在") : null,
  }).then((value) => {
    if (value === null) return;
    const name = value.trim();
    const patch = group ? { groups: opt.groups?.map((g) => g.name === group ? { ...g, name } : g) } : { name };
    const filters = { ...pivot.filters };
    if (group && filters[col]) filters[col] = filters[col].map((v) => v === group ? name : v);
    updatePivot(ctx, { ...pivot, filters, fieldOpts: { ...pivot.fieldOpts, [col]: { ...opt, ...patch } } });
  });
}

export function renamePivotAt(ctx: Ctx, c: number, r: number) {
  if (ctx.ctl.readOnly) return false;
  const header = pivotFieldAt(ctx, c, r);
  if (!header || header.col >= 0 || !ctx.ctl.sheet(header.pivot.source.sheet)) return false;
  const { pivot, col } = header;
  if (r === header.r && !header.column) {
    rename(ctx, pivot, col);
    return true;
  }
  const label = String(ctx.sheet.cells[refName(c, r)] ?? "");
  if (!pivot.fieldOpts?.[col]?.groups?.some((g) => g.name === label)) return false;
  rename(ctx, pivot, col, label);
  return true;
}

export function groupMenu(ctx: Ctx, pivot: Pivot, col: number, header?: GroupHeader): MenuItem[] {
  if (!ctx.ctl.sheet(pivot.source.sheet)) return [];
  const option = pivot.fieldOpts?.[col];
  const type = pivotFieldType(ctx, pivot, col);
  const menu: MenuItem[] = [];
  const labels = () => header ? selectedLabels(ctx, header) : [];
  if (type === "date" || option?.date) {
    menu.push({ label: ui("日期分组"), submenu: Object.entries(DATE_GROUPS).map(([k, title]) => ({
      label: ui(title), checked: option?.date === k, onClick: () => {
        const { names, label } = fieldSetup(ctx, pivot, col);
        const name = uniqueName(names, label + "（" + title + "）");
        setGroup(ctx, pivot, col, { name, date: k as DateGroup });
      },
    })) });
  }
  if ((type === "number" && !option?.groups) || option?.num) {
    menu.push({ label: option?.num ? ui("修改数值分组…") : ui("数值分组…"), onClick: () => {
      const { names, label } = fieldSetup(ctx, pivot, col);
      showDialog((close) => <NumberGroupDialog fieldName={option?.name ?? uniqueName(names, ui("{0}区间", label))} names={names}
        initial={option?.num} apply={(v) => setGroup(ctx, pivot, col, v)} close={close} />);
    } });
  }
  if ((type !== "date" && !option?.num) || option?.groups) {
    const axis = pivot.rows.includes(col) ? pivot.rows : pivot.cols;
    const key = axis.find((n) => n < 0 && pivot.fieldOpts?.[n]?.sourceCol === col && pivot.fieldOpts[n].groups) ?? col;
    const current = pivot.fieldOpts?.[key];
    menu.push({ label: current?.groups?.length ? ui("编辑元素分组…") : ui("元素分组…"), onClick: () => {
      const { names, label, src } = fieldSetup(ctx, pivot, key);
      const { items } = pivotFilterOptions(pivot, src, ctx.ctl.valuesOf(src.id), key, false);
      const selection = labels();
      showDialog((close) => <ElementGroupDialog fieldName={current?.name ?? uniqueName(names, ui("{0}分组", label))} names={names}
        initial={current?.groups ?? []} parent={!!option?.groups} selected={selection} items={items as [string, number][]}
        apply={(v) => setGroup(ctx, pivot, key, v)} close={close} />);
    } });
  }
  if (col < 0) menu.push({ label: ui("重命名分组字段…"), onClick: () => rename(ctx, pivot, col) });
  if (option?.date || option?.num || option?.groups?.length) {
    menu.push({ label: ui("取消分组"), onClick: () => {
      const selected = new Set(labels());
      const groups = option.groups?.filter((g) => !selected.has(g.name));
      if (groups?.length && groups.length < option.groups!.length) setGroup(ctx, pivot, col, { ...option, groups });
      else updatePivot(ctx, clearPivotGroup(pivot, col));
    } });
  }
  return menu;
}
