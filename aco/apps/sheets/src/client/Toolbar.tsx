import { ui } from "./i18n";
import React, { useEffect, useRef, useState } from "react";
import { downloadItems } from "./downloadMenu";
import { NUMBER_FORMATS } from "../shared/format.js";
import * as cmd from "./commands";
import type { Ctx } from "./commands";
import { I } from "./icons";
import type { Chart, FilterView, Style } from "./types";
import { uid, validationAreas } from "../shared/model.js";
import { Action, shortcutLabel } from "./shortcuts";
import { ColorPicker, Menu, MenuItem, Popover, toast } from "./ui";
import type { PanelKind } from "./Panels";
import { CHART_TYPES } from "./Chart";
import { FUNCS } from "./FormulaInput";
import { FUNCTION_CATEGORIES } from "../shared/formula.js";
import { useCompactControls } from "./theme";
import { PhoneTools, type PhoneActions } from "./PhoneTools";

export type ToolbarProps = {
  phone?: PhoneActions;
  ctx: Ctx;
  style: Style;
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
  painter: boolean;
  startPainter: (sticky: boolean) => void;
  insertChart: (type?: Chart["type"]) => void;
  insertImage: () => void;
  insertCellImage: () => void;
  insertAttachment: () => void;
  insertReminder: () => void;
  activeView: FilterView | null;
  startView: (view: FilterView) => void;
  runAction: (a: Action) => void;
  copySelection: () => void;
  copyImage: () => void;
  exportImage: () => void;
  setView: (id: string | null) => void;
  insertPivot: () => void;
  manageNames: () => void;
  openPanel: (k: PanelKind) => void;
  autoSum: (fn: string) => void;
  openFind: () => void;
  focusGrid: () => void;
  zoom: number;
  setZoom: (z: number) => void;
  crosshair: boolean;
  toggleCrosshair: () => void;
};
type Props = ToolbarProps;

const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const K = (s: string) => (mac ? s.replace(/Ctrl/g, "⌘").replace(/Shift/g, "⇧").replace(/Alt/g, "⌥").replace(/\+/g, "") : s);

const FONTS = ["默认字体", "PingFang SC", "Microsoft YaHei", "SimSun", "KaiTi", "Arial", "Helvetica", "Times New Roman", "Georgia", "Courier New", "Verdana"];
const SIZES = [9, 10, 11, 12, 14, 16, 18, 20, 24, 26, 28, 36, 48, 72];

function Btn({ title, onClick, active, disabled, children, wide, onDoubleClick }: { title: string; onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void; active?: boolean; disabled?: boolean; children: React.ReactNode; wide?: boolean; onDoubleClick?: () => void }) {
  return (
    <button
      className={`tb-btn${active ? " active" : ""}${wide ? " wide" : ""}`}
      data-tip={title}
      aria-label={title}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      {children}
      <span className="tb-text tb-label">{title.split(/[ （(]/)[0]}</span>
    </button>
  );
}

function Drop({ title, label, children, active, width, className }: { title: string; label: React.ReactNode; children: (close: () => void) => React.ReactNode; active?: boolean; width?: number; className?: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        ref={ref}
        aria-expanded={open}
        className={`tb-btn drop${open || active ? " active" : ""} ${className ?? ""}`}
        data-tip={open ? undefined : title}
        aria-label={title}
        style={width ? { width } : undefined}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((o) => !o)}
      >
        {label}
        <I.caret size={12} className="caret" />
      </button>
      {open && (
        <Popover anchor={ref.current} onClose={() => setOpen(false)}>
          {children(() => setOpen(false))}
        </Popover>
      )}
    </>
  );
}

/** 按钮 + 右侧下拉（颜色、边框用：点左边直接套用上次的选择） */
function Split({ title, main, onMain, children, active, tip }: {
  title: string;
  main: React.ReactNode;
  onMain: () => void;
  children: (close: () => void) => React.ReactNode;
  active?: boolean;
  tip?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <span ref={ref} className={`tb-split${open ? " open" : ""}${active ? " active" : ""}`}>
      <button className="tb-btn" data-tip={tip ?? title} aria-label={title} onMouseDown={(e) => e.preventDefault()} onClick={() => { setOpen(false); onMain(); }}>
        {main}
      </button>
      <button className="tb-btn arrow" aria-expanded={open} aria-label={ui("{0}选项", title)} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen((o) => !o)}>
        <I.caret size={12} />
      </button>
      {open && (
        <Popover anchor={ref.current} onClose={() => setOpen(false)}>
          {children(() => setOpen(false))}
        </Popover>
      )}
    </span>
  );
}

const Sep = () => <span className="tb-sep" />;

function TextDirIcon({ st }: { st: Style }) {
  const rot = st.vt ? 0 : st.rot ?? 0;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
      {st.vt ? (
        <>
          <path d="M6 2.5h4M8 2.5v5" />
          <path d="M5 10h6M8 10v4" />
        </>
      ) : (
        <g transform={`rotate(${-rot} 8 8)`}>
          <path d="M3.5 11 6 4.5 8.5 11M4.4 8.8h3.2" />
          <path d="M10.5 11.5h3M12.3 10.3l1.2 1.2-1.2 1.2" />
        </g>
      )}
    </svg>
  );
}

const BORDER_STYLES: { s: string; label: string }[] = [
  { s: "thin", label: ui("细线") },
  { s: "medium", label: ui("中等") },
  { s: "thick", label: ui("粗线") },
  { s: "dashed", label: ui("虚线") },
  { s: "dotted", label: ui("点线") },
  { s: "double", label: ui("双线") },
];

function BorderIcon({ mode }: { mode: string }) {
  const thin = "#bbbfc4";
  const on = "currentColor";
  const lines: Record<string, string[]> = {
    all: ["t", "b", "l", "r", "h", "v"],
    inner: ["h", "v"],
    h: ["h"],
    v: ["v"],
    outer: ["t", "b", "l", "r"],
    top: ["t"],
    bottom: ["b"],
    left: ["l"],
    right: ["r"],
    none: [],
  };
  const has = (k: string) => lines[mode]?.includes(k);
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
      <path d="M2.5 2.5h11" stroke={has("t") ? on : thin} strokeDasharray={has("t") ? undefined : "1 1.5"} strokeWidth={has("t") ? 1.5 : 1} />
      <path d="M2.5 13.5h11" stroke={has("b") ? on : thin} strokeDasharray={has("b") ? undefined : "1 1.5"} strokeWidth={has("b") ? 1.5 : 1} />
      <path d="M2.5 2.5v11" stroke={has("l") ? on : thin} strokeDasharray={has("l") ? undefined : "1 1.5"} strokeWidth={has("l") ? 1.5 : 1} />
      <path d="M13.5 2.5v11" stroke={has("r") ? on : thin} strokeDasharray={has("r") ? undefined : "1 1.5"} strokeWidth={has("r") ? 1.5 : 1} />
      <path d="M2.5 8h11" stroke={has("h") ? on : thin} strokeDasharray={has("h") ? undefined : "1 1.5"} strokeWidth={has("h") ? 1.5 : 1} />
      <path d="M8 2.5v11" stroke={has("v") ? on : thin} strokeDasharray={has("v") ? undefined : "1 1.5"} strokeWidth={has("v") ? 1.5 : 1} />
    </svg>
  );
}

function BorderPanel({ onApply, line, setLine }: { onApply: (mode: string) => void; line: { c: string; s: string }; setLine: (l: { c: string; s: string }) => void }) {
  const [colorOpen, setColorOpen] = useState<HTMLElement | null>(null);
  const [styleOpen, setStyleOpen] = useState<HTMLElement | null>(null);
  const modes: [string, string][] = [
    ["all", ui("所有边框")],
    ["inner", ui("内部边框")],
    ["h", ui("内部横线")],
    ["v", ui("内部竖线")],
    ["outer", ui("外边框")],
    ["top", ui("上边框")],
    ["bottom", ui("下边框")],
    ["left", ui("左边框")],
    ["right", ui("右边框")],
    ["none", ui("无边框")],
  ];
  return (
    <div className="border-panel">
      <div className="border-grid">
        {modes.map(([m, label]) => (
          <button key={m} className="tb-btn" data-tip={label} aria-label={label} onClick={() => onApply(m)}>
            <BorderIcon mode={m} />
          </button>
        ))}
      </div>
      <div className="menu-sep" />
      <div className="border-opts">
        <button className="border-opt" onClick={(e) => setColorOpen(e.currentTarget)}>
          <span>{ui("边框颜色")}</span>
          <span className="swatch" style={{ background: line.c }} />
          <I.chevronRight size={12} />
        </button>
        <button className="border-opt" onClick={(e) => setStyleOpen(e.currentTarget)}>
          <span>{ui("边框样式")}</span>
          <LineSample s={line.s} />
          <I.chevronRight size={12} />
        </button>
      </div>
      {colorOpen && (
        <Popover anchor={colorOpen} placement="right-start" onClose={() => setColorOpen(null)}>
          <ColorPicker
            value={line.c}
            resetLabel={ui("默认（黑色）")}
            onReset={() => {
              setLine({ ...line, c: "#1f2329" });
              setColorOpen(null);
            }}
            onPick={(c) => {
              setLine({ ...line, c });
              setColorOpen(null);
            }}
          />
        </Popover>
      )}
      {styleOpen && (
        <Popover anchor={styleOpen} placement="right-start" onClose={() => setStyleOpen(null)}>
          <div className="menu">
            {BORDER_STYLES.map((b) => (
              <div
                key={b.s}
                className="menu-item"
                onClick={() => {
                  setLine({ ...line, s: b.s });
                  setStyleOpen(null);
                }}
              >
                <span className="menu-icon">{line.s === b.s && <I.check size={14} color="#3370ff" />}</span>
                <LineSample s={b.s} />
              </div>
            ))}
          </div>
        </Popover>
      )}
    </div>
  );
}

function LineSample({ s }: { s: string }) {
  const w = s === "thick" ? 3 : s === "medium" ? 2 : 1;
  return (
    <svg width="64" height="10" className="line-sample">
      {s === "double" ? (
        <>
          <line x1="0" x2="64" y1="3.5" y2="3.5" stroke="#1f2329" />
          <line x1="0" x2="64" y1="6.5" y2="6.5" stroke="#1f2329" />
        </>
      ) : (
        <line x1="0" x2="64" y1="5" y2="5" stroke="#1f2329" strokeWidth={w} strokeDasharray={s === "dashed" ? "5 3" : s === "dotted" ? "1 2" : undefined} />
      )}
    </svg>
  );
}

function ToolStrip({ children }: { children: React.ReactNode }) {
  const phone = useCompactControls();
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  React.useLayoutEffect(() => {
    const el = viewport.current!;
    const row = content.current!;
    const measure = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < row.offsetWidth - 1;
      // 翻页按钮占去两端 22px，避免在翻页按钮旁露出半个工具图标或被裁掉的文字。
      const strip = el.getBoundingClientRect();
      let start = left ? 22 : 0;
      let end = right ? 22 : 0;
      if (!phone && (left || right) && strip.width >= 104) {
        for (const item of row.children) {
          const box = item.getBoundingClientRect();
          if (!box.width || box.width > Math.min(98, (strip.width - 44) / 2)) continue;
          if (left && box.left < strip.left + 21 && box.right > strip.left + 22) start = Math.ceil(box.right - strip.left);
          if (right && box.right > strip.right - 21 && box.left < strip.right - 22) end = Math.ceil(strip.right - box.left);
        }
      }
      el.style.clipPath = !phone && (left || right) ? `inset(0 ${end}px 0 ${start}px)` : "";
      setEdges((old) => old.left === left && old.right === right ? old : { left, right });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(row);
    el.addEventListener("scroll", measure);
    measure();
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [phone]);

  const page = (direction: number) => {
    const el = viewport.current!;
    const strip = el.getBoundingClientRect();
    const items = Array.from(content.current!.children).map((item) => item.getBoundingClientRect()).filter((b) => b.width > 4);
    const next = direction > 0
      ? items.find((b) => b.right > strip.right - 21)
      : items.reverse().find((b) => b.left < strip.left + 21);
    const distance = !next ? 0 : direction > 0 ? next.left - strip.left - 22 : strip.right - next.right - 22;
    el.scrollBy({ left: direction * (distance > 1 ? distance : Math.max(40, el.clientWidth - 64)) });
  };

  return (
    <div className="tb-strip" onWheel={(e) => {
      const el = viewport.current;
      if (el && !e.ctrlKey && !e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) el.scrollLeft += e.deltaY;
    }}>
      <div className="tb-viewport" ref={viewport}>
        <div className="tb-content" ref={content}>{children}</div>
      </div>
      {edges.left && (phone ? <span className="tb-fade prev" /> : <button className="tb-page prev" aria-label={ui("向左滚动工具栏")} onClick={() => page(-1)}><I.chevronLeft /></button>)}
      {edges.right && (phone ? <span className="tb-fade next" /> : <button className="tb-page next" aria-label={ui("向右滚动工具栏")} onClick={() => page(1)}><I.chevronRight /></button>)}
    </div>
  );
}

function viewMenu(p: Props, fullscreen: boolean) {
  const cross = { label: ui("高亮所在行列"), checked: p.crosshair, onClick: p.toggleCrosshair };
  const screen = {
    label: fullscreen ? ui("退出全屏") : ui("全屏模式"), icon: <I.fullscreen />,
    disabled: !document.fullscreenEnabled,
    onClick: async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
      } catch {
        toast(ui("当前窗口不支持全屏，请在浏览器中打开"), "error");
      }
    },
  };
  return [screen, cross];
}

function versionMenu(p: Props, fullscreen: boolean): MenuItem[] {
  const { ctl, sheet, closeFilterView } = p.ctx;
  const views = (sheet.filterViews ?? []).map((v) => ({
    label: v.name, checked: p.activeView?.id === v.id, onClick: () => p.setView(p.activeView?.id === v.id ? null : v.id),
  }));
  const print = () => window.dispatchEvent(new Event("pac-sheets:print"));
  const items: MenuItem[] = [];
  if (cmd.canExport(ctl)) {
    items.push({ label: ui("下载为"), icon: <I.download />, submenu: downloadItems(ctl, sheet, print, p.exportImage) });
    items.push({ label: ui("打印"), icon: <I.print />, onClick: print });
  }
  if (cmd.canCopy(ctl)) items.push({ label: ui("复制"), icon: <I.copy />, onClick: p.copySelection });
  if (cmd.canCreateImage(ctl)) items.push({ label: ui("复制为图片"), icon: <I.image />, onClick: p.copyImage });
  if (items.length) items.push("-");
  items.push(
    { label: ui("查找"), icon: <I.search />, shortcut: shortcutLabel("find"), onClick: p.openFind },
    { label: closeFilterView ? ui("退出筛选") : ui("临时筛选"), icon: <I.filter />, onClick: () => p.runAction("filter") },
  );
  if (views.length) items.push({ label: ui("筛选视图"), icon: <I.eye />, submenu: views });
  items.push("-", ...viewMenu(p, fullscreen), {
    label: ui("缩放"), icon: <I.zoomIn />, submenu: [
      { label: ui("放大页面比例"), disabled: p.zoom >= 2, shortcut: shortcutLabel("zoomIn"), onClick: () => p.runAction("zoomIn") },
      { label: ui("缩小页面比例"), disabled: p.zoom <= 0.5, shortcut: shortcutLabel("zoomOut"), onClick: () => p.runAction("zoomOut") },
      "-",
      ...[50, 75, 90, 100, 125, 150, 200].map((n) => ({ label: n + "%", checked: Math.round(100 * p.zoom) === n, onClick: () => p.setZoom(n / 100) })),
    ],
  });
  return items;
}

export function Toolbar(p: Props) {
  const [fullscreen, setFullscreen] = useState(!!document.fullscreenElement);
  useEffect(() => {
    const sync = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  if (!p.ctx.ctl.readOnly) return <EditingToolbar {...p} fullscreen={fullscreen} />;
  return (
    <div role="toolbar" aria-label={ui("只读工具栏")} className="toolbar version-tools">
      <Drop title={ui("菜单（只读）")} label={<><I.menu /><span className="tb-text tb-label">{ui("菜单")}</span></>}>
        {(close) => <Menu items={versionMenu(p, fullscreen)} onClose={close} width={190} />}
      </Drop>
      <ToolStrip>
        <Sep />
        {cmd.canCopy(p.ctx.ctl) && <Btn title={ui("复制")} onClick={p.copySelection}><I.copy /></Btn>}
        {cmd.canCreateImage(p.ctx.ctl) && <Btn title={ui("复制为图片")} onClick={p.copyImage}><I.image /></Btn>}
        {cmd.canExport(p.ctx.ctl) && <Btn title={ui("打印")} onClick={() => window.dispatchEvent(new Event("pac-sheets:print"))}><I.print /></Btn>}
        <Btn title={ui("查找")} onClick={p.openFind}><I.search /></Btn>
        <Btn title={p.ctx.closeFilterView ? ui("退出筛选") : ui("临时筛选")} active={!!p.ctx.closeFilterView}
          onClick={() => p.runAction("filter")}><I.filter /></Btn>
        <Btn title={ui("显示所有公式")} active={p.ctx.layout.showFormulas} onClick={() => p.runAction("showFormulas")}><I.fx /></Btn>
        {!p.ctx.ctl.isPublic && <>
          <Btn title={ui("跨表引用")} onClick={() => p.openPanel({ kind: "importRange" })}><I.link /></Btn>
          <Btn title={ui("评论")} onClick={() => p.openPanel({ kind: "comments" })}><I.comment /></Btn>
          <Btn title={ui("查看已保存版本")} onClick={() => p.openPanel({ kind: "versions" })}><I.history /></Btn>
        </>}
      </ToolStrip>
    </div>
  );
}

function EditingToolbar(p: Props & { fullscreen: boolean }) {
  const { ctx, style } = p;
  const [textColor, setTextColor] = useState("#f54a45");
  const [fillColor, setFillColor] = useState("#fff5cc");
  const [line, setLine] = useState({ c: "#1f2329", s: "thin" });
  const [lastBorder, setLastBorder] = useState("all");
  const [fontSize, setFontSize] = useState<string | null>(null);

  const nfLabel = (() => {
    const nf = style.nf;
    if (!nf) return ui("常规");
    const hit = (NUMBER_FORMATS as { label: string; nf: string }[]).find((f) => f.nf === nf);
    if (hit) return ui(hit.label).split(/[（(]/)[0];
    if (nf.includes("%")) return ui("百分比");
    if (/[yd]/i.test(nf)) return ui("日期");
    if (/[¥$€]/.test(nf)) return ui("货币");
    return ui("自定义");
  })();

  const align = style.ha ?? "left";
  const valign = style.va ?? "middle";
  const wrap = style.wrap ?? "overflow";
  const merged = cmd.isMerged(ctx);
  const frozen = ctx.sheet.frozen;

  const S = (a: Action) => shortcutLabel(a);
  const act = (label: string, a: Action, icon?: React.ReactNode): MenuItem => ({ label, icon, shortcut: S(a), onClick: () => p.runAction(a) });
  const filterAction = act(cmd.filterLabel(ctx), "filter", <I.filter />);
  const createView = () => {
    let bounds = ctx.layout.filterBounds ?? cmd.clampToSheet(ctx.sheet, cmd.primary(ctx.sel));
    if (bounds.c0 === bounds.c1 && bounds.r0 === bounds.r1) bounds = cmd.currentRegion(ctx.layout, bounds.c0, bounds.r0);
    if (bounds.r1 >= ctx.sheet.rows - 1) bounds = { ...bounds, r1: Math.min(ctx.sheet.rows - 1, Math.max(bounds.r0 + 1, cmd.lastRowOf(ctx.layout.values))) };
    const names = new Set(ctx.sheet.filterViews.map((v) => v.name));
    let number = 1;
    while (names.has(ui("筛选视图 {0}", number))) number++;
    p.startView({ id: uid("fv"), name: ui("筛选视图 {0}", number), range: cmd.fmt(bounds), criteria: {} });
  };
  const viewItems: MenuItem[] = [
    { label: ui("新建筛选视图"), icon: <I.plus />, onClick: createView },
    ...((ctx.sheet.filterViews ?? []).length ? ["-" as const] : []),
    ...(ctx.sheet.filterViews ?? []).map((v) => ({ label: v.name, checked: p.activeView?.id === v.id, onClick: () => p.setView(p.activeView?.id === v.id ? null : v.id) })),
  ];
  const quickValidation = (kind: "date" | "checkbox") => {
    const rule = kind === "date" ? { kind, op: "valid", picker: true } : { kind };
    const ranges = cmd.visibleRanges(validationAreas(ctx.sheet, cmd.selectedAreas(ctx)), ctx.layout.filterHidden);
    if (!ranges.length) return toast(ui("所选范围没有可应用的单元格"), "info");
    return cmd.dispatch(ctx, [{ type: "validation", sheet: ctx.sheet.id, ranges, rule }], { requireUnchanged: true });
  };
  const insertItems: MenuItem[] = [
    ...(p.phone ? [act(ui("新建工作表"), "newSheet", <I.plus />)] : []),
    { label: ui("复选框"), icon: <I.checkbox />, onClick: () => quickValidation("checkbox") },
    { label: ui("下拉列表"), icon: <I.dropdown />, onClick: () => p.openPanel({ kind: "validation" }) },
    { label: ui("日期选择器"), icon: <I.calendar />, onClick: () => quickValidation("date") },
    { label: ui("日期提醒"), icon: <I.clock />, onClick: p.insertReminder },
    "-",
    { label: ui("图片"), icon: <I.image />, submenu: [
      { label: ui("浮动图片"), onClick: p.insertImage },
      { label: ui("单元格图片"), onClick: p.insertCellImage },
    ] },
    { label: ui("图表"), icon: <I.chart />, submenu: CHART_TYPES.map((t) => ({ label: t.label, onClick: () => p.insertChart(t.type) })) },
    { label: ui("迷你图"), icon: <I.line />, onClick: () => p.openPanel({ kind: "sparkline" }) },
    { label: ui("数据透视表"), icon: <I.template />, onClick: p.insertPivot },
    "-",
    act(ui("链接"), "link", <I.link />),
    { label: ui("附件"), icon: <I.folder />, onClick: p.insertAttachment },
    act(ui("评论"), "addComment", <I.comment />),
    "-",
    act(ui("当天日期"), "today", <I.calendar />),
    act(ui("当前时刻"), "now", <I.clock />),
  ];
  const MENU: MenuItem[] = [
    {
      label: ui("表格"),
      icon: <I.template />,
      submenu: [
        act(ui("查找"), "find", <I.search />),
        act(ui("查找和替换"), "replace"),
        "-",
        ...(cmd.canExport(ctx.ctl) ? [
          { label: ui("下载为 Excel"), icon: <I.download />, onClick: () => window.dispatchEvent(new Event("pac-sheets:download-xlsx")) },
          ...(cmd.canCreateImage(ctx.ctl) ? [{ label: ui("下载为图片"), icon: <I.image />, onClick: p.exportImage }] : []),
          { label: ui("打印"), icon: <I.print />, onClick: () => window.dispatchEvent(new Event("pac-sheets:print")) },
          "-" as const,
        ] : []),
        act(ui("历史记录"), "history", <I.history />),
        { label: ui("版本"), icon: <I.copy />, onClick: () => p.openPanel({ kind: "versions" }) },
      ],
    },
    {
      label: ui("编辑"),
      icon: <I.brush />,
      submenu: [
        act(ui("撤销"), "undo", <I.undo />),
        act(ui("重做"), "redo", <I.redo />),
        "-",
        act(ui("仅粘贴值"), "pasteValues"),
        act(ui("仅粘贴格式"), "pasteFormats"),
        { label: ui("复制为图片"), icon: <I.image />, disabled: !cmd.canCreateImage(ctx.ctl), onClick: p.copyImage },
        "-",
        act(ui("向下填充"), "fillDown"),
        act(ui("向右填充"), "fillRight"),
        act(ui("合并/拆分单元格"), "merge", <I.merge />),
        act(ui("转换为文本"), "toText"),
        "-",
        { label: ui("删除重复项…"), icon: <I.dedupe />, onClick: () => p.openPanel({ kind: "dedupe" }) },
        { label: ui("分列…"), icon: <I.split />, onClick: () => p.openPanel({ kind: "split" }) },
      ],
    },
    {
      label: ui("视图"),
      icon: <I.eye />,
      submenu: [
        ...viewMenu(p, p.fullscreen),
        "-",
        { label: ui("冻结首行"), onClick: () => cmd.freeze(ctx, 1, ctx.sheet.frozen.cols) },
        { label: ui("冻结首列"), onClick: () => cmd.freeze(ctx, ctx.sheet.frozen.rows, 1) },
        { label: ui("取消冻结"), onClick: () => cmd.freeze(ctx, 0, 0) },
        "-",
        { label: ctx.sheet.gridlines !== false ? ui("隐藏网格线") : ui("显示网格线"), icon: <I.gridlines />, onClick: () => cmd.dispatch(ctx, [{ type: "sheetProps", sheet: ctx.sheet.id, props: { gridlines: ctx.sheet.gridlines === false } }]) },
        act(ui("显示所有公式"), "showFormulas", <I.fx />),
        "-",
        act(ui("放大页面比例"), "zoomIn"),
        act(ui("缩小页面比例"), "zoomOut"),
        act(ui("恢复原始页面比例"), "zoomReset"),
      ],
    },
    {
      label: ui("插入"),
      icon: <I.plus />,
      submenu: [
        act(ui("向上插入 1 行"), "insertAbove", <I.insertRow />),
        act(ui("向下插入 1 行"), "insertBelow"),
        act(ui("新增工作表"), "newSheet"),
        "-",
        ...insertItems,
      ],
    },
    {
      label: ui("格式"),
      icon: <I.textColor />,
      submenu: [
        act(ui("加粗"), "bold", <I.bold />),
        act(ui("斜体"), "italic", <I.italic />),
        act(ui("下划线"), "underline", <I.underline />),
        act(ui("删除线"), "strike", <I.strike />),
        act(ui("增大字号"), "fontBigger"),
        act(ui("减小字号"), "fontSmaller"),
        "-",
        act(ui("向左对齐"), "alignLeft", <I.alignLeft />),
        act(ui("中心对齐"), "alignCenter", <I.alignCenter />),
        act(ui("向右对齐"), "alignRight", <I.alignRight />),
        "-",
        act(ui("数字格式"), "nf1"),
        act(ui("时间格式"), "nf2"),
        act(ui("日期格式"), "nf3"),
        act(ui("货币格式"), "nf4"),
        act(ui("百分比格式"), "nf5"),
        act(ui("科学计数格式"), "nf6"),
        { label: ui("自定义数字格式…"), onClick: () => p.openPanel({ kind: "numberFormat" }) },
        "-",
        { label: ui("条件格式"), icon: <I.condFormat />, onClick: () => p.openPanel({ kind: "condFormat" }) },
        act(ui("格式刷"), "painter", <I.brush />),
        act(ui("清除格式"), "clearFormat", <I.eraser />),
      ],
    },
    {
      label: ui("数据"),
      icon: <I.filter />,
      submenu: [
        filterAction,
        { label: ui("筛选视图"), icon: <I.eye />, submenu: viewItems },
        act(ui("自定义排序"), "sortPanel", <I.sort />),
        { label: ui("数据验证 / 下拉列表"), icon: <I.validation />, onClick: () => p.openPanel({ kind: "validation" }) },
        { label: ui("数据透视表"), icon: <I.template />, onClick: p.insertPivot },
        { label: ui("名称管理"), icon: <I.gridlines />, onClick: p.manageNames },
        { label: ui("跨表引用"), icon: <I.link />, onClick: () => p.openPanel({ kind: "importRange" }) },
        { label: ui("网络数据"), icon: <I.web />, onClick: () => p.openPanel({ kind: "network" }) },
        act(ui("创建行列分组"), "group"),
        act(ui("取消行列分组"), "ungroup"),
        { label: ui("保护范围"), icon: <I.protect />, onClick: () => p.openPanel({ kind: "protect" }) },
      ],
    },
    {
      label: ui("公式"),
      icon: <I.sigma />,
      submenu: [
        act(ui("行或列快速求和"), "autoSum", <I.sigma />),
        act(ui("查看全部函数"), "allFunctions", <I.fx />),
        act(ui("显示所有公式"), "showFormulas"),
      ],
    },
    "-",
    act(ui("快捷键"), "shortcuts", <I.keyboard />),
  ];
  const formulaItems: MenuItem[] = [
    { label: ui("求和"), detail: "SUM", onClick: () => p.autoSum("SUM") },
    { label: ui("平均值"), detail: "AVERAGE", onClick: () => p.autoSum("AVERAGE") },
    { label: ui("计数"), detail: "COUNT", onClick: () => p.autoSum("COUNT") },
    { label: ui("最大值"), detail: "MAX", onClick: () => p.autoSum("MAX") },
    { label: ui("最小值"), detail: "MIN", onClick: () => p.autoSum("MIN") },
    "-",
    ...(FUNCTION_CATEGORIES as string[]).map((cat) => ({
      label: ui(cat + "函数"),
      submenu: FUNCS.filter((f) => f.category === cat).map((f) => ({ label: f.name, onClick: () => p.autoSum(f.name) })),
    })),
  ];
  const phone = useCompactControls();
  const [preferCollapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem("pac-sheets-toolbar") === "collapsed";
    } catch {
      return false;
    }
  });

  const collapsed = phone || preferCollapsed;
  if (p.phone && p.phone.tool !== "tools") {
    if (p.phone.editing || p.phone.tool === "view") return null;
    return <PhoneTools p={p} actions={p.phone} insert={insertItems} views={[filterAction, ...viewItems]} />;
  }
  return (
    <div role="toolbar" aria-label={ui("表格工具栏")} className={`toolbar${collapsed ? "" : " expanded"}`} onMouseDown={(e) => (e.target as HTMLElement).tagName !== "INPUT" && e.preventDefault()}>
      <Drop
        title={ui("菜单（全部功能）")}
        label={
          <>
            <I.menu />
            <span className="tb-text tb-label">{ui("菜单")}</span>
          </>
        }
      >
        {(close) => <Menu items={MENU} onClose={close} width={180} />}
      </Drop>
      <ToolStrip>
        <Sep />
        <Btn title={ui("撤销 {0}", K("Ctrl+Z"))} onClick={p.undo} disabled={!p.canUndo}>
          <I.undo />
        </Btn>
        <Btn title={ui("重做 {0}", K("Ctrl+Shift+Z"))} onClick={p.redo} disabled={!p.canRedo}>
          <I.redo />
        </Btn>
        <Btn title={ui("格式刷（双击可连续使用）")} active={p.painter} onClick={() => p.startPainter(false)} onDoubleClick={() => p.startPainter(true)}>
          <I.brush />
        </Btn>
        <Btn title={ui("清除格式 {0}", K("Ctrl+\\"))} onClick={() => cmd.setStyle(ctx, { _clear: true })}>
          <I.eraser />
        </Btn>
        <Sep />
        <Drop
          title={ui("插入")}
          label={
            <>
              <I.plus />
              <span className="tb-text tb-label">{ui("插入")}</span>
            </>
          }
        >
          {(close) => (
            <Menu
              onClose={close}
              width={180}
              items={[
                ...insertItems,
                "-",
                { label: ui("上方插入行"), icon: <I.insertRow />, onClick: () => cmd.insertRows(ctx, "above") },
                { label: ui("左侧插入列"), icon: <I.insertCol />, onClick: () => cmd.insertCols(ctx, "left") },
              ]}
            />
          )}
        </Drop>
        <Sep />
        <div className="tb-group">
          <div className="tb-row">
            <Drop title={ui("字体")} className="font-select" label={<span className="tb-text font-label">{style.ff ?? ui("默认字体")}</span>}>
              {(close) => (
                <div className="menu">
                  {FONTS.map((f) => (
                    <div
                      key={f}
                      className="menu-item"
                      style={{ fontFamily: f === "默认字体" ? undefined : f }}
                      onClick={() => {
                        cmd.setStyle(ctx, { ff: f === "默认字体" ? (null as any) : f });
                        close();
                      }}
                    >
                      <span className="menu-icon">{(style.ff ?? "默认字体") === f && <I.check size={14} color="#3370ff" />}</span>
                      <span className="menu-label">{f === "默认字体" ? ui(f) : f}</span>
                    </div>
                  ))}
                </div>
              )}
            </Drop>
            <span className="tb-fontsize">
              <input
                value={fontSize ?? String(style.fs ?? 10)}
                onFocus={(e) => {
                  setFontSize(String(style.fs ?? 10));
                  e.target.select();
                }}
                onChange={(e) => setFontSize(e.target.value.replace(/[^\d.]/g, ""))}
                onBlur={() => setFontSize(null)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    const n = Math.max(6, Math.min(400, Number(fontSize)));
                    if (n) cmd.setStyle(ctx, { fs: n === 10 ? (null as any) : n });
                    setFontSize(null);
                    p.focusGrid();
                  }
                  if (e.key === "Escape") {
                    setFontSize(null);
                    p.focusGrid();
                  }
                }}
                aria-label={ui("字号")}
              />
              <Drop title={ui("字号")} label={null} className="fs-drop">
                {(close) => (
                  <div className="menu fs-menu">
                    {SIZES.map((s) => (
                      <div
                        key={s}
                        className="menu-item"
                        onClick={() => {
                          cmd.setStyle(ctx, { fs: s === 10 ? (null as any) : s });
                          close();
                          p.focusGrid();
                        }}
                      >
                        <span className="menu-icon">{(style.fs ?? 10) === s && <I.check size={14} color="#3370ff" />}</span>
                        <span className="menu-label">{s}</span>
                      </div>
                    ))}
                  </div>
                )}
              </Drop>
            </span>
            <Split
              title={ui("文字颜色")}
              main={
                <span className="color-btn">
                  <I.textColor />
                  <i style={{ background: textColor }} />
                </span>
              }
              onMain={() => cmd.setStyle(ctx, { fc: textColor })}
            >
              {(close) => (
                <ColorPicker
                  value={style.fc}
                  resetLabel={ui("默认颜色")}
                  onReset={() => {
                    cmd.setStyle(ctx, { fc: null as any });
                    close();
                  }}
                  onPick={(c) => {
                    setTextColor(c);
                    cmd.setStyle(ctx, { fc: c });
                    close();
                  }}
                />
              )}
            </Split>
            <Split
              title={ui("填充颜色")}
              main={
                <span className="color-btn">
                  <I.fill />
                  <i style={{ background: fillColor }} />
                </span>
              }
              onMain={() => cmd.setStyle(ctx, { bg: fillColor })}
            >
              {(close) => (
                <ColorPicker
                  value={style.bg}
                  resetLabel={ui("无填充色")}
                  onReset={() => {
                    cmd.setStyle(ctx, { bg: null as any });
                    close();
                  }}
                  onPick={(c) => {
                    setFillColor(c);
                    cmd.setStyle(ctx, { bg: c });
                    close();
                  }}
                />
              )}
            </Split>
          </div>
          <div className="tb-row">
            <Btn title={ui("加粗 {0}", K("Ctrl+B"))} active={!!style.b} onClick={() => cmd.toggleStyle(ctx, "b")}>
              <I.bold />
            </Btn>
            <Btn title={ui("删除线 {0}", K("Ctrl+Shift+X"))} active={!!style.s} onClick={() => cmd.toggleStyle(ctx, "s")}>
              <I.strike />
            </Btn>
            <Btn title={ui("斜体 {0}", K("Ctrl+I"))} active={!!style.i} onClick={() => cmd.toggleStyle(ctx, "i")}>
              <I.italic />
            </Btn>
            <Btn title={ui("下划线 {0}", K("Ctrl+U"))} active={!!style.u} onClick={() => cmd.toggleStyle(ctx, "u")}>
              <I.underline />
            </Btn>
            <Split title={ui("边框")} main={<BorderIcon mode={lastBorder} />} onMain={() => cmd.setBorder(ctx, lastBorder, line)}>
              {(close) => (
                <BorderPanel
                  line={line}
                  setLine={setLine}
                  onApply={(m) => {
                    setLastBorder(m === "none" ? lastBorder : m);
                    cmd.setBorder(ctx, m, line);
                    close();
                  }}
                />
              )}
            </Split>
          </div>
        </div>
        <Sep />
        {collapsed ? (
          <>
            <Drop title={ui("水平对齐")} label={align === "center" ? <I.alignCenter /> : align === "right" ? <I.alignRight /> : <I.alignLeft />}>
              {(close) => (
                <div className="icon-row">
                  {(
                    [
                      ["left", ui("左对齐"), <I.alignLeft key="l" />],
                      ["center", ui("水平居中"), <I.alignCenter key="c" />],
                      ["right", ui("右对齐"), <I.alignRight key="r" />],
                    ] as const
                  ).map(([v, t, icon]) => (
                    <Btn
                      key={v}
                      title={t}
                      active={style.ha === v}
                      onClick={() => {
                        cmd.setStyle(ctx, { ha: v });
                        close();
                      }}
                    >
                      {icon}
                    </Btn>
                  ))}
                </div>
              )}
            </Drop>
            <Drop title={ui("垂直对齐")} label={valign === "top" ? <I.vTop /> : valign === "bottom" ? <I.vBottom /> : <I.vMiddle />}>
              {(close) => (
                <div className="icon-row">
                  {(
                    [
                      ["top", ui("顶端对齐"), <I.vTop key="t" />],
                      ["middle", ui("垂直居中"), <I.vMiddle key="m" />],
                      ["bottom", ui("底端对齐"), <I.vBottom key="b" />],
                    ] as const
                  ).map(([v, t, icon]) => (
                    <Btn
                      key={v}
                      title={t}
                      active={valign === v}
                      onClick={() => {
                        cmd.setStyle(ctx, { va: v === "middle" ? (null as any) : v });
                        close();
                      }}
                    >
                      {icon}
                    </Btn>
                  ))}
                </div>
              )}
            </Drop>
          </>
        ) : (
          <div className="tb-group">
            <div className="tb-row">
              <Btn title={ui("顶端对齐")} active={valign === "top"} onClick={() => cmd.setStyle(ctx, { va: "top" })}>
                <I.vTop />
              </Btn>
              <Btn title={ui("垂直居中")} active={valign === "middle"} onClick={() => cmd.setStyle(ctx, { va: null as any })}>
                <I.vMiddle />
              </Btn>
              <Btn title={ui("底端对齐")} active={valign === "bottom"} onClick={() => cmd.setStyle(ctx, { va: "bottom" })}>
                <I.vBottom />
              </Btn>
            </div>
            <div className="tb-row">
              <Btn title={ui("左对齐")} active={align === "left"} onClick={() => cmd.setStyle(ctx, { ha: "left" })}>
                <I.alignLeft />
              </Btn>
              <Btn title={ui("水平居中")} active={align === "center"} onClick={() => cmd.setStyle(ctx, { ha: "center" })}>
                <I.alignCenter />
              </Btn>
              <Btn title={ui("右对齐")} active={align === "right"} onClick={() => cmd.setStyle(ctx, { ha: "right" })}>
                <I.alignRight />
              </Btn>
            </div>
          </div>
        )}
        <Sep />
        <div className="tb-group">
          <div className="tb-row">
            <Drop title={ui("文字换行")} label={wrap === "wrap" ? <I.wrap /> : wrap === "clip" ? <I.clip /> : <I.overflow />}>
              {(close) => (
                <div className="icon-row">
                  {(
                    [
                      ["overflow", ui("溢出"), <I.overflow key="o" />],
                      ["wrap", ui("自动换行"), <I.wrap key="w" />],
                      ["clip", ui("截断"), <I.clip key="c" />],
                    ] as const
                  ).map(([v, t, icon]) => (
                    <Btn
                      key={v}
                      title={t}
                      active={wrap === v}
                      onClick={() => {
                        cmd.setStyle(ctx, { wrap: v === "overflow" ? (null as any) : v });
                        close();
                      }}
                    >
                      {icon}
                    </Btn>
                  ))}
                </div>
              )}
            </Drop>
            <Drop title={ui("文字方向")} label={<TextDirIcon st={style} />}>
              {(close) => (
                <Menu
                  onClose={close}
                  width={150}
                  items={(
                    [
                      [ui("横排"), { rot: null, vt: null }],
                      [ui("竖排"), { rot: null, vt: true }],
                      [ui("向上倾斜"), { rot: 45, vt: null }],
                      [ui("向下倾斜"), { rot: -45, vt: null }],
                      [ui("向上旋转 90°"), { rot: 90, vt: null }],
                      [ui("向下旋转 90°"), { rot: -90, vt: null }],
                    ] as [string, any][]
                  ).map(([label, patch]) => ({
                    label,
                    checked: (patch.vt && style.vt) || (!patch.vt && (style.rot ?? null) === patch.rot && !style.vt),
                    onClick: () => cmd.setStyle(ctx, patch),
                  }))}
                />
              )}
            </Drop>
          </div>
          <div className="tb-row">
            <Split
              title={merged ? ui("取消合并") : ui("合并单元格")}
              main={
                <>
                  <I.merge />
                  <span className="merge-label">{merged ? ui("取消合并") : ui("合并单元格")}</span>
                </>
              }
              onMain={() => cmd.merge(ctx, merged ? "unmerge" : "all")}
            >
              {(close) => (
                <Menu
                  onClose={close}
                  items={[
                    { label: ui("合并单元格"), onClick: () => cmd.merge(ctx, "all") },
                    { label: ui("按行合并"), onClick: () => cmd.merge(ctx, "rows") },
                    { label: ui("按列合并"), onClick: () => cmd.merge(ctx, "cols") },
                    "-",
                    { label: ui("取消合并"), disabled: !merged, onClick: () => cmd.merge(ctx, "unmerge") },
                  ]}
                />
              )}
            </Split>
          </div>
        </div>
        <Sep />
        <div className="tb-group">
          <div className="tb-row">
            <Drop title={ui("数字格式")} className="nf-select" label={<span className="tb-text nf-label">{nfLabel}</span>}>
              {(close) => (
                <div className="menu nf-menu">
                  {(NUMBER_FORMATS as { id: string; label: string; nf: string; example: string }[]).map((f, i, arr) => (
                    <React.Fragment key={f.id}>
                      {i > 0 && f.id.split("-")[0] !== arr[i - 1].id.split("-")[0] && <div className="menu-sep" />}
                      <div
                        className="menu-item"
                        onClick={() => {
                          cmd.setStyle(ctx, { nf: f.nf === "General" ? (null as any) : f.nf });
                          close();
                          p.focusGrid();
                        }}
                      >
                        <span className="menu-icon">{(style.nf ?? "General") === f.nf && <I.check size={14} color="#3370ff" />}</span>
                        <span className="menu-label">{ui(f.label)}</span>
                        <span className="menu-shortcut">{f.example}</span>
                      </div>
                    </React.Fragment>
                  ))}
                  <div className="menu-sep" />
                  <div
                    className="menu-item"
                    onClick={() => {
                      close();
                      p.openPanel({ kind: "numberFormat" });
                    }}
                  >
                    <span className="menu-icon" />
                    <span className="menu-label">{ui("自定义格式…")}</span>
                  </div>
                </div>
              )}
            </Drop>
          </div>
          <div className="tb-row">
            <Btn title={ui("人民币")} onClick={() => cmd.setStyle(ctx, { nf: "¥#,##0.00" })}>
              <I.yuan />
            </Btn>
            <Btn title={ui("百分比")} onClick={() => cmd.setStyle(ctx, { nf: "0%" })}>
              <I.percent />
            </Btn>
            <Btn title={ui("减少小数位数")} onClick={() => cmd.changeDecimals(ctx, -1)}>
              <I.decDec />
            </Btn>
            <Btn title={ui("增加小数位数")} onClick={() => cmd.changeDecimals(ctx, 1)}>
              <I.decInc />
            </Btn>
          </div>
        </div>
        <Sep />
        <Drop
          title={ui("冻结")}
          label={
            <>
              <I.freeze />
              <span className="tb-text tb-label">{ui("冻结")}</span>
            </>
          }
          active={frozen.rows > 0 || frozen.cols > 0}
        >
          {(close) => <Menu onClose={close} items={cmd.freezeOptions(ctx)} />}
        </Drop>
        <Split
          title={ui("筛选")}
          active={!!ctx.layout.filter}
          tip={`${cmd.filterLabel(ctx)} ${S("filter")}`}
          onMain={() => cmd.toggleFilter(ctx)}
          main={<><I.filter /><span className="tb-text tb-label">{ui("筛选")}</span></>}
        >
          {(close) => <Menu onClose={close} items={[filterAction, ...viewItems]} />}
        </Split>
        <Drop
          title={ui("排序")}
          label={
            <>
              <I.sort />
              <span className="tb-text tb-label">{ui("排序")}</span>
            </>
          }
        >
          {(close) => (
            <Menu
              onClose={close}
              items={[
                { label: ui("升序（A → Z）"), icon: <I.sortAsc />, onClick: () => cmd.quickSort(ctx, true) },
                { label: ui("降序（Z → A）"), icon: <I.sortDesc />, onClick: () => cmd.quickSort(ctx, false) },
                "-",
                { label: ui("自定义排序…"), onClick: () => p.openPanel({ kind: "sort" }) },
              ]}
            />
          )}
        </Drop>
        <Drop
          title={ui("条件格式")}
          label={
            <>
              <I.condFormat />
              <span className="tb-text tb-label">{ui("条件格式")}</span>
            </>
          }
        >
          {(close) => (
            <Menu
              onClose={close}
              width={190}
              items={[
                {
                  label: ui("突出显示单元格"),
                  submenu: [
                    ["gt", ui("大于")],
                    ["lt", ui("小于")],
                    ["between", ui("介于")],
                    ["eq", ui("等于")],
                    ["contains", ui("文本包含")],
                    ["today", ui("发生日期")],
                    ["duplicate", ui("重复值")],
                    ["unique", ui("唯一值")],
                    ["empty", ui("为空")],
                  ].map(([id, l]) => ({ label: l, onClick: () => p.openPanel({ kind: "condFormat", preset: id }) })),
                },
                {
                  label: ui("最前/最后/平均值"),
                  submenu: [
                    ["top", ui("值最大的前 N 项")],
                    ["bottom", ui("值最小的后 N 项")],
                    ["above", ui("高于平均值")],
                    ["below", ui("低于平均值")],
                  ].map(([id, l]) => ({ label: l, onClick: () => p.openPanel({ kind: "condFormat", preset: id }) })),
                },
                { label: ui("自定义公式"), onClick: () => p.openPanel({ kind: "condFormat", preset: "formula" }) },
                "-",
                { label: ui("色阶"), onClick: () => p.openPanel({ kind: "condFormat", preset: "colorScale" }) },
                { label: ui("数据条"), onClick: () => p.openPanel({ kind: "condFormat", preset: "dataBar" }) },
                { label: ui("图标集"), onClick: () => p.openPanel({ kind: "condFormat", preset: "iconSet" }) },
                "-",
                { label: ui("新建规则"), onClick: () => p.openPanel({ kind: "condFormat", preset: "gt" }) },
                { label: ui("管理规则"), onClick: () => p.openPanel({ kind: "condFormat" }) },
                {
                  label: ui("清除所选单元格的规则"),
                  onClick: () => cmd.clearConditions(ctx),
                },
                {
                  label: ui("清除整张工作表的规则"),
                  onClick: () =>
                    cmd.dispatch(
                      ctx,
                      ctx.sheet.condFormats.map((f) => ({ type: "condFormat", sheet: ctx.sheet.id, action: "remove", id: f.id })),
                    ),
                },
              ]}
            />
          )}
        </Drop>
        <div className="tb-advanced">
          <Btn title={ui("下拉列表")} onClick={() => p.openPanel({ kind: "validation" })}>
            <I.dropdown />
          </Btn>
          <Drop title={ui("公式")} label={<><I.sigma /><span className="tb-text tb-label">{ui("公式")}</span></>}>
            {(close) => <Menu onClose={close} items={formulaItems} width={180} />}
          </Drop>
        </div>
      </ToolStrip>
      <Drop
        title={ui("更多")}
        label={
          <>
            <I.more />
            <span className="tb-text tb-label">{ui("更多")}</span>
          </>
        }
      >
        {(close) => (
          <Menu
            onClose={close}
            horizontal={!phone}
            items={[
              { label: ui("下拉列表"), icon: <I.dropdown />, onClick: () => p.openPanel({ kind: "validation" }) },
              {
                label: ui("公式"),
                icon: <I.sigma />,
                submenu: formulaItems,
              },
              "-",
              { label: ui("数据"), icon: <I.template />, submenu: [
                filterAction,
                { label: ui("筛选视图"), icon: <I.eye />, submenu: viewItems },
                { label: ui("排序…"), icon: <I.sort />, onClick: () => p.openPanel({ kind: "sort" }) },
                { label: ui("数据透视表"), icon: <I.template />, onClick: p.insertPivot },
                { label: ui("名称管理"), icon: <I.gridlines />, onClick: p.manageNames },
                "-",
                { label: ui("下拉列表 / 数据验证"), icon: <I.validation />, onClick: () => p.openPanel({ kind: "validation" }) },
                { label: ui("条件格式"), icon: <I.condFormat />, onClick: () => p.openPanel({ kind: "condFormat" }) },
                "-",
                {
                  label: ui("分组"),
                  icon: <I.menu />,
                  submenu: [
                    { label: ui("创建行分组"), onClick: () => cmd.group(ctx, "row") },
                    { label: ui("创建列分组"), onClick: () => cmd.group(ctx, "col") },
                    "-",
                    { label: ui("取消行分组"), disabled: !(ctx.sheet.groups?.rows ?? []).length, onClick: () => cmd.ungroup(ctx, "row") },
                    { label: ui("取消列分组"), disabled: !(ctx.sheet.groups?.cols ?? []).length, onClick: () => cmd.ungroup(ctx, "col") },
                    {
                      label: ui("清除全部分组"),
                      disabled: !(ctx.sheet.groups?.rows ?? []).length && !(ctx.sheet.groups?.cols ?? []).length,
                      onClick: () =>
                        cmd.dispatch(ctx, [
                          { type: "ungroup", sheet: ctx.sheet.id, axis: "row", all: true },
                          { type: "ungroup", sheet: ctx.sheet.id, axis: "col", all: true },
                        ]),
                    },
                  ],
                },
                { label: ui("删除重复项…"), icon: <I.dedupe />, onClick: () => p.openPanel({ kind: "dedupe" }) },
                { label: ui("分列…"), icon: <I.split />, onClick: () => p.openPanel({ kind: "split" }) },
                "-",
                { label: ui("保护范围…"), icon: <I.protect />, onClick: () => p.openPanel({ kind: "protect" }) },
                {
                  label: ctx.sheet.gridlines !== false ? ui("隐藏网格线") : ui("显示网格线"),
                  icon: <I.gridlines />,
                  onClick: () => cmd.dispatch(ctx, [{ type: "sheetProps", sheet: ctx.sheet.id, props: { gridlines: ctx.sheet.gridlines === false } }]),
                },
              ] },
            ]}
          />
        )}
      </Drop>
      <div className="tb-actions">
        <Btn title={ui("查找和替换 {0}", K("Ctrl+F"))} onClick={p.openFind}>
          <I.search />
        </Btn>
        <Btn title={ui("评论")} onClick={() => p.openPanel({ kind: "comments", cell: refOf(ctx), compose: true })}>
          <I.comment />
        </Btn>
        {!phone && <Btn
          title={collapsed ? ui("展开工具栏（显示文字）") : ui("折叠工具栏")}
          onClick={() => {
            setCollapsed(!collapsed);
            try {
              localStorage.setItem("pac-sheets-toolbar", collapsed ? "expanded" : "collapsed");
            } catch {}
          }}
        >
          <I.chevronDown size={14} style={{ transform: collapsed ? "none" : "rotate(180deg)" }} />
        </Btn>}
      </div>
    </div>
  );
}

function refOf(ctx: Ctx) {
  const { c, r } = ctx.sel.active;
  let s = "";
  let n = c + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return `${s}${r + 1}`;
}

export { toast };
