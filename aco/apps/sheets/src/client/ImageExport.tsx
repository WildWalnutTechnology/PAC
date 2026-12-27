import { ui } from "./i18n";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatRange } from "../shared/formula.js";
import { allows } from "../shared/permissions.js";
import { request } from "./api";
import { ChartView } from "./Chart";
import { canCreateImage, type Ctx } from "./commands";
import { I } from "./icons";
import { imageArea, renderImage } from "./sheetImage";
import { getVisitor } from "./Mention";
import type { CondStyles } from "./render";
import type { Chart, Rect, Workbook } from "./types";
import { toast } from "./ui";

type Props = {
  ctx: Ctx; condStyles: CondStyles; selection: Rect | null; onClose: () => void;
  chart?: Chart; chartAction?: "save" | "copy";
};
type Result = Awaited<ReturnType<typeof renderImage>> & { url: string };

export function ImageExport({ ctx, condStyles, selection, chart, chartAction, onClose }: Props) {
  const { ctl, layout, sheet } = ctx;
  const area = useMemo(() => imageArea(layout, selection ?? undefined, chart), [layout, selection, chart]);
  const charts = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [background, setBackground] = useState(false);
  const [zoom, setZoom] = useState<number | null>(null);
  const [picture, setPicture] = useState<Result | null>(null);
  const current = useRef<Result | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const direct = useRef(chartAction ?? (selection ? "copy" : undefined));
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    const observer = new ResizeObserver(([entry]) => setSize({ w: entry.contentRect.width, h: entry.contentRect.height }));
    observer.observe(stage.current!);
    return () => { observer.disconnect(); modal.close(); };
  }, []);

  async function deliver(image: Result, action: "copy" | "save") {
    if (!canCreateImage(ctl)) return;
    setBusy(true);
    setError("");
    try {
      const meta = await request<Pick<Workbook, "settings" | "createdBy">>(`api/workbooks/${ctl.id}/permissions`, { signal: AbortSignal.timeout(8000) });
      const visitor = getVisitor();
      if (!canCreateImage(ctl) || !allows(meta, visitor, "copy") || !allows(meta, visitor, "export")) {
        setError(ui("需要表格复制和下载权限"));
        return;
      }
      if (current.current !== image) return;
      if (action === "copy") {
        try {
          await navigator.clipboard.write([new ClipboardItem({ "image/png": image.blob })]);
        } catch {
          setError(ui("无法写入剪贴板，请允许浏览器访问剪贴板，或点击保存到本地"));
          return;
        }
        toast(ui("图片已复制"));
      } else {
        const a = document.createElement("a");
        const suffix = selection ? formatRange(selection).replace(":", "-") : chart ? chart.title || ui("图表") : "";
        const name = [ctl.doc.title, sheet.name, suffix].filter(Boolean).join("-").replace(/[\\/:*?"<>|]/g, "-");
        a.download = name.slice(0, 120) + ".png";
        a.href = image.url;
        a.click();
      }
      close.current();
    } catch {
      setError(ui("无法确认表格权限，请检查网络后重试"));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    setPicture(null);
    setError("");
    setZoom(null);
    const timeout = window.setTimeout(() => {
      controller.abort();
      setError(ui("生成图片超时，请检查网络或图片来源"));
    }, 20000);
    void renderImage(layout, area, condStyles, background, charts.current!, controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(data.blob);
      current.current = { ...data, url };
      setPicture(current.current);
    }).catch((cause) => {
      if (controller.signal.aborted) return;
      controller.abort();
      setError(cause instanceof Error && !(cause instanceof DOMException) ? cause.message : ui("无法生成图片，请检查图片来源是否允许导出"));
    }).finally(() => window.clearTimeout(timeout));
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
      current.current = null;
      if (url) URL.revokeObjectURL(url);
    };
  }, [layout, area, condStyles, background, attempt]);

  useEffect(() => {
    if (picture && direct.current) {
      const action = direct.current;
      direct.current = undefined;
      void deliver(picture, action);
    }
  }, [picture]);

  const fit = picture ? Math.min(1, size.w / picture.width, size.h / picture.height) : 1;
  const factor = zoom ?? Math.max(0.01, fit);
  const step = (delta: number) => setZoom(Math.max(0.05, Math.min(3, Math.round(factor * 10 + delta) / 10)));
  return createPortal(
    <dialog ref={dialog} className="image-export" aria-label={ui("导出为图片")} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <header>
        <I.image size={18} /><strong>{selection ? ui("复制为图片") : chart ? ui("图表图片") : ui("导出为图片")}</strong>
        <span>{sheet.name} · {area.b ? formatRange(area.b) : chart?.title || ui("图表")}</span>
        <button className="icon-btn" aria-label={ui("关闭图片预览")} onClick={onClose}><I.close /></button>
      </header>
      <div ref={charts} className="png-charts" aria-hidden>
        {area.charts.map((chart) => <div key={chart.id} style={{ width: chart.w, height: chart.h }}>
          <ChartView chart={chart} {...layout.chartInput(chart.sourceSheet)} paper />
        </div>)}
      </div>
      <div ref={stage} className="image-stage">
        {picture
          ? <img className="preview-png" src={picture.url} width={Math.max(1, Math.round(picture.width * factor))} alt={ui("{0}图片预览", sheet.name)} />
          : !error && <span className="muted">{ui("正在生成图片…")}</span>}
      </div>
      {error && <div className="image-error" role="alert">
        {error}
        {!picture && <button className="btn" onClick={() => setAttempt((n) => n + 1)}>{ui("重新生成")}</button>}
      </div>}
      <footer>
        <label><input type="checkbox" checked={background} disabled={busy} onChange={(e) => setBackground(e.target.checked)} />{ui("显示背景")}</label>
        <div className="image-zoom">
          <button className="icon-btn" aria-label={ui("缩小图片")} disabled={!picture || factor <= 0.05} onClick={() => step(-1)}><I.minus size={14} /></button>
          <button className="image-zoom-value" disabled={!picture} title={ui("实际大小")} onClick={() => setZoom(1)}>{Math.round(factor * 100)}%</button>
          <button className="icon-btn" aria-label={ui("放大图片")} disabled={!picture || factor >= 3} onClick={() => step(1)}><I.plus size={14} /></button>
          <button className="icon-btn" aria-label={ui("适应窗口")} title={ui("适应窗口")} disabled={!picture} onClick={() => setZoom(null)}><I.resize /></button>
        </div>
        <div className="image-actions">
          <button className="btn" disabled={!picture || busy} onClick={() => picture && deliver(picture, "save")}>{ui("保存到本地")}</button>
          <button className="btn primary" disabled={!picture || busy} onClick={() => picture && deliver(picture, "copy")}>{ui("复制图片")}</button>
        </div>
      </footer>
    </dialog>, document.body);
}
