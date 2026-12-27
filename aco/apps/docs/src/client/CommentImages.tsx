import { ui } from "./i18n.js";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { url, type CommentImage, type CommentUpload, type ImageBox } from "./api.js";
import { isCommentImage, MAX_COMMENT_BOXES, validBoxes } from "../shared/commentImages.js";
import { I } from "./icons.js";

type Point = { x: number; y: number };
const clamp = (n: number) => Math.min(1, Math.max(0, n));

function rectangle(a: Point, b: Point): ImageBox {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

function Frames({ boxes }: { boxes: ImageBox[] }) {
  return <>{boxes.map(({ x, y, w, h }, i) => (
    <span key={i} aria-hidden className="comment-region" style={{
      left: x * 100 + "%", top: y * 100 + "%", width: w * 100 + "%", height: h * 100 + "%",
    }} />
  ))}</>;
}

// 标注单独记录，预览和再次框选不改变原文件，也不把图片数据放入协同文档。
function PictureDialog({ src, original, draft, onSave, onClose }: {
  src: string;
  original: ImageBox[];
  draft: boolean;
  onSave?: (boxes: ImageBox[]) => Promise<void> | void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(draft);
  const [boxes, setBoxes] = useState(original);
  const [drawing, setDrawing] = useState<{ start: Point; end: Point } | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const limit = boxes.length >= MAX_COMMENT_BOXES;
  const finish = (end: Point) => {
    if (!drawing) return;
    const box = rectangle(drawing.start, end);
    if (!limit && box.w > 0.005 && box.h > 0.005) setBoxes([...boxes, box]);
    setDrawing(null);
  };
  const point = (e: React.PointerEvent) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: clamp((e.clientX - rect.left) / rect.width), y: clamp((e.clientY - rect.top) / rect.height) };
  };
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    const el = stage.current;
    if (!el || !editing) return;
    // 框选时避免浏览器把拖动当作滚动，吞掉紧接着对「完成标注」的轻触。
    const preventScroll = (event: TouchEvent) => {
      if (event.cancelable && event.touches.length === 1) event.preventDefault();
    };
    el.addEventListener("touchmove", preventScroll, { passive: false });
    return () => el.removeEventListener("touchmove", preventScroll);
  }, [editing]);
  const save = async () => {
    if (!onSave || busy) return;
    setBusy(true);
    try {
      await onSave(boxes);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : ui("无法插入图片"));
      setBusy(false);
    }
  };
  return createPortal(
    <dialog ref={dialog} className="comment-picture-dialog" aria-label={editing ? ui("框选图片") : ui("查看评论图片")}
      onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div>
        <header>
          <strong>{editing ? ui("框选图片") : ui("评论图片")}</strong>
          <button type="button" className="icon-btn" aria-label={ui("关闭图片")} disabled={busy} onClick={onClose}><I.close /></button>
        </header>
        <div className="comment-picture-stage">
          <div ref={stage} className={editing ? "marking" : ""} tabIndex={editing ? 0 : -1}
            aria-label={ui("拖动框选，或用方向键移动光标，按回车确定起点和终点")}
            onPointerDown={(e) => {
              if (!editing || limit || busy || !e.isPrimary || e.button !== 0) return;
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              const start = point(e);
              setCursor(null);
              setDrawing({ start, end: start });
            }}
            onPointerMove={(e) => {
              if (drawing && e.currentTarget.hasPointerCapture(e.pointerId)) setDrawing({ ...drawing, end: point(e) });
            }}
            onPointerUp={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) finish(point(e));
            }}
            onPointerCancel={() => setDrawing(null)}
            onKeyDown={(e) => {
              if (!editing || busy || limit) return;
              const here = cursor ?? { x: 0.5, y: 0.5 };
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                if (drawing) finish(here);
                else { setCursor(here); setDrawing({ start: here, end: here }); }
                return;
              }
              const step = e.shiftKey ? 0.1 : 0.02;
              const delta: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowDown: [0, step], ArrowUp: [0, -step] };
              if (!Object.hasOwn(delta, e.key)) return;
              e.preventDefault();
              const [x, y] = delta[e.key];
              const end = { x: clamp(here.x + x), y: clamp(here.y + y) };
              setCursor(end);
              if (drawing) setDrawing({ ...drawing, end });
            }}>
            <img src={src} alt={ui("评论图片")} draggable={false} onError={() => setError(ui("图片无法加载，请重新选择"))} />
            <Frames boxes={drawing ? [...boxes, rectangle(drawing.start, drawing.end)] : boxes} />
            {cursor && <span className="comment-cross" style={{ left: cursor.x * 100 + "%", top: cursor.y * 100 + "%" }} />}
          </div>
        </div>
        {error && <p role="alert">{error}</p>}
        {editing && <p>{limit ? ui("已达到框选上限") : ui("拖动框选需要关注的位置，可标记多处")} · {boxes.length}/{MAX_COMMENT_BOXES}</p>}
        {onSave && <footer>
          {editing ? <>
            <button className="btn" disabled={!boxes.length || busy} onClick={() => setBoxes(boxes.slice(0, -1))}>{ui("撤销框选")}</button>
            <button className="btn primary" disabled={busy || !!drawing} onClick={save}>{draft ? ui("完成标注") : ui("插入到回复")}</button>
          </> : <button className="btn primary" onClick={() => setEditing(true)}>{ui("框选回复")}</button>}
        </footer>}
      </div>
    </dialog>, document.body);
}

export function CommentPicture({ docId, image, index, onRemove, onSave, disabled }: {
  docId: string;
  image: CommentImage | CommentUpload;
  index: number;
  onRemove?: () => void;
  onSave?: (image: CommentUpload) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState("");
  const [broken, setBroken] = useState(false);
  const file = "file" in image ? image.file : null;
  const path = "id" in image && isCommentImage(image.id) ? url(`api/docs/${encodeURIComponent(docId)}/comments/images/${image.id}`) : "";
  const src = file ? preview : path;
  useEffect(() => {
    setBroken(false);
    if (!file) return;
    const object = URL.createObjectURL(file);
    setPreview(object);
    return () => URL.revokeObjectURL(object);
  }, [file]);
  const boxes = validBoxes(image.boxes) ? image.boxes : [];
  const name = (file ? ui("框选图片") + " " : ui("查看评论图片") + " ") + (index + 1);
  return <span className="comment-picture">
    <button type="button" className="comment-picture-thumb" aria-label={name} title={name} disabled={disabled || !src || broken}
      onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
      {broken ? ui("无法加载图片") : src && <span>
        <img src={src} alt={name} loading="lazy" onError={() => setBroken(true)} />
        <Frames boxes={boxes} />
      </span>}
    </button>
    {onRemove && <button className="comment-picture-remove" type="button" disabled={disabled} aria-label={ui("移除图片 {0}", (index + 1))} onClick={onRemove}>
      <I.close size={13} />
    </button>}
    {open && <PictureDialog src={src} draft={!!file} original={boxes} onClose={() => setOpen(false)}
      onSave={onSave ? async (next) => {
        let input = file;
        if (!input) {
          const result = await fetch(src);
          if (!result.ok) throw new Error(ui("原图已移除或无权读取"));
          const blob = await result.blob();
          input = new File([blob], "image", { type: blob.type });
        }
        onSave({ file: input, boxes: next });
      } : undefined} />}
  </span>;
}
