// 纸面使用真实文本和 SVG，PDF 中仍可选择文字。只渲染该页可见的行列，不把文档名或单元格拼进 HTML。
import React, { type CSSProperties } from "react";
import { conditionIcon } from "../shared/condition.js";
import { refName } from "../shared/formula.js";
import { imageAt } from "./formulaFeedback";
import { imageSource } from "../shared/imageSource.js";
import { SheetPicture } from "./SheetPicture";
import { checkboxState, validationAt } from "../shared/model.js";
import { ChartView } from "./Chart";
import { fontOf, type SheetLayout } from "./layout";
import type { Band, PrintPlan } from "./printLayout";
import type { CondStyles } from "./render";
import { readableOn } from "./theme";
import type { Line, Rule, Style } from "./types";

export type PrintData = {
  title: string;
  layout: SheetLayout;
  condStyles: CondStyles;
  hidden: Set<number>;
  plan: PrintPlan;
};

function line(value: Line | undefined) {
  if (!value) return;
  const width = value.s === "thick" || value.s === "double" ? 3 : value.s === "medium" ? 2 : 1;
  const style = ["dashed", "dotted", "double"].includes(value.s) ? value.s : "solid";
  return `${width}px ${style} ${value.c || "#1f2329"}`;
}

function decoration(st: Style) {
  return [st.u && "underline", st.s && "line-through"].filter(Boolean).join(" ");
}

function content(text: string, rule: Rule | undefined, style: Style, value: unknown) {
  if (rule?.kind === "checkbox") {
    const on = checkboxState(value);
    if (on === null) return text;
    const color = style.fc;
    return <span className={on ? "paper-check checked" : "paper-check"} style={color ? {
      borderColor: color, backgroundColor: on ? color : undefined, color: readableOn(color) ?? "#fff",
    } : undefined}>{on && "✓"}</span>;
  }
  if (text && rule?.kind === "list" && !rule.noColor) {
    return (rule.multiple ? text.split(",").map((s) => s.trim()) : [text]).map((s, i) => {
      const color = rule.options.find((o) => o.value === s)?.color;
      return <span key={i} style={color ? { backgroundColor: color, color: readableOn(color) ?? "#1f2329", borderRadius: 10, padding: "1px 5px", marginRight: 3 } : undefined}>{s}</span>;
    });
  }
  if (!style.runs?.length) return text;
  const parts: React.ReactNode[] = [];
  let i = 0;
  for (const run of style.runs) {
    if (run.start > i) parts.push(text.slice(i, run.start));
    parts.push(<span key={i} style={{ color: run.fc, fontWeight: run.b ? "bold" : undefined, fontStyle: run.i ? "italic" : undefined, textDecoration: decoration(run) }}>{text.slice(run.start, run.end)}</span>);
    i = run.end;
  }
  parts.push(text.slice(i));
  return parts;
}

function GridPart({ data, row, col, objects }: { data: PrintData; row: Band; col: Band; objects: boolean }) {
  const { layout, condStyles, plan } = data;
  const { sheet, rows, cols } = layout;
  const x = cols.pos(col.first);
  const y = rows.pos(row.first);
  const rIndices = [...rows.visibleIn(row.first, row.last)];
  const cIndices = [...cols.visibleIn(col.first, col.last)];
  const cells: React.ReactNode[] = [];
  const merged = new Set<string>();
  for (const r of rIndices) for (const c of cIndices) {
    const area = layout.mergeAt(c, r);
    const ref = area ? refName(area.c0, area.r0) : refName(c, r);
    if (area && merged.has(ref)) continue;
    if (area) merged.add(ref);
    const value = layout.values[ref];
    const rule = validationAt(sheet, c, r)?.rule as Rule | undefined;
    const cond = condStyles(ref);
    const raw = sheet.styles[ref];
    if (value == null && !raw && !cond && !area && rule?.kind !== "checkbox") continue;
    const st = { ...raw, ...cond };
    const display = layout.cellDisplay(ref, value);
    const startCol = area ? Math.max(area.c0, col.first) : c;
    const endCol = area ? Math.min(area.c1, col.last) : c;
    const startRow = area ? Math.max(area.r0, row.first) : r;
    const endRow = area ? Math.min(area.r1, row.last) : r;
    const style: CSSProperties = {
      left: cols.pos(startCol) - x, top: rows.pos(startRow) - y,
      width: cols.pos(endCol + 1) - cols.pos(startCol), height: rows.pos(endRow + 1) - rows.pos(startRow),
      font: fontOf(st), color: st.fc ?? display.color ?? (st.link ? "#3370ff" : undefined),
      backgroundColor: st.bg ?? (area ? "white" : undefined),
      borderTop: line(st.bt), borderBottom: line(st.bb), borderLeft: line(st.bl), borderRight: line(st.br),
      textDecoration: decoration(st), whiteSpace: st.wrap === "wrap" ? "pre-wrap" : "pre",
      textAlign: rule?.kind === "checkbox" ? "center" : st.ha ?? (typeof value === "number" ? "right" : "left"),
      alignItems: st.va === "top" ? "flex-start" : st.va === "bottom" ? "flex-end" : "center",
    };
    const picture = !st.img ? imageAt(layout.values, ref) : undefined;
    const image = imageSource(st.img || picture?.src);
    if (image) {
      style.padding = 3;
      style.justifyContent = st.ha === "left" ? "flex-start" : st.ha === "right" ? "flex-end" : "center";
    }
    const bar = cond?.bar;
    const icon = cond?.icon && conditionIcon(cond.icon.set, cond.icon.idx);
    cells.push(
      <div key={ref} className="paper-cell" data-cell={ref} style={style}>
        {bar && <div className="paper-bar" style={{
          left: Math.min(bar.from, bar.to) * 100 + "%", width: Math.abs(bar.to - bar.from) * 100 + "%",
          background: bar.solid ? bar.color + "b3" : `linear-gradient(${bar.to < bar.from ? 270 : 90}deg, ${bar.color}cc, ${bar.color}33)`,
        }} />}
        {icon && !image && <i className="paper-icon" style={{ color: icon.color }}>{icon.glyph}</i>}
        {image ? <SheetPicture src={image} alt="" referrerPolicy="no-referrer" style={{
          flexShrink: 0, objectPosition: (st.ha ?? "center") + " " + (st.va === "middle" || !st.va ? "center" : st.va),
          objectFit: picture && picture.mode !== 1 ? "fill" : "contain",
          width: picture?.mode === 4 ? picture.w : picture?.mode === 3 ? "auto" : "100%",
          height: picture?.mode === 4 ? picture.h : picture?.mode === 3 ? "auto" : "100%",
        }} /> : !bar?.only && !cond?.icon?.only && (
          <span style={{ transform: st.rot ? `rotate(${-st.rot}deg)` : undefined, writingMode: st.vt ? "vertical-rl" : undefined }}>
            {content(display.text, rule, st, value)}
          </span>
        )}
      </div>,
    );
  }
  return (
    <div className="paper-grid" style={{ width: col.size, height: row.size }}>
      {plan.settings.grid && <>
        {rIndices.map((r) => <i key={r} style={{ inset: `${rows.pos(r) - y}px 0 auto`, borderTop: "1px solid #dee0e3" }} />)}
        {cIndices.map((c) => <i key={c} style={{ inset: `0 auto 0 ${cols.pos(c) - x}px`, borderLeft: "1px solid #dee0e3" }} />)}
        <i style={{ inset: 0, border: "1px solid #dee0e3" }} />
      </>}
      {cells}
      {objects && [...sheet.images, ...sheet.charts].map((obj) => {
        if (obj.x >= x + col.size || obj.y >= y + row.size || obj.x + obj.w <= x || obj.y + obj.h <= y) return null;
        return (
          <div key={obj.id} style={{ position: "absolute", left: obj.x - x, top: obj.y - y, width: obj.w, height: obj.h }}>
            {"src" in obj
              ? <SheetPicture src={imageSource(obj.src) ?? undefined} alt="" referrerPolicy="no-referrer" />
              : <ChartView chart={obj} {...layout.chartInput(obj.sourceSheet, data.hidden)} paper />}
          </div>
        );
      })}
    </div>
  );
}

export function PrintPage({ data, index }: { data: PrintData; index: number }) {
  const { plan } = data;
  const { width, height, margin, scale, settings } = plan;
  const { col, row, repeat } = plan.page(index);
  return (
    <section className="paper-sheet" style={{ width, height, padding: margin }}>
      {settings.title && <h2>{data.title} · {data.layout.sheet.name}</h2>}
      <div style={{ transform: `scale(${scale})`, transformOrigin: "top left", width: col.size }}>
        {repeat && <GridPart data={data} row={repeat} col={col} objects={false} />}
        <GridPart data={data} row={row} col={col} objects />
      </div>
      {settings.pageNumber && <footer style={{ bottom: margin }}>{index + 1} / {plan.count}</footer>}
    </section>
  );
}
