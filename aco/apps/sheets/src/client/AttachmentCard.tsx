import { ui } from "./i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { refName } from "../shared/formula.js";
import { fileUrl, sizeText } from "./attachmentTransfer";
import { fileColor, gridFile, isFile } from "./attachmentLayout";
import { COL_HEADER_H, ROW_HEADER_W } from "./layout";
import { canExport, dispatch, single, type Ctx } from "./commands";
import { I } from "./icons";
import type { FileRef } from "./types";
import { promptDialog, toast } from "./ui";

export function fileIcon(file: FileRef) {
  const color = fileColor(file);
  const grid = gridFile(file);
  return (
    <svg className="attachment-glyph" viewBox="0 0 18 20" fill="none" aria-hidden>
      <path fill={color} d="M4 1h7l5 5v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2Z" />
      <path fill="white" fillOpacity=".55" d="M11 1v4a1 1 0 0 0 1 1h4Z" />
      {grid ? <path d="M5 9h8v6H5zM5 12h8M8 9v6" stroke="white" /> :
        <path d="M5.5 9h7m-7 3h7m-7 3h4.5" stroke="white" strokeWidth="1.2" strokeLinecap="round" />}
    </svg>
  );
}

type Props = {
  ctx: Ctx;
  point: { c: number; r: number };
  files: FileRef[];
  rect: { x: number; y: number; w: number; h: number };
  size: { w: number; h: number };
  onPreview: (f: FileRef) => void;
  onAdd: () => void;
  onEnter: () => void;
  onLeave: () => void;
};

export function useAttachmentHover(id: string) {
  const [point, setPoint] = useState<Props["point"] | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const keep = () => window.clearTimeout(timer.current);
  const reset = () => { keep(); setPoint(null); };
  const leave = () => {
    keep();
    if (point) timer.current = window.setTimeout(() => setPoint(null), 280);
  };
  const visit = (c: number, r: number) => {
    keep();
    timer.current = window.setTimeout(() => setPoint({ c, r }), 180);
  };
  useEffect(() => {
    setPoint(null);
    return () => window.clearTimeout(timer.current);
  }, [id]);
  return { point, keep, leave, visit, reset };
}

function nameError(input: string) {
  const s = input.trim();
  if (!s || s === "." || s === "..") return ui("请输入文件名");
  if (s.length > 200) return ui("文件名不能超过 200 个字符");
  if (/[\u0000-\u001f\u007f\\/:\u202a-\u202e\u2066-\u2069]/.test(s)) return ui("文件名不能包含斜杠、冒号或控制字符");
  return null;
}

export function AttachmentCard({ ctx, point, files, rect, size, onPreview, onAdd, onEnter, onLeave }: Props) {
  const { ctl, sheet } = ctx;
  const { c, r } = point;
  const ref = refName(c, r);
  const card = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const search = files.length > 8;
  const filter = search ? query.trim().toLowerCase() : "";
  const entries = files.map((file, index) => ({ file, index })).filter(({ file }) =>
    !filter || String(file?.name ?? "").toLowerCase().includes(filter));
  const changes = (index: number, name?: string) => {
    const next = files.slice();
    if (name) next[index] = { ...next[index], name };
    else next.splice(index, 1);
    dispatch({ ...ctx, sel: single(c, r) }, [{
      type: "setCells", sheet: sheet.id, cells: {}, styles: { [ref]: { files: next.length ? next : null } },
    }], { label: name ? ui("重命名附件") : ui("移除附件"), requireUnchanged: true });
  };
  const rename = async (file: FileRef, index: number) => {
    const old = ctl.sheet(sheet.id);
    const version = ctl.base.version;
    const name = (await promptDialog({ title: ui("重命名附件"), value: file.name, validate: nameError }))?.trim();
    if (!name || name === file.name) return;
    if (old !== ctl.sheet(sheet.id) || version !== ctl.base.version || !old || old.styles[ref]?.files?.[index]?.id !== file.id) {
      toast(ui("表格已更改，请核对附件后重新命名"), "info");
      return;
    }
    changes(index, name);
  };
  const top = rect.y + rect.h + 4;
  const below = size.h - top - 5;
  const space = Math.max(below, rect.y - 9);
  useLayoutEffect(() => {
    const node = card.current;
    if (!node) return;
    const h = node.offsetHeight;
    const y = h <= below ? top : rect.y - h - 4;
    node.style.top = Math.max(4, Math.min(size.h - h - 4, y)) + "px";
  });
  if (rect.x + rect.w <= ROW_HEADER_W || rect.y + rect.h <= COL_HEADER_H || rect.x >= size.w || rect.y >= size.h || !rect.w || !rect.h) return null;
  const width = Math.min(354, size.w - 12);
  const left = Math.max(6, Math.min(size.w - width - 6, rect.x));
  const maxHeight = Math.max(96, Math.min(size.h - 8, Math.max(145, space), 338));
  return (
    <div className="attach-card" ref={card} style={{ left, width, maxHeight }}
      role="region" aria-label={ui("{0} 附件", ref)} onMouseEnter={onEnter} onMouseLeave={onLeave}
      onMouseDown={(e) => e.stopPropagation()} onFocus={onEnter} onKeyDown={(e) => e.stopPropagation()}>
      {search && <input className="input mini" placeholder={ui("搜索附件")} aria-label={ui("搜索附件")} value={query}
        onChange={(e) => setQuery(e.target.value)} />}
      <div className="attach-list">
        {entries.map(({ file, index }) => {
          const available = isFile(file);
          const name = available ? file.name : ui("无效附件");
          return (
            <div key={index} className="attach-row">
              <button className="attach-name" onClick={() => onPreview(file)} disabled={!available} title={name} aria-label={ui("预览 {0}", name)}>
                {fileIcon(file)}<span>{name}</span>
              </button>
              {available && <span className="muted">{sizeText(file.size)}</span>}
              {!ctl.readOnly && available && <button className="icon-btn mini" data-tip={ui("重命名")} aria-label={ui("重命名 {0}", name)}
                onClick={() => void rename(file, index)}><I.edit size={14} /></button>}
              {available && canExport(ctl) && <a className="icon-btn mini" data-tip={ui("下载")} aria-label={ui("下载 {0}", name)}
                href={fileUrl(ctl, file, true)} download={name}><I.download size={14} /></a>}
              {!ctl.readOnly && <button className="icon-btn mini" data-tip={ui("移除")} aria-label={ui("移除 {0}", name)}
                onClick={() => changes(index)}><I.trash size={14} /></button>}
            </div>
          );
        })}
        {!entries.length && <div className="attach-empty muted">{ui("未找到匹配的附件")}</div>}
      </div>
      {!ctl.readOnly && <div className="attach-actions">
        <button className="link-btn" onClick={onAdd}><I.plus size={13} /> {ui("添加附件")}</button>
        <span className="muted">{ui("{0} · {1} 个附件", ref, files.length)}</span>
      </div>}
    </div>
  );
}
