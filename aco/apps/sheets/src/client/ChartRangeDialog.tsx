import { ui } from "./i18n";
import { useRef, useState } from "react";
import { MAX_CHART_RANGES, RANGE_HINT, chartSourceRange, normalizeChartRange } from "../shared/charts.js";
import { parseSelectionAddress } from "../shared/addresses.js";
import type { Chart, Sheet } from "./types";
import * as cmd from "./commands";
import { I } from "./icons";
import { Dialog, toast } from "./ui";
import { RangePreview } from "./RangePreview";

export function ChartRangeDialog({ ctx, chart, range, close, create, initialSource }: {
  ctx: cmd.Ctx; chart?: Chart; range: string; close: () => void;
  initialSource?: string; create?: (source: Sheet, range: string) => boolean;
}) {
  const { sheet: host, ctl } = ctx;
  const [sources] = useState(() => ctl.doc.sheets.filter((s) => !s.hidden || s.id === chart?.sourceSheet));
  const [sourceId, choose] = useState(chart?.sourceSheet ?? initialSource ?? host.id);
  const { sheet, values } = ctx.layout.chartInput(sourceId);
  const [ranges, set] = useState(() => range.split(/[,，]/).map((v) => v.trim()).slice(0, MAX_CHART_RANGES));
  const [active, select] = useState(0);
  const fields = useRef<HTMLDivElement>(null);
  const normalized = sheet.id === sourceId && normalizeChartRange(ranges.join(","), sheet);
  const changeSheet = (id: string) => {
    choose(id);
    select(0);
    const original = chart?.sourceSheet ?? initialSource ?? host.id;
    set(id === original ? range.split(/[,，]/).map((v) => v.trim()) : [chartSourceRange(ctl.valuesOf(id))]);
  };
  const replace = (i: number, text: string) => set(ranges.map((v, j) => j === i ? text.toUpperCase() : v));
  const accept = () => {
    const current = ctl.sheet(host.id);
    const source = ctl.displaySheet(sourceId);
    const item = current?.charts.find((v) => v.id === chart?.id);
    if (!current || (chart && !item)) return toast(ui("该图表已被删除"), "error");
    if (!source || sheet.id !== sourceId || item?.range !== chart?.range || item?.sourceSheet !== chart?.sourceSheet ||
        source.cols !== sheet.cols || source.rows !== sheet.rows) {
      return toast(ui("数据范围或工作表大小已变更，请重新打开选择"), "error");
    }
    if (!normalized) return toast(ui(RANGE_HINT), "error");
    if (create) {
      if (create(source, normalized)) close();
      return;
    }
    if (!item) return;
    const sourceSheet = sourceId === host.id ? null : sourceId;
    if ((normalized === item.range && sourceSheet === (item.sourceSheet ?? null)) ||
        cmd.dispatch(ctx, [{ type: "chart", sheet: host.id, action: "update", item: { id: item.id, range: normalized, sourceSheet } }],
      { requireUnchanged: true })) close();
  };
  const focus = (i: number) => {
    select(i);
    requestAnimationFrame(() => fields.current?.querySelectorAll("input")[i]?.focus());
  };
  const other = ranges.flatMap((value, i) => {
    const b = i !== active && parseSelectionAddress(value, sheet);
    return b ? [b] : [];
  });
  return <Dialog title={ui("选择数据范围")} width={768} onClose={close} onOk={accept} okDisabled={!normalized}>
    <div className="chart-ranges">
      {sources.length > 1 && <label className="chart-source-sheet">{ui("来源工作表")}
        <select className="select" value={sourceId} onChange={(e) => changeSheet(e.target.value)}>
          {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>}
      <div ref={fields} className="chart-range-list">
        {ranges.map((value, i) => <div key={i} className={"chart-range-row" + (i === active ? " active" : "")}>
          <span>{sheet.name}</span>
          <input className="input mono" aria-label={ui("数据范围 {0}", (i + 1))} autoFocus={i === 0}
            aria-invalid={!!value && (!parseSelectionAddress(value, sheet) || value === "全选")} placeholder={ui("输入或在下方框选范围")}
            value={value} onFocus={() => select(i)} onChange={(e) => replace(i, e.target.value)} />
          <button className="icon-btn" aria-label={ui("移除范围 {0}", (i + 1))} disabled={ranges.length === 1}
            onClick={() => { set(ranges.filter((_, j) => i !== j)); focus(Math.min(i, ranges.length - 2)); }}><I.trash /></button>
        </div>)}
      </div>
      <div className="chart-range-add">
        <button className="link-btn" disabled={ranges.length >= MAX_CHART_RANGES}
          onClick={() => { set([...ranges, ""]); focus(ranges.length); }}><I.plus size={14} />{ui("添加其他范围")}</button>
        <button className="link-btn" onClick={() => { choose(host.id); set(cmd.selectedAreas(ctx).split(",")); focus(0); }}>{ui("使用当前选区")}</button>
      </div>
      <RangePreview key={sourceId + "-" + active} sheet={sheet} values={values} reader={ctl.rulesFor(values)}
        range={ranges[active]} other={other} change={(value) => replace(active, value)} />
      {normalized || ranges.some((v) => !v.trim()) ? <div className="muted">{ui("先选择上方的输入框，再在表格中拖选对应的范围。")}</div>
        : <div role="alert" className="import-error">{RANGE_HINT}</div>}
    </div>
  </Dialog>;
}
