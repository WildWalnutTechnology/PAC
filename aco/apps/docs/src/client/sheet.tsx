import { ui } from "./i18n.js";
// 飞书「在文档中插入电子表格」「在文档中引用表格中的数据」的界面：
// SheetBlockView —— 文档内嵌的电子表格（选格、输入、公式栏、拖选、复制粘贴、行列增删、列宽、格式）；
// SheetRefView —— 行内胶囊，实时显示同一文档里某个表格单元格/区域的计算值；
// insertSheetRef —— 斜杠菜单「引用表格数据」：粘贴「引用到文档」复制的引用，或打开选择器。
// 公式引擎在 ../shared/sheet.js（纯函数，服务端导出 Word 也用它）。

import "./sheet.css";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";

import {
  createEvaluator,
  refName,
  rangeName,
  parseRange,
  colName,
  isError,
  parseTSV,
  toTSV,
  shiftSheet,
  offsetFormula,
  sheetRefText,
  formatValue,
} from "../shared/sheet.js";
import { I } from "./icons.js";
import { Modal, toast, useEditable } from "./ui.js";

type Cells = Record<string, string>;
type CellStyle = { b?: boolean; align?: "left" | "center" | "right"; bg?: string };
type Styles = Record<string, CellStyle>;
type Pos = { r: number; c: number };
type Rect = { r1: number; c1: number; r2: number; c2: number };
type Editing = { text: string; mode: "enter" | "edit"; where: "cell" | "bar"; original: string; flushed: boolean };

const DEFAULT_W = 100;
const MIN_W = 36;
const ROW_H = 30;
const HEAD_H = 26;
const ROWHEAD_W = 42;
const MAX_ROWS = 1000;
const MAX_COLS = 100;
const IDLE_FLUSH_MS = 1200;
const BG_COLORS = ["", "#fff3b0", "#ffe4ba", "#fde2e2", "#d9f5d6", "#dbe8ff", "#ece2fe", "#f2f3f5"];
const CLIP_MIME = "application/x-pac-sheet";

const clampN = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const rectOf = (a: Pos, b: Pos): Rect => ({
  r1: Math.min(a.r, b.r),
  c1: Math.min(a.c, b.c),
  r2: Math.max(a.r, b.r),
  c2: Math.max(a.c, b.c),
});
const isMacPlatform = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

// ---------- 引用剪贴板（同 widgets2 的 SYNC_CLIP：localStorage，跨标签页可用）----------

export const SHEET_REF_CLIP = "pac-docs-sheet-ref-clip";
type SheetClip = { docBlockId: string; ref: string; label: string; at: number };

export function readSheetClip(): SheetClip | null {
  try {
    const v = JSON.parse(localStorage.getItem(SHEET_REF_CLIP) ?? "null");
    return v?.docBlockId && v?.ref ? v : null;
  } catch {
    return null;
  }
}

function writeSheetClip(clip: Omit<SheetClip, "at">) {
  try {
    localStorage.setItem(SHEET_REF_CLIP, JSON.stringify({ ...clip, at: Date.now() }));
  } catch {}
}

// 同一文档里按块 id 找表格节点。
export function findSheet(doc: PMNode, blockId: string): PMNode | null {
  if (!blockId) return null;
  let found: PMNode | null = null;
  doc.descendants((n) => {
    if (found) return false;
    if (n.type.name === "sheetBlock") {
      if (n.attrs["block-id"] === blockId) found = n;
      return false;
    }
    return !n.isAtom && !n.isTextblock;
  });
  return found;
}

function listSheets(doc: PMNode): { id: string; title: string; rows: number; cols: number }[] {
  const out: { id: string; title: string; rows: number; cols: number }[] = [];
  doc.descendants((n) => {
    if (n.type.name === "sheetBlock") {
      if (n.attrs["block-id"]) out.push({ id: n.attrs["block-id"], title: n.attrs.title ?? "", rows: n.attrs.rows, cols: n.attrs.cols });
      return false;
    }
    return !n.isAtom && !n.isTextblock;
  });
  return out;
}

const sheetLabel = (title: string, i: number) => title || ui("电子表格 {0}", i + 1);

// ---------- 电子表格块 ----------

export function SheetBlockView({ node, updateAttributes, editor, selected, getPos }: NodeViewProps) {
  const a = node.attrs as {
    title: string;
    rows: number;
    cols: number;
    cells: Cells;
    colWidths: Record<string, number>;
    styles: Styles;
    freeze: boolean;
    "block-id"?: string;
  };
  const rows = clampN(Math.floor(Number(a.rows) || 1), 1, MAX_ROWS);
  const cols = clampN(Math.floor(Number(a.cols) || 1), 1, MAX_COLS);
  const cells: Cells = a.cells && typeof a.cells === "object" ? a.cells : {};
  const styles: Styles = a.styles && typeof a.styles === "object" ? a.styles : {};
  const colWidths = a.colWidths && typeof a.colWidths === "object" ? a.colWidths : {};
  const editable = useEditable(editor);
  const blockId = a["block-id"] ?? "";

  const [anchor, setAnchor] = useState<Pos>({ r: 0, c: 0 });
  const [focus, setFocus] = useState<Pos>({ r: 0, c: 0 });
  const [active, setActive] = useState(false);
  const [editing, setEditingState] = useState<Editing | null>(null);
  const [resize, setResize] = useState<{ col: number; w: number } | null>(null);
  const [bgOpen, setBgOpen] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const barRef = useRef<HTMLInputElement>(null);
  const attrsRef = useRef(a);
  attrsRef.current = a;
  const editingRef = useRef<Editing | null>(null);
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const dragRef = useRef<null | "cells" | "rows" | "cols">(null);
  const pickRef = useRef<null | { start: number; len: number; from: Pos }>(null);
  const scrollIntoRef = useRef(false);
  const idleTimer = useRef<number | null>(null);

  const setEditing = (e: Editing | null) => {
    editingRef.current = e;
    setEditingState(e);
  };

  const ev = useMemo(() => createEvaluator({ rows, cols, cells }), [rows, cols, cells]);
  const sel = rectOf(anchor, focus);
  const widthOf = (c: number) =>
    resize && resize.col === c ? resize.w : Math.max(MIN_W, Number(colWidths[colName(c)]) || DEFAULT_W);
  const lefts = useMemo(() => {
    const out: number[] = [];
    let x = ROWHEAD_W;
    for (let c = 0; c < cols; c++) {
      out.push(x);
      x += widthOf(c);
    }
    out.push(x);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cols, colWidths, resize]);

  // 远端删了行列时把选区收回表内
  useEffect(() => {
    const fix = (p: Pos) => ({ r: Math.min(p.r, rows - 1), c: Math.min(p.c, cols - 1) });
    setAnchor((p) => (p.r < rows && p.c < cols ? p : fix(p)));
    setFocus((p) => (p.r < rows && p.c < cols ? p : fix(p)));
  }, [rows, cols]);

  // 键盘移动后把当前格滚进可视区
  useLayoutEffect(() => {
    if (!scrollIntoRef.current) return;
    scrollIntoRef.current = false;
    const td = scrollRef.current?.querySelector(`td[data-cell="${refName(focus.r, focus.c)}"]`);
    (td as HTMLElement | null)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [focus]);

  // 引用胶囊点击：定位到这个表的单元格
  useEffect(() => {
    const onFocusReq = (e: Event) => {
      const d = (e as CustomEvent).detail ?? {};
      if (!blockId || d.blockId !== blockId) return;
      const rg = parseRange(d.ref);
      if (!rg) return;
      setAnchor({ r: Math.min(rg.r1, rows - 1), c: Math.min(rg.c1, cols - 1) });
      setFocus({ r: Math.min(rg.r2, rows - 1), c: Math.min(rg.c2, cols - 1) });
      rootRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      inputRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener("pac-sheet-focus", onFocusReq);
    return () => window.removeEventListener("pac-sheet-focus", onFocusReq);
  }, [blockId, rows, cols]);

  useEffect(() => {
    const up = () => {
      dragRef.current = null;
      pickRef.current = null;
    };
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  useEffect(() => () => {
    if (idleTimer.current) window.clearTimeout(idleTimer.current);
  }, []);

  // ---------- 写入 ----------

  const writeCells = useCallback(
    (changes: Cells, extra: Record<string, unknown> = {}) => {
      const next: Cells = { ...(attrsRef.current.cells ?? {}) };
      for (const [k, v] of Object.entries(changes)) {
        if (v === "" || v === null || v === undefined) delete next[k];
        else next[k] = v;
      }
      updateAttributes({ cells: next, ...extra });
    },
    [updateAttributes],
  );

  const writeStyles = (fn: (s: CellStyle, key: string) => CellStyle) => {
    const next: Styles = { ...(attrsRef.current.styles ?? {}) };
    for (let r = sel.r1; r <= sel.r2; r++)
      for (let c = sel.c1; c <= sel.c2; c++) {
        const k = refName(r, c);
        const s = fn({ ...(next[k] ?? {}) }, k);
        const clean: CellStyle = {};
        if (s.b) clean.b = true;
        if (s.align) clean.align = s.align;
        if (s.bg) clean.bg = s.bg;
        if (Object.keys(clean).length) next[k] = clean;
        else delete next[k];
      }
    updateAttributes({ styles: next });
  };

  // ---------- 编辑 ----------

  const scheduleFlush = () => {
    if (idleTimer.current) window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => {
      idleTimer.current = null;
      const e = editingRef.current;
      if (!e) return;
      const k = refName(focusRef.current.r, focusRef.current.c);
      if ((attrsRef.current.cells?.[k] ?? "") === e.text) return;
      writeCells({ [k]: e.text });
      setEditing({ ...e, flushed: true });
    }, IDLE_FLUSH_MS);
  };

  const startEdit = (text: string | null, mode: Editing["mode"], where: Editing["where"] = "cell") => {
    if (!editable) return;
    const original = cells[refName(focus.r, focus.c)] ?? "";
    setEditing({ text: text ?? original, mode, where, original, flushed: false });
    if (where === "cell") requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };

  const updateText = (text: string) => {
    const e = editingRef.current;
    if (!e) return;
    setEditing({ ...e, text });
    scheduleFlush();
  };

  const commit = () => {
    const e = editingRef.current;
    if (!e) return;
    if (idleTimer.current) {
      window.clearTimeout(idleTimer.current);
      idleTimer.current = null;
    }
    const k = refName(focusRef.current.r, focusRef.current.c);
    if ((attrsRef.current.cells?.[k] ?? "") !== e.text) writeCells({ [k]: e.text });
    setEditing(null);
  };

  const cancel = () => {
    const e = editingRef.current;
    if (!e) return;
    if (idleTimer.current) {
      window.clearTimeout(idleTimer.current);
      idleTimer.current = null;
    }
    if (e.flushed) writeCells({ [refName(focusRef.current.r, focusRef.current.c)]: e.original });
    setEditing(null);
  };

  // ---------- 选区移动 ----------

  const moveTo = (p: Pos, extend = false) => {
    const q = { r: clampN(p.r, 0, rows - 1), c: clampN(p.c, 0, cols - 1) };
    scrollIntoRef.current = true;
    setFocus(q);
    if (!extend) setAnchor(q);
  };
  const moveBy = (dr: number, dc: number, extend = false) => moveTo({ r: focus.r + dr, c: focus.c + dc }, extend);

  const focusGrid = () => inputRef.current?.focus({ preventScroll: true });

  // ---------- 剪贴板 ----------

  const selectionGrid = (raw: boolean) => {
    const out: string[][] = [];
    for (let r = sel.r1; r <= sel.r2; r++) {
      const row: string[] = [];
      for (let c = sel.c1; c <= sel.c2; c++) row.push(raw ? cells[refName(r, c)] ?? "" : ev.display(r, c));
      out.push(row);
    }
    return out;
  };

  const htmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const onCopy = (e: React.ClipboardEvent) => {
    if (editingRef.current) return;
    e.preventDefault();
    const shown = selectionGrid(false);
    e.clipboardData.setData("text/plain", toTSV(shown));
    e.clipboardData.setData(
      "text/html",
      `<table>${shown.map((row) => `<tr>${row.map((v) => `<td>${htmlEscape(v)}</td>`).join("")}</tr>`).join("")}</table>`,
    );
    e.clipboardData.setData(CLIP_MIME, JSON.stringify({ r: sel.r1, c: sel.c1, grid: selectionGrid(true) }));
  };

  const clearSelection = () => {
    const changes: Cells = {};
    for (let r = sel.r1; r <= sel.r2; r++) for (let c = sel.c1; c <= sel.c2; c++) changes[refName(r, c)] = "";
    writeCells(changes);
  };

  const onCut = (e: React.ClipboardEvent) => {
    if (editingRef.current || !editable) return;
    onCopy(e);
    clearSelection();
  };

  const onPaste = (e: React.ClipboardEvent) => {
    if (editingRef.current || !editable) return;
    e.preventDefault();
    let grid: string[][] = [];
    let origin: Pos | null = null;
    const custom = e.clipboardData.getData(CLIP_MIME);
    if (custom) {
      try {
        const v = JSON.parse(custom);
        grid = v.grid;
        origin = { r: v.r, c: v.c };
      } catch {}
    }
    if (!grid.length) grid = parseTSV(e.clipboardData.getData("text/plain"));
    if (!grid.length) return;
    const top = sel.r1;
    const left = sel.c1;
    const changes: Cells = {};
    // 只复制了一格而选了一片：填满选区
    const fill = grid.length === 1 && grid[0].length === 1 && (sel.r2 > sel.r1 || sel.c2 > sel.c1);
    const h = fill ? sel.r2 - sel.r1 + 1 : grid.length;
    const w = fill ? sel.c2 - sel.c1 + 1 : Math.max(...grid.map((r) => r.length));
    for (let i = 0; i < h; i++)
      for (let j = 0; j < w; j++) {
        const raw = fill ? grid[0][0] : grid[i]?.[j] ?? "";
        const r = top + i;
        const c = left + j;
        if (r >= MAX_ROWS || c >= MAX_COLS) continue;
        changes[refName(r, c)] = origin ? offsetFormula(raw, r - (origin.r + (fill ? 0 : i)), c - (origin.c + (fill ? 0 : j))) : raw;
      }
    const needRows = Math.min(MAX_ROWS, Math.max(rows, top + h));
    const needCols = Math.min(MAX_COLS, Math.max(cols, left + w));
    writeCells(changes, needRows !== rows || needCols !== cols ? { rows: needRows, cols: needCols } : {});
    setAnchor({ r: top, c: left });
    setFocus({ r: Math.min(needRows - 1, top + h - 1), c: Math.min(needCols - 1, left + w - 1) });
  };

  // ---------- 行列 ----------

  const applyShift = (axis: "row" | "col", at: number, count: number) => {
    const cur = attrsRef.current;
    const next = shiftSheet(cur, axis, at, count);
    updateAttributes(next);
    const fix = (p: Pos) => ({ r: Math.min(p.r, next.rows - 1), c: Math.min(p.c, next.cols - 1) });
    setAnchor(fix);
    setFocus(fix);
  };
  const insertRows = (below: boolean) => {
    if (rows + (sel.r2 - sel.r1 + 1) > MAX_ROWS) return toast(ui("行数已达上限"), "info");
    applyShift("row", below ? sel.r2 + 1 : sel.r1, sel.r2 - sel.r1 + 1);
  };
  const insertCols = (right: boolean) => {
    if (cols + (sel.c2 - sel.c1 + 1) > MAX_COLS) return toast(ui("列数已达上限"), "info");
    applyShift("col", right ? sel.c2 + 1 : sel.c1, sel.c2 - sel.c1 + 1);
  };
  const deleteRows = () => {
    const n = sel.r2 - sel.r1 + 1;
    if (n >= rows) return toast(ui("至少保留一行"), "info");
    applyShift("row", sel.r1, -n);
  };
  const deleteCols = () => {
    const n = sel.c2 - sel.c1 + 1;
    if (n >= cols) return toast(ui("至少保留一列"), "info");
    applyShift("col", sel.c1, -n);
  };

  // ---------- 格式 ----------

  const curStyle = styles[refName(focus.r, focus.c)] ?? {};
  const toggleBold = () => {
    let all = true;
    for (let r = sel.r1; r <= sel.r2; r++) for (let c = sel.c1; c <= sel.c2; c++) if (!styles[refName(r, c)]?.b) all = false;
    writeStyles((s) => ({ ...s, b: !all }));
  };
  const setAlign = (align: CellStyle["align"]) => writeStyles((s) => ({ ...s, align: s.align === align ? undefined : align }));
  const setBg = (bg: string) => writeStyles((s) => ({ ...s, bg: bg || undefined }));

  const copyRef = () => {
    if (!blockId) return toast(ui("表格还没有保存，请稍后再试"), "info");
    const ref = rangeName(sel);
    writeSheetClip({ docBlockId: blockId, ref, label: a.title || ui("电子表格") });
    toast(ui("已复制 {0} 的引用，在文档中输入“/引用表格数据”插入", ref));
  };

  // ---------- 键盘 ----------

  const formulaPickable = (text: string) => text.startsWith("=") && /[=(,+\-*/^&<>:]\s*$/.test(text);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const native = e.nativeEvent;
    if (native.isComposing || e.keyCode === 229) return;
    const mod = isMacPlatform ? e.metaKey : e.ctrlKey;
    const ed = editingRef.current;
    const stop = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (ed) {
      if (e.key === "Enter" && e.altKey) {
        stop();
        const el = e.currentTarget;
        const s = el.selectionStart;
        const t = ed.text.slice(0, s) + "\n" + ed.text.slice(el.selectionEnd);
        updateText(t);
        requestAnimationFrame(() => el.setSelectionRange(s + 1, s + 1));
        return;
      }
      if (e.key === "Enter") {
        stop();
        commit();
        moveBy(e.shiftKey ? -1 : 1, 0);
        return;
      }
      if (e.key === "Tab") {
        stop();
        commit();
        moveBy(0, e.shiftKey ? -1 : 1);
        return;
      }
      if (e.key === "Escape") {
        stop();
        cancel();
        return;
      }
      if (ed.mode === "enter" && e.key.startsWith("Arrow") && !formulaPickable(ed.text)) {
        stop();
        commit();
        const d = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key] ?? [0, 0];
        moveBy(d[0], d[1]);
        return;
      }
      e.stopPropagation();
      return;
    }
    // 非编辑状态：表格自己处理导航
    const arrows: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (arrows[e.key]) {
      stop();
      const [dr, dc] = arrows[e.key];
      if (mod) {
        const p = { r: dr ? (dr < 0 ? 0 : rows - 1) : focus.r, c: dc ? (dc < 0 ? 0 : cols - 1) : focus.c };
        moveTo(p, e.shiftKey);
      } else moveBy(dr, dc, e.shiftKey);
      return;
    }
    if (e.key === "Tab") {
      stop();
      moveBy(0, e.shiftKey ? -1 : 1);
      return;
    }
    if (e.key === "Enter" || e.key === "F2") {
      stop();
      if (e.key === "Enter" && e.shiftKey) moveBy(-1, 0);
      else startEdit(null, "edit");
      return;
    }
    if (e.key === "Backspace" || e.key === "Delete") {
      stop();
      if (editable) clearSelection();
      return;
    }
    if (e.key === "Escape") {
      stop();
      inputRef.current?.blur();
      const pos = typeof getPos === "function" ? getPos() : undefined;
      if (typeof pos === "number") editor.chain().focus().setNodeSelection(pos).run();
      return;
    }
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === "a") {
        stop();
        setAnchor({ r: 0, c: 0 });
        setFocus({ r: rows - 1, c: cols - 1 });
        return;
      }
      if (k === "b" && editable) {
        stop();
        toggleBold();
        return;
      }
      if ((k === "z" && e.shiftKey) || k === "y") {
        stop();
        (editor.commands as any).redo?.();
        return;
      }
      if (k === "z") {
        stop();
        (editor.commands as any).undo?.();
        return;
      }
      // 复制/剪切/粘贴交给原生剪贴板事件
      if (k === "c" || k === "x" || k === "v") {
        e.stopPropagation();
        return;
      }
    }
    e.stopPropagation();
  };

  // 非编辑状态下输入（含输入法）：开始编辑，替换原内容
  const onInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const v = e.target.value;
    if (editingRef.current) updateText(v);
    else if (editable && v) startEdit(v, "enter");
  };

  const onInputBlur = (e: React.FocusEvent) => {
    const to = e.relatedTarget as Node | null;
    if (to && rootRef.current?.contains(to)) return;
    if (editingRef.current) commit();
    setActive(false);
    setBgOpen(false);
  };

  // ---------- 鼠标 ----------

  const insertPickRef = (from: Pos, to: Pos) => {
    const ed = editingRef.current;
    const pick = pickRef.current;
    if (!ed || !pick) return;
    const text = rangeName(rectOf(from, to));
    const next = ed.text.slice(0, pick.start) + text + ed.text.slice(pick.start + pick.len);
    pickRef.current = { ...pick, len: text.length };
    setEditing({ ...ed, text: next });
  };

  const onCellDown = (e: React.MouseEvent, p: Pos) => {
    if (e.button !== 0) return;
    e.preventDefault();
    setActive(true);
    const ed = editingRef.current;
    if (ed && formulaPickable(ed.text) && (p.r !== focus.r || p.c !== focus.c)) {
      // 编辑公式时点别的格：把引用插进公式
      pickRef.current = { start: ed.text.length, len: 0, from: p };
      insertPickRef(p, p);
      if (ed.where === "bar") barRef.current?.focus();
      else focusGrid();
      return;
    }
    if (ed) commit();
    if (e.shiftKey) setFocus(p);
    else {
      setAnchor(p);
      setFocus(p);
    }
    dragRef.current = "cells";
    focusGrid();
  };

  const onCellEnter = (p: Pos) => {
    if (pickRef.current) {
      insertPickRef(pickRef.current.from, p);
      return;
    }
    if (dragRef.current === "cells") setFocus(p);
    else if (dragRef.current === "rows") setFocus({ r: p.r, c: cols - 1 });
    else if (dragRef.current === "cols") setFocus({ r: rows - 1, c: p.c });
  };
  const onRowHeadEnter = (r: number) => dragRef.current === "rows" && setFocus({ r, c: cols - 1 });
  const onColHeadEnter = (c: number) => dragRef.current === "cols" && setFocus({ r: rows - 1, c });

  const onRowHeadDown = (e: React.MouseEvent, r: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (editingRef.current) commit();
    setActive(true);
    if (e.shiftKey) setFocus({ r, c: cols - 1 });
    else {
      setAnchor({ r, c: 0 });
      setFocus({ r, c: cols - 1 });
    }
    dragRef.current = "rows";
    focusGrid();
  };

  const onColHeadDown = (e: React.MouseEvent, c: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (editingRef.current) commit();
    setActive(true);
    if (e.shiftKey) setFocus({ r: rows - 1, c });
    else {
      setAnchor({ r: 0, c });
      setFocus({ r: rows - 1, c });
    }
    dragRef.current = "cols";
    focusGrid();
  };

  const onResizeDown = (e: React.MouseEvent, c: number) => {
    e.preventDefault();
    e.stopPropagation();
    if (!editable) return;
    const startX = e.clientX;
    const startW = widthOf(c);
    let w = startW;
    const move = (m: MouseEvent) => {
      w = Math.max(MIN_W, Math.round(startW + m.clientX - startX));
      setResize({ col: c, w });
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setResize(null);
      if (w !== startW) updateAttributes({ colWidths: { ...(attrsRef.current.colWidths ?? {}), [colName(c)]: w } });
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  // ---------- 渲染 ----------

  const focusKey = refName(focus.r, focus.c);
  const barValue = editing ? editing.text : cells[focusKey] ?? "";
  const totalW = lefts[cols];
  const inputW = Math.max(widthOf(focus.c), Math.min(420, ((editing?.text.split("\n").reduce((m, l) => Math.max(m, l.length), 0) ?? 0) + 2) * 8));
  const inputLines = editing ? Math.min(8, editing.text.split("\n").length) : 1;
  const pressToolbar = (e: React.MouseEvent) => e.preventDefault(); // 工具栏按钮不抢走表格焦点

  return (
    <NodeViewWrapper
      className={`sheet-block ${selected ? "selected" : ""} ${active ? "active" : ""}`}
      data-sheet-block=""
    >
      <div className="sheet-inner" data-sheet-ui="" ref={rootRef}>
        <div className="sheet-head">
          <span className="sheet-icon">
            <I.table size={14} />
          </span>
          {editable ? (
            <input
              className="sheet-title"
              placeholder={ui("电子表格")}
              value={a.title ?? ""}
              onChange={(e) => updateAttributes({ title: e.target.value })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  e.preventDefault();
                  focusGrid();
                }
              }}
            />
          ) : (
            <span className="sheet-title">{a.title || ui("电子表格")}</span>
          )}
          <span className="sheet-size">
            {rows} × {cols}
          </span>
        </div>

        {editable && (
          <div className="sheet-toolbar" onMouseDown={pressToolbar}>
            <button className={curStyle.b ? "on" : ""} title={ui("加粗 ({0}+B)", isMacPlatform ? "⌘" : "Ctrl")} onClick={toggleBold}>
              <I.bold size={14} />
            </button>
            <button className={curStyle.align === "left" ? "on" : ""} title={ui("左对齐")} onClick={() => setAlign("left")}>
              <I.alignLeft size={14} />
            </button>
            <button className={curStyle.align === "center" ? "on" : ""} title={ui("居中")} onClick={() => setAlign("center")}>
              <I.alignCenter size={14} />
            </button>
            <button className={curStyle.align === "right" ? "on" : ""} title={ui("右对齐")} onClick={() => setAlign("right")}>
              <I.alignRight size={14} />
            </button>
            <span className="sheet-bg-wrap">
              <button title={ui("背景色")} onClick={() => setBgOpen((v) => !v)}>
                <span className="sheet-bg-swatch" style={{ background: curStyle.bg || "transparent" }} />
                {ui("背景")}
              </button>
              {bgOpen && (
                <span className="sheet-bg-pop">
                  {BG_COLORS.map((c) => (
                    <button
                      key={c || "none"}
                      className={`sheet-bg-dot ${c ? "" : "none"}`}
                      style={{ background: c || "#fff" }}
                      title={c ? c : ui("无背景")}
                      onClick={() => {
                        setBg(c);
                        setBgOpen(false);
                      }}
                    />
                  ))}
                </span>
              )}
            </span>
            <span className="sheet-sep" />
            <button title={ui("在下方插入行")} onClick={() => insertRows(true)}>
              {ui("＋行")}
            </button>
            <button title={ui("在右侧插入列")} onClick={() => insertCols(true)}>
              {ui("＋列")}
            </button>
            <button title={ui("删除所选行")} onClick={deleteRows}>
              {ui("−行")}
            </button>
            <button title={ui("删除所选列")} onClick={deleteCols}>
              {ui("−列")}
            </button>
            <span className="sheet-sep" />
            <button className={a.freeze ? "on" : ""} title={ui("冻结首行作为表头")} onClick={() => updateAttributes({ freeze: !a.freeze })}>
              {ui("冻结首行")}
            </button>
            <span className="sheet-flex" />
            <button className="sheet-ref-btn" title={ui("复制所选单元格的引用，粘贴到文档里显示实时数据")} onClick={copyRef}>
              <I.link size={14} />
              {ui("引用到文档")}
            </button>
          </div>
        )}

        <div className="sheet-formula">
          <span className="sheet-namebox">{rangeName(sel)}</span>
          <span className="sheet-fx">fx</span>
          <input
            ref={barRef}
            className="sheet-bar"
            value={barValue}
            readOnly={!editable}
            onFocus={() => {
              setActive(true);
              if (editable && !editingRef.current) startEdit(null, "edit", "bar");
              else if (editingRef.current) setEditing({ ...editingRef.current, where: "bar" });
            }}
            onChange={(e) => {
              if (editingRef.current) updateText(e.target.value);
              else startEdit(e.target.value, "edit", "bar");
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                commit();
                if (e.key === "Enter") moveBy(1, 0);
                else moveBy(0, e.shiftKey ? -1 : 1);
                focusGrid();
              } else if (e.key === "Escape") {
                e.preventDefault();
                cancel();
                focusGrid();
              }
            }}
            onBlur={(e) => {
              const to = e.relatedTarget as Node | null;
              if (to && rootRef.current?.contains(to)) return;
              if (editingRef.current) commit();
              setActive(false);
            }}
          />
        </div>

        <div className="sheet-scroll" ref={scrollRef}>
          <table className="sheet-grid" style={{ width: totalW }}>
            <colgroup>
              <col style={{ width: ROWHEAD_W }} />
              {Array.from({ length: cols }, (_, c) => (
                <col key={c} style={{ width: widthOf(c) }} />
              ))}
            </colgroup>
            <thead>
              <tr style={{ height: HEAD_H }}>
                <th
                  className="sheet-corner"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setActive(true);
                    setAnchor({ r: 0, c: 0 });
                    setFocus({ r: rows - 1, c: cols - 1 });
                    focusGrid();
                  }}
                />
                {Array.from({ length: cols }, (_, c) => (
                  <th
                    key={c}
                    className={`sheet-colhead ${c >= sel.c1 && c <= sel.c2 ? "hl" : ""}`}
                    onMouseDown={(e) => onColHeadDown(e, c)}
                    onMouseEnter={() => onColHeadEnter(c)}
                  >
                    {colName(c)}
                    {editable && <span className="sheet-resize" onMouseDown={(e) => onResizeDown(e, c)} />}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: rows }, (_, r) => (
                <tr key={r} style={{ height: ROW_H }} className={a.freeze && r === 0 ? "frozen" : ""}>
                  <th
                    className={`sheet-rowhead ${r >= sel.r1 && r <= sel.r2 ? "hl" : ""}`}
                    onMouseDown={(e) => onRowHeadDown(e, r)}
                    onMouseEnter={() => onRowHeadEnter(r)}
                  >
                    {r + 1}
                  </th>
                  {Array.from({ length: cols }, (_, c) => {
                    const k = refName(r, c);
                    const v = ev.value(r, c);
                    const st = styles[k];
                    const inSel = r >= sel.r1 && r <= sel.r2 && c >= sel.c1 && c <= sel.c2;
                    const cls = [
                      "sheet-cell",
                      typeof v === "number" ? "num" : "",
                      isError(v) ? "err" : "",
                      typeof v === "boolean" ? "bool" : "",
                      inSel ? "in-sel" : "",
                      r === focus.r && c === focus.c ? "cur" : "",
                      st?.b ? "b" : "",
                    ]
                      .filter(Boolean)
                      .join(" ");
                    return (
                      <td
                        key={c}
                        data-cell={k}
                        className={cls}
                        style={{ textAlign: st?.align, background: st?.bg || undefined }}
                        title={isError(v) ? `${formatValue(v)} ${cells[k] ?? ""}` : undefined}
                        onMouseDown={(e) => onCellDown(e, { r, c })}
                        onMouseEnter={() => onCellEnter({ r, c })}
                        onDoubleClick={() => startEdit(null, "edit")}
                      >
                        {ev.display(r, c)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <textarea
            ref={inputRef}
            className={`sheet-input ${editing && editing.where === "cell" ? "editing" : ""}`}
            style={{
              left: lefts[focus.c],
              top: HEAD_H + focus.r * ROW_H,
              width: inputW,
              height: ROW_H * inputLines,
              textAlign: editing ? "left" : undefined,
            }}
            value={editing && editing.where === "cell" ? editing.text : ""}
            spellCheck={false}
            aria-label={ui("单元格 {0}", focusKey)}
            onChange={onInputChange}
            onKeyDown={onKeyDown}
            onFocus={() => setActive(true)}
            onBlur={onInputBlur}
            onCopy={onCopy}
            onCut={onCut}
            onPaste={onPaste}
          />
        </div>
        {editable && (
          <div className="sheet-add" onMouseDown={pressToolbar}>
            <button
              onClick={() => {
                if (rows < MAX_ROWS) updateAttributes({ rows: rows + 1 });
              }}
            >
              <I.plus size={12} /> {ui("添加行")}
            </button>
            <button
              onClick={() => {
                if (cols < MAX_COLS) updateAttributes({ cols: cols + 1 });
              }}
            >
              <I.plus size={12} /> {ui("添加列")}
            </button>
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
}

// ---------- 引用胶囊 ----------

export function SheetRefView({ node, editor, selected }: NodeViewProps) {
  const { docBlockId, ref, label } = node.attrs as { docBlockId: string; ref: string; label: string };
  const compute = useCallback(() => {
    const sheet = findSheet(editor.state.doc, docBlockId);
    return { sheet, text: sheet ? sheetRefText(sheet.attrs, ref) : "#REF!" };
  }, [editor, docBlockId, ref]);
  const [text, setText] = useState(() => compute().text);

  useEffect(() => {
    let last: PMNode | null | undefined;
    const run = () => {
      const { sheet, text: t } = compute();
      if (sheet === last && sheet !== null) return;
      last = sheet;
      setText(t);
    };
    run();
    editor.on("update", run);
    return () => {
      editor.off("update", run);
    };
  }, [editor, compute]);

  const err = /^#(REF!|DIV\/0!|NAME\?|VALUE!|CIRC!|N\/A|NUM!|ERROR!)$/.test(text);
  return (
    <NodeViewWrapper
      as="span"
      className={`sheet-ref ${err ? "err" : ""} ${selected ? "selected" : ""}`}
      data-sheet-ref={docBlockId}
      title={ui("引用：{0} {1}{2}，点击定位", label || ui("电子表格"), ref, err ? ui("（找不到引用的单元格）") : "")}
    >
      <span
        contentEditable={false}
        onClick={() => window.dispatchEvent(new CustomEvent("pac-sheet-focus", { detail: { blockId: docBlockId, ref } }))}
      >
        <span className="sheet-ref-icon">⊞</span>
        {text === "" ? " " : text}
      </span>
    </NodeViewWrapper>
  );
}

// ---------- 斜杠「引用表格数据」 ----------

const CLIP_FRESH_MS = 30 * 60 * 1000;

function insertRefAt(editor: Editor, at: number, attrs: { docBlockId: string; ref: string; label: string }) {
  editor
    .chain()
    .focus()
    .insertContentAt(at, [{ type: "sheetRef", attrs }, { type: "text", text: " " }])
    .run();
}

export function insertSheetRef(editor: Editor) {
  const at = editor.state.selection.from;
  const clip = readSheetClip();
  if (clip && Date.now() - clip.at < CLIP_FRESH_MS && findSheet(editor.state.doc, clip.docBlockId)) {
    insertRefAt(editor, at, { docBlockId: clip.docBlockId, ref: clip.ref, label: clip.label });
    return;
  }
  const sheets = listSheets(editor.state.doc);
  if (!sheets.length) {
    toast(ui("文档里还没有电子表格，先用“/电子表格”插入一个"), "info");
    return;
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const done = () => {
    root.unmount();
    host.remove();
  };
  root.render(
    <SheetRefPicker
      editor={editor}
      sheets={sheets}
      initial={clip && sheets.some((s) => s.id === clip.docBlockId) ? clip : null}
      onClose={() => {
        done();
        editor.commands.focus();
      }}
      onPick={(attrs) => {
        done();
        insertRefAt(editor, at, attrs);
      }}
    />,
  );
}

function SheetRefPicker({
  editor,
  sheets,
  initial,
  onClose,
  onPick,
}: {
  editor: Editor;
  sheets: { id: string; title: string; rows: number; cols: number }[];
  initial: SheetClip | null;
  onClose: () => void;
  onPick: (attrs: { docBlockId: string; ref: string; label: string }) => void;
}) {
  const [sheetId, setSheetId] = useState(initial?.docBlockId ?? sheets[0].id);
  const [ref, setRef] = useState(initial?.ref ?? "A1");
  const idx = sheets.findIndex((s) => s.id === sheetId);
  const sheet = sheets[idx];
  const norm = ref.trim().toUpperCase().replace(/\$/g, "");
  const rg = parseRange(norm);
  const node = findSheet(editor.state.doc, sheetId);
  const preview = rg && node ? sheetRefText(node.attrs, rangeName(rg)) : "#REF!";
  const ok = !!rg && !!sheet && rg.r2 < sheet.rows && rg.c2 < sheet.cols;
  const submit = () => {
    if (!ok || !rg) return;
    onPick({ docBlockId: sheetId, ref: rangeName(rg), label: sheetLabel(sheet.title, idx) });
  };
  return (
    <Modal
      title={ui("引用表格数据")}
      onClose={onClose}
      width={440}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {ui("取消")}
          </button>
          <button className="btn primary" disabled={!ok} onClick={submit}>
            {ui("插入")}
          </button>
        </>
      }
    >
      <div className="sheet-picker">
        <div className="sheet-picker-label">{ui("选择表格")}</div>
        <div className="sheet-picker-list">
          {sheets.map((s, i) => (
            <button key={s.id} className={s.id === sheetId ? "on" : ""} onClick={() => setSheetId(s.id)}>
              <I.table size={14} />
              <span>{sheetLabel(s.title, i)}</span>
              <span className="sheet-picker-size">
                {s.rows} × {s.cols}
              </span>
            </button>
          ))}
        </div>
        <div className="sheet-picker-label">{ui("单元格或区域")}</div>
        <input
          className="sheet-picker-input"
          autoFocus
          value={ref}
          placeholder={ui("如 B3 或 A1:C2")}
          onChange={(e) => setRef(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className={`sheet-picker-preview ${ok ? "" : "err"}`}>
          {ok ? <>{ui("当前值：")}{preview || ui("（空）")}</> : ui("单元格不在表格范围内")}
        </div>
      </div>
    </Modal>
  );
}
