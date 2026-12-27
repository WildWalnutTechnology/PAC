import { ui, uiLocale } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatCell } from "../shared/format.js";
import { request } from "./api";
import { type Ctx, canCopy, canExport } from "./commands";
import { FilePreview } from "./FilePreview";
import { fileIcon } from "./AttachmentCard";
import { type CellEntry, type CellInfo, copyHistoricalCell, historyImageUrl } from "./historyClipboard";
import { I } from "./icons";
import type { FileRef, Raw } from "./types";
import { Avatar, relativeTime, toast } from "./ui";

function CellValue({ ctx, value, info, cell, previous }: {
  ctx: Ctx; value: Raw | null; info?: CellInfo; cell: string; previous: boolean;
}) {
  const [copying, setCopying] = useState(false);
  const active = useRef<AbortController | null>(null);
  const allowed = canCopy(ctx.ctl);
  useEffect(() => () => active.current?.abort(), [allowed]);
  const [preview, show] = useState<FileRef | string | null>(null);
  const [failed, fail] = useState(false);
  const text = typeof value === "number" ? formatCell(value, info?.nf).text : String(value ?? "");
  const image = info?.image && historyImageUrl(ctx.ctl.id, info.image);
  const empty = !text && !info?.files?.length && !info?.link && info?.image === undefined;
  const label = previous ? ui("复制修改前内容") : ui("复制修改后内容");
  const copy = async () => {
    if (copying || !allowed) return;
    const job = new AbortController();
    active.current = job;
    try {
      setCopying(true);
      await copyHistoricalCell(ctx, cell, value, info, job.signal);
      if (!job.signal.aborted) toast(ui("已复制"));
    } catch (error) {
      if (!job.signal.aborted) toast(error instanceof Error ? error.message : ui("暂时无法复制"), "error");
    } finally {
      active.current = null;
      setCopying(false);
    }
  };
  useEffect(() => {
    if (typeof preview !== "string") return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") show(null);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [preview]);
  return (
    <div className={"cell-version" + (previous ? " previous" : "")}>
      <span className="cell-value-key">{previous ? ui("修改前") : ui("修改后")}</span>
      <div className="cell-value-body">
        {empty && <span className="muted">{ui("空白")}</span>}
        {text && <div className="cell-value-text">{text}</div>}
        {info?.link && <span className="cell-value-link" title={info.link}><I.link size={13} />{info.link}</span>}
        {image && !failed && <button className="cell-value-photo" aria-label={ui("预览历史图片")} onClick={() => show(image)}>
          <img src={image} loading="lazy" alt={ui("单元格图片")} onError={() => fail(true)} />
        </button>}
        {(failed || info?.image === null) && <span className="muted">{ui("原图不可用")}</span>}
        {info?.files?.map((file, i) => (
          <button className="cell-value-file" key={i} title={file.name} onClick={() => show(file)}>
            {fileIcon(file)} <span>{file.name}</span>
          </button>
        ))}
      </div>
      {!empty && <button className="icon-btn mini" aria-label={label} data-tip={allowed ? label : ui("创建者已关闭复制权限")}
        disabled={copying || failed || info?.image === null || !allowed} onClick={() => void copy()}>
        {copying ? <I.clock size={14} /> : <I.copy size={14} />}
      </button>}
      {preview && (typeof preview === "string" ? createPortal(
        <div className="image-preview" role="dialog" aria-label={ui("历史图片")} onClick={() => show(null)}>
          <img src={preview} alt={ui("历史图片")} onClick={(e) => e.stopPropagation()} />
          <div className="cell-preview-controls">
            {canExport(ctx.ctl) && <a className="icon-btn" aria-label={ui("下载图片")} href={preview + "?download=1"} download
              onClick={(e) => e.stopPropagation()}><I.download /></a>}
            <button className="icon-btn" aria-label={ui("关闭预览")} onClick={() => show(null)}><I.close /></button>
          </div>
        </div>, document.body,
      ) : <FilePreview ctl={ctx.ctl} file={preview} onClose={() => show(null)} />)}
    </div>
  );
}

export function CellHistoryPanel({ ctx, cell }: { ctx: Ctx; cell: string }) {
  const [entries, setEntries] = useState<CellEntry[] | null>(null);
  const [failed, fail] = useState(false);
  const [retry, reload] = useState(0);
  const [limit, more] = useState(30);
  const { ctl, sheet } = ctx;
  useEffect(() => {
    const abort = new AbortController();
    fail(false);
    const params = new URLSearchParams({ sheet: sheet.id, cell });
    request<{ entries: CellEntry[] }>(`api/workbooks/${ctl.id}/cellhistory?${params}`, {
      cache: "no-store", signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
    }).then(({ entries: result }) => {
      if (!Array.isArray(result) || result.some((e) => e?.sheet !== sheet.id || e.ref !== cell || typeof e.by !== "string")) throw new Error();
      if (!abort.signal.aborted) setEntries(result);
    }).catch(() => {
      if (!abort.signal.aborted) {
        fail(true);
        setEntries(null);
      }
    });
    return () => abort.abort();
  }, [cell, sheet.id, ctl.id, ctl.doc.version, retry]);
  return (
    <div className="panel-section cell-history">
      <div className="cell-history-title"><b>{sheet.name} · {cell}</b>
        <button className="link-btn" onClick={() => reload(retry + 1)}>{ui("刷新")}</button>
      </div>
      <div className="muted">{ui("记录内容变化，包括图片、附件和链接。")}</div>
      {failed ? <div className="field-error">{ui("暂时无法获取记录，请刷新后重试")}</div> :
        !entries ? <div className="empty-hint">{ui("正在读取记录…")}</div> :
        !entries.length && <div className="empty-hint">{ui("此位置还没有修改记录")}</div>}
      {entries?.slice(0, limit).map((entry, i) => (
        <section className="cell-log" key={(entry.version ?? entry.at + i) + ":" + (entry.kind ?? "edit")}>
          <div className="comment-meta"><Avatar name={entry.by} size={22} /><b>{entry.by}</b>
            <span className="muted" title={new Date(entry.at).toLocaleString(uiLocale)}>{relativeTime(entry.at)}</span>
          </div>
          {entry.kind ? <div className="cell-event"><I.history size={15} />
            {entry.kind === "pivot" ? ui("插入了数据透视表") : entry.kind === "undo" ? ui("撤销删除，恢复了此单元格") :
              ui("将表格还原到版本 {0}", entry.restoredVersion)}
          </div> : <>
            <CellValue ctx={ctx} value={entry.before} info={entry.beforeInfo} cell={cell} previous />
            <CellValue ctx={ctx} value={entry.after} info={entry.afterInfo} cell={cell} previous={false} />
          </>}
        </section>
      ))}
      {entries && entries.length > limit && <button className="link-btn" onClick={() => more(limit + 30)}>{ui("加载更多（剩余 {0}）", entries.length - limit)}</button>}
    </div>
  );
}
