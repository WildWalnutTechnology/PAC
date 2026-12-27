// 网格几何：行高列宽的前缀和、隐藏行列（手动隐藏 + 筛选）、合并单元格、自动行高。
// 坐标都是「表内坐标」（A1 左上角为 0,0，未缩放）；画布再乘缩放比例。

import { uiLocale } from "./i18n";
import { colorLookup, hasColorRules } from "../shared/condition.js";
import type { RuleEvaluator } from "./workbook";
import { formatCell, isDateFormat } from "../shared/format.js";
import { isFormulaCell, parseRange, parseRef, refName } from "../shared/formula.js";
import { DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT, filterHiddenRows, validationAt } from "../shared/model.js";
import type { Rect, Sheet, Sparkline, Style, Value } from "./types";
import { SparkSource } from "../shared/sparklines.js";
import { cellInfo } from "./cellData";
import { fitImage } from "../shared/imageSource.js";
import { pivotHeaders } from "./pivotFields";

type ChartInput = { sheet: Sheet; values: Record<string, Value>; hidden: Set<number> };
export function chartFilteredRows(sheet: Sheet, values: Record<string, Value>, reader?: RuleEvaluator) {
  return filterHiddenRows(sheet, values,
    (value: Value, ref?: string) => displayValue(value, ref ? sheet.styles[ref]?.nf : undefined).text, reader);
}

type SourceReader = (id: string) => { sheet: Sheet; values: Record<string, Value>; reader?: RuleEvaluator } | undefined;

export const ROW_HEADER_W = 38;
export const COL_HEADER_H = 24;
export const DEFAULT_FONT = "PingFang SC, -apple-system, BlinkMacSystemFont, 'Helvetica Neue', 'Microsoft YaHei', Arial, sans-serif";
export const DEFAULT_FS = 10; // pt

export const ptToPx = (pt: number) => (pt * 4) / 3;

export class Axis {
  count: number;
  prefix: Float64Array;
  sizes: Float64Array;
  constructor(count: number, sizeOf: (i: number) => number) {
    this.count = count;
    this.sizes = new Float64Array(count);
    this.prefix = new Float64Array(count + 1);
    for (let i = 0; i < count; i++) {
      const s = sizeOf(i);
      this.sizes[i] = s;
      this.prefix[i + 1] = this.prefix[i] + s;
    }
  }
  pos(i: number) {
    if (i <= 0) return 0;
    if (i >= this.count) return this.prefix[this.count] + (i - this.count) * DEFAULT_ROW_HEIGHT;
    return this.prefix[i];
  }
  size(i: number) {
    return i >= 0 && i < this.count ? this.sizes[i] : 0;
  }
  get total() {
    return this.prefix[this.count];
  }
  /** 偏移量所在的下标（落在隐藏行列上时取下一个可见的）。 */
  indexAt(offset: number, before = false) {
    if (this.total <= 0) return 0;
    if (offset >= this.total) before = true;
    offset = Math.min(this.total, Math.max(0, offset));
    let lo = 0;
    let hi = this.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (before ? this.prefix[mid] < offset : this.prefix[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
  visible(i: number) {
    return this.size(i) > 0;
  }
  nextVisible(i: number, dir: 1 | -1) {
    if (this.visible(i + dir)) return i + dir;
    const offset = this.pos(dir === 1 ? i + 1 : i);
    if (dir === 1 ? offset >= this.total : offset <= 0) return i;
    return this.indexAt(offset, dir === -1);
  }

  /** 在选区的可见行或列中前进一格，经过边界时循环。 */
  cycle(i: number, first: number, last: number, dir: 1 | -1) {
    const next = this.nextVisible(i, dir);
    if (next !== i && next >= first && next <= last) return { index: next, wrapped: false };
    const index = this.nextVisible(dir === 1 ? first - 1 : last + 1, dir);
    return index >= first && index <= last ? { index, wrapped: true } : null;
  }

  /** 连续隐藏的行列在前缀和中具有相同坐标，用二分查找直接跨过。 */
  *visibleIn(start: number, end: number) {
    let i = this.visible(start) ? start : this.nextVisible(start - 1, 1);
    while (i >= start && i <= end) {
      yield i;
      const next = this.nextVisible(i, 1);
      if (next === i) break;
      i = next;
    }
  }
}

export const REMINDER_WIDTH = 22;
// Leave room for a full date at the default width, including wider system digits.
export const REMINDER_PADDING = 2;

// 只在日期和时间都能完整显示时换行，不能截掉日期或改变自定义格式。
export function reminderLines(ctx: CanvasRenderingContext2D, text: string, width: number) {
  if (!/^\d{4}[-/]\d{1,2}[-/]\d{1,2} \d{1,2}:\d{2}(:\d{2})?$/.test(text) || ctx.measureText(text).width <= width) return;
  const lines = text.split(" ");
  if (lines.every((line) => ctx.measureText(line).width <= width)) return lines;
}

let measureCtx: CanvasRenderingContext2D | null = null;
export function measure() {
  if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d")!;
  return measureCtx;
}

export function fitLabel(ctx: CanvasRenderingContext2D, text: string, width: number) {
  if (ctx.measureText(text).width <= width) return text;
  if (ctx.measureText("…").width > width) return "";
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(chars.slice(0, mid).join("") + "…").width <= width) lo = mid;
    else hi = mid - 1;
  }
  return chars.slice(0, lo).join("") + "…";
}

export function fontOf(st: { b?: boolean; i?: boolean; fs?: number; ff?: string } | undefined, zoom = 1, minSize = 0) {
  const size = ptToPx(st?.fs ?? DEFAULT_FS) * zoom;
  return `${st?.i ? "italic " : ""}${st?.b ? "bold " : ""}${Math.max(minSize, size)}px ${st?.ff ? `'${st.ff}', ` : ""}${DEFAULT_FONT}`;
}

/** 按宽度折行：中文按字，英文按词。 */
export function wrapLines(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    if (width <= 0) {
      out.push(para);
      continue;
    }
    let line = "";
    const tokens = para.match(/[A-Za-z0-9_.,;:!?'"()\-]+\s*|\s+|./gu) ?? [""];
    for (const tok of tokens) {
      const next = line + tok;
      if (ctx.measureText(next).width <= width) {
        line = next;
        continue;
      }
      // 超长的词即使前面已有文字，换到新行后也要继续拆分。
      const word = line ? tok.trimStart() : tok;
      if (line) out.push(line.trimEnd());
      if (ctx.measureText(word).width <= width) {
        line = word;
        continue;
      }
      line = "";
      for (const ch of word) {
        if (line && ctx.measureText(line + ch).width > width) {
          out.push(line);
          line = "";
        }
        line += ch;
      }
    }
    out.push(line);
  }
  return out;
}

export type DisplayCell = { text: string; color?: string };

export function displayValue(v: Value, nf?: string): DisplayCell {
  if (v == null || v === "" || (typeof v === "string" && v.startsWith("\u0001IMG:"))) return { text: "" };
  try {
    return formatCell(v, nf) as DisplayCell;
  } catch {
    return { text: String(v) };
  }
}

export class SheetLayout {
  sheet: Sheet;
  cols: Axis;
  rows: Axis;
  filterHidden: Set<number>;
  private hiddenRows: Set<number>;
  merges: Rect[];
  mergeIndex: Map<string, Rect>; // 每个被合并覆盖的格子 -> 合并区域
  private largeMerges: Rect[] = [];
  display: Map<string, DisplayCell> = new Map();
  sparkAt = new Map<string, Sparkline>();
  private sparkGroups = new Map<string, Sparkline[]>();
  private sparkSource?: SparkSource;
  private sparkScales = new Map<string, { low: number; high: number }>();
  values: Record<string, Value>;

  /** 生效的筛选：打开了筛选视图时是视图的筛选，否则是表格自己的筛选 */
  filter: Sheet["filter"];
  filterBounds: Rect | null;
  pivotHeaders: ReturnType<typeof pivotHeaders>;

  /** 显示所有公式（⌘~） */
  showFormulas = false;

  private readonly evaluator?: RuleEvaluator;
  private readonly readSource?: SourceReader;
  private readonly chartInputs = new Map<string, ChartInput>();
  private colorReader?: (ref: string) => Style | undefined;
  readonly hasColorRules: boolean;

  constructor(sheet: Sheet, values: Record<string, Value>, viewFilter?: Sheet["filter"], showFormulas = false, evaluator?: RuleEvaluator, readSource?: SourceReader) {
    this.readSource = readSource;
    this.evaluator = evaluator;
    this.hasColorRules = hasColorRules(sheet);
    this.showFormulas = showFormulas;
    this.sheet = sheet;
    this.values = values;
    this.filter = viewFilter !== undefined ? viewFilter : sheet.filter;
    this.filterBounds = this.filter ? parseRange(this.filter.range) : null;
    this.pivotHeaders = pivotHeaders(sheet);
    const hiddenCols = new Set(sheet.hiddenCols);
    this.hiddenRows = new Set(sheet.hiddenRows);
    // 折叠的分组
    for (const g of sheet.groups?.rows ?? []) if (g.collapsed) for (let r = g.start; r <= g.end; r++) this.hiddenRows.add(r);
    for (const g of sheet.groups?.cols ?? []) if (g.collapsed) for (let c = g.start; c <= g.end; c++) hiddenCols.add(c);
    this.filterHidden = this.filteredRows(this.filter);
    this.merges = [];
    this.mergeIndex = new Map();
    for (const m of sheet.merges) {
      try {
        const b = parseRange(m);
        this.merges.push(b);
        if ((b.r1 - b.r0 + 1) * (b.c1 - b.c0 + 1) > 4096) {
          this.largeMerges.push(b);
          continue;
        }
        for (let r = b.r0; r <= b.r1; r++) for (let c = b.c0; c <= b.c1; c++) this.mergeIndex.set(`${c},${r}`, b);
      } catch {}
    }
    for (const sp of sheet.sparklines ?? []) {
      this.sparkAt.set(sp.cell, sp);
      if (!this.sparkGroups.has(sp.group)) this.sparkGroups.set(sp.group, []);
      this.sparkGroups.get(sp.group)!.push(sp);
    }
    this.cols = new Axis(sheet.cols, (c) => (hiddenCols.has(c) ? 0 : sheet.colWidths[c] ?? DEFAULT_COL_WIDTH));
    const auto = this.autoHeights();
    this.rows = new Axis(sheet.rows, (r) =>
      this.hiddenRows.has(r) || this.filterHidden.has(r) ? 0 : sheet.rowHeights[r] ?? auto.get(r) ?? DEFAULT_ROW_HEIGHT,
    );
  }

  /** 浮动对象仍在本表定位。只从指定的来源表读数值、格式和筛选，不为每张图建立整个来源网格。 */
  chartInput(sourceId?: string | null, hidden = this.filterHidden): ChartInput {
    if (sourceId && sourceId !== this.sheet.id) {
      const known = this.chartInputs.get(sourceId);
      if (known) return known;
      const source = this.readSource?.(sourceId);
      if (source) {
        const { sheet, values, reader } = source;
        const filtered = chartFilteredRows(sheet, values, reader);
        const input = { sheet, values, hidden: filtered };
        this.chartInputs.set(sourceId, input);
        return input;
      }
    }
    // chartData 会检查实际 ID，来源丢失时显示重新选取的提示。
    return { sheet: this.sheet, values: this.values, hidden };
  }

  private sparkValues() {
    return this.sparkSource ??= new SparkSource(this.values,
      (c: number) => c < this.cols.count && !this.cols.visible(c),
      (r: number) => r < this.rows.count && !this.rows.visible(r));
  }

  sparkData(sp: Sparkline, width: number) {
    try { return this.sparkValues().drawing(sp, width); } catch { return null; }
  }

  sparkScale(sp: Sparkline) {
    if (sp.min !== "group" && sp.max !== "group") return;
    let scale = this.sparkScales.get(sp.group);
    if (!scale) {
      try { scale = this.sparkValues().scale(this.sparkGroups.get(sp.group) ?? []); }
      catch { return; }
      this.sparkScales.set(sp.group, scale);
    }
    return scale;
  }

  colorAt(ref: string): Style | undefined {
    const read = this.colorReader ??= colorLookup(this.sheet, this.values, this.evaluator);
    return read(ref);
  }

  private filteredRows(filter: Sheet["filter"]): Set<number> {
    return filterHiddenRows({ ...this.sheet, filter }, this.values, (v: Value, ref?: string) => ref ? this.text(ref, v) : "", this.evaluator);
  }

  /** 展开某列时要忽略它自己的条件，保留其他列条件和手动隐藏的行。 */
  filterOptions(col: number) {
    const filter = this.filter!;
    const bounds = this.filterBounds!;
    const criteria = { ...filter.criteria };
    delete criteria[col];
    const excluded = this.filteredRows({ ...filter, criteria });
    const counts = new Map<string, number>();
    const bg = new Set<string>();
    const fc = new Set<string>();
    let dates = 0, numbers = 0;
    for (let r = bounds.r0 + 1; r <= Math.min(bounds.r1, this.sheet.rows - 1); r++) {
      const ref = refName(col, r);
      const text = this.text(ref);
      if (typeof this.values[ref] === "number") {
        numbers++;
        const nf = this.sheet.styles[ref]?.nf;
        if (nf && isDateFormat(nf) && /[yd]/i.test(nf)) dates++;
      }
      if (this.hiddenRows.has(r) || excluded.has(r)) {
        if (!counts.has(text)) counts.set(text, 0);
        continue;
      }
      counts.set(text, (counts.get(text) ?? 0) + 1);
      const style = this.colorAt(ref);
      bg.add(style?.bg?.toLowerCase() ?? "none");
      fc.add(style?.fc?.toLowerCase() ?? "none");
    }
    const collator = new Intl.Collator(uiLocale, { numeric: true });
    // 菜单只列出其余条件下可见的值，但新建按值条件时要覆盖完整数据范围。
    const items: [string, number][] = [];
    const unavailable: string[] = [];
    for (const pair of counts) {
      if (pair[1]) items.push(pair);
      else unavailable.push(pair[0]);
    }
    items.sort(([a], [b]) => collator.compare(a, b));
    return { items, unavailable, useDates: dates > 0 && dates * 2 >= numbers, colors: { bg: [...bg], fc: [...fc], ...(this.hasColorRules && { conditional: true }) } };
  }

  text(ref: string, v: Value = this.values[ref] ?? null): string {
    return this.cellDisplay(ref, v).text;
  }

  cellDisplay(ref: string, v: Value = this.values[ref] ?? null): DisplayCell {
    let d = this.display.get(ref);
    if (d) return d;
    const raw = this.sheet.cells[ref];
    if (this.showFormulas && isFormulaCell(raw, this.sheet.styles[ref])) {
      d = { text: raw };
      this.display.set(ref, d);
      return d;
    }
    d = displayValue(v, this.sheet.styles[ref]?.nf);
    this.display.set(ref, d);
    return d;
  }

  /** 自动换行/多行文字的行高（用户没手动设过行高的行）。 */
  private autoHeights() {
    const out = new Map<number, number>();
    const ctx = typeof document !== "undefined" ? measure() : null;
    if (!ctx) return out;
    for (const [ref, st] of Object.entries(this.sheet.styles)) {
      if (st.wrap !== "wrap" && !st.remind && !(st.fs && st.fs > 12) && !st.rot && !st.vt) continue;
      this.autoCell(ctx, ref, out);
    }
    for (const ref of cellInfo(this.sheet.cells).multiline) this.autoCell(ctx, ref, out);
    return out;
  }

  private autoCell(ctx: CanvasRenderingContext2D, ref: string, out: Map<number, number>) {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    if (!m) return;
    let col = 0;
    for (const ch of m[1]) col = col * 26 + ch.charCodeAt(0) - 64;
    col -= 1;
    const row = Number(m[2]) - 1;
    if (this.sheet.rowHeights[row] !== undefined) return;
    if (this.mergeAt(col, row)) return;
    const st = this.sheet.styles[ref];
    const text = this.text(ref);
    if (!text) return;
    const h = this.cellHeight(ctx, text, st, col);
    if (h > (out.get(row) ?? 0)) out.set(row, h);
  }

  private cellHeight(ctx: CanvasRenderingContext2D, text: string, st: Style | undefined, col: number) {
    ctx.font = fontOf(st);
    const lineH = Math.ceil(ptToPx(st?.fs ?? DEFAULT_FS) * 1.45);
    const w = (this.sheet.colWidths[col] ?? DEFAULT_COL_WIDTH) - (st?.remind ? REMINDER_WIDTH + 2 * REMINDER_PADDING + 1 : 8);
    let h: number;
    if (st?.vt) h = [...text].length * ptToPx(st.fs ?? DEFAULT_FS) * 1.2 + 10;
    else if (st?.rot) {
      const tw = ctx.measureText(text).width;
      const ang = (Math.abs(st.rot) * Math.PI) / 180;
      h = tw * Math.sin(ang) + lineH * Math.cos(ang) + 8;
    } else {
      const reminder = st?.remind && (!st.wrap || st.wrap === "overflow") ? reminderLines(ctx, text, w) : undefined;
      const lines = st?.wrap === "wrap" ? wrapLines(ctx, text, w).length : (reminder ?? text.split("\n")).length;
      if (lines === 1 && st?.remind && st.wrap !== "wrap" && (st.fs ?? DEFAULT_FS) <= DEFAULT_FS) return DEFAULT_ROW_HEIGHT;
      h = lines * lineH + 6;
    }
    return Math.ceil(Math.min(600, Math.max(DEFAULT_ROW_HEIGHT, h)));
  }

  /** 拖动或双击已选行列的边界时，同时处理所有整行/整列选区。 */
  resizeIndices(ranges: Rect[], axis: "row" | "col", handle?: number) {
    const cols = axis === "col";
    const full = ranges.filter((b) => cols ? b.r0 === 0 && b.r1 >= this.sheet.rows - 1 : b.c0 === 0 && b.c1 >= this.sheet.cols - 1);
    if (handle !== undefined && !full.some((b) => cols ? b.c0 <= handle && handle <= b.c1 : b.r0 <= handle && handle <= b.r1)) return [handle];
    const indices = new Set<number>();
    for (const b of full.length ? full : ranges.slice(-1)) {
      const last = cols ? Math.min(this.sheet.cols - 1, b.c1) : Math.min(this.sheet.rows - 1, b.r1);
      for (let i = cols ? b.c0 : b.r0; i <= last; i++) indices.add(i);
    }
    return [...indices];
  }

  /** 双击行列分隔线和菜单共用。大选区一次遍历实际有值的格子，不分配整张表的矩阵。 */
  fitSizes(axis: "row" | "col", indices: number[], ctx = measure()) {
    const { sheet, values, filterBounds } = this;
    const cols = axis === "col";
    const sizes = new Map<number, number>();
    for (const i of indices) sizes.set(i, cols ? 40 : DEFAULT_ROW_HEIGHT);
    let font = "";
    const widths = new Map<string, number>();
    const widthOf = (text: string) => {
      let width = widths.get(text);
      if (width === undefined) {
        width = ctx.measureText(text).width;
        if (widths.size < 2048) widths.set(text, width);
      }
      return width;
    };
    const visit = (ref: string, c: number, r: number) => {
      const index = cols ? c : r;
      const size = sizes.get(index);
      if (size === undefined || size >= 600 || this.mergeAt(c, r)) return;
      const st = sheet.styles[ref];
      if (st?.img) {
        const fitted = fitImage(st.imgSize, cols ? undefined : sheet.colWidths[c] ?? DEFAULT_COL_WIDTH);
        sizes.set(index, Math.max(size, cols ? fitted.w : fitted.h));
        return;
      }
      const raw = sheet.cells[ref];
      const text = this.showFormulas && isFormulaCell(raw, st)
        ? raw : displayValue(values[ref], st?.nf).text;
      if (!text) return;
      if (!cols) {
        if (st?.wrap === "wrap" || st?.remind || st?.vt || st?.rot || (st?.fs ?? DEFAULT_FS) > DEFAULT_FS || text.includes("\n")) {
          sizes.set(index, Math.max(size, this.cellHeight(ctx, text, st, c)));
        }
        return;
      }
      const rule = validationAt(sheet, c, r)?.rule;
      if (rule?.kind === "checkbox") return;
      const next = fontOf(rule?.kind === "list" ? { fs: st?.fs, ff: st?.ff } : st);
      if (font !== next) {
        ctx.font = font = next;
        widths.clear();
      }
      let width = 0;
      if (rule?.kind === "list") {
        const labels = rule.multiple ? text.split(",").map((s) => s.trim()).filter(Boolean) : [text];
        width = (rule.hideArrow ? 8 : 26) + Math.max(0, labels.length - 1) * 4;
        for (const label of labels) width += widthOf(label) + (rule.noColor ? 0 : 10);
      } else {
        for (const line of text.split("\n")) width = Math.max(width, widthOf(line));
        const fs = ptToPx(st?.fs ?? DEFAULT_FS);
        if (st?.vt) width = fs;
        else if (st?.rot) {
          const angle = Math.abs(st.rot) * Math.PI / 180;
          width = width * Math.abs(Math.cos(angle)) + fs * 1.45 * Math.abs(Math.sin(angle));
        }
        width += 12 + (st?.remind ? REMINDER_WIDTH : 0);
      }
      if (filterBounds && r === filterBounds.r0 && c >= filterBounds.c0 && c <= filterBounds.c1) width += 19;
      sizes.set(index, Math.min(600, Math.max(size, Math.ceil(width))));
    };
    const length = cols ? sheet.rows : sheet.cols;
    if (sizes.size * length <= 8192) {
      for (const i of sizes.keys()) for (let j = 0; j < length; j++) {
        const c = cols ? i : j, r = cols ? j : i;
        const ref = refName(c, r);
        if (values[ref] != null || this.showFormulas || sheet.styles[ref]?.img) visit(ref, c, r);
      }
    } else {
      for (const ref of Object.keys(values)) {
        const { col, row } = parseRef(ref);
        visit(ref, col, row);
      }
      for (const [ref, style] of Object.entries(sheet.styles)) {
        if (!style.img || values[ref] != null) continue;
        const { col, row } = parseRef(ref);
        visit(ref, col, row);
      }
    }
    const groups = new Map<number | null, number[]>();
    for (const [index, n] of sizes) {
      const size = !cols && n === DEFAULT_ROW_HEIGHT ? null : n;
      const group = groups.get(size);
      if (group) group.push(index);
      else groups.set(size, [index]);
    }
    return [...groups].map(([size, indices]) => ({ size, indices }));
  }

  mergeAt(c: number, r: number): Rect | undefined {
    if (!this.merges.length) return undefined;
    return this.mergeIndex.get(`${c},${r}`) ?? this.largeMerges.find((b) => c >= b.c0 && c <= b.c1 && r >= b.r0 && r <= b.r1);
  }

  /** Tab 先换列，Enter 先换行。合并区域只在左上格停留一次。 */
  cycleCell(b: Rect, start: { c: number; r: number }, horizontal: boolean, dir: 1 | -1) {
    const major = horizontal ? this.cols : this.rows;
    const minor = horizontal ? this.rows : this.cols;
    const lo = horizontal ? b.c0 : b.r0;
    const hi = horizontal ? b.c1 : b.r1;
    const min = horizontal ? b.r0 : b.c0;
    const max = horizontal ? b.r1 : b.c1;
    let i = horizontal ? start.c : start.r;
    let j = horizontal ? start.r : start.c;
    let merge = this.mergeAt(start.c, start.r);
    const visited = new Set<number>();
    while (true) {
      if (merge) {
        const left = horizontal ? merge.c0 : merge.r0;
        const right = horizontal ? merge.c1 : merge.r1;
        i = dir > 0 ? right : left;
        if (dir > 0 && left <= lo && right >= hi) j = horizontal ? merge.r1 : merge.c1;
      }
      const next = major.cycle(i, lo, hi, dir);
      if (!next) return start;
      i = next.index;
      if (next.wrapped || !minor.visible(j)) {
        const other = minor.cycle(j, min, max, dir);
        if (!other) return start;
        j = other.index;
      }
      const c = horizontal ? i : j;
      const r = horizontal ? j : i;
      merge = this.mergeAt(c, r);
      if (!merge) return { c, r };
      const origin = horizontal ? merge.r0 : merge.c0;
      if (j === origin && this.cols.visible(merge.c0) && this.rows.visible(merge.r0)) return { c: merge.c0, r: merge.r0 };
      const key = r * this.sheet.cols + c;
      if (visited.has(key)) return start;
      visited.add(key);
      if (dir < 0 && (horizontal ? merge.c0 <= lo && merge.c1 >= hi : merge.r0 <= lo && merge.r1 >= hi)) j = origin + 1;
    }
  }

  /** 单元格（含合并）在表内坐标中的矩形。 */
  cellRect(c: number, r: number) {
    const m = this.mergeAt(c, r);
    const b = m ?? { c0: c, r0: r, c1: c, r1: r };
    return {
      x: this.cols.pos(b.c0),
      y: this.rows.pos(b.r0),
      w: this.cols.pos(b.c1 + 1) - this.cols.pos(b.c0),
      h: this.rows.pos(b.r1 + 1) - this.rows.pos(b.r0),
    };
  }

  rangeRect(b: Rect) {
    return {
      x: this.cols.pos(b.c0),
      y: this.rows.pos(b.r0),
      w: this.cols.pos(b.c1 + 1) - this.cols.pos(b.c0),
      h: this.rows.pos(b.r1 + 1) - this.rows.pos(b.r0),
    };
  }

  /** 把区域扩到完整包含与它相交的合并单元格。 */
  expand(b: Rect): Rect {
    let out = { ...b };
    let changed = true;
    while (changed) {
      changed = false;
      for (const m of this.merges) {
        if (m.c0 <= out.c1 && out.c0 <= m.c1 && m.r0 <= out.r1 && out.r0 <= m.r1) {
          const n = { c0: Math.min(out.c0, m.c0), r0: Math.min(out.r0, m.r0), c1: Math.max(out.c1, m.c1), r1: Math.max(out.r1, m.r1) };
          if (n.c0 !== out.c0 || n.r0 !== out.r0 || n.c1 !== out.c1 || n.r1 !== out.r1) {
            out = n;
            changed = true;
          }
        }
      }
    }
    return out;
  }

  ref(c: number, r: number) {
    return refName(c, r);
  }

  isEmpty(c: number, r: number) {
    const v = this.values[refName(c, r)];
    return v === null || v === undefined || v === "";
  }
}
