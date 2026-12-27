import { ui } from "./i18n";
// 图表侧栏只写入当前调整的属性，输入框确认后再提交，以便一次撤销整段输入。
import { useEffect, useMemo, useState } from "react";
import {
  AGGREGATIONS, DEFAULT_GAP, MARKER_SHAPES, MAX_POINTS, MAX_SERIES, RANGE_HINT, chartColors, chartOptionsProblem, chartTitle, normalizeChartRange,
} from "../shared/charts.js";
import { fieldStyle } from "../shared/chartFields.js";
import { supportsNumericCategories } from "../shared/chartScale.js";
import { chartData, type ChartField, type ChartData } from "./Chart";
import { FieldMenu, FieldSelect, openChartField } from "./ChartFieldEditor";
import { ChartPicker } from "./ChartPicker";
import { ChartRangeDialog } from "./ChartRangeDialog";
import * as cmd from "./commands";
import { I } from "./icons";
import type { Chart, Aggregation } from "./types";
import { ColorPicker, Popover, showDialog, toast } from "./ui";

type Options = NonNullable<Chart["options"]>;
type FieldOptions = NonNullable<Options["series"]>[string];
type Edit = (patch: Options) => boolean;

function Toggle({ value, onChange, children }: { value: boolean; onChange: (v: boolean) => void; children: string }) {
  return <label className="check-row"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />{children}</label>;
}

function Entry({ label, value, placeholder, submit }: {
  label: string; value?: string | number; placeholder?: string; submit: (text: string) => boolean;
}) {
  const initial = String(value ?? "");
  const [text, set] = useState(initial);
  useEffect(() => set(initial), [initial]);
  return <input className="input" aria-label={label} value={text} placeholder={placeholder ?? label}
    onChange={(e) => set(e.target.value)} onBlur={() => {
      if (text !== initial) { submit(text.trim()); set(initial); }
    }}
    onKeyDown={(e) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Escape") { e.stopPropagation(); set(initial); }
      if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
    }} />;
}

function Tint({ color, label, onPick }: { color?: string; label: string; onPick: (v?: string) => void }) {
  const [anchor, set] = useState<HTMLElement>();
  const pick = (value?: string) => { onPick(value); set(undefined); };
  return <>
    <button aria-label={label} data-tip={label} className="chart-tint" onClick={(e) => set(anchor ? undefined : e.currentTarget)}>
      <i style={{ background: color ?? (label === ui("图表字体颜色") ? "var(--text)" : "var(--surface)") }} /><I.chevronDown size={11} />
    </button>
    {anchor && <Popover anchor={anchor} onClose={() => set(undefined)}>
      <ColorPicker value={color} onPick={pick} onReset={() => pick()} resetLabel={ui("恢复默认")} />
    </Popover>}
  </>;
}

function Size({ value, label, onChange }: { value: number; label: string; onChange: (v: number) => void }) {
  return <select className="select" aria-label={label} value={value} onChange={(e) => onChange(Number(e.target.value))}>
    {[9, 10, 11, 12, 13, 14, 16, 18, 20, 24].map((size) => <option key={size} value={size}>{size}</option>)}
  </select>;
}

function Summary({ label, value, onChange }: { label: string; value: string; onChange: (v: Aggregation) => void }) {
  return <select className="select chart-method" aria-label={label} value={value} onChange={(e) => onChange(e.target.value as Aggregation)}>
    {Object.entries(AGGREGATIONS).map(([key, text]) => <option value={key} key={key}>{ui(text)}</option>)}
  </select>;
}

function FieldRow({ field, ctx, chart, data, edit, color, aggregate, last }: {
  field: ChartField; ctx: cmd.Ctx; chart: Chart; data: ChartData;
  edit: (values: FieldOptions) => boolean; color: boolean; aggregate?: boolean; last: boolean;
}) {
  const { type } = chart;
  const config = { ctx, chart, data, before: field };
  return <div className={"chart-series" + (field.hidden ? " hidden-series" : "")}>
    <div className="series-row">
      {color ? <Tint label={ui("{0}系列颜色", field.name)} color={field.color} onPick={(color) => edit({ color })} /> :
        <input type="checkbox" checked={!field.hidden} disabled={!field.hidden && last} aria-label={ui("显示系列 {0}", field.key)}
          onChange={(e) => edit({ hidden: !e.target.checked })} />}
      {color || chart.snapshot ? <span className="series-name" title={field.valueRange || field.name}>{field.name}</span> : <FieldSelect config={config} field={field} />}
      {!color && aggregate && <Summary label={ui("{0}汇总方式", field.key)} value={field.aggregation} onChange={(aggregation) => edit({ aggregation })} />}
      {!color && !chart.snapshot && <FieldMenu config={config} field={field} />}
    </div>
    {type === "combo" && !field.hidden && !color && <div className="chart-two chart-combo">
      <select className="select" aria-label={ui("{0}图表类型", field.key)} value={field.type}
        onChange={(e) => edit({ type: e.target.value as FieldOptions["type"] })}>
        <option value="column">{ui("柱状图")}</option><option value="line">{ui("折线图")}</option>
        <option value="area">{ui("面积图")}</option><option value="scatter">{ui("散点图")}</option>
      </select>
      <select className="select" aria-label={ui("{0}坐标轴", field.key)} value={field.axis}
        onChange={(e) => edit({ axis: e.target.value as FieldOptions["axis"] })}>
        <option value="left">{ui("左轴")}</option><option value="right">{ui("右轴")}</option>
      </select>
    </div>}
  </div>;
}

function AxisLimits({ options, change }: { options: Options; change: Edit }) {
  const submit = (key: "yMin" | "yMax", text: string) => change({ [key]: text ? Number(text) : undefined });
  return <div className="chart-two">
    <label>{ui("最小值")}<Entry label={ui("坐标轴最小值")} placeholder={ui("自动")} value={options.yMin} submit={(v) => submit("yMin", v)} /></label>
    <label>{ui("最大值")}<Entry label={ui("坐标轴最大值")} placeholder={ui("自动")} value={options.yMax} submit={(v) => submit("yMax", v)} /></label>
  </div>;
}

export function ChartPanel({ ctx, id, close }: { ctx: cmd.Ctx; id: string; close: () => void }) {
  const chart = ctx.sheet.charts.find((c) => c.id === id);
  const [range, setRange] = useState(chart?.range ?? "");
  const [tab, setTab] = useState<"data" | "style">("data");
  useEffect(() => setRange(chart?.range ?? ""), [chart?.range]);
  const { sheet: source, values, hidden } = ctx.layout.chartInput(chart?.sourceSheet);
  const data = useMemo(() => chart && chartData(chart, source, values, hidden), [chart, source, values, hidden]);
  if (!chart || !data) return <div className="empty-hint">{ui("图表已删除")}</div>;
  const { type } = chart;
  const o = chart.options ?? {};
  const update = (patch: Partial<Chart>) => cmd.dispatch(ctx,
    [{ type: "chart", sheet: ctx.sheet.id, action: "update", item: { id, ...patch } }], { requireUnchanged: true });
  const opt: Edit = (patch) => {
    const current = ctx.ctl.sheet(ctx.sheet.id)?.charts.find((c) => c.id === id);
    if (!current) return false;
    const options = { ...current.options, ...patch };
    const problem = chartOptionsProblem(options);
    if (problem) { toast(ui(problem), "error"); return false; }
    return update({ options });
  };
  const fieldEdit = (field: ChartField, patch: FieldOptions) => {
    const options = ctx.ctl.sheet(ctx.sheet.id)?.charts.find((c) => c.id === id)?.options;
    const previous = fieldStyle(options, field.slot, field.key);
    return opt({ fields: { ...options?.fields, [field.slot]: { ...previous, ...patch } } });
  };
  const cartesian = ["column", "bar", "line", "area", "combo", "pareto", "waterfall", "scatter", "bubble"].includes(type);
  const numeric = type === "scatter" || type === "bubble";
  const stacked = ["column", "bar", "area", "combo"].includes(type);
  const lines = ["line", "area", "combo", "pareto"].includes(type);
  const normalized = normalizeChartRange(range, source);
  const usingSnapshot = !!chart.snapshot && !range.trim();
  const changeRange = () => {
    if (!normalized || normalized === chart.range) return;
    if (!update({ range: normalized })) setRange(chart.range);
  };
  const chooseRange = () => {
    showDialog((dismiss) => <ChartRangeDialog ctx={ctx} chart={chart} range={range} close={dismiss} />);
  };
  const changeAggregation = (aggregation: Aggregation) => {
    const series = Object.fromEntries(Object.entries(o.series ?? {}).map(([key, v]) => [key, { ...v, aggregation: undefined }]));
    const fields = Object.fromEntries(Object.entries(o.fields ?? {}).map(([key, v]) => [key, { ...v, aggregation: undefined }]));
    opt({ aggregation, series, fields });
  };
  const fields = (color: boolean) => data.fields?.filter((s) => !color || !s.hidden).map((field) =>
    <FieldRow key={field.slot} field={field} chart={chart} data={data} ctx={ctx} color={color} last={data.fields?.filter((s) => !s.hidden).length === 1} aggregate={o.aggregate}
      edit={(values) => fieldEdit(field, values)} />);
  const category = { ctx, chart, data, category: true, before: data.category };
  const showLegend = o.legend !== "none";
  const defaultTitle = chartTitle({ ...chart, title: "", options: { showTitle: true } }, data, ui("未命名图表"));
  return <div className="chart-panel">
    <div className="chart-tabs" onClick={(e) => {
      if ((e.target as HTMLElement).closest('button[aria-pressed="false"]')) e.currentTarget.closest(".panel-body")?.scrollTo(0, 0);
    }}>
      <button aria-pressed={tab === "data"} onClick={() => setTab("data")}>{ui("类型与数据")}</button>
      <button aria-pressed={tab === "style"} onClick={() => setTab("style")}>{ui("自定义样式")}</button>
    </div>
    {tab === "data" ? <>
      <section>
        <ChartPicker chart={chart} update={(type) => update({ type })} setTheme={(theme) => opt({ theme })} />
        <div className="field-label">{ui("图表选项")}</div>
        <div className="chart-two">
          <Toggle value={o.showTitle !== false} onChange={(showTitle) => opt({ showTitle })}>{ui("图表标题")}</Toggle>
          {type !== "wordcloud" && <Toggle value={showLegend} onChange={(v) => opt({ legend: v ? "bottom" : "none" })}>{ui("图例")}</Toggle>}
          {type !== "wordcloud" && <Toggle value={!!o.labels} onChange={(labels) => opt({ labels })}>{ui("数据标签")}</Toggle>}
          {cartesian && <Toggle value={o.axes !== false} onChange={(axes) => opt({ axes })}>{ui("坐标轴")}</Toggle>}
          {(cartesian || type === "radar") && <Toggle value={o.gridlines !== false} onChange={(gridlines) => opt({ gridlines })}>{ui("网格线")}</Toggle>}
        </div>
      </section>
      <section>
        <div className="field-label">{ui("数据范围")}</div>
        {chart.sourceSheet && <div className="muted chart-source-hint" title={source.name}>{ui("来源工作表 · {0}", source.name)}</div>}
        <div className="chart-range-control">
          <input className="input mono" aria-label={ui("图表数据范围")} aria-invalid={!normalized && !usingSnapshot}
            placeholder={chart.snapshot ? ui("Excel 内嵌数据") : undefined} value={range} onChange={(e) => setRange(e.target.value.toUpperCase())}
            onBlur={(e) => { if (!e.relatedTarget?.closest(".chart-range-control")) changeRange(); }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") { e.stopPropagation(); setRange(chart.range); }
            }} />
          <button className="icon-btn" data-tip={ui("选择数据范围")} aria-label={ui("选择数据范围")} onClick={chooseRange}><I.gridlines size={15} /></button>
        </div>
        {chart.snapshot && <div className="chart-static-note">{ui("此图表使用 Excel 内嵌的静态数据。选择数据范围后，图表会改用单元格数据并随之更新。")}</div>}
        {!normalized && !usingSnapshot && <div className="import-error">{ui(RANGE_HINT)}</div>}
        {(normalized || usingSnapshot) && data.message && <div className="muted">{ui(data.message)}</div>}
        {(data.truncatedPoints || data.truncatedSeries) && <div className="muted">{ui("每张图最多显示 {0} 个分类、{1} 个系列，已按选取顺序截取。", MAX_POINTS, MAX_SERIES)}</div>}
        {!chart.snapshot && <div className="chart-two chart-header-options">
          {(!data.frequency || !o.seriesInRows) && <Toggle value={data.headerRow} onChange={(headerRow) => opt({ headerRow })}>{o.seriesInRows ? ui("首行为类别") : ui("首行为标题")}</Toggle>}
          {(!data.frequency || o.seriesInRows) && <Toggle value={data.categoryColumn} onChange={(categoryColumn) => opt({ categoryColumn })}>{o.seriesInRows ? ui("首列为标题") : ui("首列为类别")}</Toggle>}
        </div>}
        {data.frequency && <div className="muted">{ui("按非空记录的出现次数统计，同一类别自动合并。")}</div>}
        {!numeric && !chart.snapshot && !data.frequency && <>
          <div className="field-label">{type === "wordcloud" ? ui("关键词") : type === "bar" ? ui("纵轴（类别）") : ui("横轴（类别）")}</div>
          <div className="chart-category">
            <I.gridlines size={14} /><FieldSelect config={category} /><FieldMenu config={category} />
          </div>
          {supportsNumericCategories(type) && data.categoryNumbers && (
            <Toggle value={o.labelAsText !== false} onChange={(labelAsText) => opt({ labelAsText })}>{ui("将标签视为文本")}</Toggle>
          )}
          {supportsNumericCategories(type) && o.labelAsText === false && !data.categoryNumbers && data.category && (
            <div className="muted">{ui("类别中有空白或非数字，已按文本等距显示。")}</div>
          )}
          <Toggle value={!!o.aggregate} onChange={(aggregate) => opt({ aggregate })}>{ui("汇总相同的类别")}</Toggle>
        </>}
        {type === "pareto" && <>
          <label className="chart-setting">{ui("类别个数")}
            <Entry label={ui("类别个数")} placeholder={ui("全部")} value={o.paretoLimit}
              submit={(v) => opt({ paretoLimit: v ? Number(v) : undefined })} />
          </label>
          <div className="muted">{data.combined ? ui("已将其余 {0} 个类别合并为“其他”。", data.combined) : ui("按数值降序显示，超出个数的类别合并为“其他”。")}</div>
        </>}
        {!data.frequency && <>
        <div className="field-label chart-series-title">
          {numeric ? ui("数值系列") : type === "bar" ? ui("横轴（系列）") : type === "wordcloud" ? ui("频次") : ui("纵轴（系列）")}
          {o.aggregate && <Summary label={ui("全部系列汇总方式")} value={o.aggregation ?? "sum"} onChange={changeAggregation} />}
        </div>
        {fields(false)}
        </>}
        {!chart.snapshot && <>
          <button className="link-btn chart-add-field" disabled={(data.fields?.length ?? 0) >= MAX_SERIES}
            onClick={() => openChartField({ ctx, chart, data })}><I.plus size={14} />{ui("添加系列")}</button>
          <button className="btn chart-transpose" aria-pressed={!!o.seriesInRows} onClick={() => opt({ seriesInRows: !o.seriesInRows })}>{ui("切换行列")}</button>
        </>}
      </section>
      <section>
        <div className="field-label">{ui("更多设置")}</div>
        {stacked && <label className="chart-setting">{ui("堆叠方式")}
          <select aria-label={ui("堆叠方式")} className="select" value={o.stacked === true ? "normal" : o.stacked || "none"}
            onChange={(e) => opt({ stacked: e.target.value as Options["stacked"] })}>
            <option value="none">{ui("无")}</option><option value="normal">{ui("标准堆叠")}</option><option value="percent">{ui("百分比堆叠")}</option>
          </select>
        </label>}
        {lines && <label className="chart-setting">{ui("折线类型")}
          <select aria-label={ui("折线类型")} className="select" value={o.lineType ?? "straight"}
            onChange={(e) => opt({ lineType: e.target.value as Options["lineType"] })}>
            <option value="straight">{ui("折线")}</option><option value="smooth">{ui("平滑折线")}</option><option value="step">{ui("阶梯图")}</option>
          </select>
        </label>}
        <label className="chart-setting">{ui("将空单元格在图表显示为")}
          <select aria-label={ui("空单元格显示方式")} className="select" value={o.empty ?? "gap"} onChange={(e) => opt({ empty: e.target.value as Options["empty"] })}>
            <option value="gap">{ui("空")}</option><option value="zero">{ui("零")}</option>
            {lines && <option value="connect">{ui("用直线连接数据点")}</option>}
          </select>
        </label>
        {!chart.snapshot && <Toggle value={!!o.showHidden} onChange={(showHidden) => opt({ showHidden })}>{ui("显示隐藏与被筛选的数据")}</Toggle>}
      </section>
    </> : <>
      <details open>
        <summary>{ui("图表背景与字体")}</summary>
        <div className="chart-style-line">{ui("背景颜色")}<Tint label={ui("图表背景颜色")} color={o.background} onPick={(background) => opt({ background })} /></div>
        <div className="chart-style-line">{ui("字体颜色")}<Tint label={ui("图表字体颜色")} color={o.textColor} onPick={(textColor) => opt({ textColor })} /></div>
        <div className="chart-style-line">{ui("字号")}<Size label={ui("图表字号")} value={o.fontSize ?? 11} onChange={(fontSize) => opt({ fontSize })} /></div>
      </details>
      <details open>
        <summary>{ui("图表与轴标题")}</summary>
        <Toggle value={o.showTitle !== false} onChange={(showTitle) => opt({ showTitle })}>{ui("图表标题")}</Toggle>
        {o.showTitle !== false && <>
          <div className="chart-style-line"><Entry label={ui("图表标题")} value={chart.title} placeholder={defaultTitle} submit={(title) => update({ title })} />
            <Size label={ui("标题字号")} value={o.titleSize ?? 14} onChange={(titleSize) => opt({ titleSize })} /></div>
          <Entry label={ui("图表副标题")} value={o.subtitle} submit={(subtitle) => opt({ subtitle })} />
        </>}
        {cartesian && <div className="chart-two">
          <Entry label={ui("横轴标题")} value={o.xTitle} submit={(xTitle) => opt({ xTitle })} />
          <Entry label={ui("纵轴标题")} value={o.yTitle} submit={(yTitle) => opt({ yTitle })} />
        </div>}
      </details>
      {type !== "wordcloud" && <>
        <details>
          <summary>{ui("系列")}</summary>
          {!["pie", "donut", "funnel"].includes(type) && fields(true)}
          <Toggle value={!!o.labels} onChange={(labels) => opt({ labels })}>{ui("数据标签")}</Toggle>
          {["column", "bar", "combo", "pareto"].includes(type) && <label className="chart-style-line">{ui("柱间距（%）")}
            <Entry label={ui("柱间距")} value={o.gapWidth ?? DEFAULT_GAP} submit={(v) => opt({ gapWidth: v ? Number(v) : undefined })} />
          </label>}
          {lines && <>
            {type === "pareto" && <div className="chart-style-line">{ui("累计占比线条颜色")}
              <Tint label={ui("累计占比线条颜色")} color={o.paretoColor ?? chartColors(o.theme)[1]} onPick={(paretoColor) => opt({ paretoColor })} />
            </div>}
            <label className="chart-style-line">{ui("线条粗细")}
              <Entry label={ui("线条粗细")} value={o.lineWidth ?? 2} submit={(v) => opt({ lineWidth: v ? Number(v) : undefined })} />
            </label>
            <Toggle value={!!o.markers} onChange={(markers) => opt({ markers })}>{ui("显示数据点")}</Toggle>
            {o.markers && <>
              <label className="chart-style-line">{ui("数据点形状")}
                <select className="select" aria-label={ui("数据点形状")} value={o.markerShape ?? "circle"}
                  onChange={(e) => opt({ markerShape: e.target.value as Options["markerShape"] })}>
                  {Object.entries(MARKER_SHAPES).map(([k, label]) => <option key={k} value={k}>{ui(label)}</option>)}
                </select>
              </label>
              <label className="chart-style-line">{ui("数据点大小")}
                <Entry label={ui("数据点大小")} value={o.markerSize ?? 8} submit={(v) => opt({ markerSize: v ? Number(v) : undefined })} />
              </label>
            </>}
          </>}
        </details>
        <details>
          <summary>{ui("图例")}</summary>
          <select aria-label={ui("图例位置")} className="select" value={o.legend ?? "bottom"} onChange={(e) => opt({ legend: e.target.value as Options["legend"] })}>
            <option value="bottom">{ui("底部")}</option><option value="top">{ui("顶部")}</option><option value="right">{ui("右侧")}</option><option value="none">{ui("不显示")}</option>
          </select>
        </details>
      </>}
      {cartesian && <>
        <details>
          <summary>{ui("横轴")}</summary>
          <Toggle value={o.showXLabels !== false} onChange={(showXLabels) => opt({ showXLabels })}>{ui("显示横轴标签")}</Toggle>
          {!numeric && type !== "bar" && <>
            <Toggle value={!!o.reverse} onChange={(reverse) => opt({ reverse })}>{ui("逆序类别")}</Toggle>
            <label className="chart-setting">{ui("标签角度")}
              <select className="select" aria-label={ui("横轴标签角度")} value={o.labelAngle ?? "auto"}
                onChange={(e) => opt({ labelAngle: e.target.value === "auto" ? undefined : Number(e.target.value) })}>
                <option value="auto">{ui("自动")}</option><option value="0">{ui("水平")}</option><option value="45">{ui("倾斜 45°")}</option><option value="90">{ui("垂直")}</option>
              </select>
            </label>
          </>}
          {type === "bar" && <AxisLimits options={o} change={opt} />}
        </details>
        <details>
          <summary>{ui("纵轴")}</summary>
          <Toggle value={o.showYLabels !== false} onChange={(showYLabels) => opt({ showYLabels })}>{ui("显示纵轴标签")}</Toggle>
          {type !== "bar" ? <AxisLimits options={o} change={opt} /> :
            <Toggle value={!!o.reverse} onChange={(reverse) => opt({ reverse })}>{ui("逆序类别")}</Toggle>}
        </details>
        <details>
          <summary>{ui("网格线与刻度标记")}</summary>
          <Toggle value={o.axes !== false} onChange={(axes) => opt({ axes })}>{ui("坐标轴")}</Toggle>
          <Toggle value={o.gridlines !== false} onChange={(gridlines) => opt({ gridlines })}>{ui("网格线")}</Toggle>
        </details>
      </>}
    </>}
    <div className="panel-foot">
      <button className="btn danger-text" onClick={() => {
        if (cmd.dispatch(ctx, [{ type: "chart", sheet: ctx.sheet.id, action: "remove", id }])) close();
      }}>{ui("删除图表")}</button>
    </div>
  </div>;
}
