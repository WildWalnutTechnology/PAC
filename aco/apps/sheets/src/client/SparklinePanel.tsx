import { ui } from "./i18n";
import { useMemo, useState } from "react";
import { refName } from "../shared/formula.js";
import { uid } from "../shared/model.js";
import { sparklineOptions, sparklinePairs } from "../shared/sparklines.js";
import * as cmd from "./commands";
import { RangeInput, selRange } from "./RangeInput";
import type { SparkAxis, Sparkline } from "./types";
import { toast } from "./ui";
import "./sparklinePanel.css";

type Pair = Pick<Sparkline, "cell" | "range">;
type Axis = SparkAxis | "";
const kinds = [["line", ui("折线图")], ["column", ui("柱状图")], ["winloss", ui("盈亏图")]] as const;
const points = [["all", ui("全部数据点")], ["high", ui("最高点")], ["low", ui("最低点")], ["first", ui("首点")], ["last", ui("尾点")], ["negative", ui("负点")]] as const;

function initialGroup(ctx: cmd.Ctx) {
  const ref = refName(ctx.sel.active.c, ctx.sel.active.r);
  const lines = ctx.sheet.sparklines ?? [];
  const active = lines.find((sp) => sp.cell === ref);
  const group = active ? lines.filter((sp) => sp.group === active.group) : [];
  const sel = cmd.clampToSheet(ctx.sheet, cmd.primary(ctx.sel));
  if (!active) {
    const at = cmd.fmt({ c0: sel.c1 + 1, r0: sel.r0, c1: sel.c1 + 1, r1: sel.r1 });
    return { active, group, data: selRange(ctx), at, irregular: false };
  }
  const start = group[0], end = group[group.length - 1];
  const data = group.length > 1 ? start.range.split(":")[0] + ":" + end.range.split(":").at(-1) : active.range;
  const at = group.length > 1 ? start.cell + ":" + end.cell : active.cell;
  // 外部文件可以把不连续的数据与放置格组成一组，调整样式时不能补入中间的行或丢失其余图形。
  try {
    const pairs = sparklinePairs(data, at);
    if (pairs.length === group.length && pairs.every((p, i) => p.range === group[i].range && p.cell === group[i].cell))
      return { active, group, data, at, irregular: false };
  } catch { /* 保留独立映射 */ }
  return { active, group, data: active.range, at: active.cell, irregular: true };
}

function Extent({ label, value, change }: { label: string; value: Axis; change: (v: Axis) => void }) {
  const manual = typeof value === "number" || value === "";
  return <div className="spark-row">
    <span>{label}</span>
    <select className="select" aria-label={label} value={manual ? "manual" : value}
      onChange={(e) => change(e.target.value === "manual" ? "" : e.target.value as Axis)}>
      <option value="auto">{ui("各自自动")}</option>
      <option value="group">{ui("全组统一")}</option>
      <option value="manual">{ui("自定义")}</option>
    </select>
    {manual && <input className="input" aria-label={ui("自定义{0}", label)} type="number" value={value} step="any"
      onChange={(e) => change(e.target.value === "" ? "" : Number(e.target.value))} />}
  </div>;
}

export function SparklinePanel({ ctx, close }: { ctx: cmd.Ctx; close: () => void }) {
  const [original] = useState(() => initialGroup(ctx));
  const { active, group, irregular } = original;
  const [data, setData] = useState(original.data);
  const [at, setAt] = useState(original.at);
  const [type, setType] = useState(active?.type ?? "line");
  const [color, setColor] = useState(active?.color ?? "#3370ff");
  const [markers, setMarkers] = useState(active?.markers ?? {});
  const [min, setMin] = useState<Axis>(active?.min ?? "auto");
  const [max, setMax] = useState<Axis>(active?.max ?? "auto");
  const [weight, setWeight] = useState(active?.weight ?? 1.125);
  const [blanks, setBlanks] = useState(active?.blanks ?? (active ? "span" : "gap"));
  const [axis, setAxis] = useState(active?.axis ?? false);
  const [axisColor, setAxisColor] = useState(active?.axisColor ?? "#888888");
  const [reverse, setReverse] = useState(active?.reverse ?? false);
  const [showHidden, setHidden] = useState(active?.showHidden ?? !!active);
  const lines = ctx.sheet.sparklines ?? [];
  const stale = useMemo(() => active && JSON.stringify(lines.filter((sp) => sp.group === active.group)) !== JSON.stringify(group),
    [active, lines, group]);
  const selection = useMemo(() => {
    try {
      const pairs: Pair[] = irregular ? group : sparklinePairs(data, at);
      const taken = new Set(lines.filter((sp) => sp.group !== active?.group).map((sp) => sp.cell));
      const previous = new Set(group.map((sp) => sp.cell));
      for (const { cell } of pairs) {
        if (taken.has(cell)) return { error: ui("{0} 已有迷你图，请更换放置位置", cell) };
        const st = ctx.sheet.styles[cell];
        if (!previous.has(cell) && (ctx.layout.values[cell] != null || st?.img || st?.files?.length))
          return { error: ui("{0} 已有内容，请选择空白位置", cell) };
      }
      return { pairs };
    } catch (e) { return { error: (e as Error).message }; }
  }, [irregular, group, data, at, lines, active, ctx.layout, ctx.sheet.styles]);
  const problem = stale ? ui("图组已被修改，请重新打开后核对。") : selection.error ??
    (min === "" || max === "" ? ui("请填写自定义刻度") :
      typeof min === "number" && typeof max === "number" && min >= max ? ui("最大值应大于最小值") : "");
  const commit = (change: Record<string, unknown>) => {
    if (stale) return;
    if (cmd.dispatch(ctx, [{ type: "sparkline", sheet: ctx.sheet.id, ...change }], { requireUnchanged: true })) close();
  };
  const save = () => {
    if (problem || !selection.pairs) return;
    try {
      const opts = sparklineOptions({ type, color, markers, min, max, weight, blanks: type === "line" || blanks !== "span" ? blanks : "gap", axis, axisColor, reverse, showHidden });
      const ids = new Map(group.map((sp) => [sp.cell, sp.id]));
      const items = selection.pairs.map(({ cell, range }) => ({ id: ids.get(cell) ?? uid("sp"), cell, range, ...opts }));
      commit({ action: "set", group: active?.group ?? uid("g"), items });
    } catch (e) { toast((e as Error).message, "error"); }
  };
  return (
    <div className="spark-panel">
      <div className="panel-section spark-controls">
        {irregular ? <details className="validation-more">
          <summary>{ui("保留 {0} 处独立的数据对应关系", group.length)}</summary>
          {group.slice(0, 30).map((sp) => <div key={sp.id}>{sp.range} → {sp.cell}</div>)}
          {group.length > 30 && <div className="muted">{ui("仅列出前 30 处")}</div>}
        </details> : <>
          <div className="field-label">{ui("数据范围")}</div>
          <RangeInput label={ui("数据范围")} value={data} onChange={setData} ctx={ctx} />
          <div className="field-label">{ui("放置位置")}</div>
          <RangeInput label={ui("放置位置")} value={at} onChange={setAt} ctx={ctx} />
        </>}
        <div className="field-label">{ui("类型")}</div>
        <div className="seg small">
          {kinds.map(([k, l]) => (
            <button key={k} aria-pressed={type === k} className={type === k ? "on" : ""} onClick={() => setType(k)}>{l}</button>
          ))}
        </div>
        <div className="spark-row">
          <label>{ui("颜色")}<input type="color" aria-label={ui("迷你图颜色")} value={color} onChange={(e) => setColor(e.target.value)} /></label>
          {type === "line" && <label>{ui("线宽")}
            <select className="select" aria-label={ui("线宽")} value={weight} onChange={(e) => setWeight(Number(e.target.value))}>
              {[...new Set([0.5, 0.75, 1, 1.125, 1.5, 2, 3, weight])].sort((a, b) => a - b).map((v) => <option key={v} value={v}>{v} pt</option>)}
            </select>
          </label>}
        </div>
        <details className="validation-more">
          <summary>{ui("坐标轴与空白单元格")}</summary>
          {type !== "winloss" && <>
            <Extent label={ui("最小值")} value={min} change={setMin} />
            <Extent label={ui("最大值")} value={max} change={setMax} />
          </>}
          <label className="spark-row">{ui("空白单元格")}
            <select className="select" aria-label={ui("空白单元格")} value={type === "line" || blanks !== "span" ? blanks : "gap"}
              onChange={(e) => setBlanks(e.target.value as typeof blanks)}>
              <option value="gap">{ui("留空")}</option><option value="zero">{ui("按零值绘制")}</option>
              {type === "line" && <option value="span">{ui("连接前后数据点")}</option>}
            </select>
          </label>
          <div className="check-row">
            <label><input type="checkbox" checked={axis} onChange={() => setAxis(!axis)} />{ui("显示零轴")}</label>
            {axis && <input type="color" aria-label={ui("零轴颜色")} value={axisColor} onChange={(e) => setAxisColor(e.target.value)} />}
          </div>
          <label className="check-row"><input type="checkbox" checked={reverse} onChange={() => setReverse(!reverse)} />{ui("从右向左绘制")}</label>
          <label className="check-row"><input type="checkbox" checked={showHidden} onChange={() => setHidden(!showHidden)} />{ui("包含隐藏和筛选掉的数据")}</label>
        </details>
        <div className="field-label">{ui("标记数据点")}</div>
        {points.filter(([k]) => k !== "all" || type === "line").map(([k, l]) => (
          <div key={k} className="check-row">
            <label>
              <input type="checkbox" checked={!!markers[k]} onChange={() => setMarkers({ ...markers,
                [k]: markers[k] ? undefined : k === "all" ? color : k === "low" || k === "negative" ? "#d83931" : "#de7802" })} />
              {l}
            </label>
            {markers[k] && <input type="color" aria-label={ui("{0}颜色", l)} value={markers[k]} onChange={(e) => setMarkers({ ...markers, [k]: e.target.value })} />}
          </div>
        ))}
      </div>
      <footer>
        {problem && <div className="field-error" role="alert">{problem}</div>}
        <div className="panel-foot">
          {active && <>
            <button className="btn danger-text" disabled={!!stale} onClick={() => commit({ action: "remove", id: active.id })}>{ui("删除迷你图")}</button>
            {group.length > 1 && <button className="btn danger-text" disabled={!!stale} onClick={() => commit({ action: "remove", group: active.group })}>
              {ui("删除迷你图组")}
            </button>}
          </>}
          <span className="tb-flex" />
          <button className="btn primary" onClick={save} disabled={!!problem}>{ui("确定")}</button>
        </div>
      </footer>
    </div>
  );
}
