import { ui } from "./i18n";
import { useState } from "react";
import { chartFieldPatch, chartNameCell, matchChartField } from "../shared/chartFields.js";
import { chartRanges } from "../shared/chartRanges.js";
import { formatCell } from "../shared/format.js";
import type { ChartData, ChartField, FieldSource } from "./Chart";
import * as cmd from "./commands";
import { I } from "./icons";
import { RangePreview } from "./RangePreview";
import type { Chart } from "./types";
import { Dialog, Menu, Popover, showDialog, toast, type MenuItem } from "./ui";

type FieldContext = {
  ctx: cmd.Ctx;
  chart: Chart;
  data: ChartData;
  category?: boolean;
  before?: FieldSource;
};
type Change = { after?: FieldSource; name?: string; offset?: number };

function commit({ ctx, chart, data, before, category }: FieldContext, change: Change) {
  const current = ctx.ctl.sheet(ctx.sheet.id);
  const item = current?.charts.find((c) => c.id === chart.id);
  if (!item || !current) {
    toast(ui("该图表已被删除"), "error");
    return false;
  }
  const source = ctx.layout.chartInput(chart.sourceSheet).sheet;
  const next = ctx.ctl.displaySheet(chart.sourceSheet ?? current.id);
  if (!next || item.sourceSheet !== chart.sourceSheet || item.range !== chart.range || item.type !== chart.type ||
      next.cols !== source.cols || next.rows !== source.rows || JSON.stringify(item.options) !== JSON.stringify(chart.options)) {
    toast(ui("图表或数据范围已变更，请重新选择"), "error");
    return false;
  }
  const { patch, problem } = chartFieldPatch(item, next, data, { before, category, ...change });
  if (!patch) {
    toast(problem ? ui(problem) : ui("无法调整系列"), "error");
    return false;
  }
  return cmd.dispatch(ctx, [{ type: "chart", sheet: current.id, action: "update", item: { id: chart.id, ...patch } }],
    { requireUnchanged: true });
}

function FieldDialog({ config, close }: { config: FieldContext; close: () => void }) {
  const { before, ctx, chart, data } = config;
  const { ctl } = ctx;
  const { sheet, values } = ctx.layout.chartInput(chart.sourceSheet);
  const [active, setActive] = useState<"name" | "values">(before ? "name" : "values");
  const [source, setSource] = useState(before?.valueRange ?? "");
  const [customName, setName] = useState<string | undefined>(before?.nameCell !== before?.autoName ? before?.nameCell : undefined);
  const { source: after, problem } = matchChartField(chart, sheet, data.nameAt, source);
  const name = customName ?? after?.nameCell ?? "";
  const nameRef = chartNameCell(name, sheet);
  const issue = (name && !nameRef ? ui("名称只能引用一个单元格") : source && problem && ui(problem)) || "";
  const focusName = active === "name";
  const label = nameRef ? String(formatCell(values[nameRef], sheet.styles[nameRef]?.nf).text) : "";
  const regions = chartRanges(source, sheet) ?? [];
  const other = focusName ? regions : [...(chartRanges(nameRef, sheet) ?? []), ...regions.slice(1)];
  const accept = () => {
    if (!after || issue) return;
    if (commit(config, { after, name })) close();
  };
  return <Dialog title={ui("选择数据范围")} width={710} onClose={close} onOk={accept} okDisabled={!after || !!issue}>
    <div className="chart-ranges">
      <div className="chart-bindings">
        <label>{ui("名称")}<input className="input mono" aria-label={ui("名称引用")} autoFocus={!!before}
          aria-invalid={!!name && !nameRef} placeholder={ui("自动")} value={name} onFocus={() => setActive("name")}
          onChange={(e) => setName(e.target.value.trim().toUpperCase())} /></label>
        <label>{ui("值")}<input className="input mono" aria-label={ui("值引用")} autoFocus={!before}
          aria-invalid={!!source && !!problem} placeholder={ui("添加范围")} value={source} onFocus={() => setActive("values")}
          onChange={(e) => setSource(e.target.value.toUpperCase())} /></label>
      </div>
      {issue ? <div role="alert" className="import-error">{issue}</div> :
        <div className="muted chart-source-hint">{sheet.name}{label && " · " + label}</div>}
      <RangePreview key={active} sheet={sheet} values={values} reader={ctl.rulesFor(values)}
        range={focusName ? name : source.split(/[,，]/)[0]} other={other} change={focusName ? setName : setSource} />
      <div className="muted">{focusName ? ui("选择一个单元格作为名称。修改单元格时，图例会同步更新。") :
        chart.options?.seriesInRows ? ui("请在下方框选与原数据列对齐的一行。") : ui("请在下方框选与原数据行对齐的一列。")}</div>
    </div>
  </Dialog>;
}

export function openChartField(config: FieldContext) {
  showDialog((close) => <FieldDialog config={config} close={close} />);
}

export function FieldSelect({ config, field }: { config: FieldContext; field?: ChartField }) {
  const { data, category, before } = config;
  const [anchor, setAnchor] = useState<HTMLElement>();
  const [query, setQuery] = useState("");
  const close = () => { setAnchor(undefined); setQuery(""); };
  const choices = [...(data.category ? [{ ...data.category, name: data.categoryName }] : []), ...data.fields ?? []]
    .filter((item) => [item.name, item.nameCell, item.valueRange].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const choose = (after: FieldSource) => {
    if (before?.slot === after.slot || commit(config, { after })) close();
  };
  return <>
    <button className="chart-source" aria-expanded={!!anchor} aria-label={category ? ui("选择类别") : ui("选择系列 {0}", field?.key)}
      title={before?.valueRange} onClick={(e) => anchor ? close() : setAnchor(e.currentTarget)}>
      <span className="series-name">{field?.name || data.categoryName || before?.valueRange || ui("自动编号")}</span>
      {(field?.name || data.categoryName) && <span className="mono">{before?.valueRange}</span>}
    </button>
    {anchor && <Popover anchor={anchor} onClose={close} className="chart-field-picker">
      <div className="chart-field-search">
        <I.search size={15} />
        <input aria-label={ui("查找图表字段")} autoFocus value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && choices.length === 1) choose(choices[0]); }} />
        <button className="icon-btn" aria-label={ui("选择自定义范围")} data-tip={ui("选择数据范围")}
          onClick={() => { close(); openChartField(config); }}><I.gridlines size={15} /></button>
      </div>
      <div className="chart-field-results">
        {choices.map((item) => <button key={item.slot} className="chart-source" aria-pressed={item.slot === before?.slot}
          title={item.valueRange} onClick={() => choose(item)}>
          <span className="series-name">{item.name || item.valueRange}</span>
          {item.name && <span className="mono">{item.valueRange}</span>}
          {item.slot === before?.slot && <I.check size={15} />}
        </button>)}
        {!choices.length && <div className="empty-hint">{ui("未找到相应字段")}</div>}
      </div>
    </Popover>}
  </>;
}

export function FieldMenu({ config, field }: { config: FieldContext; field?: ChartField }) {
  const { category, before, data } = config;
  const [anchor, set] = useState<HTMLElement>();
  const close = () => set(undefined);
  const items: MenuItem[] = [{ label: ui("编辑"), onClick: () => openChartField(config) }];
  if (field && data.fields) {
    items.push({ label: ui("上移"), disabled: field === data.fields[0], onClick: () => commit(config, { offset: -1 }) },
      { label: ui("下移"), disabled: field === data.fields.at(-1), onClick: () => commit(config, { offset: 1 }) });
  }
  if (before) items.push("-", { label: ui("移除"), danger: true, disabled: field && !field.hidden && data.series.length < 2,
    onClick: () => commit(config, {}) });
  return <>
    <button className="icon-btn chart-field-menu" aria-expanded={!!anchor} aria-label={category ? ui("编辑分类范围") : ui("编辑系列 {0}", field?.key)}
      onClick={(e) => set(anchor ? undefined : e.currentTarget)}><I.more size={15} /></button>
    {anchor && <Popover anchor={anchor} onClose={close} placement="bottom-end"><Menu items={items} width={146} onClose={close} /></Popover>}
  </>;
}
