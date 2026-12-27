import { ui } from "./i18n";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState } from "react";
import { refName } from "../shared/formula.js";
import { checkProtection, editsPivotResult } from "../shared/protection.js";
import { discardPending, sizeText, uploadLimit, uploadPending } from "./attachmentTransfer";
import { requestId } from "./creation";
import { type Ctx, single } from "./commands";
import { getVisitor } from "./Mention";
import { I } from "./icons";
import type { FileRef, Sheet } from "./types";
import { toast } from "./ui";

type Point = { c: number; r: number };
type Target = Point & { sheet: Sheet; version: number; ref: string };
type Entry = { file: File; key: string; loaded: number; error?: string; meta?: FileRef; attempted?: boolean };
type Job = {
  target: Target; items: Entry[]; index: number; controller: AbortController;
  running: boolean; message: string; verify: boolean;
};
export type UploadHandle = {
  pick: (point?: Point) => void;
  drop: (files: File[], point: Point) => void;
  active: () => boolean;
};

function check(ctx: Ctx, target: Target) {
  const { ctl } = ctx;
  const { c, r, ref } = target;
  const sheet = ctl.sheet(target.sheet.id);
  if (ctl.readOnly || !sheet || c < 0 || c >= sheet.cols || r < 0 || r >= sheet.rows) throw new Error(ui("请选择可以编辑的单元格"));
  const op = { type: "setCells", cells: { [ref]: null } };
  checkProtection(ctl.doc, sheet, op, getVisitor());
  if (editsPivotResult(sheet, op)) throw new Error(ui("不能将附件添加到透视结果中"));
  if (sheet.styles[ref]?.img) throw new Error(ui("此处已有单元格图片，请选择其他位置添加附件"));
  return sheet;
}

function targetFor(ctx: Ctx, point: Point): Target {
  const merge = ctx.layout.mergeAt(point.c, point.r);
  if (merge) point = { c: merge.c0, r: merge.r0 };
  return { ...point, sheet: ctx.ctl.sheet(ctx.sheet.id)!, version: ctx.ctl.base.version, ref: refName(point.c, point.r) };
}

function release(id: string, job: Job, committed = false) {
  job.controller.abort();
  for (const item of job.items) {
    if (item.attempted && !(committed && item.meta)) void discardPending(id, item.key);
  }
}

// 上传进度只刷新这个小窗口。使用同一请求标识重试，不会重复上传已经核对成功的文件。
export const AttachmentUploads = forwardRef<UploadHandle, { ctx: Ctx }>(function AttachmentUploads({ ctx }, handle) {
  const latest = useRef(ctx);
  const alive = useRef(false);
  const active = useRef<Job | null>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [mini, minimize] = useState(false);
  const id = ctx.ctl.id;
  useLayoutEffect(() => { latest.current = ctx; });
  useEffect(() => {
    alive.current = true;
    const leave = (e: BeforeUnloadEvent) => {
      if (!active.current) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", leave);
    return () => {
      alive.current = false;
      window.removeEventListener("beforeunload", leave);
      if (active.current) release(id, active.current);
      active.current = null;
    };
  }, [id]);
  const finish = (job: Job, target: Target) => {
    if (job.running || active.current !== job) return;
    const files = job.items.flatMap((item) => item.meta ? [item.meta] : []);
    if (!files.length) return;
    const current = latest.current;
    const { ctl } = current;
    try {
      if (target.version !== ctl.base.version || target.sheet !== ctl.sheet(target.sheet.id)) {
        throw new Error(ui("上传期间表格已更改。请选中要添加附件的位置，再确认。"));
      }
      const sheet = check(current, target);
      const { ref, c, r } = target;
      const old = sheet.styles[ref]?.files ?? [];
      ctl.dispatch([{ type: "setCells", sheet: sheet.id, cells: {}, styles: { [ref]: { files: [...old, ...files] } } }],
        { label: ui("添加附件"), requireUnchanged: true, sheetId: sheet.id, selection: single(c, r) });
      release(id, job, true);
      active.current = null;
      toast(ui("已在 {0} · {1} 添加 {2} 个附件", sheet.name, ref, files.length));
    } catch (error) {
      job.verify = true;
      job.message = error instanceof Error ? error.message : ui("暂时无法添加，请重新选择位置");
      minimize(false);
    }
    redraw();
  };
  const run = async (job: Job) => {
    if (job.running || job !== active.current) return;
    const { signal } = job.controller;
    job.running = true;
    job.message = "";
    for (const [index, item] of job.items.entries()) {
      if (item.meta || uploadLimit(item.file)) continue;
      item.error = "";
      item.attempted = true;
      item.loaded = 0;
      job.index = index;
      redraw();
      try {
        item.meta = await uploadPending(id, item.key, item.file, signal, (n) => {
          if (signal.aborted) return;
          item.loaded = n;
          redraw();
        });
        item.loaded = item.file.size;
      } catch (error) {
        item.error = error instanceof Error ? error.message : ui("上传失败");
      }
      if (signal.aborted) return;
    }
    job.running = false;
    job.index = -1;
    if (job.items.every((v) => v.meta) && !job.verify) finish(job, job.target);
    else { minimize(false); redraw(); }
  };
  const start = (files: File[], target: Target) => {
    if (!files.length) return;
    if (active.current) {
      minimize(false);
      toast(ui("请先处理当前这批附件"), "info");
      return;
    }
    try { check(latest.current, target); }
    catch (error) { toast(error instanceof Error ? error.message : ui("暂时无法添加附件"), "error"); return; }
    const job: Job = {
      target, index: -1, controller: new AbortController(), running: false, message: "", verify: false,
      items: files.map((file) => ({ file, key: requestId(), loaded: 0, error: uploadLimit(file) })),
    };
    active.current = job;
    minimize(false);
    void run(job);
  };
  useImperativeHandle(handle, () => ({
    pick(point) {
      const target = targetFor(ctx, point ?? ctx.sel.active);
      try { check(ctx, target); }
      catch (error) { toast(error instanceof Error ? error.message : ui("暂时无法添加附件"), "error"); return; }
      if (active.current) { minimize(false); toast(ui("请先处理当前这批附件"), "info"); return; }
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.onchange = () => { if (alive.current && id === latest.current.ctl.id) start(Array.from(input.files ?? []), target); };
      input.click();
    },
    drop(files, point) { start(files, targetFor(ctx, point)); },
    active: () => !!active.current,
  }));
  const job = active.current;
  if (!job) return null;
  const { items, target, running, verify } = job;
  const uploaded = items.filter((item) => item.meta).length;
  const retry = items.some((item) => item.error && item.attempted);
  const bytes = items.reduce((sum, item) => sum + item.loaded, 0);
  const total = items.reduce((sum, item) => sum + item.file.size, 0);
  const selected = verify ? targetFor(ctx, ctx.sel.active) : target;
  const destination = selected.sheet.name + " · " + selected.ref;
  return (
    <aside className="file-transfers" aria-label={ui("附件上传")} onMouseDown={(e) => e.stopPropagation()}>
      <div className="file-transfer-title">
        <I.upload size={16} />
        <b>{running ? ui("正在上传") : verify ? ui("确认位置") : ui("上传未完成")} {uploaded}/{items.length}</b>
        <span title={destination}>{destination}</span>
        <button className="icon-btn mini" aria-label={mini ? ui("展开上传列表") : ui("收起上传列表")} onClick={() => minimize(!mini)}>
          {mini ? <I.chevronDown /> : <I.minus />}
        </button>
      </div>
      <progress aria-label={ui("附件上传进度")} max={total || items.length} value={total ? bytes : uploaded} />
      {!mini && <>
        <div className="file-transfer-items">
          {items.map(({ file, key, meta, loaded, error }, index) => (
            <div key={key}>
              <span title={file.name}>{file.name}</span>
              {meta ? <span className="transfer-ready"><I.check size={13} /> {ui("已上传")}</span> :
                error ? <span className="field-error">{error}</span> :
                <span className="muted">{job.index !== index ? ui("等待上传") : loaded >= file.size ? ui("正在核对…") :
                  sizeText(loaded) + " / " + sizeText(file.size)}</span>}
            </div>
          ))}
        </div>
        {job.message && <div className="field-error" role="alert">{job.message}</div>}
        <div className="file-transfer-actions">
          <button className="btn mini" onClick={() => { release(id, job); active.current = null; redraw(); }}>{ui("取消上传")}</button>
          {!running && retry && <button className="btn mini" onClick={() => void run(job)}>{ui("重试失败项")}</button>}
          {!running && uploaded > 0 && <button className="btn mini primary" title={destination} onClick={() => finish(job, selected)}>
            {verify ? ui("添加到 {0}", selected.ref) : ui("只添加已上传的文件")}
          </button>}
        </div>
      </>}
    </aside>
  );
});
