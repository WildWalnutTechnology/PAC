import { ui } from "./i18n";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { isDateFormat } from "../shared/format.js";
import { download } from "./api";
import * as cmd from "./commands";
import { exportUrl, type ExportFormat } from "./downloadMenu";
import { I } from "./icons";
import { PhoneIcons } from "./PhoneIcons";
import { useSheetLayout } from "./theme";
import { WorkbookIcon } from "./PhoneHome";
import type { ToolbarProps } from "./Toolbar";
import type { Op, Style } from "./types";
import type { MenuItem } from "./ui";

export type PhoneTool = "insert" | "data" | "format" | "export" | "tools" | "view" | null;
export type PhoneActions = {
  tool: PhoneTool; open: (tool: PhoneTool) => void; editing: boolean; chart: boolean;
  chartAction: () => void; keyboard: () => void; keyboardDisabled: boolean;
};
type Close = { close: () => void };

export function PhoneFormulaKeys({ onKey }: { onKey: (value: string) => void }) {
  // WebKit 取消触屏 pointerdown 后不会合成 click。在 mousedown 保留输入框焦点即可。
  return <div className="ph-keys" role="toolbar" aria-label={ui("公式符号")} onMouseDown={(e) => e.preventDefault()}>
    {["=", "+", "-", "*", "/", "(", ")", ":"].map((value) =>
      <button key={value} onClick={() => onKey(value)}>{value === "*" ? "×" : value}</button>)}
  </div>;
}

export function PhonePanel({ title, subtitle, children, close, done, doneLabel, disabled, full }: Close & {
  title: string; subtitle?: string; children: ReactNode; done?: () => void; doneLabel?: string; disabled?: boolean; full?: boolean;
}) {
  const phone = useSheetLayout() === "phone";
  const ref = useRef<HTMLDialogElement>(null);
  const releaseRow = () => ref.current?.querySelector("[data-ph-pressed]")?.removeAttribute("data-ph-pressed");
  useLayoutEffect(() => {
    const element = ref.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={ref} aria-label={title} className={`ph-panel${full ? " ph-full" : ""}`}
    onCancel={(e) => { e.preventDefault(); close(); }}
    onClick={(e) => { if (!full && e.target === e.currentTarget && e.clientY < e.currentTarget.getBoundingClientRect().top) close(); }}>
    <header>
      <button className="ph-circle" aria-label={phone ? ui("关闭") : ui("取消")} onClick={close}><I.close size={20} /></button>
      <span><strong>{title}</strong>{subtitle && <small>{subtitle}</small>}</span>
      {!phone && <button className="ph-circle" aria-label={ui("完成")} disabled={disabled} onClick={done ?? close}><I.check size={22} /></button>}
    </header>
    <div className="ph-body"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0 || e.pointerType === "mouse" || !(e.target instanceof Element)) return;
        e.target.closest("[data-sheets-phone] .ph-group button.ph-row:enabled")?.setAttribute("data-ph-pressed", "");
      }}
      onPointerUp={releaseRow} onPointerCancel={releaseRow} onLostPointerCapture={releaseRow} onScroll={releaseRow}>
      {children}
      {!phone && doneLabel && <button className="ph-action" disabled={disabled} onClick={done}>{doneLabel}</button>}
    </div>
    {phone && done && <footer className="dialog-foot">
      <button type="button" className="btn" onClick={close}>{ui("取消")}</button>
      <button type="button" className="btn primary" disabled={disabled} onClick={done}>{doneLabel ?? ui("完成")}</button>
    </footer>}
  </dialog>;
}

export function Segments({ items, active, choose }: { items: string[]; active: string; choose: (tab: string) => void }) {
  return <div className="ph-segments">{items.map((tab) =>
    <button key={tab} aria-pressed={tab === active} onClick={() => choose(tab)}>{tab}</button>)}</div>;
}

function Items({ items, close }: Close & { items: MenuItem[] }) {
  const [path, setPath] = useState<MenuItem[][]>([]);
  const sub = path.at(-1);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (list.current?.parentElement) list.current.parentElement.scrollTop = 0;
  }, [sub]);
  return <div ref={list} className="ph-group">
    {sub && <button className="ph-row" onClick={() => setPath(path.slice(0, -1))}><I.chevronLeft size={20} /> {ui("返回上级菜单")}</button>}
    {(sub ?? items).map((item, i) => {
      if (item === "-" || !("label" in item)) return null;
      return <button className={item.danger ? "ph-row danger" : "ph-row"} key={i} disabled={item.disabled} onClick={() => {
        if (Array.isArray(item.submenu)) return setPath([...path, item.submenu]);
        close();
        item.onClick?.();
      }}>
        {item.icon}<span className="tb-flex">{item.label}</span>
        {item.checked && <I.check size={20} />}{item.submenu && <I.chevronRight />}
      </button>;
    })}
  </div>;
}

export function SwitchRow({ checked, toggle, children }: { checked: boolean; toggle: (value: boolean) => void; children: ReactNode }) {
  return <button role="switch" aria-checked={checked} className="ph-row" onClick={() => toggle(!checked)}>
    {children}<span className="ph-switch" />
  </button>;
}

function Data({ p, views, close }: Close & { p: ToolbarProps; views: MenuItem[] }) {
  const { ctx } = p;
  const [filter, setFilter] = useState(false);
  const [frozen, setFrozen] = useState<boolean | null>(null);
  const done = () => {
    if (frozen !== null && frozen !== (ctx.sheet.frozen.cols > 0)) cmd.freeze(ctx, ctx.sheet.frozen.rows, frozen ? 1 : 0);
    close();
  };
  const run = (action: () => void) => { close(); action(); };
  const destinations = [
    [PhoneIcons.conditional, ui("条件格式"), () => p.openPanel({ kind: "condFormat" })],
    [PhoneIcons.pivot, ui("数据透视表"), p.insertPivot],
    [PhoneIcons.range, ui("名称管理"), p.manageNames],
    [PhoneIcons.dedupe, ui("删除重复项"), () => p.openPanel({ kind: "dedupe" })],
    [PhoneIcons.protect, ui("保护范围"), () => p.openPanel({ kind: "protect" })],
  ] as const;
  return <PhonePanel title={filter ? ui("筛选视图") : ui("数据")} close={() => filter ? setFilter(false) : close()} done={done}>
    {filter ? <Items items={views} close={close} /> : <>
      <div className="ph-group">
        <button className="ph-row" onClick={() => run(() => cmd.quickSort(ctx, true))}><PhoneIcons.ascending size={22} />{ui("按数值升序")}</button>
        <button className="ph-row" onClick={() => run(() => cmd.quickSort(ctx, false))}><PhoneIcons.descending size={22} />{ui("按数值降序")}</button>
        <button className="ph-row" onClick={() => setFilter(true)}><PhoneIcons.filter size={22} />{ui("筛选视图")}<I.chevronRight /></button>
        <SwitchRow checked={frozen ?? ctx.sheet.frozen.cols > 0} toggle={setFrozen}><PhoneIcons.freeze size={22} />{ui("冻结首列")}</SwitchRow>
      </div>
      <div className="ph-group">
        {destinations.map(([Icon, label, action]) =>
          <button key={label} className="ph-row" onClick={() => run(action)}><Icon size={22} />{label}<I.chevronRight /></button>)}
      </div>
    </>}
  </PhonePanel>;
}

const numberFormats = [
  ["general", ui("常规"), <b>Aa</b>], ["number", ui("数字"), <b>＃</b>], ["percent", ui("百分比"), <I.percent size={21} />],
  ["currency", ui("货币"), <I.yuan size={21} />], ["date", ui("日期和时间"), <I.calendar size={21} />],
] as const;
type Kind = typeof numberFormats[number][0];

function numberKind(nf?: string): Kind {
  if (!nf || nf === "General") return "general";
  if (isDateFormat(nf)) return "date";
  if (nf.includes("%")) return "percent";
  if (/[¥$€]/.test(nf)) return "currency";
  return "number";
}

function Format({ p, close }: Close & { p: ToolbarProps }) {
  const { ctx, style } = p;
  const [tab, setTab] = useState(ui("数字"));
  const [changes, setChanges] = useState<Partial<Style>>({});
  const [border, setBorder] = useState("");
  const [numbers, setNumbers] = useState({
    kind: numberKind(style.nf), grouped: !!style.nf?.includes("#,"), decimals: style.nf?.match(/\.(0+)/)?.[1].length ?? 0,
  });
  const [formatted, setFormatted] = useState(false);
  const setNumber = (patch: Partial<typeof numbers>) => { setNumbers({ ...numbers, ...patch }); setFormatted(true); };
  const draft = { ...style, ...changes };
  const done = () => {
    const ops: Op[] = [];
    const patch: Record<string, unknown> = { ...changes };
    if (formatted) {
      const { grouped, decimals, kind } = numbers;
      const number = (grouped ? "#,##0" : "0") + (decimals ? "." + "0".repeat(decimals) : "");
      patch.nf = kind === "general" ? null : kind === "date" ? "yyyy/mm/dd hh:mm" :
        kind === "percent" ? number + "%" : kind === "currency" ? (style.nf?.match(/[¥$€]/)?.[0] ?? "¥") + number : number;
    }
    const ranges = cmd.selectedRanges(ctx);
    if (ranges.length && Object.keys(patch).length) ops.push({ type: "setStyle", sheet: ctx.sheet.id, ranges, patch });
    if (border) for (const range of ranges) ops.push({ type: "border", sheet: ctx.sheet.id, range, mode: border, line: { c: "#1f2329", s: "thin" } });
    if (ops.length) cmd.dispatch(ctx, ops, { label: ui("单元格格式"), requireUnchanged: true });
    close();
  };
  const swatches = ["#ffffff", "#f2f2f7", "#ddf3e7", "#b5e5fc", "#fff1b6", "#ffe1df", "#ffb68e", "#c9bcff", "#00845f", "#0066d5", "#ec524c", "#121214"];
  const color = (key: "bg" | "fc") => <div className="ph-swatches">{swatches.map((value) =>
    <button key={value} aria-label={value} aria-pressed={draft[key] === value} style={{ backgroundColor: value }}
      onClick={() => setChanges({ ...changes, [key]: value })}>{draft[key] === value && <I.check size={20} />}</button>)}
    <label>{ui("自定颜色")}<input type="color" value={draft[key] ?? "#00845f"} onChange={(e) => setChanges({ ...changes, [key]: e.target.value })} /></label>
  </div>;
  return <PhonePanel title={ui("单元格格式")} close={close} done={done}>
    <Segments items={[ui("文本"), ui("数字"), ui("边框"), ui("填充")]} active={tab} choose={setTab} />
    {tab === ui("数字") && <>
      <div className="ph-group ph-formats">
        {numberFormats.map(([kind, label, icon]) =>
          <button className="ph-row" key={kind} aria-pressed={kind === numbers.kind} onClick={() => setNumber({ kind })}>
            {icon}{label}{kind === numbers.kind && <I.check size={22} />}
          </button>)}
      </div>
      {!["general", "date"].includes(numbers.kind) && <div className="ph-group">
        <SwitchRow checked={numbers.grouped} toggle={(grouped) => setNumber({ grouped })}>{ui("千位分隔符")}</SwitchRow>
        <label className="ph-row">{ui("小数位数")}
          <select aria-label={ui("小数位数")} value={numbers.decimals} onChange={(e) => setNumber({ decimals: Number(e.target.value) })}>
            {Array.from({ length: Math.max(numbers.decimals, 10) + 1 }, (_, i) => <option key={i}>{i}</option>)}
          </select>
        </label>
      </div>}
    </>}
    {tab === ui("文本") && <>
      <div className="ph-group">
        {([["b", ui("粗体"), I.bold], ["i", ui("斜体"), I.italic], ["u", ui("下划线"), I.underline], ["s", ui("删除线"), I.strike]] as const)
          .map(([key, label, Icon]) => <SwitchRow key={key} checked={!!draft[key]} toggle={(on) => setChanges({ ...changes, [key]: on })}>
            <Icon size={20} />{label}
          </SwitchRow>)}
        <label className="ph-row">{ui("字号")}<select value={draft.fs ?? 14} onChange={(e) => setChanges({ ...changes, fs: Number(e.target.value) })}>
          {[9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 26, 28, 36, 48, 72].map((n) => <option key={n}>{n}</option>)}
        </select></label>
      </div>
      <div className="ph-group"><div className="ph-row">{ui("文字颜色")}</div>{color("fc")}</div>
    </>}
    {tab === ui("边框") && <div className="ph-group">
      {[["all", ui("所有边框")], ["outer", ui("外侧框线")], ["inner", ui("内部框线")], ["bottom", ui("下框线")], ["top", ui("上框线")], ["none", ui("无边框")]]
        .map(([mode, label]) => <button key={mode} aria-pressed={border === mode} className="ph-row" onClick={() => setBorder(mode)}>
          <I.border size={20} />{label}{border === mode && <I.check size={20} />}
        </button>)}
    </div>}
    {tab === ui("填充") && <div className="ph-group"><div className="ph-row">{ui("填充颜色")}</div>{color("bg")}</div>}
  </PhonePanel>;
}

function Export({ ctx, close }: Close & { ctx: cmd.Ctx }) {
  const [format, setFormat] = useState<ExportFormat>("xlsx");
  const formats = [
    ["xlsx", ui("Excel 工作簿"), ui("XLSX · 保留图表和格式")],
    ["ods", ui("OpenDocument 工作簿"), ui("ODS · 保留常用公式和基本格式")],
    ["csv", ui("逗号分隔值"), ui("CSV · 仅当前工作表")],
    ["tsv", ui("制表符分隔值"), ui("TSV · 仅当前工作表")],
  ] as const;
  const { ctl, sheet } = ctx;
  const enabled = cmd.canExport(ctl) && ctl.saveState === "saved";
  const save = () => {
    if (!cmd.canExport(ctl) || ctl.saveState !== "saved") return;
    download(exportUrl(ctl, format, format === "csv" || format === "tsv" ? sheet : undefined));
    close();
  };
  return <PhonePanel title={ui("导出表格")} close={close} done={save} doneLabel={ui("导出到文件")} disabled={!enabled}>
    <div className="ph-group ph-export">
      <WorkbookIcon size={66} /><span className="ph-copy"><strong>{ctl.doc.title}</strong><small>{ui("{0} 张工作表", ctl.doc.sheets.length)}</small></span>
    </div>
    <div className="ph-group">
      {formats.map(([key, name, hint]) => (
        <button key={key} className="ph-row" aria-pressed={format === key} onClick={() => setFormat(key)}>
          {key === "xlsx" || key === "ods" ? <PhoneIcons.pivot size={21} /> : <I.template size={21} />}
          <span className="ph-copy">{name}<small>{hint}</small></span>{format === key && <I.check size={22} />}
        </button>
      ))}
    </div>
  </PhonePanel>;
}

export function PhoneTools({ p, actions, insert, views }: {
  p: ToolbarProps; actions: PhoneActions; insert: MenuItem[]; views: MenuItem[];
}) {
  const { tool, open } = actions;
  const close = () => open(null);
  return <>
    <div className="ph-tools" role="toolbar" aria-label={ui("表格工具栏")}>
      <button aria-label={ui("撤销")} disabled={!p.canUndo} onClick={p.undo}><PhoneIcons.undo size={21} /><span>{ui("撤销")}</span></button>
      <button aria-label={ui("单元格格式")} onClick={() => open("format")}><PhoneIcons.brush size={21} /><span>{ui("格式")}</span></button>
      <button aria-label={ui("数据")} onClick={() => open("data")}><PhoneIcons.filter size={21} /><span>{ui("数据")}</span></button>
      <button aria-label={actions.chart ? ui("编辑图表") : ui("插入图表")} onClick={actions.chartAction}><PhoneIcons.chart size={21} /><span>{ui("图表")}</span></button>
      <button aria-label={ui("评论")} onClick={() => p.openPanel({ kind: "comments" })}><PhoneIcons.comment size={21} /><span>{ui("评论")}</span></button>
      <button aria-label={ui("编辑单元格")} disabled={actions.keyboardDisabled} onClick={actions.keyboard}><PhoneIcons.keyboard size={21} /><span>{ui("编辑")}</span></button>
    </div>
    {tool === "insert" && <PhonePanel title={ui("插入")} close={close}><Items items={insert} close={close} /></PhonePanel>}
    {tool === "data" && <Data p={p} views={views} close={close} />}
    {tool === "format" && <Format p={p} close={close} />}
    {tool === "export" && <Export ctx={p.ctx} close={close} />}
  </>;
}
