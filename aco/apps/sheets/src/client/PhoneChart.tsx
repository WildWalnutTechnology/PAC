import { ui } from "./i18n";
import { useState } from "react";
import { CHART_THEMES, RANGE_HINT, chartOptionsProblem, chartSourceRange, normalizeChartRange } from "../shared/charts.js";
import { CHART_TYPES, ChartView, chartData } from "./Chart";
import { supportsNumericCategories } from "../shared/chartScale.js";
import { I } from "./icons";
import { PhoneIcons } from "./PhoneIcons";
import { PhonePanel, Segments, SwitchRow } from "./PhoneTools";
import { dispatch, type Ctx } from "./commands";
import type { Chart } from "./types";

const quickTypes = [
  ["column", ui("柱状图"), PhoneIcons.chart], ["bar", ui("条形图"), PhoneIcons.bar], ["line", ui("折线图"), PhoneIcons.line], ["pie", ui("饼图"), PhoneIcons.pie],
] as const;

type Options = NonNullable<Chart["options"]>;

export function PhoneChart({ ctx, chart, close, advanced }: {
  ctx: Ctx; chart: Chart; close: () => void; advanced: () => void;
}) {
  const [initial] = useState(chart);
  const [tab, setTab] = useState(ui("类型"));
  const [type, setType] = useState(chart.type);
  const [title, setTitle] = useState(chart.title);
  const [range, setRange] = useState(chart.range);
  const [sourceId, choose] = useState(chart.sourceSheet ?? ctx.sheet.id);
  const [edits, setEdits] = useState<Options>({});
  const [error, setError] = useState("");
  const patch = (values: Options) => setEdits({ ...edits, ...values });
  const options = { ...initial.options, ...edits };
  const original = initial.sourceSheet ?? ctx.sheet.id;
  if (sourceId !== original) delete options.fields;
  const changeSource = (id: string) => {
    choose(id);
    setRange(id === original ? initial.range : chartSourceRange(ctx.ctl.valuesOf(id)));
    setError("");
  };
  const { sheet: source, values, hidden } = ctx.layout.chartInput(sourceId);
  const normalized = normalizeChartRange(range, source);
  const valid = source.id === sourceId && (!!normalized || (!!initial.snapshot && !range.trim() && ctx.sheet.id === sourceId));
  const sourceSheet = sourceId === ctx.sheet.id ? null : sourceId;
  const preview = { ...initial, type, title, sourceSheet, range: valid ? normalized : initial.range, options, w: 390, h: 258 };
  const data = tab === ui("数据") && valid && !!normalized ? chartData(preview, source, values, hidden) : null;
  const conflict = initial !== chart && JSON.stringify(initial) !== JSON.stringify(chart);

  // 在确认时只写用户调整的字段。取消或协作者已修改同一图表时不提交草稿。
  const apply = (next: () => void) => {
    if (conflict || !valid) return;
    const problem = chartOptionsProblem(options);
    if (problem) return setError(ui(problem));
    const item: Partial<Chart> = {};
    if (type !== initial.type) item.type = type;
    if (title !== initial.title) item.title = title;
    if (normalized !== initial.range) item.range = normalized;
    if (sourceSheet !== (initial.sourceSheet ?? null)) item.sourceSheet = sourceSheet;
    if (Object.keys(edits).length) item.options = options;
    if (Object.keys(item).length && !dispatch(ctx, [
      { type: "chart", sheet: ctx.sheet.id, action: "update", item: { ...item, id: chart.id } },
    ], { label: ui("编辑图表"), requireUnchanged: true })) return setError(ui("未能更新图表，请检查范围和编辑权限。"));
    next();
  };

  const legend = <label className="ph-row"><PhoneIcons.list size={20} />{ui("图例")}
    <select aria-label={ui("图例位置")} value={options.legend ?? "bottom"} onChange={(e) => patch({ legend: e.target.value as Options["legend"] })}>
      <option value="bottom">{ui("底部")}</option><option value="top">{ui("顶部")}</option><option value="right">{ui("右侧")}</option><option value="none">{ui("无")}</option>
    </select>
  </label>;
  const labels = <SwitchRow checked={!!options.labels} toggle={(labels) => patch({ labels })}>{ui("显示数据标签")}</SwitchRow>;

  return <PhonePanel full title={ui("编辑图表")} subtitle={ctx.sheet.name} close={close} done={() => apply(close)} disabled={conflict || !valid}>
    <div className="ph-chart-preview">
      <ChartView chart={preview} sheet={source} values={values} hidden={hidden} />
      <i /><i /><i /><i />
    </div>
    <Segments items={[ui("类型"), ui("数据"), ui("样式")]} active={tab} choose={setTab} />
    {(error || conflict || !valid) && <p className="ph-error" role="alert">
      {conflict ? ui("图表已更新，请关闭后重新编辑。") : !valid ? ui(RANGE_HINT) : error}
    </p>}
    {tab === ui("类型") && <>
      <div className="ph-group ph-chart-types">
        {quickTypes.map(([code, label, Icon]) => <button key={code} onClick={() => setType(code)} aria-pressed={type === code}>
          <Icon size={42} />{label}
        </button>)}
      </div>
      <div className="ph-group">
        <button className="ph-row" onClick={() => setTab(ui("数据"))}><PhoneIcons.range size={20} />{ui("数据区域")}
          <small>{range || ui("Excel 内嵌数据")}</small><I.chevronRight />
        </button>
        {legend}
        {labels}
      </div>
      <div className="ph-group">
        <label className="ph-row">{ui("全部图表类型")}
          <select aria-label={ui("全部图表类型")} value={type} onChange={(e) => setType(e.target.value as Chart["type"])}>
            {CHART_TYPES.map((current) => <option key={current.type} value={current.type}>{current.label}</option>)}
          </select>
        </label>
      </div>
    </>}
    {tab === ui("数据") && <div className="ph-group">
      {ctx.ctl.doc.sheets.length > 1 && <label className="ph-row">{ui("来源工作表")}
        <select value={sourceId} onChange={(e) => changeSource(e.target.value)}>
          {ctx.ctl.doc.sheets.filter((s) => !s.hidden || s.id === initial.sourceSheet).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>}
      <label className="ph-row">{ui("数据区域")}<input aria-label={ui("图表数据范围")} value={range} aria-invalid={!valid}
        placeholder={initial.snapshot ? ui("Excel 内嵌数据") : "A1:F7"} onChange={(e) => setRange(e.target.value.toUpperCase())} /></label>
      {(!initial.snapshot || normalized) && <>
        <SwitchRow checked={!!options.seriesInRows} toggle={(seriesInRows) => patch({ seriesInRows })}>{ui("切换行列")}</SwitchRow>
        {data && !data.frequency && <>
          <SwitchRow checked={data.headerRow} toggle={(headerRow) => patch({ headerRow })}>{options.seriesInRows ? ui("首行为类别") : ui("首行为标题")}</SwitchRow>
          <SwitchRow checked={data.categoryColumn} toggle={(categoryColumn) => patch({ categoryColumn })}>{options.seriesInRows ? ui("首列为标题") : ui("首列为类别")}</SwitchRow>
          {supportsNumericCategories(type) && data.categoryNumbers &&
            <SwitchRow checked={options.labelAsText !== false} toggle={(labelAsText) => patch({ labelAsText })}>{ui("将标签视为文本")}</SwitchRow>}
        </>}
        <SwitchRow checked={!!options.showHidden} toggle={(showHidden) => patch({ showHidden })}>{ui("显示隐藏与被筛选的数据")}</SwitchRow>
        <SwitchRow checked={!!options.aggregate} toggle={(aggregate) => patch({ aggregate })}>{ui("汇总相同的类别")}</SwitchRow>
      </>}
    </div>}
    {tab === ui("样式") && <div className="ph-group">
      <label className="ph-row">{ui("图表标题")}<input maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <SwitchRow checked={options.showTitle !== false} toggle={(showTitle) => patch({ showTitle })}>{ui("显示标题")}</SwitchRow>
      {legend}
      {labels}
      <SwitchRow checked={options.gridlines !== false} toggle={(gridlines) => patch({ gridlines })}>{ui("网格线")}</SwitchRow>
      <label className="ph-row">{ui("主题色")}<select value={options.theme ?? "standard"}
        onChange={(e) => patch({ theme: e.target.value as Options["theme"] })}>
        {Object.entries(CHART_THEMES).map(([key, theme]) => <option key={key} value={key}>{ui(theme.name)}</option>)}
      </select></label>
    </div>}
    <div className="ph-group">
      <button className="ph-row" disabled={conflict || !valid} onClick={() => apply(advanced)}>{ui("应用并打开高级设置")}<I.chevronRight /></button>
    </div>
  </PhonePanel>;
}
