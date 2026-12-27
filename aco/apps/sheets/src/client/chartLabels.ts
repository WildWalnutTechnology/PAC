import { uiLocale } from "./i18n";
import { chartFraction } from "../shared/chartScale.js";
import { formatCell, isDateFormat } from "../shared/format.js";
import { textWidth } from "./chartLegend";

type Side = "above" | "below" | "right" | "left" | "center";
type Position = { x: number; y: number; width: number; text: string };

// 先试数据末端，再试相反方向。用按像素分区的矩形查重，大表无需遍历每个已绘标签。
export function dataLabels(left: number, top: number, width: number, height: number, size: number) {
  const labels: Position[] = [];
  const tiles = new Map<number, Position[]>();
  // 苹方中 SVG 文字的行框约为字号的 1.45 倍，还需要为描边留白。
  const sy = size * 1.5 + 2;
  const tile = (px: number) => Math.floor(px / 32);
  const add = (text: string, x: number, y: number, side: Side = "above", gap = 4) => {
    const w = textWidth(text, size) * 1.08 + 6;
    if (!text || !Number.isFinite(x + y + w) || w > width + 4) return null;
    const dx = side === "right" ? 1 : side === "left" ? -1 : 0;
    const dy = side === "above" ? -1 : side === "below" ? 1 : 0;
    for (const sign of [1, -1]) {
      if (sign === -1 && side === "center") break;
      const cx = x + sign * dx * (gap + w / 2);
      const cy = y + sign * dy * (gap + size / 2);
      const x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy - sy / 2, y1 = cy + sy / 2;
      if (x0 < left - 2 || x1 > left + width + 2 || y0 < top - 12 || y1 > top + height + 2) continue;
      const keys = [];
      for (let r = tile(y0); r <= tile(y1); r++) for (let c = tile(x0); c <= tile(x1); c++) keys.push(r * 4096 + c);
      if (keys.some((key) => tiles.get(key)?.some((p) => Math.abs(p.y - cy) < sy && Math.abs(p.x - cx) < (p.width + w) / 2))) continue;
      const item = { x: cx, y: cy, width: w, text };
      labels.push(item);
      for (const key of keys) {
        const bucket = tiles.get(key);
        if (bucket) bucket.push(item);
        else tiles.set(key, [item]);
      }
      break;
    }
    return null;
  };
  return { labels, add };
}

export function compactDates(names: string[], values?: number[] | null, nf?: string) {
  if (!values?.length || !isDateFormat(nf)) return null;
  const dates = values.map((v) => String(formatCell(v, "yyyy/mm/dd").text));
  if (new Set(dates.map((s) => s.slice(0, 4))).size > 1) return null;
  const short = dates.map((s) => s.slice(5));
  if (new Set(short).size !== new Set(names).size || short.some((s) => !s)) return null;
  return new Map(names.map((s, i) => [s, short[i]]));
}

const compact = new Intl.NumberFormat(uiLocale, { notation: "compact", maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat(uiLocale, { style: "percent" });
const decimal = new Intl.NumberFormat(uiLocale, { maximumFractionDigits: 2, useGrouping: false });

function abbreviated(v: number, pct: boolean) {
  if (pct) return percent.format(v);
  const a = Math.abs(v);
  if (a > 1e13 || (a > 0 && a < 0.01)) return v.toExponential(1);
  return a >= 1e4 ? compact.format(v) : decimal.format(v);
}

// 先尝试源日期或百分比格式。短区间里多个刻度可能被舍入为同一数值，此时保留更多精度。
function labels(ticks: number[], pct: boolean, nf?: string): string[] {
  if (isDateFormat(nf)) {
    const raw = ticks.map((v) => String(formatCell(v, nf).text));
    if (new Set(raw).size > 1) return raw;
    const format = ticks.at(-1)! - ticks[0] < 1 ? "hh:mm:ss" : "yyyy/mm/dd";
    return ticks.map((v) => String(formatCell(v, format).text));
  }
  const names = ticks.map((v) => abbreviated(v, pct));
  if (new Set(names).size === ticks.length) return names;
  return ticks.map((v) => pct ? Number((v * 100).toPrecision(10)) + "%" : String(v));
}

// 端点优先，随后按实际像素间距插入中间标签。保留完整网格，不在小图里重叠绘制文字。
export function tickLabels(ticks: number[], span: number, size: number, horizontal: boolean, pct = false, nf?: string) {
  const texts = labels(ticks, pct, nf);
  const selected = new Map<number, string>();
  const intervals: [number, number][] = [];
  const put = (i: number) => {
    const name = texts[i];
    const center = chartFraction(ticks[i], ticks) * span;
    const half = horizontal ? textWidth(name, size) / 2 + 4 : size / 2 + 2;
    if (intervals.some(([a, b]) => center + half > a && center - half < b)) return;
    if (Array.from(selected.values()).includes(name)) return;
    intervals.push([center - half, center + half]);
    selected.set(ticks[i], name);
  };
  if (ticks.length) {
    put(0);
    put(ticks.length - 1);
    for (let i = 1; i < ticks.length - 1; i++) put(i);
  }
  return selected;
}
