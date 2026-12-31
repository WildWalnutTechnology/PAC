import { ui, sheetError } from "./i18n";
import { externalLink, localDestination } from "../shared/links.js";
import { copyWorkbookLink, readCellLink } from "./workbookLinks";
// 表格编辑器：顶栏、工具栏、编辑栏、网格、工作表标签、状态栏、右侧面板。
// 键盘、编辑状态、剪贴板、格式刷、公式点选引用都在这里。

import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useNavigation, useUnloadWarning } from "./navigation";
import { createCondStyleLookup } from "../shared/condition.js";
import { chartRanges, chartSourceRange, RANGE_HINT } from "../shared/charts.js";
import { suggestChartSource } from "../shared/chartFields.js";
import { placeChart } from "./floating";
import { findName, validRangeName, validationSource } from "../shared/namedRanges.js";
import { NameManager } from "./NameManager";
import { ChartRangeDialog } from "./ChartRangeDialog";
import { computePivot, pivotChanged, pivotOutputRange, pivotValueAt } from "../shared/pivot.js";
import { formatRange, indexToCol, isFormulaCell, parseRef, refName, usedBounds } from "../shared/formula.js";
import { MAX_COLS, MAX_ROWS, checkboxState, checkValidation, ensurePivotSpace, intersects, listSource, mergeAt, normalizeRuns, parseSelectionAddress, shiftRuns, uid, validationAt } from "../shared/model.js";
import { eachPresent, movedBounds } from "../shared/rows.js";
import { isDateFormat, parseInput } from "../shared/format.js";
import { listSignature } from "./listRules";
import { ValidationHint } from "./ValidationHint";
import { FormulaHint } from "./FormulaHint";
import { arrayAt, formulaIssues, formulaLinks, imageAt } from "./formulaFeedback";
import { PasteMode, buildClip, clearInternalClip, clipRange, cutSourceOps, getInternalClip, preparePaste } from "./clipboard";
import * as cmd from "./commands";
import { Ctx, primary, single } from "./commands";
import { computeFill, defaultFillMode, fillModes, type FillMode } from "./fill";
import { capturePaint, paintStyles, type Paint } from "./painter";
import { guessSeparator } from "./split";
import { dimensionMove, moveFilter } from "../shared/dimensions.js";
import { formulaNames } from "./formulaNames";
import { FormulaInput, FormulaInputHandle, canInsertRef, refHighlights, refsOf } from "./FormulaInput";
import { FilterMenu } from "./FilterMenu";
import { PivotMenu } from "./PivotMenu";
import { PivotDialog } from "./PivotSourceDialog";
import { PivotDetails, type DetailTarget } from "./PivotDetails";
import { renamePivotAt } from "./pivotGrouping";
import { FindBar, type FindResult } from "./FindBar";
import { Grid, GridHandle } from "./Grid";
import { COL_HEADER_H, ROW_HEADER_W, SheetLayout, fontOf } from "./layout";
import { ImageExport } from "./ImageExport";
import { getVisitor, loadMe } from "./Mention";
import { canEditProtection } from "../shared/protection.js";
import { CardView, type CardEditor } from "./CardView";
import { openReminder, reminderTarget, useReminderNotice } from "./Extras";
import { FilePreview } from "./FilePreview";
import { AttachmentCard, useAttachmentHover } from "./AttachmentCard";
import { usePictures } from "./usePictures";
import { useImageClipboard } from "./imageClipboard";
import { copyPicture, downloadPicture } from "./imageFiles";
import type { FileRef } from "./types";
import { AttachmentUploads, type UploadHandle } from "./AttachmentUploads";
import { useCommentNotice } from "./useCommentNotice";
import { DatePicker } from "./DatePicker";
import type { Chart, DuplicatePreview, FilterView, Img, Op, Rect, Run, Selection, Sheet, Validation } from "./types";
import { Toolbar } from "./Toolbar";
import { SheetTabs, StatusBar } from "./Bottom";
import { TopBar, VersionBanner } from "./TopBar";
import { CellContextMenu, CommentCard, DropdownPicker, FilterViewBar, LinkCard, ObjectMenu } from "./Popups";
import { SidePanel, PanelKind, optionsFromSource, describeRule } from "./Panels";
import { ImportRangePicker } from "./ImportRangePicker";
import { NetworkButton } from "./NetworkPanel";
import { InputConflict } from "./InputConflict";
import { inputChanged } from "./inputChanges";
import { PrintPreview } from "./PrintPreview";
import { Menu, Popover, confirmDialog, showDialog, toast } from "./ui";
import type { WorkbookController } from "./workbook";
import { I } from "./icons";
import { PhoneIcons } from "./PhoneIcons";
import { useDark, useCompactControls } from "./theme";
import { PhoneFormulaKeys, type PhoneTool } from "./PhoneTools";
import { Action, matchShortcut } from "./shortcuts";

const versionActions = new Set<Action>([
  "find", "replace", "commentsPanel", "sheetList", "openLink", "contextMenu", "filter", "filterDropdown",
  "history", "zoomIn", "zoomOut", "zoomReset", "guide", "shortcuts", "selectAll", "selectRow",
  "selectCol", "scrollToSel", "sheetStart", "sheetEnd", "nextSheet", "prevSheet", "showFormulas",
]);

export type EditState = {
  c: number; r: number; text: string; mode: "enter" | "edit"; sheetId: string; selection: Selection;
  origin: "cell" | "bar"; runs?: Run[]; before: Sheet; originalText: string;
};

type PasteChoice = {
  kind: "pasteOptions";
  anchor?: HTMLElement;
  data: { text: string; html: string };
  clipId?: string;
  at: Rect;
  target: Rect;
  initial: Sheet;
  result: Sheet;
  hidden: Set<number>;
  split: boolean;
  entry: WorkbookController["undoStack"][number];
};

type PopupState =
  | PasteChoice
  | { kind: "context"; type: "cell" | "row" | "col" | "corner"; x: number; y: number }
  | { kind: "filter"; col: number; anchor: DOMRect }
  | { kind: "pivotField"; ref: string; anchor: DOMRect }
  | { kind: "dropdown"; c: number; r: number; anchor: DOMRect; query?: string }
  | { kind: "object"; id: string; type: "chart" | "image"; x: number; y: number }
  | { kind: "fillOptions"; src: Rect; target: Rect; anchor?: HTMLElement; mode: FillMode; initial: Sheet; result: Sheet; hidden: Set<number>; entry: WorkbookController["undoStack"][number] }
  | null;

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
// WebKit 聚焦透明的网格输入框时也会放大页面，只增大输入字号，保留画布和导出字号。
const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

import type { PacAppBridge } from "@t3tools/pac-app-sdk/browser";

export function Editor({ ctl, onBack, bridge }: { bridge: PacAppBridge | null; ctl: WorkbookController; onBack: () => void }) {
  const { beforeLeave, replace, open: openWorkbook } = useNavigation();
  const [, force] = useReducer((x: number) => x + 1, 0);
  useDark(); // 深浅色切换时重画
  useEffect(() => ctl.subscribe(force), [ctl]);
  useEffect(() => {
    ctl.onError = (m) => toast(m, "error");
    const message = ctl.takeRecoveryMessage();
    if (message) toast(message, "error");
    return () => { ctl.onError = undefined; };
  }, [ctl]);

  const doc = ctl.doc;
  const firstVisible = doc.sheets.find((s) => !s.hidden) ?? doc.sheets[0];
  const [sheetId, setSheetId] = useState<string>(() => {
    const want = new URLSearchParams(location.search).get("sheet");
    return doc.sheets.find((s) => !s.hidden && (s.id === want || s.name === want))?.id ?? firstVisible.id;
  });
  const sheet: Sheet = ctl.displaySheet(sheetId) ?? firstVisible;
  useEffect(() => {
    if (sheet.id !== sheetId) setSheetId(sheet.id);
  }, [sheet.id, sheetId]);
  const [showFormulas, setShowFormulas] = useState(false);
  // 窄屏也从网格进入，按当前选中行展开卡片。
  const [cardView, setCardView] = useState(false);
  const phone = useCompactControls();
  const [phoneTool, setPhoneTool] = useState<PhoneTool>(null);
  useEffect(() => setPhoneTool(null), [phone, sheet.id, cardView]);
  const cardEditor = useRef<CardEditor>(null);
  // 高亮所在行列：只有自己看得到，记在本机
  const [crosshair, setCrosshairRaw] = useState<{ on: boolean; color: string }>(() => {
    try {
      return JSON.parse(localStorage.getItem("pac-sheets-crosshair") ?? "") ?? { on: false, color: "#3370ff" };
    } catch {
      return { on: false, color: "#3370ff" };
    }
  });
  const setCrosshair = (v: { on: boolean; color: string }) => {
    setCrosshairRaw(v);
    try {
      localStorage.setItem("pac-sheets-crosshair", JSON.stringify(v));
    } catch {}
  };
  // 筛选视图：只影响自己看到的内容，链接里带 ?view= 可以分享
  const [viewId, setViewId] = useState<string | null>(() => new URLSearchParams(location.search).get("view"));
  const savedView = viewId ? (sheet.filterViews ?? []).find((v) => v.id === viewId) ?? null : null;
  // 临时条件只保留在当前编辑器实例，不进入工作簿、链接、撤销记录或离线队列。
  type Filter = NonNullable<Sheet["filter"]>;
  const [versionFilter, setVersionFilter] = useState<Filter | null>(null);
  // 新视图首次保存前只属于当前窗口。预览公式引用时临时切到另一张表，不在那张表套用草稿。
  const [draft, setDraft] = useState<{ sheetId: string; view: FilterView } | null>(null);
  const draftView = draft?.sheetId === sheet.id ? draft.view : null;
  const selectView = (id: string | null) => {
    setDraft(null);
    setVersionFilter(null);
    setViewId(id);
  };
  const updateDraft = (patch: Partial<FilterView>) => setDraft((old) =>
    old?.sheetId === sheet.id ? { ...old, view: { ...old.view, ...patch } } : old,
  );
  const activeView = useMemo(() => draftView ?? (savedView && versionFilter ? { ...savedView, ...versionFilter } : savedView), [draftView, savedView, versionFilter]);
  const [localFilters, setLocalFilters] = useState(() => new Map<string, Filter>());
  const localFilter = localFilters.get(sheet.id);
  const privateFilter = !activeView && localFilter && (ctl.readOnly || localFilter.range === sheet.filter?.range) ? localFilter : null;
  const setPrivateFilter = (filter: Filter | null) => {
    if (draftView && filter) return updateDraft(filter);
    if (ctl.readOnly && savedView) return setVersionFilter(filter);
    setLocalFilters((prev) => {
      const next = new Map(prev);
      if (filter) next.set(sheet.id, filter);
      else next.delete(sheet.id);
      return next;
    });
  };
  useEffect(() => {
    if (ctl.readOnly || !localFilters.size) return;
    const valid = new Map([...localFilters].filter(([id, filter]) => doc.sheets.some((s) => s.id === id && s.filter?.range === filter.range)));
    if (valid.size !== localFilters.size) setLocalFilters(valid);
  }, [ctl, doc.sheets, localFilters]);
  useEffect(() => {
    const url = new URL(location.href);
    if (savedView) url.searchParams.set("view", savedView.id);
    else url.searchParams.delete("view");
    replace(url);
  }, [savedView?.id, replace]);
  const values = useMemo(
    () => ctl.valuesForView(sheet.id, localFilters, activeView),
    [ctl, ctl.values, sheet.id, localFilters, activeView],
  );
  const layout = useMemo(
    () => new SheetLayout(sheet, values, activeView ?? privateFilter ?? undefined, showFormulas, ctl.rulesFor(values), (id) => {
      const source = ctl.displaySheet(id);
      if (!source) return;
      const data = ctl.valuesForView(id, localFilters, null);
      const filter = localFilters.get(id);
      return { sheet: filter ? { ...source, filter } : source, values: data, reader: ctl.rulesFor(data) };
    }),
    [sheet, values, activeView, privateFilter, showFormulas, ctl, ctl.values, doc.sheets, localFilters],
  );
  useEffect(() => void loadMe().then(() => force()), []);
  const currentUser = getVisitor();
  const [showProtection, setShowProtection] = useState(true);
  const protectionAreas = useMemo(() => {
    if (!showProtection) return undefined;
    if (sheet.protectSheet) return [{ c0: 0, r0: 0, c1: sheet.cols - 1, r1: sheet.rows - 1 }];
    return (sheet.protected ?? []).map((p) => cmd.parseR(p.range));
  }, [sheet.protected, sheet.protectSheet, sheet.cols, sheet.rows, showProtection]);
  const lockedRects = useMemo(() => {
    if (!canEditProtection(ctl.doc, currentUser, sheet.protectSheet)) return [{ c0: 0, r0: 0, c1: sheet.cols - 1, r1: sheet.rows - 1 }];
    return (sheet.protected ?? []).filter((p) => !canEditProtection(ctl.doc, currentUser, p)).map((p) => cmd.parseR(p.range));
  }, [ctl.doc.createdBy, sheet.protected, sheet.protectSheet, sheet.cols, sheet.rows, currentUser]);
  const condStyles = useMemo(() => createCondStyleLookup(sheet, values, ctl.rulesFor(values)), [ctl, sheet, values]);

  const selBySheet = useRef(new Map<string, Selection>());
  const [sel, setSelRaw] = useState<Selection>(single(0, 0));
  const [editing, setEditing] = useState<EditState | null>(null);
  const originId = editing?.sheetId ?? sheet.id;
  const names = useMemo(() => formulaNames(doc.sheets, originId), [doc.sheets, originId]);
  const [inputConflict, setInputConflict] = useState(false);
  const editingPlain = !!editing && ctl.sheet(editing.sheetId)?.styles[refName(editing.c, editing.r)]?.nf === "@";
  const editingFormula = !!editing && !editingPlain && editing.text.startsWith("=");
  const [importSlot, setImportSlot] = useState<{ start: number; end: number; caret: number } | null>(null);
  const [caret, setCaret] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [copyRange, setCopyRange] = useState<{ sheetId: string; rect: Rect } | null>(null);
  const [panel, setPanel] = useState<PanelKind | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicatePreview | null>(null);
  const [popup, setPopup] = useState<PopupState>(null);
  const [painter, setPainter] = useState<Paint | null>(null);
  const [findOpen, setFindOpen] = useState<null | "find" | "replace">(null);
  const [pivotDetail, setPivotDetail] = useState<DetailTarget | null>(null);
  const [find, setFind] = useState<FindResult>({ matches: [], index: -1 });
  const [objectIds, selectObjects] = useState<string[]>([]);
  const selectedObject = objectIds.at(-1) ?? null;
  const setSelectedObject = (id: string | null) => selectObjects((prev) =>
    id ? (prev.length === 1 && prev[0] === id ? prev : [id]) : prev.length ? [] : prev);
  const activeChart = selectedObject ? sheet.charts.find((ch) => ch.id === selectedObject) : undefined;
  const imageIds = useMemo(() => new Set(activeChart ? [] : objectIds), [objectIds, activeChart]);
  const selectedImages = useMemo(() => imageIds.size ? sheet.images.filter((img) => imageIds.has(img.id)) : [], [imageIds, sheet.images]);
  const imagesFor = (id: string) => imageIds.has(id) ? selectedImages : sheet.images.filter((img) => img.id === id);
  useEffect(() => {
    if (!activeChart && selectedImages.length !== objectIds.length) selectObjects(selectedImages.map((img) => img.id));
    if (panel?.kind === "chart" && !sheet.charts.some((ch) => ch.id === panel.id)) setPanel(null);
  }, [objectIds, activeChart, panel, sheet.charts, selectedImages]);
  const [hoverCard, setHoverCard] = useState<{ c: number; r: number; anchor: DOMRect; threadId: string; pinned?: boolean } | null>(null);
  const attachmentHover = useAttachmentHover(sheet.id);
  const leaveComment = useRef<number | undefined>(undefined);
  const keepComment = () => window.clearTimeout(leaveComment.current);
  useEffect(() => {
    setHoverCard(null);
    return () => window.clearTimeout(leaveComment.current);
  }, [sheet.id, panel?.kind]);
  type Point = { c: number; r: number };
  const pointRef = useRef<{ start: number; end: number; sheetId: string; origin: Point; focus: Point; lock?: { row: boolean; col: boolean } } | null>(null);
  const composing = useRef(false);
  const composingFromGrid = useRef(false);
  const gridRef = useRef<GridHandle>(null);
  const uploads = useRef<UploadHandle>(null);
  const editingChartId = panel?.kind === "chart" ? panel.id : null;
  useEffect(() => {
    if (!editingChartId) return;
    const frame = requestAnimationFrame(() => {
      const chart = ctl.sheet(sheet.id)?.charts.find((v) => v.id === editingChartId);
      if (chart) gridRef.current?.revealObject(chart);
    });
    return () => cancelAnimationFrame(frame);
  }, [editingChartId, sheet.id, ctl]);
  const cellInput = useRef<FormulaInputHandle>(null);
  const barInput = useRef<FormulaInputHandle>(null);

  // 选区要在工作表大小范围内
  const clampSel = (s: Selection, sh: Sheet): Selection => {
    const cl = (b: Rect) => ({ c0: Math.min(b.c0, sh.cols - 1), r0: Math.min(b.r0, sh.rows - 1), c1: Math.min(b.c1, sh.cols - 1), r1: Math.min(b.r1, sh.rows - 1) });
    return { ranges: s.ranges.map(cl), active: { c: Math.min(s.active.c, sh.cols - 1), r: Math.min(s.active.r, sh.rows - 1) } };
  };

  const ctx: Ctx = {
    ctl,
    sheet,
    sel,
    layout,
    closeFilterView: activeView ? () => selectView(null) : privateFilter ? () => setPrivateFilter(null) : undefined,
    gridSize: () => {
      const rect = gridRef.current?.rootRect();
      return rect ? { width: (rect.width - ROW_HEADER_W) / zoom, height: (rect.height - COL_HEADER_H) / zoom } : null;
    },
    setSel: (s, opts) => setSel(s, opts),
  };

  function setSel(s: Selection, opts: { scroll?: boolean; sheetId?: string } = {}) {
    if (popup?.kind === "fillOptions" || popup?.kind === "pasteOptions") setPopup(null);
    // 扩表或跨表定位后，当前渲染闭包里的 sheet 还没有更新。
    const target = ctl.displaySheet(opts.sheetId ?? sheet.id);
    if (!target) return;
    if (selectedImages.length) setSelectedObject(null);
    const next = clampSel(s, target);
    setSelRaw(next);
    selBySheet.current.set(target.id, next);
    if (opts.scroll !== false) requestAnimationFrame(() => gridRef.current?.scrollToCell(next.active.c, next.active.r));
    ctl.sendPresence({ sheet: target.id, sel: primary(next) });
  }

  useEffect(() => {
    if (sel.ranges.some((b) => b.c1 >= sheet.cols || b.r1 >= sheet.rows)) setSel(sel);
  }, [sheet.id, sheet.rows, sheet.cols]);

  useEffect(() => {
    if ((popup?.kind === "fillOptions" || popup?.kind === "pasteOptions") && (editing || popup.result !== ctl.sheet(sheet.id))) setPopup(null);
  }, [popup, ctl, sheet, editing]);

  useEffect(() => {
    const presence = () => ctl.sendPresence({
      sheet: sheet.id,
      sel: primary(selBySheet.current.get(sheet.id) ?? sel),
      ...(editing?.sheetId === sheet.id && { editing: true }),
    });
    const t = setInterval(() => {
      ctl.heartbeat();
      presence();
    }, 20000);
    presence();
    return () => clearInterval(t);
  }, [ctl, sheet.id, editing?.sheetId]);

  const focusGrid = useCallback(() => {
    const previous = document.activeElement;
    requestAnimationFrame(() => {
      // 双击标签重命名、打开搜索框等操作可能已经把焦点交给新的输入框。
      const active = document.activeElement;
      if (active !== previous && active?.matches("input,textarea,select,[contenteditable]")) return;
      cellInput.current?.focus();
    });
  }, []);

  useEffect(() => {
    focusGrid();
  }, []);

  // 数据透视表：切到透视表时打开面板；数据源变了自动刷新
  useEffect(() => {
    if (sheet.pivot && !ctl.readOnly && sheet.pivot.display?.openPanel !== false) setPanel((p) => (p && p.kind !== "pivot" ? p : { kind: "pivot" }));
    else setPanel((p) => (p?.kind === "pivot" ? null : p));
  }, [sheet.id, !!sheet.pivot]);
  // 现有工作表里的透视表：选中它的区域时打开面板；数据源变化时刷新
  const activePivot = (sheet.pivots ?? []).find((pv) => {
    if (!pv.out) return false;
    const b = cmd.parseR(pv.out);
    return sel.active.c >= b.c0 && sel.active.c <= b.c1 && sel.active.r >= b.r0 && sel.active.r <= b.r1;
  });
  useEffect(() => {
    if (activePivot && !ctl.readOnly && activePivot.display?.openPanel !== false) setPanel((p) => (p && p.kind !== "pivot" ? p : { kind: "pivot", id: activePivot.id }));
  }, [sheet.id, activePivot?.id]);
  const pivotArea = panel?.kind === "pivot" && panel.id && panel.id === activePivot?.id ? activePivot.out : undefined;
  useEffect(() => {
    if (!pivotArea) return;
    const frame = requestAnimationFrame(() => gridRef.current?.revealRange(cmd.parseR(pivotArea)));
    return () => cancelAnimationFrame(frame);
  }, [sheet.id, pivotArea]);
  const lastPivotErrors = useRef(new Set<string>());
  useEffect(() => {
    if (ctl.readOnly || ctl.inflightCount() > 0 || !ctl.canRefreshPivot(sheet.id)) return;
    const ops: any[] = [];
    const failures = new Set<string>();
    for (const pv of sheet.pivots ?? []) {
      const src = ctl.sheet(pv.source.sheet);
      if (!src) continue;
      try {
        if (!ctl.sourceReady(src, cmd.parseR(pv.source.range))) continue;
        const out = computePivot(pv, src, ctl.valuesOf(src.id));
        const range = pivotOutputRange(pv, out);
        if (lockedRects.some((b) => (pv.out && intersects(b, cmd.parseR(pv.out))) || intersects(b, cmd.parseR(range)))) continue;
        if (pivotChanged(sheet, pv, out)) {
          // 某张透视表扩展时撞到相邻数据，不应连带阻止其他透视表更新。
          if (range !== pv.out) ensurePivotSpace(sheet, { ...pv, out: range }, pv, src, ctl.valuesOf(sheet.id));
          ops.push({ type: "pivot", sheet: sheet.id, id: pv.id });
        }
      } catch (e) {
        const message = `${pv.at ?? "A1"} · ${e instanceof Error ? sheetError(e.message) : ui("未能刷新数据透视表")}`;
        failures.add(message);
        if (!lastPivotErrors.current.has(message)) toast(message, "error");
      }
    }
    lastPivotErrors.current = failures;
    if (ops.length) cmd.dispatch(ctx, ops, { undoable: false });
  }, [ctl.doc.version, sheet.id, ctl.imports, ctl.network.revision]);
  useEffect(() => {
    const pv = sheet.pivot;
    if (ctl.readOnly || !pv || ctl.inflightCount() > 0 || lockedRects.length || !ctl.canRefreshPivot(sheet.id)) return;
    const src = ctl.sheet(pv.source.sheet);
    if (!src) return;
    try {
      if (!ctl.sourceReady(src, cmd.parseR(pv.source.range))) return;
      const out = computePivot(pv, src, ctl.valuesOf(src.id));
      if (JSON.stringify(out.cells) !== JSON.stringify(sheet.cells)) cmd.dispatch(ctx, [{ type: "pivot", sheet: sheet.id }], { undoable: false });
    } catch (e) {
      toast(e instanceof Error ? sheetError(e.message) : ui("未能刷新数据透视表"), "error");
    }
  }, [ctl.doc.version, sheet.id, ctl.imports, ctl.network.revision]);

  const pictures = usePictures(ctx, selectObjects, focusGrid);

  // ------------------------------------------------------------ 编辑

  const rawText = (c: number, r: number) => {
    const raw = sheet.cells[refName(c, r)];
    if (raw === undefined || raw === null) return "";
    if (typeof raw === "boolean") return raw ? "TRUE" : "FALSE";
    if (typeof raw === "number") {
      const nf = sheet.styles[refName(c, r)]?.nf;
      // 日期/百分比编辑时显示成好改的样子
      if (nf && /[yd]/i.test(nf.replace(/"[^"]*"/g, ""))) return layout.text(refName(c, r), raw).replace(/年|月/g, "/").replace(/日/, "");
      if (nf && nf.includes("%")) return `${+(raw * 100).toPrecision(12)}%`;
      return String(+raw.toPrecision(15));
    }
    return String(raw);
  };

  const startEdit = (c: number, r: number, text?: string, mode: "enter" | "edit" = "edit", origin: "cell" | "bar" = "cell") => {
    if (selectedImages.length) setSelectedObject(null);
    const m = layout.mergeAt(c, r);
    if (m) {
      c = m.c0;
      r = m.r0;
    }
    const openCell = origin === "cell" && text === undefined;
    const cell = refName(c, r);
    if (sheet.styles[cell]?.img) {
      if (openCell) pictures.viewCell({ c, r });
      else if (!ctl.readOnly) toast(ui("请先将单元格图片转为浮动图片，或删除图片后再输入"), "info");
      return;
    }
    if (openCell && imageAt(values, cell)) { pictures.viewCell({ c, r }); return; }
    if (openCell && sheet.cells[cell] == null && values[cell] != null) {
      const source = arrayAt(cell, ctl.spillsFor(values), true);
      if (source && source.anchor !== cell) {
        const { col, row } = parseRef(source.anchor);
        setSel(single(col, row));
        focusGrid();
        return;
      }
    }
    if (ctl.readOnly) return;
    if ((sheet.styles[refName(c, r)] as any)?.remind && openCell) {
      openReminder({ ...ctx, sel: single(c, r) });
      return;
    }
    const val = validationAt(sheet, c, r);
    if (val?.rule.kind === "checkbox" && openCell && checkboxState(values[cell]) !== null && !isFormulaCell(sheet.cells[cell], sheet.styles[cell])) {
      toggleCheckbox(c, r);
      return;
    }
    const originalText = rawText(c, r);
    if (touch) gridRef.current?.scrollToCell(c, r);
    const t = text ?? originalText;
    pointRef.current = null;
    const rawV = sheet.cells[refName(c, r)];
    const st = sheet.styles[refName(c, r)];
    const runs = text === undefined && typeof rawV === "string" && !isFormulaCell(rawV, st) ? st?.runs : undefined;
    setEditing({ c, r, text: t, mode, sheetId: sheet.id, selection: sel, origin, runs, before: sheet, originalText });
    setHoverCard(null);
    ctl.sendPresence({ sheet: sheet.id, sel: primary(sel), editing: true });
    if (origin === "cell") requestAnimationFrame(() => cellInput.current?.focus(t.length));
  };

  const hasDraft = !!editing && (editing.text !== editing.originalText ||
    JSON.stringify(editing.runs ?? []) !== JSON.stringify(editing.before.styles[refName(editing.c, editing.r)]?.runs ?? []));
  const commitEdit = (move: { dc: number; dr: number } | null = { dc: 0, dr: 1 }, fillAll = false, reviewed?: Sheet) => {
    if (!editing) return true;
    const e = editing;
    const target = ctl.displaySheet(e.sheetId);
    if (!target || inputChanged(reviewed ?? e.before, target, refName(e.c, e.r))) {
      if (!hasDraft && !fillAll) {
        cancelEdit();
        return true;
      }
      setInputConflict(true);
      return false;
    }
    // 数据验证：设了「拒绝无效输入」时不让提交
    const vrule = validationAt(target, e.c, e.r) as Validation | null;
    if (vrule && !editingFormula) {
      const pv = editingPlain ? e.text || null : parseInput(e.text).value;
      if (!checkValidation(vrule.rule, pv)) {
        if ((vrule.rule as any).strict) {
          toast(ui("输入的内容不符合「{0}」的要求", describeRule(vrule.rule)), "error");
          return false;
        }
        toast(ui("内容不符合数据验证（{0}），已标红", describeRule(vrule.rule)), "info");
      }
    }
    // 点选公式引用只是临时预览，提交、填充、移动都使用开始编辑时的工作表和选区。
    const c2: Ctx = {
      ...ctx, sheet: target, sel: e.selection,
      layout: target.id === sheet.id ? layout : new SheetLayout(target, ctl.valuesOf(target.id), localFilters.get(target.id), showFormulas, ctl.rulesFor(ctl.valuesOf(target.id))),
      setSel: (s, opts) => setSel(s, { ...opts, sheetId: target.id }),
    };
    const accepted = fillAll
      ? cmd.fillSelectionWith(c2, e.text, e.before)
      : cmd.commitInput(c2, e.c, e.r, e.text, undefined, e.runs ? normalizeRuns(e.runs, e.text.length) : undefined, true);
    if (!accepted) return false;
    setEditing(null);
    pointRef.current = null;
    if (target.id !== sheet.id) activateSheet(target.id);
    if (move) moveAfterCommit(e.c, e.r, move.dc, move.dr, c2);
    else c2.setSel(e.selection, { scroll: false });
    focusGrid();
    return true;
  };

  // 仍在输入框里的文字尚未进入保存队列，重新加载、关闭窗口时也要保护这部分改动。
  useUnloadWarning(hasDraft);

  React.useLayoutEffect(() => {
    beforeLeave.current = async () => {
      if (composing.current || cardEditor.current?.commit() === false) return false;
      if (editing && !commitEdit(null)) return false;
      if (!await ctl.canLeave() && !await confirmDialog({
        title: ui("还有改动未保存"),
        message: ui("本机备份未成功，离开后这些改动可能丢失。建议留在此页并恢复网络后重试。"),
        okText: ui("仍然离开"), danger: true,
      })) return false;
      return !uploads.current?.active() || await confirmDialog({
        title: ui("附件尚未添加"), message: ui("现在离开将取消这批上传。"), okText: ui("取消上传并离开"),
      });
    };
    return () => { beforeLeave.current = null; };
  });

  const cancelEdit = () => {
    if (editing && ctl.sheet(editing.sheetId)) {
      if (editing.sheetId !== sheet.id) activateSheet(editing.sheetId);
      setSel(editing.selection, { sheetId: editing.sheetId });
    }
    setEditing(null);
    pointRef.current = null;
    focusGrid();
  };

  // 用 Tab 横着录入一行后按 Enter，回到这一行开始的那一列的下一行（与飞书、Excel 一致）
  const tabStart = useRef<{ c: number; r: number } | null>(null);

  const moveAfterCommit = (c: number, r: number, dc: number, dr: number, nav = ctx) => {
    const { sel, sheet, layout, setSel } = nav;
    const p = primary(sel);
    const multi = p.c0 !== p.c1 || p.r0 !== p.r1;
    const merged = layout.mergeAt(c, r);
    const oneCell = merged && p.c0 === merged.c0 && p.c1 === merged.c1 && p.r0 === merged.r0 && p.r1 === merged.r1;
    const cycle = multi && !oneCell && sel.ranges.length === 1;
    if (dc && !dr) {
      if (!tabStart.current || tabStart.current.r !== r) tabStart.current = { c, r };
    } else if (dr > 0 && !cycle && tabStart.current && tabStart.current.r === r) {
      c = tabStart.current.c;
      tabStart.current = null;
    } else tabStart.current = null;
    if (cycle) {
      const active = layout.cycleCell(p, { c, r }, !!dc, dc + dr > 0 ? 1 : -1);
      setSel({ ranges: sel.ranges, active });
      return;
    }
    const nc = dc ? (dc > 0 ? layout.cols.nextVisible(merged?.c1 ?? c, 1) : layout.cols.nextVisible(c, -1)) : c;
    let nr = dr ? (dr > 0 ? layout.rows.nextVisible(merged?.r1 ?? r, 1) : layout.rows.nextVisible(r, -1)) : r;
    if (dr > 0 && (merged?.r1 ?? r) === sheet.rows - 1 && sheet.rows < MAX_ROWS && !ctl.readOnly) {
      if (cmd.dispatch(nav, [{ type: "grow", sheet: sheet.id, rows: sheet.rows + 1 }], { undoable: false })) nr = sheet.rows;
    }
    const target = layout.mergeAt(nc, nr);
    setSel(target ? { ranges: [target], active: { c: target.c0, r: target.r0 } } : single(nc, nr));
  };
  const layoutEnd = (c: number, r: number, axis: "c" | "r") => {
    const m = layout.mergeAt(c, r);
    if (!m) return axis === "c" ? c : r;
    return axis === "c" ? m.c1 : m.r1;
  };

  const toggleCheckbox = (c: number, r: number) => cmd.toggleCheckbox(ctx, c, r);

  // 编辑时选中部分文字再设格式：只改这几个字
  useEffect(() => {
    if (!editing || editingFormula) {
      cmd.setRichHandler(null);
      return;
    }
    cmd.setRichHandler((patch, toggleKey) => {
      const el = (editing.origin === "bar" ? barInput.current : cellInput.current)?.el();
      if (!el) return false;
      const a = el.selectionStart;
      const b = el.selectionEnd;
      if (a === b) return false;
      const runs = editing.runs ?? [];
      let next: Record<string, unknown> = patch;
      if (toggleKey) {
        // 选中的字都已经是这种格式 → 取消，否则加上
        const base = (sheet.styles[refName(editing.c, editing.r)] ?? {}) as any;
        let all = true;
        for (let k = a; k < b && all; k++) {
          let on = !!base[toggleKey];
          for (const r of runs) if (k >= r.start && k < r.end && toggleKey in r) on = !!(r as any)[toggleKey];
          if (!on) all = false;
        }
        next = { [toggleKey]: !all };
      }
      setEditing({ ...editing, runs: normalizeRuns([...runs, { start: a, end: b, ...next } as Run], editing.text.length) });
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(a, b);
      });
      return true;
    });
    return () => cmd.setRichHandler(null);
  }, [editing, editingFormula]);

  // ------------------------------------------------------------ 选区移动

  const dataEdge = (c: number, r: number, dc: number, dr: number) => {
    const axis = dc ? layout.cols : layout.rows;
    const dir = dc + dr > 0 ? 1 : -1;
    const filled = (i: number) => !layout.isEmpty(dc ? i : c, dc ? r : i);
    const start = dc ? c : r;
    let i = axis.nextVisible(start, dir);
    const continuous = filled(start) && filled(i);
    while (i !== start && filled(i) === continuous) {
      const next = axis.nextVisible(i, dir);
      if (next === i || (continuous && !filled(next))) break;
      i = next;
    }
    return dc ? { c: i, r } : { c, r: i };
  };

  const moveActive = (dc: number, dr: number, extend: boolean, jump: boolean) => {
    tabStart.current = null;
    if (extend) {
      // 移动选区的「另一角」
      const p = primary(sel);
      const a = sel.active;
      let fc = p.c0 === a.c ? p.c1 : p.c0;
      let fr = p.r0 === a.r ? p.r1 : p.r0;
      if (jump) {
        const e = dataEdge(fc, fr, dc, dr);
        fc = e.c;
        fr = e.r;
      } else {
        if (dc) fc = layout.cols.nextVisible(fc, dc > 0 ? 1 : -1);
        if (dr) fr = layout.rows.nextVisible(fr, dr > 0 ? 1 : -1);
      }
      const b = layout.expand({ c0: Math.min(a.c, fc), r0: Math.min(a.r, fr), c1: Math.max(a.c, fc), r1: Math.max(a.r, fr) });
      setSel({ ranges: [...sel.ranges.slice(0, -1), b], active: a }, { scroll: false });
      requestAnimationFrame(() => gridRef.current?.scrollToCell(fc, fr));
      return;
    }
    let { c, r } = sel.active;
    if (jump) ({ c, r } = dataEdge(c, r, dc, dr));
    else {
      if (dc > 0) c = layout.cols.nextVisible(layoutEnd(c, r, "c"), 1);
      if (dc < 0) c = layout.cols.nextVisible(c, -1);
      if (dr > 0) r = layout.rows.nextVisible(layoutEnd(c, r, "r"), 1);
      if (dr < 0) r = layout.rows.nextVisible(r, -1);
    }
    const m = layout.mergeAt(c, r);
    if (m) ({ c, r } = { c: m.c0, r: m.r0 });
    setSel({ ranges: [layout.expand({ c0: c, r0: r, c1: c, r1: r })], active: { c, r } });
  };

  // ------------------------------------------------------------ 剪贴板

  const copyAllowed = cmd.canCopy(ctl);
  const imageClip = useImageClipboard(ctx, selectedImages, selectObjects, () => setCopyRange(null), focusGrid);
  const exportAllowed = cmd.canExport(ctl);
  const [printing, setPrinting] = useState(false);
  const openPrint = () => {
    if (!cmd.canExport(ctl)) {
      toast(ui("表格创建者已关闭打印权限"), "error");
      return;
    }
    if (editing && !commitEdit(null)) return;
    setPopup(null);
    setPrinting(true);
  };
  useEffect(() => {
    if (printing && !exportAllowed) {
      setPrinting(false);
      toast(ui("打印权限已变更"), "error");
    }
  }, [printing, exportAllowed]);
  const checkCopy = (e: React.ClipboardEvent) => {
    if (copyAllowed || !(e.target instanceof Element) || !e.target.closest(".fx-input, .card, .cell-history, .pivot-detail")) return;
    e.preventDefault();
    e.stopPropagation();
    toast(ui("表格创建者已关闭复制权限"), "error");
  };
  useEffect(() => {
    if (!copyAllowed) setCopyRange(null);
    return () => { clearInternalClip(); };
  }, [ctl, copyAllowed]);

  const doCopy = (e: React.ClipboardEvent | ClipboardEvent, cut: boolean) => {
    if (editing) return;
    if (popup?.kind === "pasteOptions") setPopup(null);
    e.preventDefault();
    if (!cmd.canCopy(ctl)) return toast(ui("表格创建者已关闭复制权限"), "error");
    if (cut && ctl.readOnly) return toast(ctl.isPublic ? ui("公开链接只能查看") : ui("历史版本无法剪切内容"), "error");
    if (activeChart) {
      if (cut) return toast(ui("拖动图表即可移动它"), "info");
      return exportChart(activeChart.id, "copy");
    }
    if (selectedImages.length) {
      imageClip.copy(e.clipboardData, cut);
      return;
    }
    imageClip.clear();
    if (sel.ranges.length > 1) {
      toast(ui("不能复制多个选区"), "error");
      return;
    }
    const b = clipRange(sheet, values, cmd.clampToSheet(sheet, primary(sel)));
    try {
      const { text, html } = buildClip(sheet, values, b, cut, layout.filterHidden, ctl.spillsFor(values));
      e.clipboardData?.setData("text/plain", text);
      e.clipboardData?.setData("text/html", html);
    } catch (error) {
      return toast(error instanceof Error ? sheetError(error.message) : ui("无法复制选区"), "error");
    }
    setCopyRange({ sheetId: sheet.id, rect: b });
    if (cut) toast(ui("已剪切，选择位置后粘贴"), "info");
  };

  const doPaste = (data: { text: string; html: string }, mode: PasteMode = "all", transpose = false, prior?: PasteChoice) => {
    if (!prior && imageClip.paste(data.html, mode === "all" && !transpose)) return;
    if (selectedImages.length) return toast(ui("请先选择粘贴位置"), "info");
    if (prior && (prior.entry !== ctl.undoStack.at(-1) || prior.result !== ctl.sheet(sheet.id) ||
        (prior.clipId && prior.clipId !== getInternalClip()?.id))) return toast(ui("内容已变化，请重新粘贴"), "info");
    const at = prior?.at ?? cmd.clampToSheet(sheet, primary(sel));
    const original = prior?.initial ?? sheet;
    const hidden = prior?.hidden ?? layout.filterHidden;
    let res: ReturnType<typeof preparePaste>;
    // 将初次粘贴的目标恢复和最终粘贴放在同一批次，避免转置残留和覆盖原有格式。
    const ops: Op[] = prior ? [...prior.entry.undo] : [];
    try {
      res = preparePaste(data, at, mode, hidden, transpose, original.styles, original);
      if (res.internal?.cut && mode === "all") ops.push(...cutSourceOps(res.internal, ctl.sheet(res.internal.sheetId)));
    } catch (e) {
      toast(e instanceof Error ? sheetError(e.message) : ui("无法读取粘贴内容"), "error");
      return;
    }
    if (original.validations.some(({ rule }) => "strict" in rule && rule.strict)) {
      for (const [ref, value] of Object.entries(res.cells)) {
        const { col, row } = parseRef(ref);
        const rule = validationAt(original, col, row)?.rule;
        const st = Object.hasOwn(res.styles, ref) ? res.styles[ref] : { nf: original.styles[ref]?.nf };
        if (rule?.strict && !isFormulaCell(value, st) && !checkValidation(rule, value)) {
          toast(ui("{0} 不符合数据验证要求，本次粘贴未写入", ref), "error");
          return;
        }
      }
    }
    const growRows = at.r0 + res.rows > sheet.rows ? at.r0 + res.rows : 0;
    const growCols = at.c0 + res.cols > sheet.cols ? at.c0 + res.cols : 0;
    if (growRows || growCols) ops.push({ type: "grow", sheet: sheet.id, rows: growRows || undefined, cols: growCols || undefined });
    for (const { ranges, rule } of res.rules ?? []) ops.push({ type: "validation", sheet: sheet.id, ranges, rule });
    if (mode === "validation") {
      if (cmd.dispatch(ctx, ops, { label: ui("粘贴"), requireUnchanged: true })) {
        if (prior) ctl.combineEdits(prior.entry, { initial: prior.initial, ops });
        toast(ui("已粘贴数据验证"));
      }
      return;
    }
    ops.push({ type: "setCells", sheet: sheet.id, cells: res.cells, styles: res.styles, replaceStyles: true });
    if (mode === "all")
      for (const m of res.merges) ops.push({ type: "merge", sheet: sheet.id, range: formatRange({ c0: at.c0 + m.c0, r0: at.r0 + m.r0, c1: at.c0 + m.c1, r1: at.r0 + m.r1 }) });
    const moving = !!res.internal?.cut && mode === "all";
    const before = ctl.undoStack.at(-1);
    if (cmd.dispatch(ctx, ops, { label: moving ? ui("剪切粘贴") : ui("粘贴"), requireUnchanged: true })) {
      const b = { c0: at.c0, r0: at.r0, c1: at.c0 + res.cols - 1, r1: at.r0 + res.rows - 1 };
      setSel({ ranges: [b], active: { c: at.c0, r: at.r0 } });
      if (moving) {
        clearInternalClip();
        setCopyRange(null);
      } else if (prior) {
        ctl.combineEdits(prior.entry, { initial: prior.initial, ops });
      } else if (mode === "all" && !transpose && !res.merges.length) {
        const entry = ctl.undoStack.at(-1), result = ctl.sheet(sheet.id);
        if (entry && entry !== before && result && entry.undo.every((op) => op.type === "setCells" || op.type === "restoreRules")) {
          const split = !!guessSeparator(ctl.valuesOf(sheet.id), b, hidden);
          setPopup({ kind: "pasteOptions", data, at, target: b, result, initial: original, hidden, entry, clipId: res.internal?.id, split });
        }
      }
    }
  };

  const pasteFromClipboard = async (mode: PasteMode, transpose = false) => {
    if (imageClip.local && imageClip.html) return doPaste({ text: "", html: imageClip.html }, mode, transpose);
    try {
      const items = await navigator.clipboard.read();
      let text = "";
      let html = "";
      let picture: Blob | undefined;
      for (const it of items) {
        if (it.types.includes("text/html")) html = await (await it.getType("text/html")).text();
        if (it.types.includes("text/plain")) text = await (await it.getType("text/plain")).text();
        if (it.types.includes("image/png")) picture = await it.getType("image/png");
      }
      if (picture && !text && mode === "all" && !transpose) {
        const file = new File([picture], ui("粘贴图片.png"), { type: "image/png" });
        if (selectedImages.length) void pictures.insertFile(file, sel.active, true);
        else if (sheet.styles[refName(sel.active.c, sel.active.r)]?.files?.length) uploads.current?.drop([file], sel.active);
        else void pictures.insertFile(file, sel.active);
        return;
      }
      if (!text && !html) return toast(ui("剪贴板里没有可粘贴的内容"), "info");
      doPaste({ text, html }, mode, transpose);
    } catch {
      if (imageClip.html) return doPaste({ text: "", html: imageClip.html }, mode, transpose);
      const clip = getInternalClip();
      if (clip) doPaste({ text: "", html: `data-pac-sheets="${clip.id}"` }, mode, transpose);
      else toast(ui("请使用 {0}+V 粘贴", isMac ? "⌘" : "Ctrl"), "info");
    }
  };

  const [imageExport, setImageExport] = useState<{
    selection: Rect | null; sheet: string; chart?: Chart; chartAction?: "save" | "copy";
  } | null>(null);
  const exportChart = (id: string, chartAction: "save" | "copy") => {
    if (!cmd.canCreateImage(ctl)) return toast(ui("需要表格复制和下载权限"), "error");
    const chart = ctl.sheet(sheet.id)?.charts.find((v) => v.id === id);
    if (!chart) return toast(ui("图表已被删除"), "info");
    setPopup(null);
    setImageExport({ sheet: sheet.id, selection: null, chart, chartAction });
  };
  const imageAllowed = copyAllowed && exportAllowed;
  useEffect(() => {
    if (imageExport && (!imageAllowed || sheet.id !== imageExport.sheet)) {
      setImageExport(null);
      if (!imageAllowed) toast(ui("图片导出权限已变更"), "error");
    }
  }, [imageAllowed, imageExport, sheet.id]);
  const copyAsImage = (whole = false) => {
    if (!cmd.canCreateImage(ctl)) {
      toast(ui("需要表格复制和下载权限"), "error");
      return;
    }
    if (!whole && sel.ranges.length !== 1) {
      toast(ui("请选择一个连续区域后复制为图片"), "error");
      return;
    }
    if (editing && !commitEdit(null)) return;
    setPopup(null);
    setImageExport({ selection: whole ? null : cmd.clampToSheet(sheet, primary(sel)), sheet: sheet.id });
  };

  const copySelectionLink = () => void copyWorkbookLink(ctl.id, {
    sheet: sheet.id, range: formatRange(cmd.clampToSheet(sheet, primary(sel))), version: ctl.versionId,
  }, ui("选区"));

  // 打开定位链接：?range= 直接选中
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    let range = params.get("range");
    const comment = params.get("comment");
    const targetSheet = params.get("sheet");
    if (targetSheet && (sheet.id !== targetSheet && sheet.name !== targetSheet || sheet.hidden)) {
      toast(ui("找不到引用的工作表，请核对来源。"), "error");
      return;
    }
    if (comment) {
      const ref = Object.keys(sheet.comments).find((key) => sheet.comments[key].id === comment);
      if (!ref) {
        toast(ui("找不到该评论，可能已被删除"), "error");
        return;
      }
      range = ref;
    }
    if (!range) return;
    try {
      const b = cmd.parseR(range);
      if (b.r0 < 0 || b.c0 < 0 || b.r1 >= sheet.rows || b.c1 >= sheet.cols) {
        toast(ui("引用的选区已超出工作表范围。"), "error");
        return;
      }
      // 评论和选区一起显示。setSel 已把滚动安排到下一帧。
      setSel({ ranges: [b], active: { c: b.c0, r: b.r0 } });
      if (comment) setPanel({ kind: "comments", cell: range });
    } catch {
      toast(ui("无法定位引用的选区。"), "error");
    }
  }, []);
  useEffect(() => {
    const onExport = () => void copyAsImage(true);
    const onProtect = () => setPanel({ kind: "protect", scope: "sheet" });
    window.addEventListener("pac-sheets:protect", onProtect);
    window.addEventListener("pac-sheets:export-image", onExport);
    return () => {
      window.removeEventListener("pac-sheets:export-image", onExport);
      window.removeEventListener("pac-sheets:protect", onProtect);
    };
  });

  const copyViaMenu = (cut: boolean) => {
    document.execCommand(cut ? "cut" : "copy");
  };

  // ------------------------------------------------------------ 格式刷

  const startPainter = (sticky: boolean) => {
    if (painter) {
      setPainter(null);
      return;
    }
    const b = cmd.clampToSheet(sheet, primary(sel));
    const paint = capturePaint(sheet, b, layout.filterHidden, sticky);
    if (!paint.height) return toast(ui("选区内没有可见单元格"), "info");
    setPainter(paint);
    toast(sticky ? ui("格式刷已锁定，按 Esc 退出") : ui("选择要应用格式的单元格"), "info");
  };

  const applyPainter = (target: Rect) => {
    if (!painter) return;
    try {
      const { styles, r1, c1 } = paintStyles(sheet, cmd.clampToSheet(sheet, target), layout.filterHidden, painter);
      const ops: Op[] = [];
      if (r1 >= sheet.rows || c1 >= sheet.cols) ops.push({ type: "grow", sheet: sheet.id, rows: r1 + 1, cols: c1 + 1 });
      ops.push({ type: "setCells", sheet: sheet.id, cells: {}, styles, replaceStyles: true });
      if (!cmd.dispatch(ctx, ops, { label: ui("格式刷") })) return;
    } catch (e) {
      toast(e instanceof Error ? sheetError(e.message) : ui("应用格式失败"), "error");
      return;
    }
    if (!painter.sticky) setPainter(null);
  };

  // ------------------------------------------------------------ 公式点选引用

  const pointMode = editingFormula && (pointRef.current !== null || canInsertRef(editing.text, caret));

  const onPickRef = (b: Rect, phase: "start" | "drag" | "end", additive = false, keyboard?: { origin: Point; focus: Point }) => {
    if (!editing) return;
    if (phase === "end") {
      setSelRaw({ ranges: [b], active: { c: b.c0, r: b.r0 } });
      return;
    }
    const full = b.r0 === 0 && b.r1 >= sheet.rows - 1 ? `${indexToCol(b.c0)}:${indexToCol(b.c1)}` : b.c0 === 0 && b.c1 >= sheet.cols - 1 ? `${b.r0 + 1}:${b.r1 + 1}` : formatRange(b);
    const target = ctl.sheet(editing.sheetId);
    const prefix = target && target.id !== sheet.id ? `${/^[A-Za-z_][A-Za-z0-9_.]*$/.test(sheet.name) ? sheet.name : `'${sheet.name.replace(/'/g, "''")}'`}!` : "";
    const point = pointRef.current;
    const append = additive && phase === "start" && point && !canInsertRef(editing.text, caret);
    const replacing = point && !append && (phase === "drag" || !canInsertRef(editing.text, caret)) ? point : null;
    const lock = replacing?.lock;
    const body = lock ? full.replace(/([A-Z]+)(\d+)/g, (_, col, row) =>
      (lock.col ? "$" : "") + col + (lock.row ? "$" : "") + row) : full;
    const refText = prefix + body;
    let { text } = editing;
    if (append) text = text.slice(0, point.end) + "," + text.slice(point.end);
    const start = append ? point.end + 1 : replacing?.start ?? caret;
    const end = replacing?.end ?? start;
    text = text.slice(0, start) + refText + text.slice(end);
    const origin = keyboard?.origin ?? (phase === "drag" && point ? point.origin : { c: b.c0, r: b.r0 });
    const focus = keyboard?.focus ?? { c: origin.c === b.c0 ? b.c1 : b.c0, r: origin.r === b.r0 ? b.r1 : b.r0 };
    pointRef.current = { start, end: start + refText.length, sheetId: sheet.id, origin, focus, lock };
    const pos = start + refText.length;
    setEditing({ ...editing, text });
    setCaret(pos);
    setSelRaw({ ranges: [b], active: { c: b.c0, r: b.r0 } });
    requestAnimationFrame(() => (editing.origin === "bar" ? barInput.current : cellInput.current)?.setCaret(pos));
  };

  // ------------------------------------------------------------ 选择

  const onSelect = (s: Selection, opts: { dragging?: boolean; done?: boolean } = {}) => {
    if (editing && !pointMode && !commitEdit(null)) return;
    attachmentHover.reset();
    setPopup(null);
    setSelectedObject(null);
    tabStart.current = null;
    // 点格子时把键盘焦点收回网格（之前可能在面板、标签或工具栏的输入框里）
    if (!pointMode && document.activeElement !== cellInput.current?.el()) focusGrid();
    if (opts.done && painter) {
      applyPainter(primary(s));
      return;
    }
    if (!opts.done) setSel(s, { scroll: !opts.dragging });
    const m = layout.mergeAt(s.active.c, s.active.r);
    const ref = refName(m?.c0 ?? s.active.c, m?.r0 ?? s.active.r);
    const selected = primary(s);
    const oneCell = s.ranges.length === 1 && (m
      ? selected.c0 === m.c0 && selected.r0 === m.r0 && selected.c1 === m.c1 && selected.r1 === m.r1
      : selected.c0 === selected.c1 && selected.r0 === selected.r1);
    if (oneCell && sheet.comments[ref] && !sheet.comments[ref].resolved && !opts.dragging && panel?.kind !== "comments") {
      const c = m?.c0 ?? s.active.c, r = m?.r0 ?? s.active.r;
      const rect = gridRef.current!.cellScreenRect(c, r);
      const root = gridRef.current!.rootRect();
      keepComment();
      setHoverCard({ c, r, threadId: sheet.comments[ref].id, anchor: new DOMRect(root.left + rect.x, root.top + rect.y, rect.w, rect.h), pinned: true });
    } else if (hoverCard) setHoverCard(null);
  };

  function activateSheet(id: string) {
    setSheetId(id);
    const url = new URL(location.href);
    url.searchParams.set("sheet", id);
    url.searchParams.delete("range");
    url.searchParams.delete("comment");
    replace(url);
  }

  const switchSheet = (id: string) => {
    const s = ctl.displaySheet(id);
    if (!s || id === sheet.id) return;
    if (cardEditor.current?.commit() === false) return;
    if (editing && !pointMode && !commitEdit(null)) return;
    if (!pointMode) {
      selBySheet.current.set(sheet.id, editing?.selection ?? sel);
      selectView(null);
      tabStart.current = null;
    } else if (editing) {
      // 跨表时原单元格不可见，继续在公式栏编辑同一段文本。
      setEditing({ ...editing, origin: "bar", mode: "edit" });
      requestAnimationFrame(() => barInput.current?.focus(caret));
    }
    activateSheet(id);
    setSelRaw(clampSel(selBySheet.current.get(id) ?? single(0, 0), s));
    setSelectedObject(null);
    setPopup(null);
    setHoverCard(null);
  };

  // ------------------------------------------------------------ 键盘

  const mod = (e: React.KeyboardEvent | KeyboardEvent) => (isMac ? e.metaKey : e.ctrlKey);

  const FONT_STEPS = [6, 7, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 26, 28, 36, 48, 72];
  const activeRefNow = () => refName(sel.active.c, sel.active.r);
  const isFullCols = () => primary(sel).r0 === 0 && primary(sel).r1 >= sheet.rows - 1 && !(primary(sel).c0 === 0 && primary(sel).c1 >= sheet.cols - 1);
  const cellAnchor = (c: number, r: number) => {
    const rect = gridRef.current!.cellScreenRect(c, r);
    const root = gridRef.current!.rootRect();
    return new DOMRect(root.left + rect.x, root.top + rect.y, rect.w, rect.h);
  };

  /** 执行一个快捷键动作；返回 false 表示这个场景下不处理（交给浏览器） */
  const runAction = (a: Action): boolean => {
    if (ctl.readOnly && !versionActions.has(a)) return true;
    if (ctl.isPublic && (a === "commentsPanel" || a === "history")) return true;
    if (!ctl.readOnly && (a === "dropdown" || a === "filterDropdown") && layout.pivotHeaders.has(activeRefNow())) {
      setPopup({ kind: "pivotField", ref: activeRefNow(), anchor: cellAnchor(sel.active.c, sel.active.r) });
      return true;
    }
    const p = cmd.clampToSheet(sheet, primary(sel));
    switch (a) {
      case "find": openFind("find"); return true;
      case "replace": openFind(ctl.readOnly ? "find" : "replace"); return true;
      case "sortPanel": setPanel({ kind: "sort" }); return true;
      case "filter": {
        if (!ctl.readOnly || ctx.closeFilterView) cmd.toggleFilter(ctx);
        else {
          const selected = cmd.selectedFilter(ctx);
          if (selected) setPrivateFilter(sheet.filter?.range === selected.range ? sheet.filter : selected);
        }
        return true;
      }
      case "commentsPanel": setPanel({ kind: "comments" }); return true;
      case "sheetList": window.dispatchEvent(new Event("pac-sheets:sheet-list")); return true;
      case "openLink": {
        const key = activeRefNow();
        const link = sheet.styles[key]?.link ?? formulaLinks.get(values)?.get(key);
        if (!link) { startEdit(sel.active.c, sel.active.r); return true; }
        openLink(link);
        return true;
      }
      case "contextMenu": {
        const r = cellAnchor(sel.active.c, sel.active.r);
        setPopup({ kind: "context", type: "cell", x: r.left + r.width / 2, y: r.top + r.height / 2 });
        return true;
      }
      case "filterDropdown": {
        const fb = layout.filterBounds;
        if (!fb || !gridRef.current) return true;
        if (sel.active.c < fb.c0 || sel.active.c > fb.c1) return true;
        setPopup({ kind: "filter", col: sel.active.c, anchor: cellAnchor(sel.active.c, fb.r0) });
        return true;
      }
      case "history":
        if (!editing || commitEdit(null)) setPanel({ kind: ctl.readOnly ? "versions" : "history" });
        return true;
      case "zoomIn": setZoom(Math.min(2, Math.round((zoom + 0.1) * 10) / 10)); return true;
      case "zoomOut": setZoom(Math.max(0.5, Math.round((zoom - 0.1) * 10) / 10)); return true;
      case "zoomReset": setZoom(1); return true;
      case "guide":
      case "shortcuts": setPanel({ kind: "shortcuts" }); return true;
      case "undo": undo(); return true;
      case "redo": redo(); return true;
      case "pasteValues": void pasteFromClipboard("values"); return true;
      case "pasteFormats": void pasteFromClipboard("formats"); return true;
      case "addComment": setPanel({ kind: "comments", cell: activeRefNow(), composeSheet: sheet.id, compose: !sheet.comments[activeRefNow()] }); return true;
      case "edit": startEdit(sel.active.c, sel.active.r); return true;
      case "merge": cmd.merge(ctx, cmd.isMerged(ctx) ? "unmerge" : "all"); return true;
      case "fillDown": if (p.r1 > p.r0) doFill({ ...p, r1: p.r0 }, p, "copy"); return true;
      case "fillRight": if (p.c1 > p.c0) doFill({ ...p, c1: p.c0 }, p, "copy"); return true;
      case "toText": cmd.convertToText(ctx); return true;
      case "link": setPanel({ kind: "link" }); return true;
      case "today": cmd.insertNow(ctx, "date"); return true;
      case "now": cmd.insertNow(ctx, "time"); return true;
      case "insertAbove": isFullCols() ? cmd.insertCols(ctx, "left") : cmd.insertRows(ctx, "above"); return true;
      case "insertBelow": isFullCols() ? cmd.insertCols(ctx, "right") : cmd.insertRows(ctx, "below"); return true;
      case "deleteRowsCols": isFullCols() ? cmd.deleteCols(ctx) : cmd.deleteRows(ctx); return true;
      case "hideRows": cmd.hide(ctx, "row"); return true;
      case "hideCols": cmd.hide(ctx, "col"); return true;
      case "unhideRows": cmd.hide(ctx, "row", true); return true;
      case "unhideCols": cmd.hide(ctx, "col", true); return true;
      case "newSheet": window.dispatchEvent(new Event("pac-sheets:new-sheet")); return true;
      case "bold": cmd.toggleStyle(ctx, "b"); return true;
      case "underline": cmd.toggleStyle(ctx, "u"); return true;
      case "italic": cmd.toggleStyle(ctx, "i"); return true;
      case "strike": cmd.toggleStyle(ctx, "s"); return true;
      case "fontBigger":
      case "fontSmaller": {
        const cur = sheet.styles[activeRefNow()]?.fs ?? 10;
        const next = a === "fontBigger" ? FONT_STEPS.find((x) => x > cur) ?? 72 : [...FONT_STEPS].reverse().find((x) => x < cur) ?? 6;
        cmd.setStyle(ctx, { fs: next === 10 ? (null as any) : next });
        return true;
      }
      case "alignCenter": cmd.setStyle(ctx, { ha: "center" }); return true;
      case "alignLeft": cmd.setStyle(ctx, { ha: "left" }); return true;
      case "alignRight": cmd.setStyle(ctx, { ha: "right" }); return true;
      case "painter": startPainter(false); return true;
      case "clearFormat": cmd.setStyle(ctx, { _clear: true }); return true;
      case "nf1": cmd.setStyle(ctx, { nf: "#,##0.00" }); return true;
      case "nf2": cmd.setStyle(ctx, { nf: "hh:mm:ss" }); return true;
      case "nf3": cmd.setStyle(ctx, { nf: "yyyy/mm/dd" }); return true;
      case "nf4": cmd.setStyle(ctx, { nf: "¥#,##0.00" }); return true;
      case "nf5": cmd.setStyle(ctx, { nf: "0.00%" }); return true;
      case "nf6": cmd.setStyle(ctx, { nf: "0.00E+00" }); return true;
      case "borderTop": cmd.setBorder(ctx, "top", { c: "#1f2329", s: "thin" }); return true;
      case "borderBottom": cmd.setBorder(ctx, "bottom", { c: "#1f2329", s: "thin" }); return true;
      case "borderLeft": cmd.setBorder(ctx, "left", { c: "#1f2329", s: "thin" }); return true;
      case "borderRight": cmd.setBorder(ctx, "right", { c: "#1f2329", s: "thin" }); return true;
      case "borderNone": cmd.setBorder(ctx, "none", { c: "#1f2329", s: "thin" }); return true;
      case "selectAll": {
        const cur = primary(sel);
        const region = cmd.currentRegion(layout, sel.active.c, sel.active.r);
        const same = cur.c0 === region.c0 && cur.r0 === region.r0 && cur.c1 === region.c1 && cur.r1 === region.r1;
        if (!same && !(region.c0 === region.c1 && region.r0 === region.r1)) setSel({ ranges: [region], active: sel.active }, { scroll: false });
        else setSel({ ranges: [{ c0: 0, r0: 0, c1: sheet.cols - 1, r1: sheet.rows - 1 }], active: sel.active }, { scroll: false });
        return true;
      }
      case "selectRow": setSel({ ranges: [{ c0: 0, r0: primary(sel).r0, c1: sheet.cols - 1, r1: primary(sel).r1 }], active: sel.active }, { scroll: false }); return true;
      case "selectCol": setSel({ ranges: [{ c0: primary(sel).c0, r0: 0, c1: primary(sel).c1, r1: sheet.rows - 1 }], active: sel.active }, { scroll: false }); return true;
      case "scrollToSel": gridRef.current?.scrollToCell(sel.active.c, sel.active.r); return true;
      case "sheetStart": setSel(single(0, 0)); return true;
      case "sheetEnd": {
        const { c1, r1 } = usedBounds(values);
        setSel(single(Math.max(0, c1), Math.max(0, r1)));
        return true;
      }
      case "nextSheet":
      case "prevSheet": {
        const vis = ctl.doc.sheets.filter((x) => !x.hidden);
        const i = vis.findIndex((x) => x.id === sheet.id);
        const t = vis[(i + (a === "nextSheet" ? 1 : -1) + vis.length) % vis.length];
        if (t) switchSheet(t.id);
        return true;
      }
      case "autoSum": {
        const res = cmd.autoSum(ctx, "SUM");
        if (res) startEdit(sel.active.c, sel.active.r, res.edit, "edit");
        return true;
      }
      case "showFormulas": setShowFormulas((v) => !v); return true;
      case "allFunctions": setPanel({ kind: "functions" }); return true;
      case "group": cmd.group(ctx); return true;
      case "ungroup": cmd.ungroup(ctx); return true;
      case "dropdown": {
        const val = validationAt(sheet, sel.active.c, sel.active.r);
        if (sheet.styles[activeRefNow()]?.remind && !ctl.readOnly) {
          openReminder(ctx);
          return true;
        }
        if (val?.rule.kind === "date" && val.rule.picker !== false && !ctl.readOnly) {
          setDatePick(sel.active);
          return true;
        }
        if (val?.rule.kind !== "list") return false;
        setPopup({ kind: "dropdown", c: sel.active.c, r: sel.active.r, anchor: cellAnchor(sel.active.c, sel.active.r) });
        return true;
      }
    }
    return false;
  };

  const openLink = (link: string) => {
    const match = readCellLink(link);
    if (!match) {
      const url = externalLink(link);
      if (!url) return toast(ui("链接已失效或地址格式不受支持"), "error");
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    const { target, position } = match;
    if (target && (target !== ctl.id || (position.version && position.version !== ctl.versionId))) {
      if (ctl.isPublic) return toast(ui("公开预览中不能打开其他工作簿或历史版本"), "info");
      return openWorkbook(target, undefined, position);
    }
    const dest = position.name ? localDestination(doc, link) : null;
    const s: Sheet | undefined = position.name ? dest?.sheet : position.sheet ? ctl.sheet(position.sheet) : sheet;
    if (!s || s.hidden) return toast(ui("找不到目标位置或工作表已隐藏"), "error");
    const comment = position.comment;
    const range = comment ? Object.keys(s.comments).find((ref) => s.comments[ref].id === comment) : dest?.range ?? position.range;
    if (comment && !range) return toast(ui("找不到该评论，可能已被删除"), "error");
    if (position.view && !s.filterViews.some((v) => v.id === position.view)) return toast(ui("找不到该筛选视图"), "error");
    if (range) {
      const b = parseSelectionAddress(range, s);
      if (!b || b.r1 >= s.rows || b.c1 >= s.cols) return toast(ui("引用的选区已超出工作表范围。"), "error");
      if (!goToArea(s, range)) return;
    } else if (s.id !== sheet.id) switchSheet(s.id);
    if (position.view) selectView(position.view);
    if (comment && range) setPanel({ kind: "comments", cell: range });
    if (!comment && panel?.kind === "link") setPanel(null);
  };

  const onCellKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing.current || e.nativeEvent.isComposing) return;
    const k = e.key;
    if (ctl.readOnly && e.currentTarget === barInput.current?.el()) {
      if (k === "Escape" || k === "Enter") focusGrid();
      return;
    }
    if (editing) {
      if (k === "Enter" && (e.altKey || (e.ctrlKey && isMac))) {
        // 单元格内换行
        e.preventDefault();
        const el = e.currentTarget;
        const pos = el.selectionStart;
        const text = editing.text.slice(0, pos) + "\n" + editing.text.slice(el.selectionEnd);
        setEditing({ ...editing, text, mode: "edit" });
        requestAnimationFrame(() => (editing.origin === "bar" ? barInput.current : cellInput.current)?.setCaret(pos + 1));
        return;
      }
      if (k === "Enter") {
        e.preventDefault();
        if (mod(e)) return commitEdit(null, true);
        return commitEdit({ dc: 0, dr: e.shiftKey ? -1 : 1 });
      }
      if (k === "Tab") {
        e.preventDefault();
        return commitEdit({ dc: e.shiftKey ? -1 : 1, dr: 0 });
      }
      if (k === "Escape") {
        e.preventDefault();
        return cancelEdit();
      }
      if (k === "F2") {
        e.preventDefault();
        setEditing({ ...editing, mode: editing.mode === "enter" ? "edit" : "enter" });
        return;
      }
      if (k === "F4" && editingFormula) {
        // 切换绝对/相对引用：A1 → $A$1 → A$1 → $A1 → A1
        e.preventDefault();
        const el = (editing.origin === "bar" ? barInput.current : cellInput.current)?.el();
        const pos = el?.selectionStart ?? editing.text.length;
        const tok = refsOf(editing.text).find((t) => pos >= t.start && pos <= t.end) ?? refsOf(editing.text).filter((t) => t.end <= pos).pop();
        if (!tok) return;
        const cyc = (part: string) => {
          const m = /^(\$?)([A-Za-z]+)(\$?)(\d+)$/.exec(part);
          if (!m) return part;
          const state = (m[1] ? 2 : 0) + (m[3] ? 1 : 0); // 0:A1 3:$A$1 1:A$1 2:$A1
          const next = { 0: 3, 3: 1, 1: 2, 2: 0 }[state as 0 | 1 | 2 | 3];
          return `${next & 2 ? "$" : ""}${m[2]}${next & 1 ? "$" : ""}${m[4]}`;
        };
        const raw = editing.text.slice(tok.start, tok.end);
        const bang = raw.lastIndexOf("!");
        const prefix = bang >= 0 ? raw.slice(0, bang + 1) : "";
        const body = raw.slice(prefix.length).split(":").map(cyc).join(":");
        const text = editing.text.slice(0, tok.start) + prefix + body + editing.text.slice(tok.end);
        setEditing({ ...editing, text });
        const caretPos = tok.start + prefix.length + body.length;
        if (pointRef.current?.start === tok.start) {
          pointRef.current.end = caretPos;
          pointRef.current.lock = { col: body.startsWith("$"), row: /\$\d/.test(body) };
        }
        setCaret(caretPos);
        requestAnimationFrame(() => (editing.origin === "bar" ? barInput.current : cellInput.current)?.setCaret(caretPos));
        return;
      }
      if (mod(e) && !e.altKey && ["b", "i", "u"].includes(k.toLowerCase())) {
        e.preventDefault();
        cmd.toggleStyle(ctx, k.toLowerCase() as "b" | "i" | "u");
        return;
      }
      if (mod(e) && e.shiftKey && k.toLowerCase() === "x") {
        e.preventDefault();
        cmd.toggleStyle(ctx, "s");
        return;
      }
      if (k.startsWith("Arrow") && (editing.mode === "enter" || pointRef.current) && (pointMode || !e.shiftKey)) {
        const d = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[k]!;
        if (pointMode) {
          // 引用的固定端与移动端分别记录，跨过起点或反向缩小范围时不丢失方向。
          e.preventDefault();
          const point = pointRef.current?.sheetId === sheet.id ? pointRef.current : null;
          const base = point?.focus ?? (editing.sheetId === sheet.id ? { c: editing.c, r: editing.r } : sel.active);
          const focus = mod(e) ? dataEdge(base.c, base.r, d[0], d[1]) : {
            c: d[0] ? layout.cols.nextVisible(base.c, d[0] > 0 ? 1 : -1) : base.c,
            r: d[1] ? layout.rows.nextVisible(base.r, d[1] > 0 ? 1 : -1) : base.r,
          };
          const origin = e.shiftKey ? point?.origin ?? base : focus;
          const range = {
            c0: Math.min(origin.c, focus.c), c1: Math.max(origin.c, focus.c),
            r0: Math.min(origin.r, focus.r), r1: Math.max(origin.r, focus.r),
          };
          onPickRef(range, pointRef.current ? "drag" : "start", false, { origin, focus });
          requestAnimationFrame(() => gridRef.current?.scrollToCell(focus.c, focus.r));
          return;
        }
        e.preventDefault();
        return commitEdit({ dc: d[0], dr: d[1] });
      }
      return;
    }

    // ---- 非编辑状态：快捷键与飞书帮助中心《在表格中使用快捷键》一致
    const ctrl = mod(e);
    const shift = e.shiftKey;
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    const action = matchShortcut(e);
    if (selectedImages.length) {
      // 隐藏输入框仍负责剪贴板事件，图片操作不能误写入被它遮住的单元格。
      if (ctrl && !e.altKey && !shift && k.toLowerCase() === "d") {
        handled();
        if (!ctl.readOnly && copyAllowed) duplicateObject("image", selectedObject!);
        return;
      }
      if (k === "Enter" || k === "F2" || k === " ") {
        handled();
        return pictures.viewFloating(selectedObject!);
      }
      if (k.startsWith("Arrow")) {
        handled();
        if (!ctl.readOnly) nudgeImages(k, shift ? 10 : 1);
        return;
      }
      if (action && !["find", "replace", "undo", "redo", "zoomIn", "zoomOut", "zoomReset", "shortcuts", "history", "commentsPanel",
        "sheetList", "newSheet", "nextSheet", "prevSheet", "showFormulas", "allFunctions", "print"].includes(action)) return handled();
      if (!ctrl && !e.altKey && k.length === 1) return handled();
    }
    if (action && runAction(action)) return handled();
    if (ctrl && k.startsWith("Arrow")) {
      handled();
      const d = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[k]!;
      return moveActive(d[0], d[1], shift, true);
    }
    if (ctrl || (e.altKey && !shift)) return;
    switch (k) {
      case " ":
        if (!shift && !e.altKey && validationAt(sheet, sel.active.c, sel.active.r)?.rule.kind === "checkbox") {
          handled();
          if (!e.repeat) cmd.toggleCheckbox(ctx, sel.active.c, sel.active.r, true);
        }
        return;
      case "ArrowUp":
        handled();
        return moveActive(0, -1, shift, false);
      case "ArrowDown":
        handled();
        return moveActive(0, 1, shift, false);
      case "ArrowLeft":
        handled();
        return moveActive(-1, 0, shift, false);
      case "ArrowRight":
        handled();
        return moveActive(1, 0, shift, false);
      case "Enter":
        handled();
        if (e.altKey) return startEdit(sel.active.c, sel.active.r);
        return moveAfterCommit(sel.active.c, sel.active.r, 0, shift ? -1 : 1);
      case "Tab":
        handled();
        return moveAfterCommit(sel.active.c, sel.active.r, shift ? -1 : 1, 0);
      case "F2":
        handled();
        return startEdit(sel.active.c, sel.active.r);
      case "Delete":
      case "Backspace":
        handled();
        if (ctl.readOnly) return;
        if (selectedObject) return removeObject(selectedObject);
        return cmd.clear(ctx, "content");
      case "Escape":
        handled();
        if (painter) setPainter(null);
        imageClip.clear();
        if (copyRange) {
          setCopyRange(null);
          clearInternalClip();
        }
        setSelectedObject(null);
        setHoverCard(null);
        return;
      case "Home":
        handled();
        return setSel(single(0, sel.active.r));
      case "End":
        handled();
        return setSel(single(Math.max(0, usedBounds(values).c1), sel.active.r));
      case "PageDown":
      case "PageUp": {
        handled();
        const r = gridRef.current?.pageRow(sel.active.r, k === "PageDown" ? 1 : -1) ?? sel.active.r;
        return setSel(single(sel.active.c, r));
      }
    }
  };

  const onCellChange = (text: string, pos: number) => {
    if (ctl.readOnly || (!editing && selectedImages.length)) return;
    if (!editing && sheet.styles[activeRefNow()]?.img) {
      if (text) toast(ui("请先将单元格图片转为浮动图片，或删除图片后再输入"), "info");
      return;
    }
    setCaret(pos);
    if (!editing) {
      if (!text) return;
      // 直接打字：进入输入模式，替换原内容
      const { c, r } = sel.active;
      const val = validationAt(sheet, c, r);
      if (val?.rule.kind === "list") {
        // 下拉单元格里直接打字：打开选项并按输入搜索（飞书「快速查找选项值」）
        cellInput.current?.el() && (cellInput.current.el()!.value = "");
        setPopup({ kind: "dropdown", c, r, anchor: cellAnchor(c, r), query: text });
        return;
      }
      setEditing({ c, r, text, mode: "enter", sheetId: sheet.id, selection: sel, origin: "cell", before: sheet, originalText: rawText(c, r) });
      setHoverCard(null);
      ctl.sendPresence({ sheet: sheet.id, sel: primary(sel), editing: true });
      return;
    }
    if (pointRef.current && (pos < pointRef.current.start || pos > pointRef.current.end + 1 || text.length !== editing.text.length)) pointRef.current = null;
    setEditing({ ...editing, text, runs: editing.runs?.length ? shiftRuns(editing.runs, editing.text, text) : editing.runs });
  };

  const finishImport = (call?: string) => {
    setImportSlot(null);
    if (!importSlot || !editing) return;
    const pos = call ? importSlot.start + call.length : importSlot.caret;
    if (call) onCellChange(editing.text.slice(0, importSlot.start) + call + editing.text.slice(importSlot.end), pos);
    const ref = editing.origin === "bar" ? barInput : cellInput;
    requestAnimationFrame(() => ref.current?.focus(pos));
  };

  const insertOperator = (operator: string) => {
    if (!editing || composing.current) return;
    const input = editing.origin === "bar" ? barInput : cellInput;
    const el = input.current?.el();
    if (!el) return;
    const pos = el.selectionStart + operator.length;
    onCellChange(editing.text.slice(0, el.selectionStart) + operator + editing.text.slice(el.selectionEnd), pos);
    setCaret(pos);
    requestAnimationFrame(() => input.current?.focus(pos));
  };

  // 全局快捷键（焦点不在格子里时）
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (imageExport || document.querySelector("dialog.ph-panel[open]")) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "p" && !e.isComposing) {
        e.preventDefault();
        if (!printing) openPrint();
        return;
      }
      if (printing) return;
      const t = e.target as HTMLElement;
      if (t.closest(".fx-input, .dialog-mask")) return;
      if (t.matches("input,textarea,select,[contenteditable]")) return;
      const act = matchShortcut(e);
      if (act && ["find", "replace", "undo", "redo", "zoomIn", "zoomOut", "zoomReset", "shortcuts", "history", "commentsPanel", "sheetList", "newSheet", "nextSheet", "prevSheet", "showFormulas", "allFunctions"].includes(act)) {
        e.preventDefault();
        runAction(act);
        return;
      }
      if (!ctl.readOnly && (e.key === "Delete" || e.key === "Backspace") && selectedObject) {
        e.preventDefault();
        removeObject(selectedObject);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  // ------------------------------------------------------------ 撤销

  const restoreEdit = (redo: boolean) => {
    if (editing) return;
    const entry = ctl.undo(redo);
    if (!entry) return;
    const target = ctl.sheet(entry.sheetId ?? sheet.id);
    const visible = target && !target.hidden ? target : ctl.doc.sheets.find((s) => !s.hidden);
    if (!visible) return;
    tabStart.current = null;
    if (visible.id !== sheet.id) switchSheet(visible.id);
    if (entry.selection && visible === target) setSel(entry.selection, { sheetId: visible.id });
    focusGrid();
  };
  const undo = () => restoreEdit(false);
  const redo = () => restoreEdit(true);

  // ------------------------------------------------------------ 填充、移动、行列

  const doFill = (src: Rect, target: Rect, mode: FillMode, prior?: Extract<PopupState, { kind: "fillOptions" }>) => {
    try {
      const { cells, styles, rules } = computeFill(prior?.initial ?? sheet, src, target, mode, prior?.hidden ?? layout.filterHidden, !!prior);
      if (!Object.keys(cells).length && !Object.keys(styles).length) return false;
      const ops: Op[] = prior ? prior.entry.undo.filter((op) => op.type === "restoreRules") : [];
      for (const change of rules ?? []) ops.push({ type: "validation", sheet: sheet.id, ...change });
      if (target.r1 >= sheet.rows || target.c1 >= sheet.cols) ops.push({ type: "grow", sheet: sheet.id, rows: target.r1 + 1, cols: target.c1 + 1 });
      ops.push({ type: "setCells", sheet: sheet.id, cells, styles, replaceStyles: true });
      if (!cmd.dispatch(ctx, ops, { label: ui("智能填充"), requireUnchanged: true })) return false;
      if (prior) ctl.combineEdits(prior.entry, { initial: prior.initial, ops });
      return true;
    } catch (e) {
      toast(e instanceof Error ? sheetError(e.message) : ui("无法填充"), "error");
      return false;
    }
  };

  const onFill = (src: Rect, target: Rect) => {
    const mode = defaultFillMode(sheet, src);
    const before = ctl.undoStack.at(-1);
    if (!doFill(src, target, mode)) return;
    const entry = ctl.undoStack.at(-1);
    const result = ctl.sheet(sheet.id);
    setSel({ ranges: [target], active: sel.active });
    if (entry && entry !== before && result) {
      setPopup({ kind: "fillOptions", src, target, mode, initial: sheet, result, hidden: layout.filterHidden, entry });
    }
  };

  const refillAs = (mode: FillMode) => {
    if (popup?.kind !== "fillOptions") return;
    setPopup(null);
    focusGrid();
    if (mode === popup.mode) return;
    if (popup.entry !== ctl.undoStack.at(-1) || popup.result !== ctl.sheet(sheet.id)) {
      toast(ui("内容已变化，请重新选择填充区域"), "info");
      return;
    }
    doFill(popup.src, popup.target, mode, popup);
  };

  const onMoveRange = async (from: Rect, toC: number, toR: number, copy: boolean) => {
    if (copy && !cmd.canCopy(ctl)) return toast(ui("表格创建者已关闭复制权限"), "error");
    const dest = movedBounds(from, toC, toR);
    if (dest.c1 >= MAX_COLS || dest.r1 >= MAX_ROWS) return toast(ui("目标区域超出工作表上限"), "error");
    let occupied = 0;
    const outside = (c: number, r: number) => copy || c < from.c0 || c > from.c1 || r < from.r0 || r > from.r1;
    eachPresent(sheet.cells, dest, (_ref: string, c: number, r: number) => {
      if (outside(c, r)) occupied++;
    });
    if (!copy) eachPresent(sheet.comments, dest, (ref: string, c: number, r: number) => {
      if (outside(c, r) && sheet.cells[ref] === undefined) occupied++;
    });
    const label = copy ? ui("复制单元格") : ui("移动单元格");
    if (occupied) {
      if (!await confirmDialog({ title: label, message: ui("目标区域 {0} 已有 {1} 个单元格包含内容，确定替换吗？", formatRange(dest), occupied), okText: ui("替换") })) return;
      const current = ctl.sheet(sheet.id);
      if (current?.cells !== sheet.cells || current.styles !== sheet.styles || current.comments !== sheet.comments || current.merges !== sheet.merges) {
        return toast(ui("数据已变化，请核对后重新拖动"), "info");
      }
    }
    const op = { type: "moveRange", sheet: sheet.id, from: formatRange(from), toCol: toC, toRow: toR, copy };
    if (cmd.dispatch(ctx, [op], { label, requireUnchanged: true })) {
      setSel({ ranges: [dest], active: { c: toC, r: toR } });
    }
  };

  const onMoveDims = (axis: "row" | "col", from: number, count: number, to: number) => {
    if (ctl.readOnly) return;
    const op = { type: "moveDimension", sheet: sheet.id, axis, from, count, to };
    let newStart: number;
    let nextFilter: Filter | null = null;
    let nextView: FilterView | null = null;
    try {
      const move = dimensionMove(op, axis === "row" ? sheet.rows : sheet.cols);
      if (!move) return;
      newStart = move.start;
      if (localFilter) nextFilter = moveFilter(localFilter, move);
      if (draftView) nextView = moveFilter(draftView, move);
    } catch (err: any) {
      return toast(err.message, "error");
    }
    if (cmd.dispatch(ctx, [op], { label: axis === "row" ? ui("移动行") : ui("移动列"), requireUnchanged: true })) {
      if (nextView) updateDraft(nextView);
      const filter = nextFilter;
      if (filter) setLocalFilters((old) => new Map(old).set(sheet.id, filter));
      setSel(
        axis === "row"
          ? { ranges: [{ c0: 0, r0: newStart, c1: sheet.cols - 1, r1: newStart + count - 1 }], active: { c: sel.active.c, r: newStart } }
          : { ranges: [{ c0: newStart, r0: 0, c1: newStart + count - 1, r1: sheet.rows - 1 }], active: { c: newStart, r: sel.active.r } },
      );
    }
  };

  const autofit = (axis: "row" | "col", indices: number[]) => {
    if (ctl.readOnly) return;
    const groups = layout.fitSizes(axis, indices);
    cmd.dispatch(ctx, groups.map((group) => ({ type: "resize", sheet: sheet.id, axis, ...group })));
  };

  // ------------------------------------------------------------ 浮动对象

  const removeObject = (id: string) => {
    const isChart = sheet.charts.some((c) => c.id === id);
    if (!isChart) { pictures.remove(imagesFor(id)); return; }
    cmd.dispatch(ctx, [{ type: "chart", sheet: sheet.id, action: "remove", id }]);
    setSelectedObject(null);
    if (panel?.kind === "chart" && panel.id === id) setPanel(null);
    focusGrid();
  };

  const duplicateObject = (type: "chart" | "image", id: string) => {
    const items = type === "chart" ? sheet.charts.filter((c) => c.id === id) : imagesFor(id);
    if (!items.length || !cmd.canCopy(ctl) || ctl.readOnly) return;
    const copies = items.map((item) => ({ ...item, id: uid(type === "chart" ? "c" : "i"), x: item.x + 20, y: item.y + 20 }));
    if (cmd.dispatch(ctx, copies.map((item) => ({ type, sheet: sheet.id, action: "add", item })),
      { label: ui("创建副本"), requireUnchanged: true })) selectObjects(copies.map((item) => item.id));
    focusGrid();
  };

  const nudgeImages = (key: string, step: number) => {
    const first = selectedImages[0];
    let dx = key === "ArrowRight" ? step : key === "ArrowLeft" ? -step : 0;
    let dy = key === "ArrowDown" ? step : key === "ArrowUp" ? -step : 0;
    for (const item of selectedImages) {
      dx = Math.max(dx, -item.x);
      dy = Math.max(dy, -item.y);
    }
    if (dx || dy) moveImage({ ...first, x: first.x + dx, y: first.y + dy }, selectedImages);
  };

  const moveImage = (img: Img, group?: Img[]) => {
    const start = sheet.images.find((i) => i.id === img.id);
    if (!start) return;
    if (group && group !== selectedImages && group.some((original) => !sheet.images.includes(original))) {
      return toast(ui("选中图片已变化，请重新拖动"), "info");
    }
    const dx = img.x - start.x, dy = img.y - start.y;
    const targets = group ? group.map(({ id, x, y }) => ({ id, x: Math.max(0, x + dx), y: Math.max(0, y + dy) }))
      : [{ id: img.id, x: img.x, y: img.y, w: img.w, h: img.h }];
    cmd.dispatch(ctx, targets.map((item) => ({ type: "image", sheet: sheet.id, action: "update", item })),
      { label: ui("调整图片"), requireUnchanged: true });
  };

  const insertChart = (type: Chart["type"] = "column") => {
    let b = cmd.clampToSheet(sheet, primary(sel));
    const create = (from: Sheet, range: string, region: Rect) => {
      const box = placeChart(gridRef.current!.chartViewport(!panel), layout.rangeRect(region), [...sheet.charts, ...sheet.images]);
      const id = uid("c");
      const source = suggestChartSource(range, type, from, ctx.layout.chartInput(from.id).values);
      const item: Chart = { id, type, range: source.range, title: "", ...box, options: { legend: "bottom", seriesInRows: source.seriesInRows },
        ...(from.id !== sheet.id ? { sourceSheet: from.id } : {}) };
      if (!cmd.dispatch(ctx, [{ type: "chart", sheet: sheet.id, action: "add", item }], { requireUnchanged: true })) return false;
      setSelectedObject(id);
      setPanel({ kind: "chart", id });
      return true;
    };
    if (sel.ranges.length === 1 && b.c0 === b.c1 && b.r0 === b.r1) {
      if (layout.isEmpty(b.c0, b.r0)) {
        const source = doc.sheets.find((s) => s.id !== sheet.id && !s.hidden && Object.keys(s.cells).length);
        if (!source) return toast(ui("请先选择要生成图表的数据"), "info");
        const range = chartSourceRange(ctl.valuesOf(source.id));
        showDialog((close) => <ChartRangeDialog ctx={ctx} initialSource={source.id} range={range} close={close}
          create={(s, selected) => create(s, selected, b)} />);
        return;
      }
      b = cmd.currentRegion(layout, b.c0, b.r0);
    }
    const range = sel.ranges.length > 1 ? cmd.selectedAreas(ctx) : formatRange(b);
    const parts = chartRanges(range, sheet);
    if (!parts) return toast(ui(RANGE_HINT), "error");
    const region = cmd.currentRegion(layout, b.c0, b.r0);
    create(sheet, range, {
      c0: Math.min(region.c0, ...parts.map((p) => p.c0)), r0: Math.min(region.r0, ...parts.map((p) => p.r0)),
      c1: Math.max(region.c1, ...parts.map((p) => p.c1)), r1: Math.max(region.r1, ...parts.map((p) => p.r1)),
    });
  };

  // 插入数据透视表：选数据源和放置位置（新工作表 / 现有工作表）
  const openPivotDialog = () => {
    let b = cmd.clampToSheet(sheet, primary(sel));
    if (b.c0 === b.c1 && b.r0 === b.r1) b = cmd.currentRegion(layout, b.c0, b.r0);
    if (!ctl.doc.sheets.some((s) => !s.hidden && !s.pivot)) return toast(ui("请先新建一张数据源工作表"), "info");
    showDialog((close) => <PivotDialog ctx={ctx} source={b} close={close} onDone={(sid, id) => {
      if (sid !== sheet.id) switchSheet(sid);
      const out = id && ctl.sheet(sid)?.pivots?.find((pv) => pv.id === id)?.out;
      if (out) {
        const { c0, r0 } = cmd.parseR(out);
        setSel(single(c0, r0), { sheetId: sid });
      }
      setPanel(id ? { kind: "pivot", id } : { kind: "pivot" });
    }} />);
  };

  const [filePreview, setFilePreview] = useState<{ file: FileRef; files: FileRef[] } | null>(null);
  const [datePick, setDatePick] = useState<{ c: number; r: number } | null>(null);
  useEffect(() => setDatePick(null), [sel.active.c, sel.active.r, sheet.id, !!editing, !!popup, cardView]);
  // 下拉列表「引用数据」：源数据变了，选项跟着变
  useEffect(() => {
    if (ctl.readOnly) return;
    // 筛选后的一条引用规则可能对应几万段，只读取一次来源，保留原来的覆盖顺序。
    const groups = new Map<string, { ranges: string[]; ids: string[]; rule: Extract<Validation["rule"], { kind: "list" }> }>();
    const keys = new WeakMap<Validation["rule"], string>();
    for (const v of sheet.validations) {
      const rule = v.rule;
      if (rule.kind !== "list" || !rule.source || lockedRects.some((rect) => intersects(rect, cmd.parseR(v.range)))) continue;
      const key = keys.get(rule) ?? listSignature(rule);
      keys.set(rule, key);
      const group = groups.get(key) ?? { ranges: [], ids: [], rule };
      group.ranges.push(v.range);
      group.ids.push(v.id);
      groups.set(key, group);
    }
    const ops = [];
    for (const { ranges, ids, rule } of groups.values()) {
      const resolved = validationSource(ctl.doc, sheet, rule.source);
      if (resolved && !ctl.sourceReady(resolved.target, resolved.bounds)) continue;
      const next = optionsFromSource(ctl, sheet, rule.source!, rule.options);
      if (JSON.stringify(next) !== JSON.stringify(rule.options)) {
        ops.push({ type: "validation", sheet: sheet.id, action: "update", ranges, ids, rule: { ...rule, options: next } });
      }
    }
    if (ops.length) cmd.dispatch(ctx, ops, { undoable: false, requireUnchanged: true });
  }, [ctl.doc.version, sheet.id, ctl.imports, ctl.network.revision]);
  useReminderNotice(ctl, (sid, cell) => {
    if (editing) return toast(ui("请先完成当前编辑，再查看提醒"), "info");
    const target = reminderTarget(ctx, sid, cell);
    if (!target || cardEditor.current?.commit() === false) return;
    if (cardView) setCardView(false);
    if (sid !== sheet.id) switchSheet(sid);
    setSel(single(target.col, target.row), { sheetId: sid });
  });
  useCommentNotice(ctl, (sid, cell, itemId) => {
    if (editing && !commitEdit(null)) return;
    if (sid !== sheet.id) switchSheet(sid);
    const b = cmd.parseR(cell);
    setSel(single(b.c0, b.r0), { sheetId: sid });
    setPanel({ kind: "comments", cell, itemId });
  });

  // ------------------------------------------------------------ 查找

  const openFind = (mode: "find" | "replace") => {
    if (cardEditor.current?.commit() === false) return;
    if (editing && !commitEdit(null)) return;
    if (cardView) setCardView(false);
    setFindOpen(mode);
    if (findOpen === mode) document.querySelector<HTMLInputElement>(".find-bar input")?.select();
  };

  const onFindResults = (result: FindResult, jump: boolean) => {
    setFind(result);
    const m = result.matches[result.index];
    if (!jump || !m) return;
    if (m.sheetId !== sheet.id) switchSheet(m.sheetId);
    setSel(single(m.c, m.r), { sheetId: m.sheetId });
  };

  // ------------------------------------------------------------ 渲染

  const editingHere = editing && editing.sheetId === sheet.id ? editing : null;
  const highlights: { rect: Rect; color: string; outline?: boolean }[] = editingFormula ? refHighlights(editing.text, sheet.name, editing.sheetId === sheet.id, names) :
    activeChart && !activeChart.sourceSheet && !editing ? (chartRanges(activeChart.range, sheet) ?? [])
      .filter((b) => b.r0 < sheet.rows && b.c0 < sheet.cols)
      .map((b) => ({ color: "#3370ff", rect: cmd.clampToSheet(sheet, b) })) : [];
  const activeRef = refName(sel.active.c, sel.active.r);
  const activeStyle = sheet.styles[activeRef] ?? {};
  const issue = formulaIssues.get(values)?.get(activeRef);
  const array = useMemo(() => arrayAt(activeRef, ctl.spillsFor(values),
    sheet.cells[activeRef] == null && values[activeRef] != null), [activeRef, ctl, sheet.cells, values]);
  const arrayChild = !!array && array.anchor !== activeRef;
  const blocked = issue?.at && issue.at !== activeRef ? parseRef(issue.at) : null;
  const singleCell = sel.ranges.length === 1 && primary(sel).c0 === primary(sel).c1 && primary(sel).r0 === primary(sel).r1;
  if (!selectedObject && !editing && singleCell) {
    if (blocked && issue?.at) {
      highlights.push({ rect: layout.mergeAt(blocked.col, blocked.row) ?? cmd.parseR(issue.at), color: "#f54a45" });
    } else if (array && !copyRange) {
      highlights.push({ rect: cmd.parseR(array.anchor + ":" + array.end), color: "#739bfe", outline: true });
    }
  }
  const cellPicture = activeStyle.img || imageAt(values, activeRef)?.src || "";
  const attachmentCell = attachmentHover.point ?? sel.active;
  const attachmentRef = refName(attachmentCell.c, attachmentCell.r);
  const files = sheet.styles[attachmentRef]?.files;
  const range = primary(sel);
  const merged = layout.mergeAt(sel.active.c, sel.active.r);
  const showFiles = Array.isArray(files) && files.length > 0 && (attachmentHover.point ||
    (sel.ranges.length === 1 && ((range.c0 === range.c1 && range.r0 === range.r1) ||
      (merged && range.c0 === merged.c0 && range.c1 === merged.c1 && range.r0 === merged.r0 && range.r1 === merged.r1))));
  const barText = editing ? editing.text : arrayChild ? String(values[activeRef] ?? "") : rawText(sel.active.c, sel.active.r);

  const statsSel = sel;
  const curMatch = find.index >= 0 ? find.matches[find.index] : null;
  const matchesHere = useMemo(() => find.matches.filter((m) => m.sheetId === sheet.id), [find.matches, sheet.id]);

  // Hand off a reference to saved cells only. Never send their contents to the parent.
  const canShare = !!bridge && !ctl.readOnly && cmd.canCopy(ctl);
  const ready = canShare && !editing && ctl.saveState === "saved" && sel.ranges.length <= 50;
  const selection = ready ? {
    kind: "range",
    ids: sel.ranges.map((r) => formatRange(cmd.clampToSheet(sheet, r))),
    sheetId: sheet.id,
    revision: ctl.base.version,
    summary: sheet.name,
  } : undefined;
  const context = { target: ctl.id, title: doc.title, page: sheet.name, selection };
  const contextKey = JSON.stringify(context);
  useEffect(() => {
    bridge?.reportContext(canShare ? context : {});
  }, [bridge, canShare, contextKey]);
  const askAgent = ready && bridge ? () => {
    if (ctl.saveState !== "saved" || ctl.base.version !== selection?.revision || !cmd.canCopy(ctl)) return;
    bridge.askAgent({ ...context, prompt: ui("请先核对工作表和版本，再分析所选区域。版本有变化时请先向我确认。") });
  } : undefined;

  const nameBox = (() => {
    const p = primary(sel);
    if (p.r0 === 0 && p.r1 >= sheet.rows - 1 && p.c0 === 0 && p.c1 >= sheet.cols - 1) return "全选";
    if (p.r0 === 0 && p.r1 >= sheet.rows - 1) return `${indexToCol(p.c0)}:${indexToCol(p.c1)}`;
    if (p.c0 === 0 && p.c1 >= sheet.cols - 1) return `${p.r0 + 1}:${p.r1 + 1}`;
    return p.c0 === p.c1 && p.r0 === p.r1 ? activeRef : `${formatRange(p)}`;
  })();

  const goToArea = (target: Sheet, range: string) => {
    const b = parseSelectionAddress(range, target);
    if (!b || target.hidden) {
      toast(target.hidden ? ui("请先取消隐藏来源工作表") : ui("名称引用的区域已失效，请在名称管理里重新指定"), "info");
      return false;
    }
    if (editing && !commitEdit(null)) return false;
    if (b.r1 >= target.rows || b.c1 >= target.cols) {
      if (!cmd.dispatch(ctx, [{ type: "grow", sheet: target.id, rows: b.r1 + 1, cols: b.c1 + 1 }], { undoable: false })) return false;
    }
    if (target.id !== sheet.id) switchSheet(target.id);
    tabStart.current = null;
    const anchor = b.c0 === b.c1 && b.r0 === b.r1 && (target.id === sheet.id
      ? layout.mergeAt(b.c0, b.r0) : mergeAt(target, b.c0, b.r0));
    setSel(anchor ? single(anchor.c0, anchor.r0) : { ranges: [b], active: { c: b.c0, r: b.r0 } }, { sheetId: target.id });
    return true;
  };
  const manageNames = (initial = "") => {
    if (ctl.readOnly || (editing && !commitEdit(null))) return;
    showDialog((close) => <NameManager ctx={ctx} initial={initial} selection={nameBox === "全选" ? formatRange(primary(sel)) : nameBox}
      navigate={goToArea} close={close} />);
  };

  const goToName = (text: string) => {
    const name = text.trim();
    if (parseSelectionAddress(name, sheet)) return goToArea(sheet, name);
    const result = findName(doc.sheets, sheet.id, name);
    if (result) return goToArea(result.sheet, result.item.range);
    const other = name.includes("!") && listSource(doc, sheet, name);
    if (other) return goToArea(other.target, formatRange(other.bounds));
    if (validRangeName(name) && !ctl.readOnly) return manageNames(name);
    toast(ui("请输入有效的位置或名称，例如 B2:D9、A:C、1:3 或 季度销量"), "error");
  };

  const editorBox = (geom: { cellRect: (c: number, r: number) => { x: number; y: number; w: number; h: number } }) => {
    const c = editingHere?.c ?? sel.active.c;
    const r = editingHere?.r ?? sel.active.r;
    const rect = geom.cellRect(c, r);
    const st = sheet.styles[refName(c, r)] ?? {};
    const visible = !!editingHere && editingHere.origin === "cell";
    return (
      <FormulaInput
        ref={cellInput}
        names={names}
        plainText={editingPlain}
        readOnly={ctl.readOnly}
        value={editingHere?.origin === "cell" ? editingHere.text : ""}
        runs={editingHere?.origin === "cell" ? editingHere.runs : undefined}
        onChange={onCellChange}
        onPickImport={ctl.readOnly ? undefined : setImportSlot}
        onKeyDown={onCellKeyDown}
        onCaret={setCaret}
        className={`cell-editor${visible ? " visible" : ""}`}
        font={fontOf(st, zoom, touch ? 16 : 0)}
        autoGrow
        showHints={visible}
        style={{
          left: rect.x - 1,
          top: rect.y - 1,
          minWidth: `min(${rect.w + 1}px, var(--fx-editor-width, 100vw))`,
          minHeight: `min(${rect.h + 1}px, var(--fx-editor-height, 100vh))`,
          maxWidth: `min(${Math.max(rect.w + 1, 600)}px, var(--fx-editor-width, 100vw))`,
          background: visible ? st.bg ?? "var(--surface)" : "transparent",
          color: st.fc ?? (st.bg ? "#1f2329" : undefined),
          textAlign: !visible ? undefined : (st.ha as any) ?? "left",
        }}
        onCompositionStart={() => {
          if (ctl.readOnly || (!editing && (activeStyle.img || selectedImages.length))) return;
          composing.current = true;
          composingFromGrid.current = !editing;
          if (!editing) {
            const { c: ac, r: ar } = sel.active;
            setEditing({ c: ac, r: ar, text: "", mode: "enter", sheetId: sheet.id, selection: sel, origin: "cell", before: sheet, originalText: rawText(ac, ar) });
          }
        }}
        onCompositionEnd={(text) => {
          composing.current = false;
          if (!composingFromGrid.current) return;
          composingFromGrid.current = false;
          const { c, r } = sel.active;
          const kind = validationAt(sheet, c, r)?.rule.kind;
          if (!text || kind === "list") {
            setEditing(null);
            if (text && kind === "list") setPopup({ kind: "dropdown", c, r, anchor: cellAnchor(c, r), query: text });
          }
        }}
        onCopy={(e) => doCopy(e, false)}
        onCut={(e) => doCopy(e, true)}
        onPaste={(e) => {
          if (editing) return;
          e.preventDefault();
          if (ctl.readOnly) return;
          const text = e.clipboardData.getData("text/plain");
          const html = e.clipboardData.getData("text/html");
          const files = [...e.clipboardData.files];
          if (files.length && !text) {
            if (selectedImages.length) {
              if (files.length === 1 && files[0].type.startsWith("image/")) void pictures.insertFile(files[0], sel.active, true);
              else toast(ui("请先选择粘贴位置"), "info");
              return;
            }
            if (files.length > 1 || !files[0].type.startsWith("image/") || activeStyle.files?.length) {
              uploads.current?.drop(files, sel.active);
              return;
            }
            // 粘贴图片：放进当前单元格（可在右键菜单里转成浮动图片）
            void pictures.insertFile(files[0], sel.active);
            return;
          }
          doPaste({ text, html });
        }}
      />
    );
  };

  const hoverInfo = hoverCard ? sheet.comments[refName(hoverCard.c, hoverCard.r)] : null;
  useEffect(() => {
    if (hoverCard && (hoverInfo?.id !== hoverCard.threadId || hoverInfo.resolved)) setHoverCard(null);
  }, [hoverCard, hoverInfo]);
  const formulaLink = !activeStyle.link && formulaLinks.get(values)?.get(activeRef);
  const activeLink = !editing && (activeStyle.link || formulaLink);
  const afterPaste = popup?.kind === "pasteOptions" && !popup.anchor && singleCell;
  const activeVal = validationAt(sheet, sel.active.c, sel.active.r) as Validation | null;
  const renderCalendar = (c: number, r: number, manual: boolean) => {
    const ref = refName(c, r);
    const value = sheet.cells[ref], nf = sheet.styles[ref]?.nf;
    const rule = validationAt(sheet, c, r)?.rule;
    const hasDate = isDateFormat(nf) && /[yd]/i.test((nf ?? "").replace(/"[^"]*"/g, ""));
    if (!manual && (!hasDate || rule?.kind === "date" && rule.picker === false)) return null;
    const close = () => {
      if (manual) setDatePick(null);
      else cancelEdit();
    };
    return (
      <DatePicker
        key={sheet.id + ref}
        value={typeof value === "number" ? value : null}
        rule={rule} anchor={cellAnchor(c, r)} manual={manual}
        onClose={close} onEscape={focusGrid}
        onReminder={value === undefined || typeof value === "number" && hasDate ? () => {
          close();
          openReminder({ ...ctx, sel: single(c, r) });
        } : undefined}
        onPick={(serial) => {
          const invalid = rule && !checkValidation(rule, serial);
          if (invalid && rule.strict) return toast(ui("日期不符合数据验证要求"), "error");
          if (!cmd.dispatch(ctx, [{ type: "setCells", sheet: sheet.id, cells: { [ref]: serial },
            styles: hasDate ? {} : { [ref]: { nf: "yyyy/mm/dd" } } }], { requireUnchanged: true })) return;
          if (invalid) toast(ui("所选日期不符合数据验证要求，已标红"), "info");
          setDatePick(null);
          setEditing(null);
          focusGrid();
        }}
      />
    );
  };
  const toggleCards = (open: boolean, c = sel.active.c, r = sel.active.r) => {
    if (cardEditor.current?.commit() === false) return;
    if (editing && !commitEdit(null)) return;
    setPopup(null);
    setFindOpen(null);
    setCardView(open);
    if (!open) requestAnimationFrame(() => {
      setSel(single(c, r));
      focusGrid();
    });
  };

  return (
    <div className={`editor${painter ? " painting" : ""}`} data-card-view={cardView || undefined}
      data-phone-tools={phone ? (cardView || phoneTool === "view" ? "view" : (phoneTool === "tools" || ctl.readOnly) ? "tools" : undefined) : undefined}
      data-editing={editing ? (editingFormula ? "formula" : "value") : undefined}
      onCopyCapture={checkCopy} onCutCapture={checkCopy}>
      <AttachmentUploads ctx={ctx} ref={uploads} />
      <TopBar showAgent={canShare} onAskAgent={askAgent} ctl={ctl} onBack={onBack}
        phone={phone ? { open: setPhoneTool, expanded: phoneTool === "tools" || phoneTool === "view", view: phoneTool === "view", card: !!cardView, editing: !!editing, tools: !ctl.readOnly && !cardView } : undefined}
        onOpenPanel={(k) => {
          if (k.kind === "history") return runAction("history");
          if (k.kind === "reminders") {
            if (cardEditor.current?.commit() === false || (editing && !commitEdit(null))) return;
            if (cardView) setCardView(false);
          }
          setPanel(k);
        }}
        onFind={() => openFind("find")} sheet={sheet} focusGrid={focusGrid} onPrint={openPrint} />
      {ctl.readOnly && !ctl.isPublic && <VersionBanner ctl={ctl} />}
      {printing && exportAllowed && (
        <PrintPreview ctx={ctx} condStyles={condStyles} onClose={() => { setPrinting(false); requestAnimationFrame(focusGrid); }} />
      )}
      {imageExport && imageExport.sheet === sheet.id && imageAllowed && (
        <ImageExport ctx={ctx} condStyles={condStyles} selection={imageExport.selection} chart={imageExport.chart}
          chartAction={imageExport.chartAction} onClose={() => { setImageExport(null); requestAnimationFrame(focusGrid); }} />
      )}
      <SheetTabs ctl={ctl} activeId={sheet.id} onSwitch={switchSheet} focusGrid={focusGrid} editingFormula={pointMode} />
      <Toolbar
        phone={phone && !cardView ? {
          tool: phoneTool, open: setPhoneTool, editing: !!editing, chart: !!activeChart,
          chartAction: () => activeChart ? setPanel({ kind: "chart", id: activeChart.id }) : insertChart(),
          keyboard: () => barInput.current?.focus(), keyboardDisabled: !!activeStyle.img || arrayChild,
        } : undefined}
        ctx={ctx}
        style={activeStyle}
        canUndo={ctl.canUndo}
        canRedo={ctl.canRedo}
        crosshair={crosshair.on}
        toggleCrosshair={() => setCrosshair({ ...crosshair, on: !crosshair.on })}
        undo={undo}
        redo={redo}
        painter={!!painter}
        startPainter={startPainter}
        insertChart={insertChart}
        insertImage={() => pictures.pick(true)}
        insertCellImage={() => pictures.pick(false)}
        insertAttachment={() => uploads.current?.pick()}
        insertReminder={() => openReminder(ctx)}
        activeView={activeView}
        runAction={(a) => runAction(a)}
        copySelection={() => copyViaMenu(false)}
        copyImage={() => copyAsImage(false)}
        exportImage={() => copyAsImage(true)}
        setView={selectView}
        startView={(view) => {
          selectView(null);
          setDraft({ sheetId: sheet.id, view });
        }}
        insertPivot={openPivotDialog}
        manageNames={() => manageNames()}
        openPanel={(k) => setPanel(k)}
        autoSum={(fn) => {
          const res = cmd.autoSum(ctx, fn);
          if (res) startEdit(sel.active.c, sel.active.r, res.edit, "edit");
        }}
        openFind={() => openFind("find")}
        focusGrid={focusGrid}
        zoom={zoom}
        setZoom={setZoom}
      />
      <div className="formula-bar">
        <NameBox value={nameBox === "全选" ? ui("全选") : nameBox}
          onGo={(value) => goToName(nameBox === "全选" && value === ui("全选") ? nameBox : value)}
          onClose={focusGrid} />
        <span className="fx-sep" />
        {!editing && !!ctl.network.refs.length && <NetworkButton ctx={ctx} showAll={() => setPanel({ kind: "network" })} />}
        <span className="fx-label">
          {phone ? <PhoneIcons.fx size={20} /> : <I.fx size={15} />}
        </span>
        <FormulaInput
          ref={barInput}
          names={names}
          plainText={editing ? editingPlain : activeStyle.nf === "@" || activeStyle.quotePrefix}
          readOnly={ctl.readOnly || (!editing && (!!activeStyle.img || arrayChild))}
          className="bar-input"
          value={barText}
          showHints={editing?.origin === "bar"}
          onFocus={() => {
            if (!editing && arrayChild) return;
            if (!editing) startEdit(sel.active.c, sel.active.r, undefined, "edit", "bar");
            else if (editing.origin !== "bar") setEditing({ ...editing, origin: "bar", mode: "edit" });
          }}
          onChange={onCellChange}
          onPickImport={ctl.readOnly ? undefined : setImportSlot}
          onCaret={setCaret}
          onKeyDown={onCellKeyDown}
          font="var(--formula-font, 13px/19px PingFang SC, -apple-system, sans-serif)"
          hintPlacement="below"
          singleLine
        />
        {!editing && !selectedObject && !cardView && (
          <button className="selection-menu" aria-haspopup="menu" aria-label={ui("选区操作")}
            aria-expanded={popup?.kind === "context"}
            onClick={(e) => {
              const range = primary(sel);
              const rows = range.c0 === 0 && range.c1 >= sheet.cols - 1;
              const type = isFullCols() ? "col" : rows && (range.r0 > 0 || range.r1 < sheet.rows - 1) ? "row" : "cell";
              const rect = e.currentTarget.getBoundingClientRect();
              setPopup({ kind: "context", type, x: rect.right, y: rect.bottom });
            }}>
            {phone ? <I.chevronDown size={17} /> : <>{ui("选区")}<I.caret size={12} /></>}
          </button>
        )}
        {!editing && !selectedObject && array && (
          <button className="array-origin" onMouseDown={(e) => e.preventDefault()}
            title={arrayChild ? ui("定位到数组公式 {0}", array.anchor) : ui("选择整个数组")}
            onClick={() => {
              goToName(arrayChild ? array.anchor : array.anchor + ":" + array.end);
              focusGrid();
            }}>
            {arrayChild ? ui("来自 {0}", array.anchor) : ui("数组 {0}:{1}", array.anchor, array.end)}
          </button>
        )}
        {editing && (
          <div className="touch-edit-actions" onMouseDown={(e) => e.preventDefault()}>
            <button className="icon-btn" aria-label={ui("取消编辑")} onClick={cancelEdit}><I.close size={17} /></button>
            <button className="icon-btn" aria-label={ui("完成编辑")} onClick={() => commitEdit(null)}><I.check size={18} /></button>
          </div>
        )}
      </div>
      <div className="workspace">
        <div
          className="grid-area"
          onMouseDown={() => setSelectedObject(null)}
          onDragOver={(e) => {
            if ([...e.dataTransfer.items].some((it) => it.kind === "file")) e.preventDefault();
          }}
          onDrop={(e) => {
            const files = [...e.dataTransfer.files];
            if (!files.length) return;
            e.preventDefault();
            if (ctl.readOnly || !gridRef.current || (editing && !commitEdit(null))) return;
            const root = gridRef.current.rootRect();
            const hit = gridRef.current.cellAt(e.clientX - root.left, e.clientY - root.top);
            const merge = layout.mergeAt(hit.c, hit.r);
            const c = merge?.c0 ?? hit.c, r = merge?.r0 ?? hit.r;
            if (c < 0 || r < 0) return;
            setSel(single(c, r));
            if (files.length === 1 && files[0].type.startsWith("image/") && !sheet.styles[refName(c, r)]?.files?.length) {
              void pictures.insertFile(files[0], { c, r });
            } else uploads.current?.drop(files, { c, r });
          }}
        >
          {privateFilter && (
            <div className="view-bar private-filter">
              <I.eye size={14} />
              <span>{ui("筛选结果仅我可见")}</span>
              <span className="view-hint">{ctl.isPublic ? ui("刷新后恢复原样") : ctl.readOnly ? ui("刷新后恢复版本原貌") : ui("刷新后恢复共享筛选")}</span>
              <span className="tb-flex" />
              <button className="view-btn" onClick={() => setPrivateFilter(null)}>{ui("退出临时筛选")}</button>
            </div>
          )}
          {activeView && <FilterViewBar
            key={activeView.id}
            view={activeView} ctx={ctx} onClose={() => selectView(null)}
            updateDraft={draftView ? updateDraft : undefined}
            onSave={(view) => {
              if (!cmd.dispatch(ctx, [{ type: "filterView", sheet: sheet.id, action: "add", view }], { label: ui("保存筛选视图") })) return;
              selectView(view.id);
              toast(ui("已保存筛选视图，后续调整会自动保存"));
            }}
          />}
          {findOpen && (
            <FindBar
              localFilters={localFilters}
              mode={findOpen}
              setMode={setFindOpen}
              onClose={() => {
                setFindOpen(null);
                setFind({ matches: [], index: -1 });
                focusGrid();
              }}
              ctx={ctx}
              onResults={onFindResults}
            />
          )}
          {cardView ? (
            <CardView key={sheet.id} ref={cardEditor} ctx={ctx} onOpenCell={(c, r) => toggleCards(false, c, r)}
              onDropdown={(c, r, anchor) => setPopup({ kind: "dropdown", c, r, anchor })} />
          ) : (
          <Grid
            ref={gridRef}
            sheet={sheet}
            layout={layout}
            sel={sel}
            zoom={zoom}
            condStyles={condStyles}
            highlights={highlights}
            copyRange={copyRange && copyRange.sheetId === sheet.id ? copyRange.rect : null}
            presence={ctl.presence}
            findMatches={matchesHere}
            findCurrent={curMatch && curMatch.sheetId === sheet.id ? curMatch : null}
            editing={editingHere && editingHere.origin === "cell" ? editingHere : null}
            pointMode={pointMode}
            values={values}
            selectedObject={selectedObject}
            crosshair={crosshair.on ? crosshair.color : null}
            readOnly={ctl.readOnly}
            locked={protectionAreas}
            duplicates={panel?.kind === "dedupe" ? duplicates : null}
            onSelect={onSelect}
            onPickRef={onPickRef}
            onEdit={(c, r) => {
              if (!ctl.isPublic && pivotValueAt(sheet, c, r)) setPivotDetail({ sheet: sheet.id, c, r });
              else if (!renamePivotAt(ctx, c, r)) startEdit(c, r);
            }}
            onContextMenu={(type, x, y) => {
              if (editing && !commitEdit(null)) return;
              setPopup({ kind: "context", type, x, y });
            }}
            onFilterButton={(col, anchor) => {
              if (editing && !commitEdit(null)) return;
              if (layout.filterBounds) setSel(single(col, layout.filterBounds.r0), { scroll: false });
              setPopup({ kind: "filter", col, anchor });
            }}
            onPivotButton={(c, r, anchor) => {
              if (editing && !commitEdit(null)) return;
              setSel(single(c, r), { scroll: false });
              setPopup({ kind: "pivotField", ref: refName(c, r), anchor });
            }}
            onDropdown={(c, r, anchor) => setPopup({ kind: "dropdown", c, r, anchor })}
            onToggleCheckbox={toggleCheckbox}
            onFill={onFill}
            onMoveRange={onMoveRange}
            onResize={(axis, indices, size) => cmd.dispatch(ctx, [{ type: "resize", sheet: sheet.id, axis, indices, size }])}
            onAutofit={autofit}
            onMoveDims={onMoveDims}
            onFilePreview={painter ? undefined : (file) => setFilePreview({ file, files: activeStyle.files ?? [file] })}
            onHoverCell={(c, r, rect) => {
              if (c >= 0 && !editing && sheet.styles[refName(c, r)]?.files?.length) attachmentHover.visit(c, r);
              else attachmentHover.leave();
              if (hoverCard?.pinned || panel?.kind === "comments" || editing) return;
              keepComment();
              const th = c < 0 ? undefined : sheet.comments[refName(c, r)];
              if (th && !th.resolved) setHoverCard({ c, r, threadId: th.id, anchor: rect });
              else if (hoverCard) {
                // 给指针留出跨过单元格和卡片之间空隙的时间，不能覆盖正在输入的回复。
                leaveComment.current = window.setTimeout(() => setHoverCard((cur) => cur === hoverCard ? null : cur), 320);
              }
            }}
            onZoom={setZoom}
            onUnhide={(axis, indices) => {
              // 折叠的分组用分组按钮展开；这里只取消手动隐藏
              const hiddenList = axis === "row" ? sheet.hiddenRows : sheet.hiddenCols;
              const idx = indices.filter((i) => hiddenList.includes(i));
              if (idx.length) cmd.dispatch(ctx, [{ type: "unhide", sheet: sheet.id, axis, indices: idx }]);
            }}
            onGroupToggle={(axis, g, level) =>
              !ctl.readOnly && cmd.dispatch(ctx, [g ? { type: "groupToggle", sheet: sheet.id, axis, start: g.start, end: g.end } : { type: "groupToggle", sheet: sheet.id, axis, level }])
            }
            onAddRows={(n) => {
              if (cmd.dispatch(ctx, [{ type: "grow", sheet: sheet.id, rows: sheet.rows + n }])) toast(ui("已添加 {0} 行", n));
            }}
            onChartChange={({ id, x, y, w, h }) => cmd.dispatch(ctx, [{ type: "chart", sheet: sheet.id, action: "update", item: { id, x, y, w, h } }])}
            onImageChange={moveImage}
            imageIds={imageIds}
            cutImages={imageClip.cut}
            onImagePreview={pictures.viewFloating}
            onImageConvert={(id) => pictures.toCells(imagesFor(id))}
            onImageSelect={(id, additive) => {
              if (editing && !commitEdit(null)) return;
              if (additive) selectObjects(imageIds.has(id) ? [...imageIds].filter((i) => i !== id) : [...imageIds, id]);
              else if (!imageIds.has(id)) setSelectedObject(id);
              focusGrid();
            }}
            onChartSelect={(id, kind, edit) => {
              if (editing && !commitEdit(null)) return;
              setSelectedObject(id);
              if (id && kind === "chart" && !ctl.readOnly && (edit || panel?.kind === "chart")) setPanel({ kind: "chart", id });
            }}
            onChartMenu={(id, type, x, y) => {
              if (ctl.readOnly) {
                if (type === "image") pictures.viewFloating(id);
                return;
              }
              setPopup({ kind: "object", id, type, x, y });
            }}
          >
            {(geom) => (
              <>
                {editorBox(geom)}
                {!editing && !popup && !selectedObject && !ctl.readOnly && activeStyle.img && (() => {
                  const b = geom.cellRect(sel.active.c, sel.active.r);
                  if (!b.w || !b.h || b.x + b.w < ROW_HEADER_W || b.y + b.h < COL_HEADER_H || b.x >= geom.size.w || b.y >= geom.size.h) return null;
                  const left = b.x + b.w + 30 <= geom.size.w ? b.x + b.w + 5 : b.x + b.w - 29;
                  return <button className="picture-to-float" aria-label={ui("转为浮动图片")} data-tip={ui("转为浮动图片")}
                    style={{ left: Math.max(ROW_HEADER_W, Math.min(geom.size.w - 27, left)), top: Math.max(COL_HEADER_H, Math.min(b.y, geom.size.h - 26)) }}
                    onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                    onClick={() => pictures.toFloating()}><I.image size={14} /></button>;
                })()}
                {(popup?.kind === "fillOptions" || popup?.kind === "pasteOptions") && !editing && popup.result === ctl.sheet(sheet.id) && (() => {
                  const b = popup.target;
                  const title = popup.kind === "fillOptions" ? ui("自动填充选项") : ui("选择性粘贴");
                  const corner = geom.cellRect(b.c1, b.r1);
                  if (!corner.w || !corner.h || corner.x + corner.w < ROW_HEADER_W || corner.y + corner.h < COL_HEADER_H) return null;
                  return <button className="icon-btn fill-trigger" aria-label={title} data-tip={title}
                    aria-haspopup="menu" aria-expanded={!!popup.anchor}
                    style={{ left: corner.x + corner.w + 4, top: corner.y + corner.h + 4 }}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => setPopup({ ...popup, anchor: popup.anchor ? undefined : e.currentTarget })}>
                    <I.paste size={15} /><I.chevronDown size={12} />
                  </button>;
                })()}
                {imageAllowed && !editing && !popup && copyRange?.sheetId === sheet.id && !getInternalClip()?.cut && (() => {
                  const b = copyRange.rect;
                  const p = primary(sel);
                  if (p.r0 !== b.r0 || p.c0 !== b.c0 || p.r1 !== b.r1 || p.c1 !== b.c1 || sel.ranges.length > 1) return null;
                  const corner = geom.cellRect(b.c1, b.r1);
                  if (!corner.w || !corner.h || corner.x + corner.w < ROW_HEADER_W || corner.y + corner.h < COL_HEADER_H) return null;
                  return <button className="icon-btn copy-picture" aria-label={ui("复制为图片")} data-tip={ui("复制为图片")}
                    style={{ left: corner.x + corner.w + 4, top: corner.y + corner.h + 4 }}
                    onMouseDown={(e) => e.preventDefault()} onClick={() => copyAsImage()}>
                    <I.image />
                  </button>;
                })()}
                {!editing && !popup && !datePick && !activeLink && !selectedObject && singleCell && issue && !activeStyle.files?.length && (
                  <FormulaHint key={[sheet.id, activeRef, issue.code, issue.at, sheet.cells[activeRef]].join("/")}
                    issue={issue} size={geom.size} rect={geom.cellRect(sel.active.c, sel.active.r)}
                    avoid={blocked ? geom.cellRect(blocked.col, blocked.row) : undefined}
                    focusGrid={focusGrid} locate={(target) => {
                      goToName(target);
                      if (blocked && (!layout.rows.sizes[blocked.row] || !layout.cols.sizes[blocked.col])) {
                        toast(ui("{0} 所在的行或列已隐藏，请先取消隐藏或调整筛选", target), "info");
                      }
                      focusGrid();
                    }}
                    edit={ctl.readOnly ? undefined : () => startEdit(sel.active.c, sel.active.r)} />
                )}
                {!editing && !popup && !datePick && !activeLink && !issue && activeVal && !activeStyle.files?.length && (
                  <ValidationHint key={sheet.id + activeRef} ctx={ctx} rule={activeVal.rule} value={values[activeRef]}
                    size={geom.size} rect={geom.cellRect(sel.active.c, sel.active.r)}
                    corner={geom.cellRect(Math.min(sheet.cols - 1, primary(sel).c1), Math.min(sheet.rows - 1, primary(sel).r1))} />
                )}
                {!ctl.readOnly && !editing && !popup && !sheet.styles[activeRef]?.remind && activeVal?.rule.kind === "date" && activeVal.rule.picker !== false && (() => {
                  const rc = geom.cellRect(sel.active.c, sel.active.r);
                  const opened = datePick && datePick.c === sel.active.c && datePick.r === sel.active.r;
                  return (
                    <>
                      <button className="cal-btn" style={{ left: rc.x + rc.w - 23, top: rc.y + (rc.h - 20) / 2 }}
                        onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                        onClick={() => setDatePick(opened ? null : sel.active)}
                        aria-expanded={!!opened} aria-haspopup="dialog" aria-label={ui("选择日期")}>
                        <I.calendar size={14} />
                      </button>
                      {opened && renderCalendar(sel.active.c, sel.active.r, true)}
                    </>
                  );
                })()}
                {!editing && !popup && !selectedObject && !hoverCard && showFiles && (
                  <AttachmentCard key={sheet.id + attachmentRef} point={attachmentCell} ctx={ctx} files={files}
                    rect={geom.cellRect(attachmentCell.c, attachmentCell.r)} size={geom.size}
                    onEnter={attachmentHover.keep} onLeave={attachmentHover.leave}
                    onPreview={(file) => setFilePreview({ file, files })} onAdd={() => uploads.current?.pick(attachmentCell)} />
                )}
                {editingHere && editingHere.origin === "cell" && !editingHere.text.startsWith("=") && renderCalendar(editingHere.c, editingHere.r, false)}
                {activeLink && (!popup || afterPaste) && <LinkCard
                  url={activeLink} ctl={ctl} rect={geom.cellRect(sel.active.c, sel.active.r)}
                  formula={!!formulaLink} afterPaste={afterPaste}
                  onOpen={() => { setPopup(null); openLink(activeLink); }}
                  onEdit={() => {
                    setPopup(null);
                    if (!formulaLink) return setPanel({ kind: "link" });
                    if (arrayChild) goToName(array.anchor);
                    const origin = arrayChild ? cmd.parseR(array.anchor) : { c0: sel.active.c, r0: sel.active.r };
                    startEdit(origin.c0, origin.r0);
                  }}
                  onRemove={() => {
                    setPopup(null);
                    cmd.dispatch(ctx, [{ type: "setStyle", range: activeRef, sheet: sheet.id, patch: { link: null } }],
                      { label: ui("移除链接"), requireUnchanged: true });
                  }}
                />}
              </>
            )}
          </Grid>
          )}
        </div>
        {panel && (
          <SidePanel
            panel={panel}
            setDuplicates={setDuplicates}
            showProtection={showProtection}
            setShowProtection={setShowProtection}
            setPanel={setPanel}
            ctx={ctx}
            ctl={ctl}
            focusGrid={focusGrid}
            selectedObject={selectedObject}
            onInsertFunction={(name) => startEdit(sel.active.c, sel.active.r, `=${name}(`, "edit")}
            onSelectCell={(sheetId, c, r) => {
              if (sheetId !== sheet.id) switchSheet(sheetId);
              setSel(single(c, r), { sheetId });
              if (panel.kind === "localRecords" && window.matchMedia("(max-width: 640px)").matches) setPanel(null);
            }}
          />
        )}
      </div>
      <div className="bottom-bar">
        <StatusBar sheet={sheet} sel={statsSel} values={values} layout={layout} zoom={zoom} setZoom={setZoom} crosshair={crosshair} setCrosshair={setCrosshair} cardView={cardView} setCardView={toggleCards}
          toggleGridlines={ctl.readOnly ? undefined : () => cmd.dispatch(ctx, [{ type: "sheetProps", sheet: sheet.id, props: { gridlines: sheet.gridlines === false } }])} />
      </div>
      {phone && editing && <PhoneFormulaKeys onKey={insertOperator} />}

      {/* 弹出层 */}
      {inputConflict && editing && <InputConflict before={editing.before} latest={ctl.sheet(editing.sheetId)}
        cell={refName(editing.c, editing.r)} text={editing.text} copy={copyAllowed}
        onContinue={() => {
          setInputConflict(false);
          const input = editing.origin === "bar" ? barInput : cellInput;
          requestAnimationFrame(() => input.current?.focus(caret));
        }}
        onDiscard={() => { setInputConflict(false); cancelEdit(); }}
        onReplace={(reviewed) => {
          setInputConflict(false);
          if (!commitEdit(null, false, reviewed)) requestAnimationFrame(() => cellInput.current?.focus(caret));
        }}
      />}
      {importSlot && editing && <ImportRangePicker current={ctl.id} onClose={() => finishImport()} onPick={finishImport} />}
      {pivotDetail && <PivotDetails ctx={ctx} target={pivotDetail}
        close={() => { setPivotDetail(null); focusGrid(); }}
        jump={(sheetId, c, r) => {
          setPivotDetail(null);
          setPanel(null);
          if (sheetId !== sheet.id) switchSheet(sheetId);
          setSel(single(c, r), { sheetId });
          focusGrid();
        }} />}
      {popup?.kind === "context" && (
        <CellContextMenu
          type={popup.type}
          x={popup.x}
          y={popup.y}
          ctx={ctx}
          onClose={() => {
            setPopup(null);
            focusGrid();
          }}
          copy={copyViaMenu}
          copyImage={() => copyAsImage(false)}
          copyLink={copySelectionLink}
          viewDetails={() => setPivotDetail({ sheet: sheet.id, ...sel.active })}
          cellImage={{
            toFloating: pictures.toFloating, view: () => pictures.viewCell(), remove: () => pictures.erase(sel.active),
            download: () => void downloadPicture(ctl, cellPicture), copy: () => void copyPicture(ctl, cellPicture),
          }}
          paste={pasteFromClipboard}
          openPanel={(k) => setPanel(k)}
          insertChart={() => insertChart()}
          autofit={autofit}
          startEdit={() => startEdit(sel.active.c, sel.active.r)}
        />
      )}
      {popup?.kind === "pivotField" && layout.pivotHeaders.has(popup.ref) && (
        <PivotMenu ctx={ctx} header={layout.pivotHeaders.get(popup.ref)!} anchor={popup.anchor}
          onClose={() => { setPopup(null); focusGrid(); }} />
      )}
      {popup?.kind === "filter" && layout.filter && (
        <FilterMenu
          key={JSON.stringify([sheet.id, activeView?.id, layout.filter.range, popup.col])}
          filter={layout.filter}
          privateMode={!!privateFilter}
          draft={!!draftView}
          onPrivateFilter={setPrivateFilter}
          anchor={popup.anchor}
          col={popup.col}
          ctx={ctx}
          view={activeView}
          onClose={() => {
            setPopup(null);
            focusGrid();
          }}
        />
      )}
      {popup?.kind === "dropdown" && (
        <DropdownPicker
          anchor={popup.anchor}
          c={popup.c}
          r={popup.r}
          ctx={ctx}
          onClose={() => {
            setPopup(null);
            focusGrid();
          }}
          initialQuery={popup.query}
          onEditOptions={() => {
            setPopup(null);
            setPanel({ kind: "validation" });
          }}
        />
      )}
      {!ctl.readOnly && popup?.kind === "object" && (
        <ObjectMenu
          x={popup.x}
          y={popup.y}
          type={popup.type}
          onClose={() => setPopup(null)}
          onEdit={() => setPanel({ kind: "chart", id: popup.id })}
          onDelete={() => removeObject(popup.id)}
          count={imagesFor(popup.id).length}
          onToCell={popup.type === "image" ? () => pictures.toCells(imagesFor(popup.id)) : undefined}
          onAllToCell={popup.type === "image" ? () => pictures.toCells(sheet.images) : undefined}
          onClipboard={copyAllowed && popup.type === "image" ? imageClip.viaMenu : undefined}
          onDownload={popup.type === "chart" ? imageAllowed ? () => exportChart(popup.id, "save") : undefined
            : exportAllowed ? () => void downloadPicture(ctl, sheet.images.find((x) => x.id === popup.id)?.src ?? "") : undefined}
          onCopyImage={!imageAllowed ? undefined : popup.type === "chart" ? () => exportChart(popup.id, "copy") :
            () => void copyPicture(ctl, sheet.images.find((x) => x.id === popup.id)?.src ?? "")}
          onView={popup.type === "image" ? () => pictures.viewFloating(popup.id) : undefined}
          onCopy={copyAllowed ? () => duplicateObject(popup.type, popup.id) : undefined}
        />
      )}
      {popup?.kind === "pasteOptions" && popup.anchor && (
        <Popover anchor={popup.anchor} onClose={() => setPopup(null)} className="paste-options">
          <Menu onClose={() => setPopup(null)} items={[
            { label: ui("仅粘贴值"), onClick: () => doPaste(popup.data, "values", false, popup) },
            { label: ui("仅粘贴格式"), onClick: () => doPaste(popup.data, "formats", false, popup) },
            { label: ui("仅粘贴公式"), onClick: () => doPaste(popup.data, "formulas", false, popup) },
            ...(popup.clipId ? [
              { label: ui("仅粘贴数据验证"), onClick: () => doPaste(popup.data, "validation", false, popup) },
              { label: ui("将行与列转置"), onClick: () => doPaste(popup.data, "all", true, popup) },
            ] : []),
            ...(popup.split ? ["-" as const, { label: ui("分列"), icon: <I.split />, onClick: () => setPanel({ kind: "split" }) }] : []),
          ]} />
        </Popover>
      )}
      {popup?.kind === "fillOptions" && popup.anchor && (
        <Popover anchor={popup.anchor} onClose={() => setPopup(null)} onEscape={focusGrid} className="fill-options">
          <Menu radioLabel={ui("自动填充选项")} onClose={() => setPopup(null)}
            items={fillModes(popup.initial, popup.src, popup.hidden).map(([m, label]) => ({
              label: ui(label), checked: popup.mode === m, onClick: () => refillAs(m),
            }))} />
        </Popover>
      )}
      {hoverCard && hoverInfo && hoverInfo.id === hoverCard.threadId && !hoverInfo.resolved && !popup && (
        <CommentCard key={sheet.id + ":" + hoverInfo.id}
          anchor={hoverCard.anchor}
          thread={hoverInfo}
          cellRef={refName(hoverCard.c, hoverCard.r)}
          ctx={ctx}
          onEnter={keepComment}
          onPin={() => {
            setSel(single(hoverCard.c, hoverCard.r), { scroll: false });
            setHoverCard({ ...hoverCard, pinned: true });
          }}
          onClose={() => setHoverCard(null)}
          onOpenPanel={() => {
            setPanel({ kind: "comments", cell: refName(hoverCard.c, hoverCard.r) });
            setHoverCard(null);
          }}
          pinned={!!hoverCard.pinned}
        />
      )}
      {filePreview && <FilePreview ctl={ctl} {...filePreview} onClose={() => setFilePreview(null)} />}
      {pictures.overlay}
    </div>
  );
}

function NameBox({ value, onGo, onClose }: { value: string; onGo: (t: string) => void; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      className="name-box"
      enterKeyHint="go"
      autoCorrect="off"
      style={{ width: Math.max(64, Math.min(184, (text ?? value).length * 8 + 22)) }}
      title={text ?? value}
      value={text ?? value}
      onFocus={(e) => {
        setText(value);
        const input = e.currentTarget;
        requestAnimationFrame(() => { if (input === document.activeElement) input.select(); });
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => setText(null)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          onGo(text ?? value);
          e.currentTarget.blur();
          onClose();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.currentTarget.blur();
          onClose();
        }
      }}
      aria-label={ui("名称框")}
      aria-description={ui("输入单元格位置或已定义名称定位，输入新名称可定义当前选区")}
    />
  );
}
