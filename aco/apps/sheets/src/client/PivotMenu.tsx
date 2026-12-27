import { ui } from "./i18n";
import { useMemo, useState } from "react";
import { pivotFieldType, updatePivot } from "./pivotActions";
import { groupMenu } from "./pivotGrouping";
import { pivotFilterOptions } from "../shared/pivot.js";
import * as cmd from "./commands";
import { FilterPicker } from "./FilterMenu";
import { I } from "./icons";
import { pivotSortItems, type PivotHeader } from "./pivotFields";
import type { Criteria, Pivot } from "./types";
import { Menu, Popover, type MenuItem } from "./ui";

type Props = { ctx: cmd.Ctx; anchor: HTMLElement | DOMRect; onClose: () => void };
export function PivotFilter({ ctx, anchor, onClose, pivot, col, label }: Props & { pivot: Pivot; col: number; label: string }) {
  const src = ctx.ctl.sheet(pivot.source.sheet);
  const values = src && ctx.ctl.valuesOf(src.id);
  const options = useMemo(() => src && pivotFilterOptions(pivot, src, values, col), [src, pivot, values, col]);
  if (!src || !options) return null;
  const useDates = col >= 0 && pivotFieldType(ctx, pivot, col) === "date";
  const apply = (criteria: Criteria | null) => {
    const conds = { ...pivot.conds };
    const filters = { ...pivot.filters, [col]: criteria?.values ?? [] };
    if (criteria?.cond) conds[col] = { ...criteria.cond, ...(useDates && { date: true }) };
    else delete conds[col];
    return updatePivot(ctx, { ...pivot, filters, conds });
  };
  return (
    <FilterPicker
      anchor={anchor} title={ui("筛选「{0}」", label)}
      items={options.items as [string, number][]} unavailable={options.unavailable}
      initial={pivot.filters?.[col]?.length || pivot.conds?.[col]?.op
        ? { values: pivot.filters?.[col], cond: pivot.conds?.[col] } : undefined}
      useDates={useDates} onClose={onClose} onApply={apply}
    />
  );
}

export function PivotMenu({ ctx, anchor, onClose, header, extra }: Props & { header: PivotHeader; extra?: MenuItem[] }) {
  const [filter, setFilter] = useState(false);
  const { pivot, label, col } = header;
  const source = ctx.ctl.sheet(pivot.source.sheet);
  if (filter && source) return <PivotFilter ctx={ctx} anchor={anchor} onClose={onClose} pivot={pivot} label={label} col={col} />;
  const sorting = pivotSortItems(ctx.sheet, pivot, col, (sort) => updatePivot(ctx, {
    ...pivot, fieldOpts: { ...pivot.fieldOpts, [col]: { ...pivot.fieldOpts?.[col], sort } },
  }));
  return (
    <Popover anchor={anchor} onClose={onClose}>
      <Menu width={180} onClose={onClose} items={[
        { title: label },
        ...sorting,
        "-",
        { label: ui("筛选"), icon: <I.filter />, disabled: !source, keepOpen: true, onClick: () => setFilter(true) },
        ...groupMenu(ctx, pivot, col, header),
        "-",
        { label: ui("刷新数据透视表"), icon: <I.history />, disabled: !source, onClick: () => updatePivot(ctx, pivot) },
        ...(extra ?? []),
      ]} />
    </Popover>
  );
}
