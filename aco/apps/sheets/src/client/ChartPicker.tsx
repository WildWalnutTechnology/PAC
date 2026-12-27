import { ui } from "./i18n";
import { useState } from "react";
import { CHART_LABELS, CHART_THEMES, chartColors } from "../shared/charts.js";
import { CHART_TYPES } from "./Chart";
import { I } from "./icons";
import { Popover } from "./ui";
import type { Chart } from "./types";

export function ChartIcon({ type }: { type: Chart["type"] }) {
  const a = "#4e83fb", b = "#69cef2", c = "#8b68f7";
  const trend = <path d="M2 16 10 9 16 13 25 4 30 7" stroke={a} strokeWidth={2} fill="none" />;
  const bars = [10, 16, 8, 12].map((h, i) => <rect key={i} x={2 + 8 * i} y={21 - h} width={5} height={h} fill={i % 2 ? b : a} />);
  const symbol = () => {
    switch (type) {
      case "column": return bars;
      case "bar": return [14, 25, 20].map((w, i) => <rect key={i} x={3} y={3 + 7 * i} height={4} width={w} fill={i % 2 ? b : a} />);
      case "line": return trend;
      case "area": return <><path d="M2 16 10 9 16 13 25 4 30 7V21H2Z" fill={b} opacity={0.56} />{trend}</>;
      case "pie":
      case "donut": return <>
        <circle cx={16} cy={12} r={10} fill={a} />
        <path d="M16 12V2A10 10 0 0 1 26 12Z" fill={b} />
        <path d="M16 12 26 12A10 10 0 0 1 20 21Z" fill={c} />
        {type === "donut" && <circle cx={16} cy={12} r={5} fill="var(--surface)" />}
      </>;
      case "scatter":
      case "bubble": return [[4, 15], [12, 7], [18, 16], [25, 6], [27, 14]].map(([x, y], i) =>
        <circle key={i} cx={x} cy={y} r={type === "scatter" ? 2 : 3 + i % 3} fill={[a, b, c][i % 3]} opacity={0.88} />);
      case "combo": return <><g opacity={0.6}>{bars}</g>{trend}</>;
      case "radar": return <><path d="M16 1 28 9 24 22H8L4 9Z" fill={b} fillOpacity={0.2} stroke={b} />
        <path d="M16 3 24 10 24 22 11 18 5 10Z" fill={a} fillOpacity={0.45} stroke={a} strokeWidth={1.5} /></>;
      case "wordcloud": return <g fontWeight={700} fill={a}><text x={1} y={15} fontSize={14}>A</text>
        <text x={12} y={11} fill={c} fontSize={11}>{ui("词")}</text><text x={10} y={21} fill={b} fontSize={9}>abc</text></g>;
      case "funnel": return <><path d="M1 3H31L27 8H5Z" fill={a} /><path d="M6 10H26L22 15H10Z" fill={b} /><path d="M11 17H21L18 21H14Z" fill={c} /></>;
      case "pareto": return <><path d="M2 21V6H8V21M10 21V11H16V21M18 21V15H24V21M26 21V18H31V21" fill={b} />
        <path d="M4 15 13 8 21 4 29 2" fill="none" stroke={a} strokeWidth={2} /></>;
      case "waterfall": return <><path d="M2 21V13H8V21M26 21V8H31V21" fill={a} /><path d="M10 13V3H16V13" fill={b} /><path d="M18 3H24V8H18Z" fill="#ff9068" /></>;
    }
  };
  return <svg width={32} height={24} viewBox="0 0 32 24" aria-hidden="true">{symbol()}</svg>;
}

function Palette({ name }: { name?: string }) {
  return <span className="chart-palette">{chartColors(name).slice(0, 6).map((color: string) => <i key={color} style={{ backgroundColor: color }} />)}</span>;
}

export function ChartPicker({ chart, update, setTheme }: {
  chart: Chart; update: (type: Chart["type"]) => void; setTheme: (theme: string) => void;
}) {
  const [opened, set] = useState<{ anchor: HTMLElement; menu: "type" | "colors" }>();
  const close = () => set(undefined);
  return <>
    <div className="field-label">{ui("图表类型")}</div>
    <button className="chart-picker" aria-label={ui("选择图表类型")} aria-expanded={opened?.menu === "type"}
      onClick={(e) => set(opened?.menu === "type" ? undefined : { anchor: e.currentTarget, menu: "type" })}>
      <ChartIcon type={chart.type} />{ui(CHART_LABELS[chart.type])}<I.chevronDown size={14} />
    </button>
    <div className="field-label">{ui("主题色")}</div>
    <button className="chart-picker" aria-label={ui("选择主题色")} aria-expanded={opened?.menu === "colors"}
      onClick={(e) => set(opened?.menu === "colors" ? undefined : { anchor: e.currentTarget, menu: "colors" })}>
      <Palette name={chart.options?.theme} /><I.chevronDown size={14} />
    </button>
    {opened && <Popover anchor={opened.anchor} onClose={close} className="chart-choice">
      {opened.menu === "type" ? <div className="chart-types">
        {CHART_TYPES.map((t) => <button key={t.type} className={`chart-type${chart.type === t.type ? " on" : ""}`}
          aria-pressed={chart.type === t.type} onClick={() => { update(t.type); close(); }}>
          <ChartIcon type={t.type} /><span>{t.label}</span>
        </button>)}
      </div> : Object.entries(CHART_THEMES).map(([key, t]) => <button key={key} className="chart-palette-choice"
        aria-pressed={(chart.options?.theme ?? "standard") === key} onClick={() => { setTheme(key); close(); }}>
        <Palette name={key} />{ui(t.name)}{(chart.options?.theme ?? "standard") === key && <I.check size={14} />}
      </button>)}
    </Popover>}
  </>;
}
