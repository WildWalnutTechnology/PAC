import { ui, uiLocale } from "./i18n";
// 图表（SVG）：与飞书《表格的图表类型介绍》一致的 13 种类型——柱状、条形、折线、饼（含环形）、面积、
// 散点、气泡、组合、雷达、词云、漏斗、排列图、瀑布；支持堆叠/百分比堆叠、折线/平滑/阶梯、数据标签、
// 轴标题、纵轴最值、逆序类别、系列颜色、组合图按系列选类型和左右轴、空单元格显示方式、汇总相同类别、
// 显示隐藏数据、行列切换。
// 色板已用 dataviz 校验脚本验证（浅色表面：明度带、色度、色盲区分、对比度均通过），按固定顺序分配。

import React, { useMemo, useRef, useState } from "react";
import { formatCell, isDateFormat } from "../shared/format.js";
import { compactDates, dataLabels, tickLabels } from "./chartLabels";
import { chartLegend, fitText, textWidth } from "./chartLegend";
import { CHART_LABELS, DEFAULT_GAP, chartColors, chartTitle, chartData as readChart } from "../shared/charts.js";
import { chartFraction, chartShares, chartStacks, chartTicks, numericCategories, pointDomain, pointTicks } from "../shared/chartScale.js";
import { cloudWords } from "../shared/chartWords.js";
import type { Chart, Sheet, Value } from "./types";
import { DARK, LIGHT, useDark } from "./theme";

type Series = { name: string; values: (number | null)[]; color: string; nf?: string; type?: string; axis?: "left" | "right" };
export type FieldSource = { slot: string; index: number; autoName: string; nameCell: string; valueRange: string };
export type ChartField = Series & FieldSource & { key: string; ref?: string; nameRef?: string; hidden: boolean; aggregation: string };
export type ChartData = {
  categories: string[]; series: Series[]; texts: string[]; headerRow: boolean; categoryColumn: boolean;
  fields?: ChartField[]; categoryName?: string; categoryRef?: string; category?: FieldSource; nameAt?: number | null;
  categoryNumbers?: number[] | null; categoryFormat?: string;
  message?: string; truncatedSeries?: boolean; truncatedPoints?: boolean;
  frequency?: boolean; combined?: number; cumulative?: Series;
};
export function chartData(chart: Chart, sheet: Sheet, values: Record<string, Value>, hidden?: Set<number>): ChartData {
  return readChart(chart, sheet, values, hidden, {
    frequency: ui("频次"),
    series: (i: number) => ui("系列{0}", i),
    other: ui("其他"),
    combined: ui("其他（合并）"),
    cumulative: ui("累计占比"),
  }) as ChartData;
}

function fmtVal(v: number, nf?: string) {
  return (formatCell(v, nf) as { text: string }).text;
}

function Marker({ x, y, color, surface, options }: {
  x: number; y: number; color: string; surface: string; options: NonNullable<Chart["options"]>;
}) {
  const r = (options.markerSize ?? 8) / 2;
  const style = { fill: color, stroke: surface, strokeWidth: Math.min(r / 2, 2) };
  switch (options.markerShape) {
    case "triangle": return <path {...style} d={`M${x} ${y - r}l${r} ${2 * r}h${-2 * r}Z`} />;
    case "square": return <rect {...style} x={x - r} y={y - r} width={r * 2} height={r * 2} />;
    case "diamond": return <path {...style} d={`M${x} ${y - r}l${r} ${r} ${-r} ${r} ${-r} ${-r}Z`} />;
    default: return <circle {...style} cx={x} cy={y} r={r} />;
  }
}

function linePath(pts: { x: number; y: number }[], type: string | undefined) {
  if (!pts.length) return "";
  if (type === "step") return pts.map((p, i) => (i ? `H${p.x} V${p.y}` : `M${p.x},${p.y}`)).join(" ");
  if (type === "smooth" && pts.length > 2) {
    let d = `M${pts[0].x},${pts[0].y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] ?? pts[i];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[i + 2] ?? p2;
      d += ` C${p1.x + (p2.x - p0.x) / 6},${p1.y + (p2.y - p0.y) / 6} ${p2.x - (p3.x - p1.x) / 6},${p2.y - (p3.y - p1.y) / 6} ${p2.x},${p2.y}`;
    }
    return d;
  }
  return pts.map((p, i) => `${i ? "L" : "M"}${p.x},${p.y}`).join(" ");
}

type Tip = { x: number; y: number; title: string; rows: { name: string; color: string; value: string }[] } | null;

function tipPosition(tip: NonNullable<Tip>, box: HTMLDivElement | null) {
  const width = box?.clientWidth ?? 300;
  const height = box?.clientHeight ?? 200;
  const x = tip.x < width / 2 ? tip.x + 12 + "px" : (tip.x - 12) + "px - 100%";
  return { transform: "translate(clamp(0px, " + x + ", " + width + "px - 100%), clamp(0px, " + (tip.y - 10) + "px, " + height + "px - 100%))" };
}

export function ChartView({ chart, sheet, values, hidden, paper = false }: { chart: Chart; sheet: Sheet; values: Record<string, Value>; hidden?: Set<number>; paper?: boolean }) {
  const data = useMemo(() => chartData(chart, sheet, values, hidden), [chart, sheet, values, hidden]);
  const ref = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<Tip>(null);
  const [cross, setCross] = useState<number | null>(null);
  const o = chart.options ?? {};
  const dark = useDark();
  const background = o.background?.match(/^#([a-f0-9]{2})([a-f0-9]{2})([a-f0-9]{2})$/i);
  const rgb = background?.slice(1).map((c) => parseInt(c, 16));
  const T = (rgb ? rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114 < 134 : dark && !paper) ? DARK : LIGHT;
  const INK = o.textColor ?? T.text;
  const INK2 = o.textColor ?? T.textSub;
  const GRID = o.gridlines !== false ? T.chartGrid : "none";
  const SURF = o.background ?? T.surface;
  const colors = chartColors(o.theme);
  // 缩到最小时同时缩小标题和图例，给数据留出绘图空间。
  const scale = Math.min(1.5, Math.max(1, 248 / chart.w, 188 / chart.h));
  const W = Math.max(180, chart.w * scale);
  const H = Math.max(156, chart.h * scale);
  const compact = H < 210 || W < 310;
  const fs = Math.min(o.fontSize ?? 11, W / 15, H / 14);
  const title = chartTitle(chart, data, ui("未命名图表"));
  const titleSize = Math.min(o.titleSize ?? 14, H / 10);
  const showAxes = o.axes !== false;
  const showX = showAxes && o.showXLabels !== false;
  const showY = showAxes && o.showYLabels !== false;
  const type = chart.type;
  const stack: "none" | "normal" | "percent" = o.stacked === true ? "normal" : o.stacked || "none";
  const legend = o.legend ?? "bottom";
  const listLegend = type === "pie" || type === "donut" || type === "funnel";
  const legendItems = listLegend
    ? data.categories.map((c, i) => ({ name: c, color: colors[i % colors.length] }))
    : type === "scatter" || type === "bubble"
      ? data.series.slice(1, type === "bubble" ? 2 : undefined).map((s) => ({ name: s.name, color: s.color }))
      : type === "pareto"
        ? [{ name: data.series[0]?.name ?? "", color: data.series[0]?.color ?? colors[0] }, { name: ui("累计占比"), color: data.cumulative?.color ?? colors[1] }]
        : type === "waterfall"
          ? [{ name: ui("增加"), color: "#2ea121" }, { name: ui("减少"), color: "#d83931" }, { name: ui("合计"), color: colors[0] }]
          : type === "wordcloud"
            ? []
            : data.series.map((s) => ({ name: s.name, color: s.color }));
  const titleH = title ? titleSize + (compact ? 14 : 19) + (o.subtitle ? fs + 5 : 0) : 10;
  const { legendW, legendH, legendNode } = chartLegend(legendItems, legend, W, H, titleH, INK2, fs);
  const hasRight = type === "pareto" || (type === "combo" && data.series.some((s) => s.axis === "right"));
  const horizontal = type === "bar";
  const xy = type === "scatter" || type === "bubble";
  const cartesian = !["pie", "donut", "funnel", "radar", "wordcloud"].includes(type);
  const dateLabels = compact && !xy ? compactDates(data.categories, data.categoryNumbers, data.categoryFormat) : null;
  const labelWidth = Math.min(92, Math.max(0, ...data.categories.map((c) => textWidth(dateLabels?.get(c) ?? c, fs))));
  const dateX = xy && isDateFormat(data.series[0]?.nf);
  const dateY = xy && isDateFormat(data.series[1]?.nf);
  const left = !cartesian || !showY ? 14 : horizontal ? Math.min(100, labelWidth + 16) : Math.max(36, (dateY ? 6 : compact ? 2.8 : 4) * fs + 8);
  const pad = {
    l: left + (cartesian && o.yTitle ? fs + 5 : 0),
    r: (dateX && showX ? 3 * fs + 6 : xy ? 26 : 18) + legendW + (hasRight && showY ? 4 * fs : 0),
    t: titleH + (legend === "top" ? legendH : 0) + (o.labels ? 12 : 6),
    b: (cartesian && showX ? fs + 14 : 8) + (legend === "bottom" ? legendH : 0) + (cartesian && o.xTitle ? fs + 5 : 0),
  };
  const pw = Math.max(10, W - pad.l - pad.r);
  const autoAngle = labelWidth > pw / Math.max(1, data.categories.length) - 6 || labelWidth > 55 ? 45 : 0;
  const angle = cartesian && showX && !horizontal && !xy ? o.labelAngle ?? autoAngle : 0;
  if (angle) pad.b += Math.max(0, Math.min(H * 0.28, labelWidth * Math.sin(angle * Math.PI / 180)));
  const ph = Math.max(10, H - pad.t - pad.b);
  const empty = !!data.message;

  const move = (e: React.MouseEvent, title: string, rows: { name: string; color: string; value: string }[]) => {
    const r = ref.current!.getBoundingClientRect();
    setTip({ x: e.clientX - r.left, y: e.clientY - r.top, title, rows });
  };
  const leave = () => {
    setTip(null);
    setCross(null);
  };
  const numbers = o.labels && cartesian ? dataLabels(pad.l, pad.t, pw, ph, fs) : null;

  let body: React.ReactNode = null;
  if (empty) body = null;
  else if (type === "pie" || type === "donut") {
    const s = data.series[0];
    const vals = s.values.map((v) => Math.max(0, v ?? 0));
    const shares = chartShares(vals);
    const cx = pad.l + pw / 2;
    const cy = pad.t + ph / 2;
    const R = Math.max(10, Math.min(pw, ph) / 2 - 6);
    const ri = type === "donut" ? R * 0.58 : 0;
    let a = -Math.PI / 2;
    body = vals.map((v, i) => {
      if (v <= 0) return null;
      const da = shares[i] * Math.PI * 2;
      const a1 = a + da;
      const large = da > Math.PI ? 1 : 0;
      const p = (ang: number, rr: number) => `${cx + rr * Math.cos(ang)},${cy + rr * Math.sin(ang)}`;
      const d = ri ? `M${p(a, R)} A${R},${R} 0 ${large} 1 ${p(a1, R)} L${p(a1, ri)} A${ri},${ri} 0 ${large} 0 ${p(a, ri)} Z` : `M${cx},${cy} L${p(a, R)} A${R},${R} 0 ${large} 1 ${p(a1, R)} Z`;
      const mid = a + da / 2;
      a = a1;
      const color = colors[i % colors.length];
      const pct = shares[i] * 100;
      return (
        <g key={i}>
          <path d={da >= Math.PI * 2 - 1e-6 ? `M${cx - R},${cy} a${R},${R} 0 1,0 ${2 * R},0 a${R},${R} 0 1,0 ${-2 * R},0` : d} fill={color} stroke={SURF} strokeWidth={2} onMouseMove={(e) => move(e, data.categories[i], [{ name: s.name, color, value: ui("{0}（{1}）", fmtVal(v, s.nf), pct.toLocaleString(uiLocale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "%") }])} onMouseLeave={leave} />
          {!!ri && da >= Math.PI * 2 - 1e-6 && <circle cx={cx} cy={cy} r={ri} fill={SURF} />}
          {pct >= 6 && (
            <text x={cx + ((R + ri) / 2) * Math.cos(mid) * (ri ? 1 : 1.2)} y={cy + ((R + ri) / 2) * Math.sin(mid) * (ri ? 1 : 1.2)} fill="#fff" fontSize={fs} textAnchor="middle" dominantBaseline="middle" pointerEvents="none">
              {o.labels ? fmtVal(v, s.nf) : `${pct.toFixed(0)}%`}
            </text>
          )}
        </g>
      );
    });
  } else if (type === "funnel") {
    const s = data.series[0];
    const items = data.categories.map((c, i) => ({ c, v: Math.max(0, s.values[i] ?? 0), color: colors[i % colors.length] })).sort((x, y) => y.v - x.v);
    const max = items[0]?.v || 1;
    const h = ph / Math.max(1, items.length);
    const cx = pad.l + pw / 2;
    body = items.map((it, i) => {
      const w0 = (it.v / max) * pw;
      const w1 = ((items[i + 1]?.v ?? it.v * 0.8) / max) * pw;
      const y = pad.t + i * h;
      return (
        <g key={i} onMouseMove={(e) => move(e, it.c, [{ name: s.name, color: it.color, value: `${fmtVal(it.v, s.nf)}${i ? ui("（转化 {0}%）", ((it.v / (items[i - 1].v || 1)) * 100).toFixed(1)) : ""}` }])} onMouseLeave={leave}>
          <path d={`M${cx - w0 / 2},${y + 1} L${cx + w0 / 2},${y + 1} L${cx + w1 / 2},${y + h - 1} L${cx - w1 / 2},${y + h - 1} Z`} fill={it.color} />
          <text x={cx} y={y + h / 2} fill="#fff" fontSize={fs} textAnchor="middle" dominantBaseline="middle" pointerEvents="none">
            {it.c} {fmtVal(it.v, s.nf)}
          </text>
        </g>
      );
    });
  } else if (type === "wordcloud") {
    body = cloudWords(data, pw, ph).map(({ word, weight, size, x, y, h, bold }, i) => {
      const color = colors[i % colors.length];
      return <text key={word} x={pad.l + x} y={pad.t + y + h * 0.82} fontSize={size} fill={color} fontWeight={bold ? 600 : 400}
        onMouseMove={(e) => move(e, word, [{ name: ui("词频"), color, value: String(weight) }])} onMouseLeave={leave}>
        {word}
      </text>;
    });
  } else if (type === "radar") {
    const n = data.categories.length;
    const cx = pad.l + pw / 2;
    const cy = pad.t + ph / 2;
    const R = Math.max(10, Math.min((pw - Math.min(labelWidth, pw / 3)) / 2, ph / 2) - 18);
    const all = data.series.flatMap((s) => s.values.filter((v): v is number => v !== null));
    const ticks = chartTicks(Math.min(0, ...all), Math.max(0, ...all));
    const every = Math.max(1, Math.ceil(n * (fs + 6) / (Math.PI * 2 * R)));
    const ang = (i: number) => -Math.PI / 2 + (i / n) * Math.PI * 2;
    body = (
      <>
        {[0.25, 0.5, 0.75, 1].map((k) => (
          <polygon key={k} points={data.categories.map((_, i) => `${cx + R * k * Math.cos(ang(i))},${cy + R * k * Math.sin(ang(i))}`).join(" ")} fill="none" stroke={GRID} />
        ))}
        {data.categories.map((c, i) => (
          <g key={i}>
            <line x1={cx} y1={cy} x2={cx + R * Math.cos(ang(i))} y2={cy + R * Math.sin(ang(i))} stroke={GRID} />
            {i % every === 0 && <text x={cx + (R + 10) * Math.cos(ang(i))} y={cy + (R + 10) * Math.sin(ang(i))} fontSize={fs} fill={INK2} textAnchor="middle" dominantBaseline="middle">
              {fitText(c, pw - 2 * (R + 10), fs)}
            </text>}
          </g>
        ))}
        {data.series.map((s, si) => {
          const pts = s.values.map((v, i) => {
            const radius = R * chartFraction(v ?? 0, ticks);
            return { x: cx + radius * Math.cos(ang(i)), y: cy + radius * Math.sin(ang(i)) };
          });
          return (
            <g key={si}>
              <polygon points={pts.map((q) => `${q.x},${q.y}`).join(" ")} fill={s.color} fillOpacity={0.15} stroke={s.color} strokeWidth={2} />
              {pts.map((q, i) => (
                <circle key={i} cx={q.x} cy={q.y} r={4} fill={s.color} stroke={SURF} strokeWidth={2} onMouseMove={(e) => move(e, data.categories[i], data.series.map((x) => ({ name: x.name, color: x.color, value: x.values[i] === null ? "—" : fmtVal(x.values[i]!, x.nf) })))} onMouseLeave={leave} />
              ))}
            </g>
          );
        })}
      </>
    );
  } else if (type === "scatter" || type === "bubble") {
    const { xs, ys, sizes, usable, x, y, largest } = pointDomain(data.series, type === "bubble");
    const radius = type === "bubble" ? Math.min(26, Math.max(6, Math.min(pw, ph) / 8)) : 5;
    const xt = pointTicks(x, {}, radius / Math.max(1, pw - 2 * radius), dateX);
    const yt = pointTicks(y, o, radius / Math.max(1, ph - 2 * radius), dateY);
    const xLabels = tickLabels(xt, pw, fs, true, false, data.series[0]?.nf);
    const yLabels = tickLabels(yt, ph, fs, false, false, data.series[1]?.nf);
    const X = (v: number) => pad.l + chartFraction(v, xt) * pw;
    const Y = (v: number) => pad.t + ph - chartFraction(v, yt) * ph;
    body = (
      <>
        {yt.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={pad.l + pw} y1={Y(t)} y2={Y(t)} stroke={t === 0 && showAxes ? T.chartAxis : GRID} />
            {showY && yLabels.has(t) && (
              <text x={pad.l - 6} y={Y(t)} fontSize={fs} fill={INK2} textAnchor="end" dominantBaseline="middle">
                {fitText(yLabels.get(t)!, left - 9, fs)}
              </text>
            )}
          </g>
        ))}
        {showX &&
          xt.map((t) => xLabels.has(t) && (
            <text key={t} x={X(t)} y={pad.t + ph + fs + 5} fontSize={fs} fill={INK2} textAnchor="middle">
              {fitText(xLabels.get(t)!, 2 * Math.min(X(t), W - legendW - X(t)) - 4, fs)}
            </text>
          ))}
        {(ys as Series[]).flatMap((s, si) =>
          s.values.map((v, i) =>
            v === null || !usable(v, i) || v < yt[0] || v > yt[yt.length - 1] ? null : (
              <g key={`${si}-${i}`}>
                <circle
                  cx={X(xs[i]!)}
                  cy={Y(v)}
                  r={type === "bubble" ? 4 + (radius - 4) * Math.sqrt(Math.max(0, sizes[i]) / largest) : 5}
                  fill={s.color}
                  fillOpacity={type === "bubble" ? 0.55 : 1}
                  stroke={SURF}
                  strokeWidth={2}
                  onMouseMove={(e) => move(e, data.categories[i], [{ name: data.series[0].name, color: INK2, value: fmtVal(xs[i]!, data.series[0].nf) }, { name: s.name, color: s.color, value: fmtVal(v, s.nf) }, ...(type === "bubble" ? [{ name: data.series[2]?.name ?? ui("大小"), color: INK2, value: String(sizes[i] ?? "") }] : [])])}
                  onMouseLeave={leave}
                />
                {numbers?.add(fmtVal(v, s.nf), X(xs[i]!), Y(v), "above", 7)}
              </g>
            ),
          ),
        )}
      </>
    );
  } else {
    // 直角坐标系：柱状、条形、折线、面积、组合、排列图、瀑布
    let cats = data.categories;
    let series = data.cumulative ? [data.series[0], data.cumulative] : data.series;
    const numeric = numericCategories(chart, data);
    if (numeric) {
      cats = numeric.order.map((i) => cats[i]);
      series = series.map((s) => ({ ...s, values: numeric.order.map((i) => s.values[i]) }));
    } else if (o.reverse) {
      cats = [...cats].reverse();
      series = series.map((s) => ({ ...s, values: [...s.values].reverse() }));
    }
    let wfBase: number[] = [];
    if (type === "waterfall") {
      const s = series[0];
      let run = 0;
      wfBase = s.values.map((v) => {
        const b = run;
        run += v ?? 0;
        return b;
      });
      cats = [...cats, ui("合计")];
      wfBase.push(0);
      series = [{ ...s, values: [...s.values, run] }];
    }
    const kindOf = (s: Series) => (type === "combo" || type === "pareto" ? s.type ?? "column" : type === "bar" || type === "waterfall" ? "column" : type);
    const n = cats.length;
    const stacked = stack !== "none" && type !== "waterfall" && type !== "pareto" && type !== "line";
    const stacks = chartStacks(series, kindOf, stacked ? stack : "none");
    const range = (list: Series[], primary: boolean) => {
      let min = 0, max = 0;
      for (const s of list) {
        const layers = stacks.get(s);
        s.values.forEach((v, i) => {
          if (v === null) return;
          const start = type === "waterfall" ? wfBase[i] : layers?.[i]?.base ?? 0;
          const end = type === "waterfall" ? start + v : layers?.[i]?.end ?? v;
          min = Math.min(min, start, end);
          max = Math.max(max, start, end);
        });
      }
      const percent = (type === "pareto" && !primary) || (stack === "percent" && list.length > 0 && list.every((s) => stacks.has(s)));
      const ticks = chartTicks(min, max, primary ? o : {});
      return { ticks, percent };
    };
    const { ticks, percent: pctLeft } = range(series.filter((s) => s.axis !== "right"), true);
    const right = series.filter((s) => s.axis === "right");
    const { ticks: rticks, percent: pctRight } = right.length ? range(right, false) : { ticks: [], percent: false };
    const valPos = (v: number, axis: "left" | "right" = "left") => {
      const t = chartFraction(v, axis === "right" && rticks.length ? rticks : ticks);
      return horizontal ? pad.l + t * pw : pad.t + ph - t * ph;
    };
    const origin = horizontal ? pad.t : pad.l, span = horizontal ? ph : pw;
    const band = span * (numeric?.band ?? 1 / Math.max(1, n));
    const catPos = (i: number) => origin + (numeric ? numeric.positions[i] * span : band * (i + 0.5));
    const leftLabels = tickLabels(ticks, horizontal ? pw : ph, fs, horizontal, pctLeft);
    const rightLabels = tickLabels(rticks, ph, fs, false, pctRight);
    const grid = ticks.map((t) =>
      horizontal ? (
        <g key={t}>
          <line x1={valPos(t)} x2={valPos(t)} y1={pad.t} y2={pad.t + ph} stroke={t === 0 && showAxes ? T.chartAxis : GRID} />
          {showX && leftLabels.has(t) && (
            <text x={valPos(t)} y={pad.t + ph + fs + 5} fontSize={fs} fill={INK2} textAnchor="middle">
              {leftLabels.get(t)}
            </text>
          )}
        </g>
      ) : (
        <g key={t}>
          <line x1={pad.l} x2={pad.l + pw} y1={valPos(t)} y2={valPos(t)} stroke={t === 0 && showAxes ? T.chartAxis : GRID} />
          {showY && leftLabels.has(t) && (
            <text x={pad.l - 6} y={valPos(t)} fontSize={fs} fill={INK2} textAnchor="end" dominantBaseline="middle">
              {leftLabels.get(t)}
            </text>
          )}
        </g>
      ),
    );
    const rgrid = rticks.map((t) => rightLabels.has(t) && (
      <text key={`r${t}`} x={pad.l + pw + 6} y={valPos(t, "right")} fontSize={fs} fill={INK2} dominantBaseline="middle">
        {rightLabels.get(t)}
      </text>
    ));
    const need = horizontal || angle ? fs + 9 : labelWidth + 10;
    const every = Math.max(1, Math.ceil(need / band));
    const labels = numeric ? tickLabels(numeric.ticks, span, fs, !horizontal, false, data.categoryFormat) : null;
    const catLabels = (horizontal ? showY : showX) && (numeric && labels ? [...labels].map(([v, name]) => {
      const pos = origin + numeric.at(v) * span;
      const room = horizontal ? left - 10 : Math.min(pw, Math.max(12, 2 * Math.min(pos - 3, W - pos - 3)));
      return <text key={v} x={horizontal ? pad.l - 7 : pos} y={horizontal ? pos : pad.t + ph + fs + 6}
        fontSize={fs} fill={INK2} textAnchor={horizontal ? "end" : "middle"} dominantBaseline={horizontal ? "middle" : undefined}>
        {fitText(name, room, fs)}
      </text>;
    }) : cats.map((c, i) => {
      if (i % every) return null;
      const x = horizontal ? pad.l - 7 : catPos(i);
      const y = horizontal ? catPos(i) : pad.t + ph + (angle ? 8 : fs + 6);
      const room = horizontal ? left - 10 : angle ? Math.min(92, H * 0.28 / Math.sin(angle * Math.PI / 180)) : every * band - 5;
      return <text key={i} x={x} y={y} fontSize={fs} fill={INK2} textAnchor={horizontal || angle ? "end" : "middle"}
        dominantBaseline={horizontal || angle ? "middle" : undefined} transform={angle ? "rotate(-" + angle + " " + x + " " + y + ")" : undefined}>
        {fitText(dateLabels?.get(c) ?? c, room, fs)}
      </text>;
    }));
    const tipRows = (i: number) => series.map((s) => ({ name: s.name, color: s.color, value: s.values[i] === null || s.values[i] === undefined ? "—" : fmtVal(s.values[i]!, s.nf) }));
    const marks: React.ReactNode[] = [];
    const bars = series.filter((s) => kindOf(s) === "column");
    const barAxes = [...new Set(bars.map((s) => s.axis ?? "left"))];
    const k = stacked ? barAxes.length : bars.length;
    const gap = Math.min(2, band * 0.12 / Math.max(1, k));
    const groupWidth = band * 100 / (100 + (o.gapWidth ?? DEFAULT_GAP));
    const bw = Math.max(0.1, Math.min(o.gapWidth == null ? 48 : band, (groupWidth - gap * (k - 1)) / Math.max(1, k)));
    bars.forEach((s, si) => {
      s.values.forEach((raw, i) => {
        if (raw === null || raw === undefined) return;
        const axis = s.axis === "right" ? "right" : "left";
        const layer = stacks.get(s)?.[i];
        const v = layer?.value ?? raw;
        const base = type === "waterfall" ? wfBase[i] : layer?.base ?? 0;
        const a = valPos(base, axis);
        const b = valPos(base + v, axis);
        const offset = stacked ? barAxes.indexOf(axis) : si;
        const off = -((bw + gap) * k - gap) / 2 + offset * (bw + gap);
        const c = catPos(i) + off;
        const len = Math.abs(b - a);
        const r = Math.min(4, bw / 2, len);
        const top = stacked && si < bars.length - 1 ? 0 : r;
        const up = horizontal ? b >= a : b <= a;
        const color = type === "waterfall" ? (i === s.values.length - 1 ? colors[0] : raw >= 0 ? "#2ea121" : "#d83931") : s.color;
        const d = horizontal
          ? up
            ? `M${a},${c} H${a + len - top} Q${a + len},${c} ${a + len},${c + top} V${c + bw - top} Q${a + len},${c + bw} ${a + len - top},${c + bw} H${a} Z`
            : `M${a},${c} H${a - len + top} Q${a - len},${c} ${a - len},${c + top} V${c + bw - top} Q${a - len},${c + bw} ${a - len + top},${c + bw} H${a} Z`
          : up
            ? `M${c},${a} V${a - len + top} Q${c},${a - len} ${c + top},${a - len} H${c + bw - top} Q${c + bw},${a - len} ${c + bw},${a - len + top} V${a} Z`
            : `M${c},${a} V${a + len - top} Q${c},${a + len} ${c + top},${a + len} H${c + bw - top} Q${c + bw},${a + len} ${c + bw},${a + len - top} V${a} Z`;
        const shown = fmtVal(stack === "percent" && stacked ? v : raw, stack === "percent" && stacked ? "0%" : s.nf);
        if (numbers && (!stacked || len >= fs + 2)) {
          const pos = stacked ? (a + b) / 2 : b;
          const side = stacked ? "center" : horizontal ? up ? "right" : "left" : up ? "above" : "below";
          numbers.add(shown, horizontal ? pos : c + bw / 2, horizontal ? c + bw / 2 : pos, side);
        }
        marks.push(
          <g key={`b${si}-${i}`}>
            <path d={d} fill={color} stroke={stacked ? SURF : "none"} strokeWidth={stacked ? 1 : 0} onMouseMove={(e) => move(e, cats[i], tipRows(i))} onMouseLeave={leave} />
          </g>,
        );
      });
    });
    series
      .filter((s) => ["line", "area"].includes(kindOf(s)))
      .forEach((s, si) => {
        const axis = s.axis === "right" ? "right" : "left";
        const area = kindOf(s) === "area";
        const pts: ({ x: number; y: number; y0: number } | null)[] = s.values.map((raw, i) => {
          if (raw === null || raw === undefined) return null;
          const layer = stacks.get(s)?.[i];
          return { x: catPos(i), y: valPos(layer?.end ?? raw, axis), y0: valPos(layer?.base ?? 0, axis) };
        });
        const segs: { x: number; y: number; y0: number }[][] = [[]];
        pts.forEach((q, i) => {
          if (q) {
            segs[segs.length - 1].push(q);
            numbers?.add(stack === "percent" && stacks.has(s) ? fmtVal(stacks.get(s)[i].value, "0%") : fmtVal(s.values[i]!, s.nf), q.x, q.y, "above", 7);
          } else if (o.empty !== "connect") segs.push([]);
        });
        marks.push(
          <g key={`l${si}`}>
            {segs.map((seg, j) =>
              seg.length ? (
                <g key={j}>
                  {area && <path d={`${linePath(seg, o.lineType)} L${seg[seg.length - 1].x},${seg[seg.length - 1].y0} ${[...seg].reverse().map((q) => `L${q.x},${q.y0}`).join(" ")} Z`} fill={s.color} opacity={0.18} />}
                  <path d={linePath(seg, o.lineType)} fill="none" stroke={s.color} strokeWidth={o.lineWidth ?? 2} strokeLinejoin="round" />
                </g>
              ) : null,
            )}
            {(o.markers || pts.length <= 40) &&
              pts.map((q, i) =>
                q ? (
                  <g key={i}>
                    {(o.markers || cross === q.x || pts.length === 1) && <Marker x={q.x} y={q.y} color={s.color} surface={SURF} options={o} />}
                  </g>
                ) : null,
              )}
          </g>,
        );
      });
    series
      .filter((s) => kindOf(s) === "scatter")
      .forEach((s, si) => s.values.forEach((v, i) => v !== null && marks.push(<circle key={`s${si}-${i}`} cx={catPos(i)} cy={valPos(v, s.axis === "right" ? "right" : "left")} r={5} fill={s.color} stroke={SURF} strokeWidth={2} />)));
    marks.push(
      <rect
        key="hover"
        x={pad.l}
        y={pad.t}
        width={pw}
        height={ph}
        fill="transparent"
        style={{ pointerEvents: series.some((s) => kindOf(s) !== "column") ? "all" : "none" }}
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGRectElement).ownerSVGElement!.getBoundingClientRect();
          const sx = ((e.clientX - r.left) / r.width) * W;
          const sy = ((e.clientY - r.top) / r.height) * H;
          const offset = (horizontal ? sy : sx) - origin;
          const i = numeric ? numeric.nearest(offset / span) : Math.max(0, Math.min(n - 1, Math.floor(offset / band)));
          move(e, cats[i], tipRows(i));
          setCross(catPos(i));
        }}
        onMouseLeave={leave}
      />,
    );
    body = (
      <>
        {grid}
        {showY && rgrid}
        {catLabels}
        {cross !== null && !horizontal && <line x1={cross} x2={cross} y1={pad.t} y2={pad.t + ph} stroke={T.chartAxis} strokeDasharray="3 3" pointerEvents="none" />}
        {marks}
      </>
    );
  }

  return (
    <div ref={ref} className="chart-view">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height="100%" preserveAspectRatio="none" style={{ fontFamily: "PingFang SC, -apple-system, sans-serif" }}>
        <rect width={W} height={H} fill={SURF} />
        {title && <text x={18} y={titleSize + 11} fontSize={titleSize} fontWeight={600} fill={INK}>
          {fitText(title, W - 42, titleSize)}
        </text>}
        {title && o.subtitle && <text x={18} y={titleH - 6} fontSize={fs} fill={INK2}>{fitText(o.subtitle, W - 36, fs)}</text>}
        {empty ? (
          <text x={W / 2} y={H / 2} textAnchor="middle" fontSize={12} fill={INK2}>
            {data.message && ui(data.message)}
          </text>
        ) : (
          body
        )}
        {numbers && <g className="chart-data-labels" fontSize={fs} fill={INK} textAnchor="middle" dominantBaseline="central"
          stroke={SURF} strokeWidth={3} strokeLinejoin="round" paintOrder="stroke" pointerEvents="none">
          {numbers.labels.map((p, i) => <text key={i} x={p.x} y={p.y}>{p.text}</text>)}
        </g>}
        {!empty && cartesian && o.xTitle && <text x={pad.l + pw / 2} y={H - (legend === "bottom" ? legendH : 0) - 6} fontSize={fs} fill={INK2} textAnchor="middle">
          {fitText(o.xTitle, pw, fs)}
        </text>}
        {!empty && cartesian && o.yTitle && <text x={fs + 2} y={pad.t + ph / 2} fontSize={fs} fill={INK2} textAnchor="middle"
          transform={"rotate(-90 " + (fs + 2) + " " + (pad.t + ph / 2) + ")"}>
          {fitText(o.yTitle, ph, fs)}
        </text>}
        {!empty && legendNode}
      </svg>
      {tip && (
        <div className="chart-tip" style={tipPosition(tip, ref.current)}>
          <div className="chart-tip-title">{tip.title}</div>
          {tip.rows.map((r, i) => (
            <div key={i} className="chart-tip-row">
              <i style={{ background: r.color }} />
              <span>{r.name}</span>
              <b>{r.value}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export const CHART_TYPES = Object.entries(CHART_LABELS).map(([type, label]) => ({ type: type as Chart["type"], label: ui(label) }));
