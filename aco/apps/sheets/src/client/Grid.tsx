import { ui } from "./i18n";
// 网格：画布绘制 + 鼠标交互。键盘和编辑状态在 Editor 里，这里只负责「指到哪、拖到哪」。

import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { refName } from "../shared/formula.js";
import { checkboxState, MAX_ROWS, validationAt } from "../shared/model.js";
import { COL_HEADER_H, ROW_HEADER_W, SheetLayout } from "./layout";
import { CondStyles, View, cellFiles, contentRect, dropdownRect, filterButtonRect, frozenSize, hitCell, onImageLoad, paint, screenRect } from "./render";
import type { Chart, DuplicatePreview, FileRef, Group, Img, Presence, Rect, Selection, Sheet } from "./types";
import { isFile } from "./attachmentLayout";
import { imageSource } from "../shared/imageSource.js";
import { SheetPicture } from "./SheetPicture";
import { ChartView } from "./Chart";
import { dragObject, type Box } from "./floating";
import { I } from "./icons";
import { toast } from "./ui";
import { autoFillEnd } from "./fill";

export type GridHandle = {
  scrollToCell: (c: number, r: number) => void;
  revealRange: (range: Rect) => void;
  cellScreenRect: (c: number, r: number) => { x: number; y: number; w: number; h: number };
  rootRect: () => DOMRect;
  chartViewport: (openingPanel: boolean) => Box;
  revealObject: (item: Box) => void;
  pageRow: (row: number, dir: 1 | -1) => number;
  cellAt: (x: number, y: number) => { c: number; r: number };
};

type Props = {
  sheet: Sheet;
  layout: SheetLayout;
  sel: Selection;
  zoom: number;
  condStyles: CondStyles;
  highlights: View["highlights"];
  copyRange: Rect | null;
  presence: Presence[];
  findMatches: { c: number; r: number }[];
  findCurrent: { c: number; r: number } | null;
  editing: { c: number; r: number } | null;
  pointMode: boolean;
  readOnly?: boolean;
  onSelect: (sel: Selection, opts?: { dragging?: boolean; done?: boolean }) => void;
  onPickRef: (b: Rect, phase: "start" | "drag" | "end", additive: boolean) => void;
  onEdit: (c: number, r: number) => void;
  onContextMenu: (kind: "cell" | "row" | "col" | "corner", x: number, y: number) => void;
  onFilterButton: (col: number, anchor: DOMRect) => void;
  onPivotButton: (c: number, r: number, anchor: DOMRect) => void;
  onDropdown: (c: number, r: number, anchor: DOMRect) => void;
  onToggleCheckbox: (c: number, r: number) => void;
  onFill: (src: Rect, target: Rect) => void;
  onMoveRange: (from: Rect, toC: number, toR: number, copy: boolean) => void;
  onResize: (axis: "row" | "col", indices: number[], size: number) => void;
  onAutofit: (axis: "row" | "col", indices: number[]) => void;
  onMoveDims: (axis: "row" | "col", from: number, count: number, to: number) => void;
  onHoverCell: (c: number, r: number, rect: DOMRect) => void;
  onFilePreview?: (file: FileRef) => void;
  onZoom: (z: number) => void;
  onAddRows: (n: number) => void;
  onGroupToggle: (axis: "row" | "col", g: Group | null, level?: number) => void;
  onUnhide: (axis: "row" | "col", indices: number[]) => void;
  onChartChange: (chart: Chart) => void;
  onChartSelect: (id: string | null, kind?: "chart" | "image", edit?: boolean) => void;
  onChartMenu: (id: string, kind: "chart" | "image", x: number, y: number) => void;
  onImageChange: (img: Img, group?: Img[]) => void;
  onImageSelect?: (id: string, additive: boolean) => void;
  onImagePreview?: (id: string) => void;
  onImageConvert?: (id: string) => void;
  imageIds?: ReadonlySet<string>;
  cutImages?: ReadonlySet<string>;
  selectedObject: string | null;
  values: Record<string, unknown>;
  crosshair?: string | null;
  locked?: Rect[];
  duplicates?: DuplicatePreview | null;
  children?: (geom: { cellRect: (c: number, r: number) => { x: number; y: number; w: number; h: number }; scroll: { x: number; y: number }; size: { w: number; h: number } }) => React.ReactNode;
};

type Drag =
  | { kind: "select"; anchor: { c: number; r: number }; additive: boolean; base: Rect[]; preview?: { file: FileRef; x: number; y: number } }
  | { kind: "handle"; anchor: { c: number; r: number }; id: number; start: { x: number; y: number }; moved: boolean }
  | { kind: "cols" | "rows"; anchor: number; additive: boolean; base: Rect[] }
  | { kind: "fill"; sheet: Sheet; src: Rect; target: Rect | null }
  | { kind: "move"; sheet: Sheet; from: Rect; grab: { c: number; r: number }; to: { c: number; r: number } | null; copy: boolean }
  | { kind: "resize"; axis: "row" | "col"; index: number; start: number; startSize: number; size: number }
  | { kind: "point"; anchor: { c: number; r: number }; additive: boolean }
  | { kind: "dimMove"; sheet: Sheet; axis: "row" | "col"; from: number; count: number; to: number | null };

export const Grid = forwardRef<GridHandle, Props>(function Grid(p, ref) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [moving, setMoving] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const group = p.imageIds && p.imageIds.size > 1 ? p.sheet.images.filter((img) => p.imageIds?.has(img.id)) : undefined;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [scroll, setScroll] = useState({ x: 0, y: 0 });
  const [dash, setDash] = useState(0);
  const [touch, setTouch] = useState(false);
  const [preview, setPreview] = useState<{ fill: Rect | null; move: Rect | null; resize: { axis: "row" | "col"; pos: number } | null; drop: { axis: "row" | "col"; index: number } | null }>({ fill: null, move: null, resize: null, drop: null });
  const drag = useRef<Drag | null>(null);
  const lastPointer = useRef({ x: 0, y: 0 });
  const autoScroll = useRef<any>(null);
  const [cursor, setCursor] = useState("cell");
  const [hoverCell, setHoverCell] = useState<{ c: number; r: number } | null>(null);

  const z = p.zoom;
  const l = p.layout;

  const view = useCallback(
    (): View => ({
      layout: l,
      zoom: z,
      scrollX: scroll.x,
      scrollY: scroll.y,
      width: size.w,
      height: size.h,
      selection: p.selectedObject && !p.editing ? { ranges: [], active: p.sel.active } : p.sel,
      condStyles: p.condStyles,
      highlights: p.highlights,
      copyRange: p.copyRange,
      dash,
      presence: p.presence,
      findMatches: p.findMatches,
      findCurrent: p.findCurrent,
      hover: hoverCell,
      editing: p.editing,
      fillPreview: preview.fill,
      movePreview: preview.move,
      showFillHandle: !p.selectedObject && !touch && !p.readOnly && !p.pointMode && p.sel.ranges.length === 1,
      showDateButton: !p.readOnly && !p.editing,
      dropTarget: preview.drop,
      crosshair: p.crosshair ?? null,
      locked: p.locked,
      duplicates: p.duplicates,
    }),
    [l, z, scroll, size, p.sel, p.selectedObject, p.condStyles, p.highlights, p.copyRange, dash, p.presence, p.findMatches, p.findCurrent, hoverCell, p.editing, preview, p.readOnly, p.crosshair, p.locked, p.duplicates, touch],
  );

  // 尺寸
  useLayoutEffect(() => {
    const el = scrollRef.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // 绘制
  useLayoutEffect(() => {
    const canvas = canvasRef.current!;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(size.w * dpr) || canvas.height !== Math.round(size.h * dpr)) {
      canvas.width = Math.round(size.w * dpr);
      canvas.height = Math.round(size.h * dpr);
      canvas.style.width = `${size.w}px`;
      canvas.style.height = `${size.h}px`;
    }
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paint(ctx, view());
    if (preview.resize) {
      ctx.fillStyle = "#3370ff";
      if (preview.resize.axis === "col") ctx.fillRect(preview.resize.pos - 1, 0, 2, size.h);
      else ctx.fillRect(0, preview.resize.pos - 1, size.w, 2);
    }
  });

  // 单元格图片加载完后重画
  const [, bump] = useState(0);
  useEffect(() => onImageLoad(() => bump((x) => x + 1)), []);

  // 复制后的蚂蚁线动画
  useEffect(() => {
    if (!p.copyRange) return;
    const t = setInterval(() => setDash((d) => (d + 1) % 16), 60);
    return () => clearInterval(t);
  }, [p.copyRange]);

  // 与每个工作表的选区一起保留滚动位置，按未缩放的网格坐标记录。
  const offsets = useRef(new Map<string, { x: number; y: number }>());
  useLayoutEffect(() => {
    const el = scrollRef.current!;
    const saved = offsets.current.get(p.sheet.id);
    el.scrollLeft = (saved?.x ?? 0) * z;
    el.scrollTop = (saved?.y ?? 0) * z;
    setScroll({ x: el.scrollLeft / z, y: el.scrollTop / z });
  }, [p.sheet.id, z]);

  const onScroll = () => {
    const el = scrollRef.current!;
    const next = { x: el.scrollLeft / z, y: el.scrollTop / z };
    offsets.current.set(p.sheet.id, next);
    setScroll(next);
  };

  const revealRange = (range: Rect) => {
    const el = scrollRef.current;
    if (!el) return;
    const { fw, fh } = frozenSize(l);
    const rect = l.rangeRect(range);
    const visW = (el.clientWidth - ROW_HEADER_W) / z - fw;
    const visH = (el.clientHeight - COL_HEADER_H) / z - fh;
    // 面板展开后按实际可视区计算。过大的区域优先保证当前单元格可见。
    const { c, r } = p.sel.active;
    const focus = c >= range.c0 && c <= range.c1 && r >= range.r0 && r <= range.r1 ? l.cellRect(c, r) : rect;
    if (range.c1 >= l.sheet.frozen.cols && visW > 0) {
      const target = rect.w > visW ? focus : rect;
      const x0 = Math.max(0, target.x - fw);
      const x1 = target.x + target.w - fw;
      if (x0 < el.scrollLeft / z) el.scrollLeft = x0 * z;
      else if (x1 > el.scrollLeft / z + visW) el.scrollLeft = Math.min(x0, x1 - visW) * z;
    }
    if (range.r1 >= l.sheet.frozen.rows && visH > 0) {
      const target = rect.h > visH ? focus : rect;
      const y0 = Math.max(0, target.y - fh);
      const y1 = target.y + target.h - fh;
      if (y0 < el.scrollTop / z) el.scrollTop = y0 * z;
      else if (y1 > el.scrollTop / z + visH) el.scrollTop = Math.min(y0, y1 - visH) * z;
    }
  };

  // 手机软键盘弹出时 WebView 会连续缩小，但选区本身不变。只在编辑器
  // 聚焦且可见网格变小时重算，避免收起键盘或手动滚动时把视口拉回去。
  const lastEditorSize = useRef(size);
  useLayoutEffect(() => {
    const previous = lastEditorSize.current;
    lastEditorSize.current = size;
    if (size.h >= previous.h && size.w >= previous.w) return;
    if (!document.activeElement?.matches(".bar-input textarea, .cell-editor textarea")) return;
    const { c, r } = p.editing ?? p.sel.active;
    revealRange(l.mergeAt(c, r) ?? { c0: c, r0: r, c1: c, r1: r });
  }, [size]);

  const cellRect = (c: number, r: number) => {
    const b = l.mergeAt(c, r) ?? { c0: c, r0: r, c1: c, r1: r };
    return screenRect(view(), b);
  };

  useImperativeHandle(ref, () => ({
    revealRange,
    scrollToCell: (c, r) => revealRange(l.mergeAt(c, r) ?? { c0: c, r0: r, c1: c, r1: r }),
    cellScreenRect: cellRect,
    rootRect: () => rootRef.current!.getBoundingClientRect(),
    chartViewport: (openingPanel) => {
      const el = scrollRef.current!;
      const sidebar = openingPanel ? parseFloat(getComputedStyle(el).getPropertyValue("--panel-width")) || 0 : 0;
      const { fw, fh } = frozenSize(l);
      return {
        x: fw + el.scrollLeft / z, y: fh + el.scrollTop / z,
        w: (el.clientWidth - ROW_HEADER_W - sidebar) / z - fw, h: (el.clientHeight - COL_HEADER_H) / z - fh,
      };
    },
    revealObject: (item) => {
      const el = scrollRef.current!;
      const { fw, fh } = frozenSize(l);
      const visible = (start: number, length: number, frozen: number, pos: number, space: number) => {
        if (start < frozen || space <= frozen * z) return pos;
        const low = (start + length) * z - space + 6;
        const high = Math.max(0, (start - frozen) * z - 6);
        return Math.min(high, Math.max(low, pos));
      };
      el.scrollLeft = visible(item.x, item.w, fw, el.scrollLeft, el.clientWidth - ROW_HEADER_W);
      el.scrollTop = visible(item.y, item.h, fh, el.scrollTop, el.clientHeight - COL_HEADER_H);
    },
    pageRow: (row, dir) => {
      const distance = Math.max(0, (size.h - COL_HEADER_H) / z - frozenSize(l).fh - l.rows.size(row));
      const next = l.rows.indexAt(l.rows.pos(row) + distance * dir);
      return next === row ? l.rows.nextVisible(row, dir) : next;
    },
    cellAt: (x: number, y: number) => {
      const h = hitCell(view(), x, y);
      return { c: h.c, r: h.r };
    },
  }));

  // ------------------------------------------------------------ 命中测试

  const local = (e: { clientX: number; clientY: number }) => {
    const r = rootRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  type Hit =
    | { kind: "corner" }
    | { kind: "colHeader"; c: number; resize: number | null }
    | { kind: "rowHeader"; r: number; resize: number | null }
    | { kind: "fill" }
    | { kind: "border" }
    | { kind: "filter"; c: number; rect: DOMRect }
    | { kind: "dropdown"; c: number; r: number; rect: DOMRect }
    | { kind: "checkbox"; c: number; r: number }
    | { kind: "cell"; c: number; r: number }
    | { kind: "none" };

  const hitTest = (x: number, y: number): Hit => {
    const v = view();
    if (x > size.w || y > size.h) return { kind: "none" };
    if (x < ROW_HEADER_W && y < COL_HEADER_H) return { kind: "corner" };
    if (y < COL_HEADER_H) {
      const { c } = hitCell(v, x, COL_HEADER_H + 1);
      const rr = screenRect(v, { c0: c, r0: 0, c1: c, r1: 0 });
      let resize: number | null = null;
      if (Math.abs(x - (rr.x + rr.w)) <= 4) resize = c;
      else if (Math.abs(x - rr.x) <= 4 && c > 0) resize = l.cols.nextVisible(c, -1);
      return { kind: "colHeader", c, resize: p.readOnly || p.pointMode ? null : resize };
    }
    if (x < ROW_HEADER_W) {
      const { r } = hitCell(v, ROW_HEADER_W + 1, y);
      const rr = screenRect(v, { c0: 0, r0: r, c1: 0, r1: r });
      let resize: number | null = null;
      if (Math.abs(y - (rr.y + rr.h)) <= 3) resize = r;
      else if (Math.abs(y - rr.y) <= 3 && r > 0) resize = l.rows.nextVisible(r, -1);
      return { kind: "rowHeader", r, resize: p.readOnly || p.pointMode ? null : resize };
    }
    const { c, r } = hitCell(v, x, y);
    // 输入公式时命中的是引用，不触发筛选、下拉、复选框或选区移动。
    if (p.pointMode) return { kind: "cell", c, r };
    // 填充柄 / 选区边框
    const primary = p.sel.ranges[p.sel.ranges.length - 1];
    const pr = primary && !p.selectedObject && !touch && !p.readOnly && !p.editing ? screenRect(v, l.expand(primary)) : null;
    if (pr && pr.w > 0 && pr.h > 0) {
      if (p.sel.ranges.length === 1 && Math.abs(x - (pr.x + pr.w)) <= 5 && Math.abs(y - (pr.y + pr.h)) <= 5) return { kind: "fill" };
      const onV = (Math.abs(x - pr.x) <= 3 || Math.abs(x - (pr.x + pr.w)) <= 3) && y >= pr.y - 3 && y <= pr.y + pr.h + 3;
      const onH = (Math.abs(y - pr.y) <= 3 || Math.abs(y - (pr.y + pr.h)) <= 3) && x >= pr.x - 3 && x <= pr.x + pr.w + 3;
      const fullRowOrCol = (primary.r0 === 0 && primary.r1 >= l.sheet.rows - 1) || (primary.c0 === 0 && primary.c1 >= l.sheet.cols - 1);
      if ((onV || onH) && !fullRowOrCol) return { kind: "border" };
    }
    const fb = l.filterBounds;
    if (fb && r === fb.r0 && c >= fb.c0 && c <= fb.c1) {
      const b = filterButtonRect(v, c, r);
      if (b.w >= 6 && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
        const root = rootRef.current!.getBoundingClientRect();
        return { kind: "filter", c, rect: new DOMRect(root.left + b.x, root.top + b.y, b.w, b.h) };
      }
    }
    const m = l.mergeAt(c, r);
    const ac = m ? m.c0 : c;
    const ar = m ? m.r0 : r;
    if (l.sheet.styles[refName(ac, ar)]?.files?.length) return { kind: "cell", c, r };
    const val = validationAt(l.sheet, ac, ar);
    if (val && !p.readOnly) {
      const rect = cellRect(ac, ar);
      if (val.rule.kind === "checkbox" && !p.pointMode && checkboxState(l.values[refName(ac, ar)]) !== null) {
        const s = 16 * z;
        const bx = rect.x + (rect.w - s) / 2;
        const by = rect.y + (rect.h - s) / 2;
        if (x >= bx && x <= bx + s && y >= by && y <= by + s) return { kind: "checkbox", c: ac, r: ar };
      }
      if (val.rule.kind === "list" && !val.rule.hideArrow) {
        const d = dropdownRect(v, rect);
        if (x >= d.x - 2 && x <= d.x + d.w + 2 && y >= d.y - 2 && y <= d.y + d.h + 2) {
          const root = rootRef.current!.getBoundingClientRect();
          return { kind: "dropdown", c: ac, r: ar, rect: new DOMRect(root.left + rect.x, root.top + rect.y, rect.w, rect.h) };
        }
      }
    }
    return { kind: "cell", c, r };
  };

  // ------------------------------------------------------------ 指针

  const norm = (a: { c: number; r: number }, b: { c: number; r: number }): Rect =>
    l.expand({ c0: Math.min(a.c, b.c), r0: Math.min(a.r, b.r), c1: Math.max(a.c, b.c), r1: Math.max(a.r, b.r) });

  const fullCols = (c0: number, c1: number): Rect => ({ c0: Math.min(c0, c1), c1: Math.max(c0, c1), r0: 0, r1: l.sheet.rows - 1 });
  const fullRows = (r0: number, r1: number): Rect => ({ r0: Math.min(r0, r1), r1: Math.max(r0, r1), c0: 0, c1: l.sheet.cols - 1 });

  const fileAt = (c: number, r: number, x: number, y: number) => {
    if (!p.onFilePreview || p.pointMode || p.editing) return;
    const files = l.sheet.styles[refName(c, r)]?.files;
    if (!files?.length) return;
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    const v = view();
    const rect = contentRect(v, c, r, cellRect(c, r));
    return cellFiles(ctx, v, refName(c, r), rect).tags.find((b) =>
      x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h)?.file;
  };

  const onMouseDown = (e: React.MouseEvent) => {
    const { x, y } = local(e);
    if (x > size.w || y > size.h) return; // 滚动条
    const hit = hitTest(x, y);
    lastPointer.current = { x, y };
    const additive = e.metaKey || e.ctrlKey;
    if (e.button === 2) {
      // 右键：点在选区外就先选中
      const v = view();
      const { c, r } = hitCell(v, Math.max(x, ROW_HEADER_W + 1), Math.max(y, COL_HEADER_H + 1));
      const inSel = p.sel.ranges.some((b) =>
        hit.kind === "colHeader" ? b.c0 <= c && c <= b.c1 && b.r0 === 0 && b.r1 >= l.sheet.rows - 1 : hit.kind === "rowHeader" ? b.r0 <= r && r <= b.r1 && b.c0 === 0 && b.c1 >= l.sheet.cols - 1 : b.c0 <= c && c <= b.c1 && b.r0 <= r && r <= b.r1,
      );
      if (!inSel) {
        if (hit.kind === "colHeader") p.onSelect({ ranges: [fullCols(c, c)], active: { c, r: l.rows.nextVisible(-1, 1) } });
        else if (hit.kind === "rowHeader") p.onSelect({ ranges: [fullRows(r, r)], active: { c: l.cols.nextVisible(-1, 1), r } });
        else if (hit.kind !== "corner") p.onSelect({ ranges: [l.expand({ c0: c, r0: r, c1: c, r1: r })], active: { c, r } });
      }
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault();
    switch (hit.kind) {
      case "corner":
        p.onSelect({ ranges: [{ c0: 0, r0: 0, c1: l.sheet.cols - 1, r1: l.sheet.rows - 1 }], active: { c: 0, r: 0 } });
        return;
      case "colHeader": {
        // 点隐藏列旁边的箭头：取消隐藏
        if (hit.resize !== null && hit.resize + 1 < l.sheet.cols && !l.cols.visible(hit.resize + 1) && !p.readOnly) {
          const run: number[] = [];
          for (let i = hit.resize + 1; i < l.sheet.cols && !l.cols.visible(i); i++) run.push(i);
          p.onUnhide("col", run);
          return;
        }
        if (hit.resize !== null) {
          drag.current = { kind: "resize", axis: "col", index: hit.resize, start: x, startSize: l.cols.size(hit.resize) / 1, size: l.cols.size(hit.resize) };
          return;
        }
        if (p.pointMode) {
          p.onPickRef(fullCols(hit.c, hit.c), "start", additive);
          drag.current = { kind: "point", anchor: { c: hit.c, r: -1 }, additive };
          return;
        }
        // 拖动已整列选中的列 → 移动列
        const cur = p.sel.ranges[p.sel.ranges.length - 1];
        if (!e.shiftKey && !additive && cur && cur.r0 === 0 && cur.r1 >= l.sheet.rows - 1 && hit.c >= cur.c0 && hit.c <= cur.c1 && !p.readOnly) {
          drag.current = { sheet: p.sheet, kind: "dimMove", axis: "col", from: cur.c0, count: cur.c1 - cur.c0 + 1, to: null };
          return;
        }
        const anchor = e.shiftKey ? p.sel.active.c : hit.c;
        const base = additive ? p.sel.ranges : [];
        drag.current = { kind: "cols", anchor, additive, base };
        p.onSelect({ ranges: [...base, fullCols(anchor, hit.c)], active: { c: e.shiftKey ? p.sel.active.c : hit.c, r: e.shiftKey ? p.sel.active.r : Math.max(0, l.rows.nextVisible(-1, 1)) } }, { dragging: true });
        return;
      }
      case "rowHeader": {
        if (hit.resize !== null && hit.resize + 1 < l.sheet.rows && !l.rows.visible(hit.resize + 1) && !l.filterHidden.has(hit.resize + 1) && !p.readOnly) {
          const run: number[] = [];
          for (let i = hit.resize + 1; i < l.sheet.rows && !l.rows.visible(i); i++) run.push(i);
          p.onUnhide("row", run);
          return;
        }
        if (hit.resize !== null) {
          drag.current = { kind: "resize", axis: "row", index: hit.resize, start: y, startSize: l.rows.size(hit.resize), size: l.rows.size(hit.resize) };
          return;
        }
        if (p.pointMode) {
          p.onPickRef(fullRows(hit.r, hit.r), "start", additive);
          drag.current = { kind: "point", anchor: { c: -1, r: hit.r }, additive };
          return;
        }
        const cur = p.sel.ranges[p.sel.ranges.length - 1];
        if (!e.shiftKey && !additive && cur && cur.c0 === 0 && cur.c1 >= l.sheet.cols - 1 && hit.r >= cur.r0 && hit.r <= cur.r1 && !p.readOnly) {
          drag.current = { sheet: p.sheet, kind: "dimMove", axis: "row", from: cur.r0, count: cur.r1 - cur.r0 + 1, to: null };
          return;
        }
        const anchor = e.shiftKey ? p.sel.active.r : hit.r;
        const base = additive ? p.sel.ranges : [];
        drag.current = { kind: "rows", anchor, additive, base };
        p.onSelect({ ranges: [...base, fullRows(anchor, hit.r)], active: { c: e.shiftKey ? p.sel.active.c : Math.max(0, l.cols.nextVisible(-1, 1)), r: e.shiftKey ? p.sel.active.r : hit.r } }, { dragging: true });
        return;
      }
      case "fill":
        drag.current = { sheet: p.sheet, kind: "fill", src: l.expand(p.sel.ranges[0]), target: null };
        return;
      case "border": {
        const v = view();
        const { c, r } = hitCell(v, x, y);
        const from = l.expand(p.sel.ranges[p.sel.ranges.length - 1]);
        drag.current = { sheet: p.sheet, kind: "move", from, grab: { c: Math.max(from.c0, Math.min(from.c1, c)), r: Math.max(from.r0, Math.min(from.r1, r)) }, to: null, copy: additive };
        return;
      }
      case "filter":
        p.onFilterButton(hit.c, hit.rect);
        return;
      case "dropdown":
        p.onSelect({ ranges: [{ c0: hit.c, r0: hit.r, c1: hit.c, r1: hit.r }], active: { c: hit.c, r: hit.r } });
        p.onDropdown(hit.c, hit.r, hit.rect);
        return;
      case "checkbox":
        p.onSelect({ ranges: [{ c0: hit.c, r0: hit.r, c1: hit.c, r1: hit.r }], active: { c: hit.c, r: hit.r } });
        p.onToggleCheckbox(hit.c, hit.r);
        return;
      case "cell": {
        if (p.pointMode) {
          p.onPickRef(norm(hit, hit), "start", additive);
          drag.current = { kind: "point", anchor: { c: hit.c, r: hit.r }, additive };
          return;
        }
        if (e.shiftKey) {
          const a = p.sel.active;
          const ranges = p.sel.ranges.slice(0, -1);
          p.onSelect({ ranges: [...ranges, norm(a, hit)], active: a }, { dragging: true });
          drag.current = { kind: "select", anchor: a, additive: true, base: ranges };
          return;
        }
        const base = additive ? p.sel.ranges : [];
        const m = l.mergeAt(hit.c, hit.r);
        const active = m ? { c: m.c0, r: m.r0 } : { c: hit.c, r: hit.r };
        p.onSelect({ ranges: [...base, norm(hit, hit)], active }, { dragging: true });
        const file = !additive && fileAt(active.c, active.r, x, y);
        drag.current = { kind: "select", anchor: { c: hit.c, r: hit.r }, additive, base,
          preview: file && isFile(file) ? { file, x, y } : undefined };
        return;
      }
    }
  };

  const dragTo = (x: number, y: number) => {
    const d = drag.current;
    if (!d) return;
    const v = view();
    const { c, r } = hitCell(v, Math.max(ROW_HEADER_W + 1, Math.min(size.w - 1, x)), Math.max(COL_HEADER_H + 1, Math.min(size.h - 1, y)));
    switch (d.kind) {
      case "handle":
        p.onSelect({ ranges: [norm(d.anchor, { c, r })], active: d.anchor }, { dragging: true });
        break;
      case "select":
        if (d.preview && Math.hypot(x - d.preview.x, y - d.preview.y) > 4) d.preview = undefined;
        p.onSelect({ ranges: [...d.base, norm(d.anchor, { c, r })], active: p.sel.active }, { dragging: true });
        break;
      case "cols":
        p.onSelect({ ranges: [...d.base, fullCols(d.anchor, c)], active: p.sel.active }, { dragging: true });
        break;
      case "rows":
        p.onSelect({ ranges: [...d.base, fullRows(d.anchor, r)], active: p.sel.active }, { dragging: true });
        break;
      case "point": {
        let b: Rect;
        if (d.anchor.r === -1) b = fullCols(d.anchor.c, c);
        else if (d.anchor.c === -1) b = fullRows(d.anchor.r, r);
        else b = norm(d.anchor, { c, r });
        p.onPickRef(b, "drag", d.additive);
        break;
      }
      case "fill": {
        const s = d.src;
        // 往哪个方向拖得远就往哪个方向填
        const dDown = r - s.r1;
        const dUp = s.r0 - r;
        const dRight = c - s.c1;
        const dLeft = s.c0 - c;
        const best = Math.max(dDown, dUp, dRight, dLeft);
        let t: Rect | null = null;
        if (best > 0) {
          if (best === dDown) t = { ...s, r1: r };
          else if (best === dUp) t = { ...s, r0: r };
          else if (best === dRight) t = { ...s, c1: c };
          else t = { ...s, c0: c };
        }
        d.target = t;
        setPreview((pv) => ({ ...pv, fill: t }));
        break;
      }
      case "move": {
        const dc = c - d.grab.c;
        const dr = r - d.grab.r;
        const to = { c: Math.max(0, d.from.c0 + dc), r: Math.max(0, d.from.r0 + dr) };
        d.to = to;
        setPreview((pv) => ({ ...pv, move: { c0: to.c, r0: to.r, c1: to.c + d.from.c1 - d.from.c0, r1: to.r + d.from.r1 - d.from.r0 } }));
        break;
      }
      case "resize": {
        const delta = ((d.axis === "col" ? x : y) - d.start) / z;
        d.size = Math.max(d.axis === "col" ? 8 : 6, Math.round(d.startSize + delta));
        const startPos = d.axis === "col" ? screenRect(v, { c0: d.index, r0: 0, c1: d.index, r1: 0 }).x : screenRect(v, { c0: 0, r0: d.index, c1: 0, r1: d.index }).y;
        setPreview((pv) => ({ ...pv, resize: { axis: d.axis, pos: startPos + d.size * z } }));
        break;
      }
      case "dimMove": {
        const idx = d.axis === "col" ? c : r;
        const rr = screenRect(v, d.axis === "col" ? { c0: idx, r0: 0, c1: idx, r1: 0 } : { c0: 0, r0: idx, c1: 0, r1: idx });
        const after = d.axis === "col" ? x > rr.x + rr.w / 2 : y > rr.y + rr.h / 2;
        const to = after ? idx + 1 : idx;
        d.to = to >= d.from && to <= d.from + d.count ? null : to;
        setPreview((pv) => ({ ...pv, drop: d.to === null ? null : { axis: d.axis, index: d.to } }));
        break;
      }
    }
  };

  // 自动滚动跨过多帧之后，用最新的滚动位置、选区和合并范围命中单元格。
  const dragLatest = useRef(dragTo);
  useLayoutEffect(() => { dragLatest.current = dragTo; });
  useLayoutEffect(() => () => {
    clearInterval(autoScroll.current);
    drag.current = null;
  }, [p.sheet.id]);

  const track = (x: number, y: number, edge: number) => {
    lastPointer.current = { x, y };
    dragTo(x, y);
    clearInterval(autoScroll.current);
    const dx = x < ROW_HEADER_W + edge ? -1 : x > size.w - edge ? 1 : 0;
    const dy = y < COL_HEADER_H + edge ? -1 : y > size.h - edge ? 1 : 0;
    if ((!dx && !dy) || drag.current?.kind === "resize") return;
    autoScroll.current = setInterval(() => {
      const el = scrollRef.current;
      if (!el || !drag.current) return clearInterval(autoScroll.current);
      el.scrollLeft += dx * 24;
      el.scrollTop += dy * 24;
      dragLatest.current(lastPointer.current.x, lastPointer.current.y);
    }, 40);
  };

  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!drag.current || drag.current.kind === "handle") return;
      const { x, y } = local(e);
      track(x, y, 0);
    };
    const up = (e: MouseEvent) => {
      if (drag.current?.kind === "handle") return;
      clearInterval(autoScroll.current);
      const d = drag.current;
      drag.current = null;
      if (!d) return;
      if ((d.kind === "fill" || d.kind === "move" || d.kind === "dimMove") && d.sheet !== p.sheet) {
        setPreview((pv) => ({ ...pv, fill: null, move: null, drop: null }));
        if (d.kind === "fill" ? d.target : d.to !== null) toast(ui("表格已变化，请核对后重新拖动"), "info");
        return;
      }
      switch (d.kind) {
        case "fill":
          setPreview((pv) => ({ ...pv, fill: null }));
          if (d.target) p.onFill(d.src, d.target);
          break;
        case "move":
          setPreview((pv) => ({ ...pv, move: null }));
          if (d.to && (d.to.c !== d.from.c0 || d.to.r !== d.from.r0)) p.onMoveRange(d.from, d.to.c, d.to.r, d.copy);
          break;
        case "resize": {
          setPreview((pv) => ({ ...pv, resize: null }));
          if (d.size !== d.startSize) {
            p.onResize(d.axis, l.resizeIndices(p.sel.ranges, d.axis, d.index), d.size);
          }
          break;
        }
        case "point":
          p.onPickRef(p.sel.ranges[0], "end", d.additive);
          break;
        case "dimMove":
          setPreview((pv) => ({ ...pv, drop: null }));
          if (d.to !== null) p.onMoveDims(d.axis, d.from, d.count, d.to);
          break;
        default:
          p.onSelect(p.sel, { done: true });
          if (d.kind === "select" && d.preview) {
            const { x, y } = local(e);
            const { c, r } = p.sel.active;
            if (Math.hypot(x - d.preview.x, y - d.preview.y) <= 4 && fileAt(c, r, x, y) === d.preview.file)
              p.onFilePreview?.(d.preview.file);
          }
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  });

  const onHoverMove = (e: React.MouseEvent) => {
    if (drag.current) return;
    const { x, y } = local(e);
    const hit = hitTest(x, y);
    let cur = "cell";
    if (hit.kind === "colHeader") cur = hit.resize !== null ? "col-resize" : "s-resize-down";
    else if (hit.kind === "rowHeader") cur = hit.resize !== null ? "row-resize" : "e-resize-right";
    else if (hit.kind === "fill") cur = "crosshair";
    else if (hit.kind === "border") cur = "move";
    else if (hit.kind === "filter" || hit.kind === "dropdown" || hit.kind === "checkbox") cur = "pointer";
    else if (hit.kind === "corner") cur = "pointer";
    if (p.pointMode && (hit.kind === "cell" || hit.kind === "border" || hit.kind === "fill")) cur = "cell";
    if (hit.kind === "cell") {
      const m = l.mergeAt(hit.c, hit.r);
      const c = m ? m.c0 : hit.c;
      const r = m ? m.r0 : hit.r;
      if (fileAt(c, r, x, y)) cur = "pointer";
      if (!hoverCell || hoverCell.c !== c || hoverCell.r !== r) {
        setHoverCell({ c, r });
        const rect = cellRect(c, r);
        const root = rootRef.current!.getBoundingClientRect();
        p.onHoverCell(c, r, new DOMRect(root.left + rect.x, root.top + rect.y, rect.w, rect.h));
      }
    } else if (hoverCell) {
      setHoverCell(null);
      p.onHoverCell(-1, -1, new DOMRect());
    }
    setCursor(cur);
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (p.pointMode) return;
    const { x, y } = local(e);
    const hit = hitTest(x, y);
    if ((hit.kind === "colHeader" || hit.kind === "rowHeader") && hit.resize !== null) {
      const axis = hit.kind === "colHeader" ? "col" : "row";
      p.onAutofit(axis, l.resizeIndices(p.sel.ranges, axis, hit.resize));
      return;
    }
    if (hit.kind === "fill") {
      const s = l.expand(p.sel.ranges[0]);
      const r = autoFillEnd(l, s);
      if (r > s.r1) p.onFill(s, { ...s, r1: r });
      else toast(ui("无法确认填充范围，请在相邻列添加数据或拖动填充柄"), "info");
      return;
    }
    if (hit.kind === "cell" || hit.kind === "border") {
      const v = view();
      const { c, r } = hitCell(v, x, y);
      const m = l.mergeAt(c, r);
      p.onEdit(m ? m.c0 : c, m ? m.r0 : r);
    }
  };

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const { x, y } = local(e);
    const hit = hitTest(x, y);
    p.onContextMenu(hit.kind === "colHeader" ? "col" : hit.kind === "rowHeader" ? "row" : hit.kind === "corner" ? "corner" : "cell", e.clientX, e.clientY);
  };

  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const next = Math.max(0.5, Math.min(2, Math.round((z - e.deltaY * 0.002) * 20) / 20));
      p.onZoom(next);
    }
  };

  useEffect(() => {
    const el = scrollRef.current!;
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  let extentW = l.cols.total, extentH = l.rows.total;
  for (const items of [p.sheet.charts, p.sheet.images]) {
    for (const obj of items) {
      if (Number.isFinite(obj.x + obj.w)) extentW = Math.max(extentW, obj.x + obj.w);
      if (Number.isFinite(obj.y + obj.h)) extentH = Math.max(extentH, obj.y + obj.h);
    }
  }
  const spacerW = ROW_HEADER_W + extentW * z + 120;
  const spacerH = COL_HEADER_H + extentH * z + 120;
  const { fw, fh } = frozenSize(l);
  const toScreen = (x: number, y: number) => ({
    left: ROW_HEADER_W + (x >= fw ? x - scroll.x : x) * z,
    top: COL_HEADER_H + (y >= fh ? y - scroll.y : y) * z,
  });
  const footerTop = COL_HEADER_H + (l.rows.total - scroll.y) * z + 10;
  const [addCount, setAddCount] = useState("100");

  // 只在两个端点接管触控。表格其余区域保留浏览器的惯性滚动及双指缩放。
  const touchHandles = () => {
    if (!touch || p.editing || p.pointMode || p.selectedObject || p.sel.ranges.length !== 1) return null;
    const b = l.expand(p.sel.ranges[0]);
    const rect = screenRect(view(), b);
    const finish = (e: React.PointerEvent) => {
      const d = drag.current;
      if (d?.kind !== "handle" || d.id !== e.pointerId) return;
      drag.current = null;
      clearInterval(autoScroll.current);
      if (d.moved && e.type === "pointerup") p.onSelect(p.sel, { done: true });
    };
    return [true, false].map((start) => (
      <span key={start ? "start" : "end"} className={`touch-handle ${start ? "start" : "end"}`} aria-hidden
        style={{
          left: rect.x + (start ? 0 : rect.w), top: rect.y + (start ? 0 : rect.h),
          visibility: (rect.w <= 0 || rect.h <= 0) && drag.current?.kind !== "handle" ? "hidden" : undefined,
        }}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.pointerType === "mouse") return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          const anchor = start ? { c: b.c1, r: b.r1 } : { c: b.c0, r: b.r0 };
          drag.current = { kind: "handle", id: e.pointerId, anchor, start: local(e), moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d?.kind !== "handle" || d.id !== e.pointerId) return;
          const { x, y } = local(e);
          if (!d.moved && Math.hypot(x - d.start.x, y - d.start.y) < 5) return;
          d.moved = true;
          track(x, y, 16);
        }}
        onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
      />
    ));
  };

  // ---------------- 行列分组的边栏（左侧/上方，带层级按钮和 +/-）
  const depthOf = (list: Group[], g: Group) => list.filter((x) => x !== g && x.start <= g.start && x.end >= g.end).length + 1;
  const rowGroups = p.sheet.groups?.rows ?? [];
  const colGroups = p.sheet.groups?.cols ?? [];
  const rowLevels = rowGroups.reduce((m, g) => Math.max(m, depthOf(rowGroups, g)), 0);
  const colLevels = colGroups.reduce((m, g) => Math.max(m, depthOf(colGroups, g)), 0);
  const STEP = 16;
  const gutterW = rowLevels ? 6 + (rowLevels + 1) * STEP : 0;
  const gutterH = colLevels ? 6 + (colLevels + 1) * STEP : 0;
  const v0 = view();
  const groupMarks: React.ReactNode[] = [];
  rowGroups.forEach((g, i) => {
    const d = depthOf(rowGroups, g);
    const r = screenRect(v0, { c0: 0, r0: g.start, c1: 0, r1: g.end });
    const x = 4 + (d - 1) * STEP + STEP / 2;
    const btnRow = g.end + 1 < l.sheet.rows ? g.end + 1 : g.start - 1;
    const br = screenRect(v0, { c0: 0, r0: btnRow, c1: 0, r1: btnRow });
    const by = g.collapsed ? r.y - 7 + gutterH : br.y + br.h / 2 - 7 + gutterH;
    if (!g.collapsed && r.h > 0)
      groupMarks.push(<span key={`rl${i}`} className="group-line v" style={{ left: x, top: r.y + gutterH + 3, height: Math.max(0, r.h - 6) }} />);
    if (by > gutterH - 8 && by < size.h + gutterH)
      groupMarks.push(
        <button key={`rb${i}`} className="group-btn" style={{ left: x - 7, top: by }} onMouseDown={(e) => e.preventDefault()} onClick={() => p.onGroupToggle("row", g)} aria-label={g.collapsed ? ui("展开分组") : ui("折叠分组")}>
          {g.collapsed ? "+" : "−"}
        </button>,
      );
  });
  colGroups.forEach((g, i) => {
    const d = depthOf(colGroups, g);
    const r = screenRect(v0, { c0: g.start, r0: 0, c1: g.end, r1: 0 });
    const y = 4 + (d - 1) * STEP + STEP / 2;
    const btnCol = g.end + 1 < l.sheet.cols ? g.end + 1 : g.start - 1;
    const br = screenRect(v0, { c0: btnCol, r0: 0, c1: btnCol, r1: 0 });
    const bx = g.collapsed ? r.x - 7 + gutterW : br.x + br.w / 2 - 7 + gutterW;
    if (!g.collapsed && r.w > 0)
      groupMarks.push(<span key={`cl${i}`} className="group-line h" style={{ top: y, left: r.x + gutterW + 3, width: Math.max(0, r.w - 6) }} />);
    if (bx > gutterW - 8 && bx < size.w + gutterW)
      groupMarks.push(
        <button key={`cb${i}`} className="group-btn" style={{ top: y - 7, left: bx }} onMouseDown={(e) => e.preventDefault()} onClick={() => p.onGroupToggle("col", g)} aria-label={g.collapsed ? ui("展开分组") : ui("折叠分组")}>
          {g.collapsed ? "+" : "−"}
        </button>,
      );
  });

  return (
    <div className="grid-wrap">
      {(gutterW > 0 || gutterH > 0) && (
        <div className="group-gutter" style={{ ["--gw" as any]: `${gutterW}px`, ["--gh" as any]: `${gutterH}px` }}>
          {rowLevels > 0 && (
            <div className="group-levels row" style={{ top: gutterH + 4 }}>
              {Array.from({ length: rowLevels + 1 }, (_, i) => (
                <button key={i} className="group-level" style={{ left: 4 + i * STEP }} onClick={() => p.onGroupToggle("row", null, i + 1)}>
                  {i + 1}
                </button>
              ))}
            </div>
          )}
          {colLevels > 0 && (
            <div className="group-levels col" style={{ left: gutterW + 4 }}>
              {Array.from({ length: colLevels + 1 }, (_, i) => (
                <button key={i} className="group-level" style={{ top: 4 + i * STEP }} onClick={() => p.onGroupToggle("col", null, i + 1)}>
                  {i + 1}
                </button>
              ))}
            </div>
          )}
          {groupMarks}
        </div>
      )}
    <div ref={rootRef} className="grid-root" style={{ left: gutterW, top: gutterH }} onContextMenu={onContextMenu}
      onPointerDownCapture={(e) => { if (e.isPrimary) setTouch(e.pointerType === "touch"); }}>
      <canvas ref={canvasRef} className="grid-canvas" />
      <div
        ref={scrollRef}
        className="grid-scroll"
        style={{ cursor }}
        onScroll={onScroll}
        onMouseDown={onMouseDown}
        onMouseMove={onHoverMove}
        onMouseLeave={() => {
          setHoverCell(null);
          p.onHoverCell(-1, -1, new DOMRect());
        }}
        onDoubleClick={onDoubleClick}
        onWheel={onWheel}
      >
        <div style={{ width: spacerW, height: spacerH }} />
      </div>
      <div className="grid-overlay" style={{ right: size.w ? `calc(100% - ${size.w}px)` : 0, bottom: size.h ? `calc(100% - ${size.h}px)` : 0 }}>
        {touchHandles()}
        {!p.readOnly && !p.pointMode && [...l.pivotHeaders].map(([key, { pivot, col, c, r, label }]) => {
          const rect = cellRect(c, r);
          if (rect.w < 20 || rect.h < 12 || rect.x >= size.w || rect.y >= size.h) return null;
          const box = filterButtonRect(view(), c, r);
          const sort = pivot.fieldOpts?.[col]?.sort;
          const active = pivot.filters?.[col]?.length || pivot.conds?.[col]?.op;
          const Icon = active ? I.filter : sort ? sort.order === "desc" ? I.sortDesc : I.sortAsc : I.chevronDown;
          return (
            <button key={key} className={`pivot-trigger${active || sort ? " active" : ""}`}
              style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => p.onPivotButton(c, r, e.currentTarget.getBoundingClientRect())}
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); p.onPivotButton(c, r, e.currentTarget.getBoundingClientRect()); }}
              aria-label={ui("{0}的排序与筛选", label)} title={ui("{0}的排序与筛选", label)} aria-haspopup="menu">
              <Icon size={Math.min(14, box.w)} />
            </button>
          );
        })}
        {/* 浮动图表和图片 */}
        <div className="objects-layer" style={{ left: ROW_HEADER_W, top: COL_HEADER_H }}>
          {p.sheet.charts.map((ch) => {
            const s = toScreen(ch.x, ch.y);
            return (
              <Floating
                key={ch.id}
                left={s.left - ROW_HEADER_W}
                top={s.top - COL_HEADER_H}
                box={ch}
                zoom={z}
                spaceRight={size.w - s.left - ch.w * z}
                selected={p.selectedObject === ch.id}
                readOnly={p.readOnly}
                onSelect={() => p.onChartSelect(ch.id, "chart")}
                onMenu={(x, y) => p.onChartMenu(ch.id, "chart", x, y)}
                onDouble={() => p.onChartSelect(ch.id, "chart", true)}
                onChange={(box) => p.onChartChange({ ...ch, ...box })}
              >
                <ChartView chart={ch} {...l.chartInput(ch.sourceSheet)} />
              </Floating>
            );
          })}
          {p.sheet.images.map((img) => {
            const s = toScreen(img.x, img.y);
            const selected = p.imageIds?.has(img.id) ?? (p.selectedObject === img.id);
            const shift = selected && moving && moving.id !== img.id ? moving : null;
            return (
              <Floating
                key={img.id}
                left={s.left - ROW_HEADER_W + (shift?.dx ?? 0) * z}
                top={s.top - COL_HEADER_H + (shift?.dy ?? 0) * z}
                box={img}
                zoom={z}
                selected={selected}
                group={selected ? group : undefined}
                cut={p.cutImages?.has(img.id)}
                spaceRight={size.w - s.left - img.w * z}
                primary={p.selectedObject === img.id}
                readOnly={p.readOnly}
                keepRatio
                onSelect={(add) => p.onImageSelect?.(img.id, add)}
                onMenu={(x, y) => p.onChartMenu(img.id, "image", x, y)}
                onChange={(box, others) => p.onImageChange({ ...img, ...box }, others)}
                onMoving={(delta) => setMoving(delta && { id: img.id, ...delta })}
                onConvert={p.onImageConvert ? () => p.onImageConvert?.(img.id) : undefined}
                onDouble={() => p.onImagePreview?.(img.id)}
              >
                <SheetPicture src={imageSource(img.src) ?? undefined} alt={ui("浮动图片")} data-image-id={img.id} referrerPolicy="no-referrer"
                  draggable={false} style={{ width: "100%", height: "100%", objectFit: "fill", display: "block" }} />
              </Floating>
            );
          })}
        </div>
        {p.children?.({ cellRect, scroll, size })}
        {/* 底部添加行 */}
        {!p.readOnly && footerTop < size.h - 20 && l.sheet.rows < MAX_ROWS && (
          <div className="add-rows" style={{ top: footerTop, left: ROW_HEADER_W + 12 }}>
            {ui("在底部添加")}
            <input className="input mini" value={addCount} onChange={(e) => setAddCount(e.target.value.replace(/\D/g, "").slice(0, 5))} onMouseDown={(e) => e.stopPropagation()} />
            {ui("行")}
            <button className="btn mini" onMouseDown={(e) => e.stopPropagation()} onClick={() => p.onAddRows(Math.max(1, Math.min(MAX_ROWS - l.sheet.rows, 10000, Number(addCount) || 100)))}>
              {ui("添加")}
            </button>
          </div>
        )}
      </div>
    </div>
    </div>
  );
});

// ------------------------------------------------------------ 浮动对象（图表、图片）

function Floating({
  left,
  top,
  box,
  zoom,
  spaceRight = 0,
  selected,
  readOnly,
  keepRatio,
  group,
  cut,
  primary = true,
  onMoving,
  onConvert,
  onSelect,
  onChange,
  onMenu,
  onDouble,
  children,
}: {
  left: number;
  top: number;
  box: Box;
  zoom: number;
  spaceRight?: number;
  selected: boolean;
  readOnly?: boolean;
  keepRatio?: boolean;
  group?: Img[];
  cut?: boolean;
  primary?: boolean;
  onMoving?: (delta: { dx: number; dy: number } | null) => void;
  onConvert?: () => void;
  onSelect: (add: boolean) => void;
  onChange: (box: Box, group?: Img[]) => void;
  onMenu: (x: number, y: number) => void;
  onDouble?: () => void;
  children: React.ReactNode;
}) {
  const [live, setLive] = useState<Box | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; start: Box; handle: string; current: Box | null; group?: Img[] } | null>(null);
  const tap = useRef<{ x: number; y: number; time: number } | null>(null);
  const start = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.button !== 0 || !e.isPrimary || drag.current) return;
    const add = !!keepRatio && (e.ctrlKey || e.metaKey || e.shiftKey);
    onSelect(add);
    if (readOnly || add) return;
    e.preventDefault();
    const handle = (e.target as Element).closest<HTMLElement>("[data-handle]")?.dataset.handle ?? "";
    const { x, y, w, h } = box;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, start: { x, y, w, h }, handle, current: null, group: !handle ? group : undefined };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.current && Math.hypot(dx, dy) < (e.pointerType === "touch" ? 6 : 2)) return;
    d.current = dragObject(d.start, d.handle, dx / zoom, dy / zoom, !!keepRatio);
    if (d.group) {
      for (const item of d.group) {
        d.current.x = Math.max(d.current.x, d.start.x - item.x);
        d.current.y = Math.max(d.current.y, d.start.y - item.y);
      }
      onMoving?.({ dx: d.current.x - d.start.x, dy: d.current.y - d.start.y });
    }
    setLive(d.current);
  };
  const finish = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setLive(null);
    if (d.group) onMoving?.(null);
    if (e.type !== "pointerup" || readOnly) return;
    if (!d.current && e.pointerType === "touch" && !d.handle) {
      const t = tap.current;
      if (t && e.timeStamp - t.time < 360 && Math.hypot(t.x - d.x, t.y - d.y) < 22) {
        tap.current = null;
        onDouble?.();
      } else tap.current = { x: d.x, y: d.y, time: e.timeStamp };
      return;
    }
    tap.current = null;
    if (!d.current) return;
    const changed = (b: Box) => d.start.x !== b.x || d.start.y !== b.y || d.start.w !== b.w || d.start.h !== b.h;
    if (changed(box)) return toast(ui("对象的位置或尺寸已变更，请重新拖动"), "info");
    if (changed(d.current)) onChange(d.current, d.group);
  };
  const rect = live ?? box;
  const outside = spaceRight - (rect.x - box.x + rect.w - box.w) * zoom >= 46;
  return (
    <div
      className={`floating${selected ? " selected" : ""}${live ? " dragging" : ""}${keepRatio ? " picture" : ""}${cut ? " cut" : ""}`}
      style={{
        left: left + (rect.x - box.x) * zoom, top: top + (rect.y - box.y) * zoom,
        width: rect.w * zoom, height: rect.h * zoom, touchAction: readOnly ? "auto" : "none",
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onDouble?.();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onSelect(false);
        onMenu(e.clientX, e.clientY);
      }}
    >
      {children}
      {selected && !readOnly && (
        <>
          {["nw", "n", "ne", "e", "se", "s", "sw", "w"].map((hd) => (
            <span key={hd} className={`handle ${hd}`} data-handle={hd} />
          ))}
          {primary && <button className={"floating-more" + (outside ? " outside" : "")} aria-label={keepRatio ? ui("图片操作") : ui("图表操作")}
            onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onMenu(r.left, r.bottom);
          }}>
            {!keepRatio ? <><I.chart size={14} /><I.caret size={10} /></> : <I.more size={14} />}
          </button>}
          {primary && onConvert && <button className={"floating-more convert-picture" + (outside ? " outside" : "")}
            aria-label={ui("转为单元格图片")} data-tip={ui("转为单元格图片")} onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()} onClick={onConvert}><I.image size={14} /></button>}
        </>
      )}
    </div>
  );
}

export { refName };
