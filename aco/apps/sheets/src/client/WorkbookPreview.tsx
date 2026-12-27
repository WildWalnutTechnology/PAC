import { ui, conversionMessage } from "./i18n";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createCondStyleLookup } from "../shared/condition.js";
import { evaluateWorkbook, parseRef, refName, usedBounds } from "../shared/formula.js";
import type { GridHandle } from "./Grid";
import type { CondStyle } from "./render";
import { I } from "./icons";
import { COL_HEADER_H, ROW_HEADER_W, SheetLayout, displayValue } from "./layout";
import { ReadOnlyGrid } from "./RangePreview";
import { usePreviewFind } from "./PreviewFind";
import type { Selection, Sheet, Value } from "./types";
import type { RuleEvaluator } from "./workbook";

export type AttachmentResult = Record<string, Record<string, Value>>;

export function usePreviewValues(sheets: Sheet[], sheet: Sheet, results?: AttachmentResult) {
  const evaluated = useMemo(() => {
    if (results) return null;
    let reader: RuleEvaluator | undefined;
    const result = evaluateWorkbook(sheets, { onRules: (fn: RuleEvaluator) => { reader = fn; } });
    return { ...result, reader };
  }, [sheets, results]);
  const readSource = useMemo(() => {
    const cache = new Map<string, Record<string, Value>>();
    return (id: string) => {
      const target = sheets.find((s) => s.id === id);
      if (!target) return;
      if (!cache.has(id)) cache.set(id, evaluated ?
        { ...evaluated.spills[target.name], ...evaluated.values[target.name] } : (results?.[id] ?? {}));
      return { sheet: target, values: cache.get(id)!, reader: evaluated?.reader };
    };
  }, [sheets, evaluated, results]);
  return { values: readSource(sheet.id)?.values ?? {}, reader: evaluated?.reader, readSource };
}

const first: Selection = { active: { c: 0, r: 0 }, ranges: [{ c0: 0, c1: 0, r0: 0, r1: 0 }] };

export type FileSnapshot = { sheets: Sheet[]; results: AttachmentResult; appearance?: Record<string, Record<string, CondStyle>>; conversionNote?: string };

type PreviewOptions = {
  sheets: Sheet[];
  history?: boolean;
  file?: boolean;
  conversionNote?: string;
  results?: AttachmentResult;
  appearance?: FileSnapshot["appearance"];
  focus?: { sheetId: string; ref: string };
  onAddress?: (sheetId: string, ref: string) => void;
  matches?: Map<string, { c: number; r: number }[]>;
  reveal?: boolean;
};

export function WorkbookPreview({ sheets, history, file, conversionNote, focus, onAddress, matches, reveal, results, appearance }: PreviewOptions) {
  const label = history ? ui("历史") : file ? ui("文件") : results ? ui("附件") : ui("模板");
  const [tab, setTab] = useState(focus?.sheetId);
  const [sel, select] = useState(first);
  const [custom, setZoom] = useState<number | null>(history ? 1 : null);
  const [fit, setFit] = useState(1);
  const zoom = custom ?? fit;
  const frame = useRef<HTMLDivElement>(null);
  const grid = useRef<GridHandle>(null);
  const changeZoom = (z: number) => setZoom(Math.max(0.5, Math.min(2, Math.round(z * 100) / 100)));
  const visible = useMemo(() => {
    if (history) return sheets;
    const tabs = sheets.filter((s) => !s.hidden);
    return tabs.length ? tabs : sheets.slice(0, 1);
  }, [sheets, history]);
  const find = usePreviewFind(visible, results, frame);
  const location = focus ?? find.target;
  const tabs = useRef<HTMLDivElement>(null);
  const source = visible.find((s) => s.id === tab) ?? visible[0];
  const sheet = useMemo(() => reveal ? { ...source, hiddenRows: [], hiddenCols: [],
    groups: { rows: [], cols: [] }, filter: null } : source, [source, reveal]);
  useLayoutEffect(() => {
    if (!location) return;
    const target = visible.find((s) => s.id === location.sheetId);
    if (!target) return;
    setTab(target.id);
    const { col: c, row: r } = parseRef(location.ref);
    if (c < 0 || r < 0 || c >= target.cols || r >= target.rows) { select(first); return; }
    select({ active: { c, r }, ranges: [{ c0: c, c1: c, r0: r, r1: r }] });
    const frame = requestAnimationFrame(() => grid.current?.scrollToCell(c, r));
    return () => cancelAnimationFrame(frame);
  }, [location, visible, reveal]);
  useLayoutEffect(() => {
    if (results) tabs.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [results, sheet.id]);
  const { values, reader, readSource } = usePreviewValues(sheets, source, results);
  const layout = useMemo(() => new SheetLayout(sheet, values, undefined, false, reader, readSource), [sheet, values, reader, readSource]);
  const styles = useMemo(() => {
    const lookup = createCondStyleLookup(sheet, values, reader);
    const snapshot = appearance?.[sheet.id];
    return snapshot ? (ref: string) => snapshot[ref] ?? lookup(ref) : lookup;
  }, [sheet, values, reader, appearance]);
  useLayoutEffect(() => {
    if (custom !== null) return;
    const { c1, r1 } = usedBounds(sheet.cells);
    let w = Math.max(1, layout.cols.pos(c1 + 1)), h = Math.max(1, layout.rows.pos(r1 + 1));
    for (const items of [sheet.charts, sheet.images]) for (const box of items) {
      w = Math.max(w, box.x + box.w);
      h = Math.max(h, box.y + box.h);
    }
    const el = frame.current!;
    const resize = new ResizeObserver(() => {
      const ratio = Math.min(1, (el.clientWidth - ROW_HEADER_W - 12) / w, (el.clientHeight - COL_HEADER_H - 12) / h);
      setFit(Math.max(0.7, Math.floor(20 * ratio) / 20));
    });
    resize.observe(el);
    return () => resize.disconnect();
  }, [layout, sheet, custom]);
  const pick = (selection: Selection) => {
    select(selection);
    find.pick(sheet.id, selection.active.c, selection.active.r);
    onAddress?.(sheet.id, refName(selection.active.c, selection.active.r));
  };
  const navigate = (e: React.KeyboardEvent) => {
    if (e.altKey || e.metaKey || e.ctrlKey || e.nativeEvent.isComposing) return;
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.stopPropagation();
    e.preventDefault();
    const col = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    const row = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    const merge = layout.mergeAt(sel.active.c, sel.active.r);
    const startC = (col > 0 ? merge?.c1 : merge?.c0) ?? sel.active.c;
    const startR = (row > 0 ? merge?.r1 : merge?.r0) ?? sel.active.r;
    const c = col ? layout.cols.nextVisible(startC, col) : startC;
    const r = row ? layout.rows.nextVisible(startR, row) : startR;
    if (c < 0 || c >= sheet.cols || r < 0 || r >= sheet.rows) return;
    const next = layout.mergeAt(c, r) ?? { c0: c, c1: c, r0: r, r1: r };
    pick({ active: { c: next.c0, r: next.r0 }, ranges: [next] });
    grid.current?.scrollToCell(next.c0, next.r0);
  };
  const address = refName(sel.active.c, sel.active.r);
  const raw = sheet.cells[address];
  const text = typeof raw === "string" && raw.startsWith("=") ? raw : displayValue(values[address], sheet.styles[address]?.nf).text;
  return (
    <div className="template-workbook">
      <div className="template-formula">
        <span>{address}</span>
        <I.fx />
        <input aria-label={ui("{0}单元格内容", label)} readOnly value={text} />
        {find.button}
      </div>
      {conversionNote && <div className="preview-conversion" role="status">{conversionMessage(conversionNote)}</div>}
      {find.bar}
      <div className="template-grid" ref={frame} tabIndex={0} role="group" aria-label={ui("{0}网格", label)}
        onPointerDownCapture={(e) => e.currentTarget.focus({ preventScroll: true })} onKeyDown={navigate}>
        <ReadOnlyGrid gridRef={grid} key={sheet.id} sheet={sheet} layout={layout} zoom={zoom} values={values}
          condStyles={styles} findMatches={(matches ?? find.matches).get(sheet.id)} sel={sel} onSelect={pick} onZoom={changeZoom} />
      </div>
      <div className="template-foot">
        <div role="group" aria-label={ui("{0}工作表", label)} ref={tabs}>
          {visible.map((s) => (
            <button key={s.id} aria-pressed={sheet.id === s.id} onClick={() => {
              if (sheet.id !== s.id) { setTab(s.id); select(first); find.pick(s.id, 0, 0); onAddress?.(s.id, "A1"); }
            }}>
              {s.name}{history && s.hidden && ui("（已隐藏）")}
            </button>
          ))}
        </div>
        <button className="icon-btn" disabled={zoom <= 0.5} onClick={() => changeZoom(zoom - 0.1)} aria-label={ui("缩小预览")}><I.minus /></button>
        <button className="template-zoom" onClick={() => changeZoom(1)} title={ui("恢复为 100%")} aria-label={ui("重置预览缩放")}>{Math.round(zoom * 100)}%</button>
        <button className="icon-btn" disabled={zoom >= 2} onClick={() => changeZoom(zoom + 0.1)} aria-label={ui("放大预览")}><I.plus /></button>
      </div>
    </div>
  );
}
