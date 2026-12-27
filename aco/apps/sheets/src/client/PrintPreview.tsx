/// <reference types="vite/client" />
import { ui } from "./i18n";
import { printOnDevice } from "@t3tools/pac-app-sdk/browser";
import paperCss from "./paper.css?inline";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatRange } from "../shared/formula.js";
import { allows } from "../shared/permissions.js";
import { request } from "./api";
import { decodePicture } from "./SheetPicture";
import { canExport, clampToSheet, primary, type Ctx } from "./commands";
import { I } from "./icons";
import { getVisitor } from "./Mention";
import { outputRange, pageIndices, papers, planPrint, type PrintSettings } from "./printLayout";
import { PrintPage, type PrintData } from "./PrintPage";
import type { CondStyles } from "./render";
import type { Workbook } from "./types";

type Props = { ctx: Ctx; condStyles: CondStyles; onClose: () => void };

export function PrintPreview({ ctx, condStyles, onClose }: Props) {
  const { layout, ctl, sheet, sel } = ctx;
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const output = useRef<HTMLDivElement>(null);
  const [job, setJob] = useState<{ data: PrintData; pages: number[] } | null>(null);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [current, setCurrent] = useState(0);
  const [rangeText, setRangeText] = useState("");
  const [selected, setSelected] = useState(false);
  const [settings, setSettings] = useState<PrintSettings>(() => ({
    paper: "A4", landscape: false, scale: "fit", grid: sheet.gridlines !== false, margin: 12,
    title: true, pageNumber: true, repeat: sheet.frozen.rows > 0,
  }));
  const selection = useMemo(() => clampToSheet(sheet, primary(sel)), [sel, sheet]);
  const range = useMemo(() => outputRange(layout, selected ? selection : undefined), [layout, selected, selection]);
  const plan = useMemo(() => planPrint(layout, range, settings), [layout, range, settings]);
  const hidden = useMemo(() => new Set([...sheet.hiddenRows, ...layout.filterHidden]), [layout]);
  const data = useMemo(() => ({ title: ctl.doc.title, layout, plan, hidden, condStyles }), [ctl.doc.title, layout, plan, hidden, condStyles]);
  const index = Math.max(0, Math.min(current, plan.count - 1));
  const zoom = Math.min(1, (size.w - 32) / plan.width, (size.h - 32) / plan.height);
  // 一次只预览当前页。生成打印文档时才展开指定页，避免大表一次挂载数百万个节点。
  const result = useMemo(() => {
    const pages = pageIndices(rangeText, plan.count, 500);
    if (pages.error || !pages.pages) return pages;
    let cells = 0;
    for (const i of pages.pages) {
      const { col, row, repeat } = plan.page(i);
      cells += col.count * (row.count + (repeat?.count ?? 0));
      if (cells > 250000) return { error: ui("打印内容过多，请缩小选区或分批指定页码") };
    }
    return pages;
  }, [plan, rangeText]);

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const observer = new ResizeObserver(([entry]) => setSize({ w: entry.contentRect.width, h: entry.contentRect.height }));
    observer.observe(stage.current!);
    return () => { observer.disconnect(); el.close(); };
  }, []);

  const start = async () => {
    if (checking || job || !result.pages || !canExport(ctl)) return;
    setChecking(true);
    setMessage("");
    try {
      const info = await request<Pick<Workbook, "settings" | "createdBy">>(`api/workbooks/${ctl.id}/permissions`, { signal: AbortSignal.timeout(8000) });
      if (!canExport(ctl) || !allows(info, getVisitor(), "export")) {
        setMessage(ui("表格创建者已关闭打印权限"));
        return;
      }
      setJob({ pages: result.pages, data });
    } catch {
      setMessage(ui("无法确认打印权限，请检查网络后重试"));
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (!job || !output.current) return;
    let disposed = false;
    let timeout: number | undefined;
    const finish = () => setJob(null);
    window.addEventListener("afterprint", finish);
    const images = [...output.current.querySelectorAll("img")];
    const print = async () => {
      try {
        timeout = window.setTimeout(() => {
          disposed = true;
          setMessage(ui("打印内容加载超时，请检查网络或图片来源后重试"));
          finish();
        }, 20000);
        await Promise.all([document.fonts.ready, ...images.map(decodePicture)]);
        window.clearTimeout(timeout);
        if (disposed) return;
        if (!canExport(ctl)) return finish();
        // Reuse the permission-checked pages, including print area, page order and rotation.
        if (printOnDevice(output.current, {
          name: job.data.title || ui("表格"),
          mode: "print",
          paper: job.data.plan,
          css: paperCss + `
            :root { --font: var(--print-font) }
            .paper-sheet { break-inside: avoid }
            .paper-sheet + .paper-sheet { break-before: page }
          `,
        })) return finish();
        // Safari 等浏览器的 print 会提前返回，等待 afterprint 再卸载输出页。
        timeout = window.setTimeout(finish, 120000);
        window.print();
      } catch {
        if (!disposed) {
          setMessage(ui("打印内容加载失败，请检查图片后重试"));
          finish();
        }
      }
    };
    void print();
    return () => { disposed = true; window.clearTimeout(timeout); window.removeEventListener("afterprint", finish); };
  }, [job, ctl]);

  const update = (changes: Partial<PrintSettings>) => {
    setCurrent(0);
    setMessage("");
    setSettings((s) => ({ ...s, ...changes }));
  };
  const busy = !!job || checking;
  return createPortal(
    <>
      <dialog ref={dialog} aria-label={ui("打印预览")} className="print-dialog" onCancel={(e) => { e.preventDefault(); onClose(); }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "p") { e.stopPropagation(); e.preventDefault(); void start(); }
          if ((e.target as HTMLElement).matches("select,input")) return;
          if (e.key === "ArrowLeft") setCurrent(Math.max(0, index - 1));
          if (e.key === "ArrowRight") setCurrent(Math.min(plan.count - 1, index + 1));
        }}>
        <header><I.print size={18} /><strong>{ui("打印预览")}</strong><span>{ctl.doc.title}</span>
          <button className="icon-btn" aria-label={ui("关闭打印预览")} onClick={onClose}><I.close /></button>
        </header>
        <div className="print-main">
          <div className="print-preview">
            <div className="print-stage" ref={stage}>
              {plan.count > 0 && zoom > 0 ? <div style={{ width: plan.width * zoom, height: plan.height * zoom }}>
                <div style={{ transformOrigin: "top left", transform: `scale(${zoom})` }}><PrintPage data={data} index={index} /></div>
              </div> : <span className="muted">{ui("范围内没有可见单元格")}</span>}
            </div>
            <nav>
              <button className="icon-btn" disabled={index <= 0} aria-label={ui("上一页")} onClick={() => setCurrent(index - 1)}><I.chevronLeft /></button>
              <span aria-live="polite">{plan.count ? index + 1 : 0} / {plan.count}</span>
              <button className="icon-btn" disabled={index + 1 >= plan.count} aria-label={ui("下一页")} onClick={() => setCurrent(index + 1)}><I.chevronRight /></button>
            </nav>
          </div>
          <aside>
            <div className="print-options">
              <label>{ui("打印范围")}
                <select aria-label={ui("打印范围")} className="select" value={selected ? "selection" : "sheet"} onChange={(e) => {
                  setSelected(e.target.value === "selection"); setCurrent(0); setRangeText("");
                }}>
                  <option value="sheet">{ui("当前工作表")}</option>
                  <option disabled={sel.ranges.length !== 1} value="selection">{ui("选定区域（{0}）", formatRange(selection))}</option>
                </select>
              </label>
              <label>{ui("纸张大小")}
                <select className="select" value={settings.paper} onChange={(e) => update({ paper: e.target.value as PrintSettings["paper"] })}>
                  {Object.keys(papers).map((size) => <option key={size}>{size}</option>)}
                </select>
              </label>
              <label>{ui("方向")}
                <select aria-label={ui("方向")} className="select" value={settings.landscape ? "horizontal" : "vertical"} onChange={(e) => update({ landscape: e.target.value === "horizontal" })}>
                  <option value="vertical">{ui("纵向")}</option>
                  <option value="horizontal">{ui("横向")}</option>
                </select>
              </label>
              <label>{ui("缩放")}
                <select aria-label={ui("打印缩放")} className="select" value={settings.scale} onChange={(e) => update({ scale: e.target.value === "fit" ? "fit" : Number(e.target.value) })}>
                  <option value="fit">{ui("适应页宽")}</option>
                  {[0.5, 0.75, 1, 1.25, 1.5].map((s) => <option key={s} value={s}>{s * 100}%</option>)}
                </select>
              </label>
              <label>{ui("页边距")}
                <select className="select" value={settings.margin} onChange={(e) => update({ margin: Number(e.target.value) })}>
                  <option value="12">{ui("常规")}</option><option value="6">{ui("窄")}</option><option value="20">{ui("宽")}</option>
                </select>
              </label>
              <label>{ui("页码")}
                <input aria-label={ui("打印页码")} className="input" placeholder={ui("全部，如 1-3, 5")} value={rangeText} onChange={(e) => {
                  const text = e.target.value;
                  setRangeText(text);
                  const page = Number.parseInt(text);
                  if (page >= 1 && page <= plan.count) setCurrent(page - 1);
                }} />
              </label>
              <div className="print-checks">
                {([["title", ui("显示标题")], ["pageNumber", ui("显示页码")], ["grid", ui("显示网格线")], ["repeat", ui("重复冻结行")]] as const).map(([key, label]) =>
                  key === "repeat" && (sheet.frozen.rows <= range.r0 || range.r1 < sheet.frozen.rows) ? null :
                  <label key={key}><input type="checkbox" checked={settings[key]} onChange={(e) => update({ [key]: e.target.checked })} />{label}</label>)}
              </div>
              {(result.error || message) && <div className="print-error" role="alert">{message || result.error}</div>}
              <div className="muted">{ui("隐藏的行列不会打印。可在系统打印窗口中选择存储为 PDF。")}</div>
            </div>
            <div className="print-actions">
              <button className="btn" onClick={onClose}>{ui("取消")}</button>
              <button className="btn primary" disabled={busy || !!result.error} onClick={start}>{busy ? ui("准备中…") : ui("打印")}</button>
            </div>
          </aside>
        </div>
      </dialog>
      {job && <div ref={output} className="print-output">
        <style>{`@page { size: ${job.data.plan.settings.paper} ${job.data.plan.settings.landscape ? "landscape" : "portrait"}; margin: 0; }`}</style>
        {job.pages.map((page) => <PrintPage key={page} data={job.data} index={page} />)}
      </div>}
    </>, document.body,
  );
}
