import { ui } from "./i18n";
import { useEffect, useMemo, useState } from "react";
import { parseRef } from "../shared/formula.js";
import { parseSelectionAddress } from "../shared/model.js";
import { AGGS, SHOWS, pivotFields } from "../shared/pivot.js";
import { clearPivotGroup, groupFields } from "../shared/pivotGroups.js";
import { availableCalculationName, CalculatedFieldDialog, type Calculation } from "./CalculatedFieldDialog";
import * as cmd from "./commands";
import { I } from "./icons";
import { PivotFilter } from "./PivotMenu";
import { PivotSourceDialog } from "./PivotSourceDialog";
import { pivotFieldType, updatePivot } from "./pivotActions";
import { orderPivotField, pivotSortItems, withPivotValues, type PivotDrag, type Zone } from "./pivotFields";
import { groupMenu } from "./pivotGrouping";
import type { Pivot, PivotFieldOptions } from "./types";
import { confirmDialog, Menu, Popover, promptDialog, showDialog, toast, type MenuItem } from "./ui";
import type { WorkbookController } from "./workbook";

type Field = number | string;
const canPlace = (col: Field, zone: Zone) =>
  typeof col === "string" ? zone === "values" : col >= 0 || zone !== "values";

const ZONES: [Zone, string][] = [
  ["filters", ui("筛选")],
  ["rows", ui("行")],
  ["cols", ui("列")],
  ["values", ui("值")],
];

export function PivotPanel({ ctx, ctl, id, close }: { ctx: cmd.Ctx; ctl: WorkbookController; id?: string; close: () => void }) {
  const pivot = id ? ctx.sheet.pivots?.find((x) => x.id === id) : ctx.sheet.pivot;
  const [tab, setTab] = useState<"fields" | "display">("fields");
  const [range, setRange] = useState(pivot?.source.range ?? "");
  const [at, setAt] = useState<string>(pivot?.at ?? "A1");
  const [menu, setMenu] = useState<{ zone: Zone; col: Field; idx: number; el: HTMLElement } | null>(null);
  const [filterOpen, setFilterOpen] = useState<{ col: number; el: HTMLElement } | null>(null);
  const [calcEdit, setCalcEdit] = useState<(Calculation & { old?: string }) | null>(null);
  const [drag, setDrag] = useState<PivotDrag | null>(null);
  const [drop, setDrop] = useState<{ zone: Zone; gap: number } | null>(null);
  useEffect(() => setRange(pivot?.source.range ?? ""), [pivot?.source.sheet, pivot?.source.range]);
  useEffect(() => setAt(pivot?.at ?? "A1"), [pivot?.at]);
  const src = pivot && ctl.sheet(pivot.source.sheet);
  const srcValues = src && ctl.valuesOf(src.id);
  const fields = useMemo(() => pivot && src && srcValues ? pivotFields(pivot.source, src, srcValues, pivot.locale) : [], [pivot, src, srcValues]);
  const types = useMemo(() => new Map(fields.map(({ col }) => [col, pivotFieldType(ctx, pivot!, col)])), [fields, pivot, ctx.ctl]);
  if (!pivot) return <div className="empty-hint">{ui("当前工作表不是数据透视表。选中数据区域后，从「插入 → 数据透视表」创建。")}</div>;
  const chooseSource = () => showDialog((dismiss) => <PivotSourceDialog ctx={ctx} pivot={pivot} close={dismiss} />);
  const detach = async (keepValues: boolean) => {
    const before = ctl.sheet(ctx.sheet.id);
    const label = keepValues ? ui("保留结果为普通单元格") : ui("删除数据透视表");
    if (!await confirmDialog({ title: label, danger: !keepValues, okText: keepValues ? ui("转换") : ui("删除"),
      message: keepValues ? ui("保留当前结果和格式。转换后可直接编辑单元格，数据源变化时不再更新。") : ui("将清除当前透视表的汇总结果。源数据不受影响。") })) return;
    const latest = ctl.sheet(ctx.sheet.id);
    if (latest !== before) return toast(ui("工作表已变化，请检查最新结果后重试"), "info");
    if (cmd.dispatch(ctx, [{ type: "pivot", sheet: ctx.sheet.id, id, pivot: null, keepValues }], { label, requireUnchanged: true })) close();
  };
  if (!src) return (
    <div className="panel-section pivot-panel pivot-missing">
      <strong>{ui("数据源工作表已被删除")}</strong>
      <div className="muted">{ui("已保留上次汇总结果。可重新匹配数据源，也可以转换后直接编辑。")}</div>
      <button className="btn primary" onClick={chooseSource}>{ui("更换数据源")}</button>
      <button className="btn" onClick={() => detach(true)}>{ui("保留结果为普通单元格")}</button>
      {id && <button className="link-btn danger-text" onClick={() => detach(false)}>{ui("删除数据透视表")}</button>}
    </div>
  );
  const calcs: Calculation[] = pivot.calc ?? [];
  const allFields = [...fields, ...groupFields(pivot), ...calcs.map((c) => ({ col: `calc:${c.name}`, name: c.name }))];
  const isNumeric = (col: Field) => typeof col === "string" || types.get(col) === "number";
  const isDate = (col: Field) => typeof col === "number" && types.get(col) === "date";
  const update = (next: Pivot) => updatePivot(ctx, next);
  const refresh = () => {
    const area = parseSelectionAddress(range, src);
    if (!area || area.r1 === area.r0 || range.trim() === "全选") return toast(ui("数据源需包含标题行和数据行"), "error");
    const next = cmd.fmt(area);
    if (update({ ...pivot, source: { ...pivot.source, range: next } })) setRange(next);
  };
  const move = () => {
    const key = at.trim().replace(/^\$?([A-Z]{1,3})\$?([1-9]\d{0,5})$/, "$1$2");
    if (!/^[A-Z]{1,3}[1-9]\d{0,5}$/.test(key) || !parseSelectionAddress(key, ctx.sheet)) return toast(ui("请输入一个有效的起始单元格"), "error");
    if (update({ ...pivot, at: key })) {
      const { col, row } = parseRef(key);
      ctx.setSel(cmd.single(col, row));
    }
  };
  const zoneItems = (zone: Zone): Field[] => zone === "values" ? pivot.values.map((v) => v.col)
    : zone === "filters" ? Object.keys({ ...pivot.filters, ...pivot.conds }).map(Number) : pivot[zone];
  const used = (col: Field) => (typeof col === "number" && (pivot.rows.includes(col) || pivot.cols.includes(col))) || pivot.values.some((v) => v.col === col);
  const remove = (zone: Zone, col: Field, p: Pivot = pivot, idx?: number): Pivot => {
    if (zone === "values") return withPivotValues(p, p.values.filter((v, i) => idx !== undefined ? i !== idx : v.col !== col));
    if (typeof col !== "number") return p;
    if (zone === "filters") {
      const filters = { ...p.filters }, conds = { ...p.conds };
      delete filters[col];
      delete conds[col];
      return { ...p, filters, conds };
    }
    return { ...p, [zone]: p[zone].filter((c) => c !== col) };
  };
  const discard = (zone: Zone, col: Field, idx?: number) => {
    const next = remove(zone, col, pivot, idx);
    update(typeof col === "number" && col < 0 && !next.rows.includes(col) && !next.cols.includes(col)
      ? clearPivotGroup(next, col, false) : next);
  };
  const add = (zone: Zone, col: Field, p: Pivot = pivot): Pivot => {
    if (!canPlace(col, zone)) return p;
    if (zone === "values") return { ...p, values: [...p.values, { col, agg: isNumeric(col) ? "sum" : "counta" }] };
    if (typeof col !== "number") return p;
    if (zone === "filters") return { ...p, filters: { ...p.filters, [col]: p.filters?.[col] ?? [] } };
    const base = remove("rows", col, remove("cols", col, p));
    return { ...base, [zone]: [...base[zone], col] };
  };
  const toggle = (col: Field) => {
    if (!used(col)) update(add(isNumeric(col) ? "values" : "rows", col));
    else if (typeof col === "number" && col < 0) update(clearPivotGroup(pivot, col, false));
    else update(remove("values", col, remove("rows", col, remove("cols", col))));
  };
  const nameOf = (col: Field) => allFields.find((f) => f.col === col)?.name ?? ui("列{0}", Number(col) + 1);
  const fo = (col: Field) => typeof col === "number" ? pivot.fieldOpts?.[col] ?? {} : {};
  const setFo = (col: Field, patch: PivotFieldOptions) =>
    update({ ...pivot, fieldOpts: { ...pivot.fieldOpts, [col]: { ...fo(col), ...patch } } });
  const disp = { rowTotal: true, colTotal: true, subtotal: false, repeat: false, ...(pivot.display ?? {}) };
  const openFilter = (col: number, el: HTMLElement) => setFilterOpen({ col, el });
  const dragStart = (e: React.DragEvent, data: PivotDrag) => {
    e.dataTransfer.effectAllowed = data.zone ? "move" : "copy";
    e.dataTransfer.setData("application/x-pac-sheet-field", "1");
    setDrag(data);
  };
  const dragEnd = () => { setDrag(null); setDrop(null); };
  const place = (e: React.DragEvent, zone: Zone) => {
    if (!drag) return;
    e.preventDefault();
    e.stopPropagation();
    if (!canPlace(drag.col, zone)) {
      e.dataTransfer.dropEffect = "none";
      if (e.type === "drop") dragEnd();
      else setDrop(null);
      return;
    }
    e.dataTransfer.dropEffect = drag.zone ? "move" : "copy";
    const target = (e.target as HTMLElement).closest<HTMLElement>(".pivot-item-wrap");
    const box = target?.getBoundingClientRect();
    const gap = target && box ? Number(target.dataset.index) + Number(e.clientY > box.top + box.height / 2) : zoneItems(zone).length;
    if (e.type !== "drop") {
      if (drop?.zone !== zone || drop.gap !== gap) setDrop({ zone, gap });
      return;
    }
    dragEnd();
    if (drag.pivot !== pivot) return toast(ui("透视表已更新，请重新拖动字段"), "info");
    const index = drag.zone === zone ? drag.idx : zone !== "values" ? zoneItems(zone).indexOf(drag.col) : -1;
    if (index !== undefined && index >= 0) {
      const next = orderPivotField(pivot, zone, index, gap);
      if (next !== pivot) update(next);
      return;
    }
    const base = drag.zone ? remove(drag.zone, drag.col, pivot, drag.idx) : pivot;
    const next = add(zone, drag.col, base);
    update(zone === "filters" ? next : orderPivotField(next, zone, next[zone].length - 1, gap));
  };

  return (
    <div className="panel-section pivot-panel">
      <div className="seg small">
        <button className={tab === "fields" ? "on" : ""} onClick={() => setTab("fields")}>
          {ui("字段配置")}
        </button>
        <button className={tab === "display" ? "on" : ""} onClick={() => setTab("display")}>
          {ui("展示配置")}
        </button>
      </div>
      {tab === "display" ? (
        <>
          {pivot.values.length > 1 && <>
            <div className="field-label">{ui("值字段排列方式")}</div>
            <label className="check-row">
              <input type="checkbox" checked={!!disp.valuesOnRows}
                onChange={(e) => update({ ...pivot, display: { ...disp, valuesOnRows: e.target.checked } })} />
              <span>{ui("将多个值字段按行排列")}</span>
            </label>
          </>}
          <div className="field-label">{ui("总计展示方式")}</div>
          {(
            [
              ["rowTotal", ui("行总计（底部统计每一列）")],
              ["colTotal", ui("列总计（右侧统计每一行）")],
              ["subtotal", ui("行分类小计")],
            ] as const
          ).map(([k, l]) => (
            <label key={k} className="check-row">
              <input type="checkbox" checked={!!disp[k]} onChange={() => update({ ...pivot, display: { ...disp, [k]: !disp[k] } })} />
              <span>{l}</span>
            </label>
          ))}
          {pivot.cols.length > 1 && <>
            <label className="check-row">
              <input type="checkbox" checked={!!disp.colSubtotal}
                onChange={() => update({ ...pivot, display: { ...disp, stacked: true, colSubtotal: !disp.colSubtotal } })} />
              <span>{ui("列分类小计")}</span>
            </label>
            <div className="field-label">{ui("多级列标题")}</div>
            <label className="check-row">
              <input type="checkbox" checked={!!(disp.stacked || disp.colSubtotal)}
                onChange={(e) => update({ ...pivot, display: { ...disp, stacked: e.target.checked, colSubtotal: false } })} />
              <span>{ui("每个列字段单独一行")}</span>
            </label>
            {(disp.stacked || disp.colSubtotal) && <label className="check-row">
              <input type="checkbox" checked={!!disp.repeatCols}
                onChange={() => update({ ...pivot, display: { ...disp, repeatCols: !disp.repeatCols } })} />
              <span>{ui("重复显示列字段标签")}</span>
            </label>}
          </>}
          {id && (
            <>
              <div className="field-label">{ui("位置")}</div>
              <div className="range-input">
                <input className="input" aria-label={ui("透视表起始单元格")} value={at} onChange={(e) => setAt(e.target.value.toUpperCase())}
                  onKeyDown={(e) => { if (e.key === "Enter") move(); }} />
                <button className="btn" disabled={at === pivot.at} onClick={move}>{ui("移动到此处")}</button>
              </div>
              <div className="muted">{ui("当前区域 {0}", pivot.out)}</div>
            </>
          )}
          <div className="field-label">{ui("重复展示标签")}</div>
          <label className="check-row">
            <input type="checkbox" checked={!!disp.repeat} onChange={() => update({ ...pivot, display: { ...disp, repeat: !disp.repeat } })} />
            <span>{ui("重复显示行字段标签")}</span>
          </label>
          <div className="field-label">{ui("更新与查看")}</div>
          <label className="check-row">
            <input type="checkbox" checked={!!disp.autoFit}
              onChange={() => update({ ...pivot, display: { ...disp, autoFit: !disp.autoFit } })} />
            <span>{ui("更新时自动调整列宽")}</span>
          </label>
          {id && disp.autoFit && <div className="muted">{ui("同一列中透视表以外的单元格也会调整宽度。")}</div>}
          <label className="check-row">
            <input type="checkbox" checked={disp.openPanel !== false}
              onChange={() => update({ ...pivot, display: { ...disp, openPanel: disp.openPanel === false } })} />
            <span>{ui("选中透视表时自动打开")}</span>
          </label>
          <div className="pivot-detach">
            <button className="btn" onClick={() => detach(true)}>{ui("保留结果为普通单元格")}</button>
            {id && <button className="link-btn danger-text" onClick={() => detach(false)}>{ui("删除数据透视表")}</button>}
          </div>
        </>
      ) : (
        <>
          <div className="field-label pivot-source-label">
            <span title={src.name}>{ui("数据源（{0}）", src.name)}</span>
            <button className="link-btn" aria-label={ui("更换数据源")} onClick={chooseSource}>{ui("更换")}</button>
          </div>
          <div className="range-input">
            <input className="input" aria-label={ui("透视表数据源")} value={range} onChange={(e) => setRange(e.target.value.toUpperCase())}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) refresh();
                if (e.key === "Escape") setRange(pivot.source.range);
              }} />
            <button className="icon-btn" data-tip={ui("刷新")} aria-label={ui("刷新数据透视表")} onClick={refresh}>
              <I.history size={14} />
            </button>
          </div>
          <div className="field-label">{ui("字段")}</div>
          <div className="pivot-fields">
            {allFields.map((f) => (
              <label key={String(f.col)} className="check-row" draggable onDragStart={(e) => dragStart(e, { pivot, col: f.col })} onDragEnd={dragEnd}>
                <input type="checkbox" checked={used(f.col)} onChange={() => toggle(f.col)} />
                <span title={f.name}>{f.name}</span>
                <em>{typeof f.col === "string" ? ui("计算字段") : f.col < 0 ? ui("分组") : isDate(f.col) ? ui("日期") : isNumeric(f.col) ? ui("数字") : ui("文本")}</em>
                {typeof f.col === "string" && (
                  <button className="icon-btn mini" aria-label={ui("编辑计算字段 {0}", f.name)} onClick={(e) => { e.preventDefault(); const c = calcs.find((x) => x.name === f.name)!; setCalcEdit({ ...c, old: c.name }); }}>
                    <I.brush size={12} />
                  </button>
                )}
              </label>
            ))}
          </div>
          <button className="link-btn" onClick={() => setCalcEdit({ name: availableCalculationName(allFields.map((f) => f.name)), formula: "=", mode: "sum" })}>
            <I.plus size={12} /> {ui("添加计算字段")}
          </button>
          <div className="pivot-zones">
            {ZONES.map(([zone, label]) => (
              <div key={zone} className={`pivot-zone${drop?.zone === zone ? " drop" : ""}`}
                onDragOver={(e) => place(e, zone)} onDrop={(e) => place(e, zone)}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null); }}>
                <div className="pivot-zone-head">
                  <span>{label}</span>
                  <select
                    className="select mini-select"
                    aria-label={ui("添加{0}字段", label)}
                    value=""
                    onChange={(e) => {
                      const v = e.target.value;
                      if (!v) return;
                      update(add(zone, v.startsWith("calc:") ? v : Number(v)));
                    }}
                  >
                    <option value="">{ui("+ 添加")}</option>
                    {allFields
                      .filter((f) => (zone === "values" || !zoneItems(zone).includes(f.col)) && canPlace(f.col, zone))
                      .map((f) => (
                        <option key={String(f.col)} value={String(f.col)}>
                          {f.name}
                        </option>
                      ))}
                  </select>
                </div>
                {zoneItems(zone).length === 0 && <div className="pivot-empty">{ui("未添加")}</div>}
                {zoneItems(zone).map((col, i) => (
                  <div key={`${col}-${i}`} data-index={i}
                    className={`pivot-item-wrap${drop?.zone !== zone || zone === "filters" ? "" : drop.gap === i ? " before" : drop.gap === i + 1 && drop.gap === zoneItems(zone).length ? " after" : ""}`}>
                    <div className="pivot-item" draggable onDragStart={(e) => dragStart(e, { pivot, col, zone, idx: i })} onDragEnd={dragEnd}>
                      <button className="pivot-name" title={nameOf(col)} onClick={(e) => setMenu({ zone, col, idx: i, el: e.currentTarget })}>
                        {zone === "values" ? pivot.values[i].name || nameOf(col) : nameOf(col)}
                        {(zone === "rows" || zone === "cols") && fo(col).sort ? (fo(col).sort?.order === "desc" ? " ↓" : " ↑") : ""}
                        {fo(col).date ? " " + ui("· 日期分组") : fo(col).num ? " " + ui("· 数值分组") : fo(col).groups?.length ? " " + ui("· 自定义分组") : ""}
                      </button>
                      {zone === "filters" && (
                        <button className="link-btn" aria-label={ui("筛选{0}", nameOf(col))} onClick={(e) => openFilter(Number(col), e.currentTarget)}>
                          {pivot.filters?.[col]?.length ? ui("排除 {0} 项", pivot.filters[col].length) : pivot.conds?.[Number(col)]?.op ? ui("按条件") : ui("全部")}
                        </button>
                      )}
                      <button className="icon-btn mini" aria-label={ui("移除")} onClick={() => discard(zone, col, zone === "values" ? i : undefined)}>
                        <I.close size={12} />
                      </button>
                    </div>
                    {zone === "values" && (
                      <div className="pivot-value-opts">
                        {typeof col === "number" && (
                        <select className="select mini-select" aria-label={ui("{0}的汇总方式", nameOf(col))} value={pivot.values[i].agg} onChange={(e) => update({ ...pivot, values: pivot.values.map((v, j) => (j === i ? { ...v, agg: e.target.value } : v)) })}>
                          {Object.entries(AGGS).map(([k, l]) => (
                            <option key={k} value={k}>
                              {ui(l as string)}
                            </option>
                          ))}
                        </select>
                        )}
                        <select className="select mini-select" aria-label={ui("{0}的显示方式", nameOf(col))} value={pivot.values[i].show ?? "none"} onChange={(e) => update({ ...pivot, values: pivot.values.map((v, j) => (j === i ? { ...v, show: e.target.value } : v)) })}>
                          {Object.entries(SHOWS).map(([k, l]) => (
                            <option key={k} value={k}>
                              {ui(l as string)}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </>
      )}
      {menu && (
        <Popover anchor={menu.el} onClose={() => setMenu(null)}>
          <Menu
            onClose={() => setMenu(null)}
            width={180}
            items={[
              ...(menu.zone !== "filters" && zoneItems(menu.zone).length > 1 ? [
                { label: ui("上移"), disabled: menu.idx === 0, onClick: () => update(orderPivotField(pivot, menu.zone, menu.idx, menu.idx - 1)) },
                { label: ui("下移"), disabled: menu.idx === zoneItems(menu.zone).length - 1, onClick: () => update(orderPivotField(pivot, menu.zone, menu.idx, menu.idx + 2)) },
                "-" as const,
              ] : []),
              ...(typeof menu.col === "number" && (menu.zone === "rows" || menu.zone === "cols")
                ? ([
                    { title: ui("排序") },
                    ...pivotSortItems(ctx.sheet, pivot, menu.col, (sort) => setFo(menu.col, { sort })),
                    { label: ui("筛选"), icon: <I.filter />, onClick: () => openFilter(Number(menu.col), menu.el) },
                    "-",
                    ...groupMenu(ctx, pivot, menu.col),
                    "-",
                  ] as MenuItem[])
                : []),
              ...(menu.zone === "values"
                ? ([
                    {
                      label: ui("重命名…"),
                      onClick: async () => {
                        const n = await promptDialog({ title: ui("重命名值字段"), value: pivot.values[menu.idx].name ?? "" });
                        if (n !== null) update({ ...pivot, values: pivot.values.map((v, j) => (j === menu.idx ? { ...v, name: n.trim() || undefined } : v)) });
                      },
                    },
                    "-",
                  ] as MenuItem[])
                : []),
              ...ZONES.filter(([z]) => z !== menu.zone && canPlace(menu.col, z)).map(([z, l]) => ({ label: ui("移到「{0}」", l), onClick: () => update(add(z, menu.col, remove(menu.zone, menu.col, pivot, menu.zone === "values" ? menu.idx : undefined))) })),
            ]}
          />
        </Popover>
      )}
      {filterOpen && (
        <PivotFilter ctx={ctx} anchor={filterOpen.el} col={filterOpen.col} pivot={pivot} label={nameOf(filterOpen.col)}
          onClose={() => setFilterOpen(null)} />
      )}
      {calcEdit && (
        <CalculatedFieldDialog
          initial={calcEdit}
          fields={fields}
          names={allFields.map((f) => f.name)}
          close={() => setCalcEdit(null)}
          save={(calc, old) => {
            const col = "calc:" + calc.name;
            const list = old ? calcs.map((c) => c.name === old ? calc : c) : [...calcs, calc];
            const values = old
              ? pivot.values.map((v) => v.col === "calc:" + old ? { ...v, col } : v)
              : [...pivot.values, { col, agg: "sum" }];
            if (update({ ...pivot, calc: list, values })) setCalcEdit(null);
          }}
          remove={(old) => {
            const next = withPivotValues(pivot, pivot.values.filter((v) => v.col !== "calc:" + old));
            if (update({ ...next, calc: calcs.filter((x) => x.name !== old) })) setCalcEdit(null);
          }}
        />
      )}
    </div>
  );
}
