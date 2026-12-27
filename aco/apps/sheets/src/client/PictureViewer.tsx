import { ui } from "./i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { canCopy, canCreateImage, canExport } from "./commands";
import { copyPicture, downloadPicture } from "./imageFiles";
import { SheetPicture } from "./SheetPicture";
import { I } from "./icons";
import type { WorkbookController } from "./workbook";

const bounded = (scale: number) => Math.min(8, Math.max(0.01, scale));

/** 旋转和缩放只作用于预览，不改动原图。 */
export function PictureCanvas({ src, name, onError, attachment }: { src: string; name: string; onError?: () => void; attachment?: boolean }) {
  const Picture = attachment ? "img" : SheetPicture;
  const pane = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; left: number; top: number; id: number } | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [natural, setNatural] = useState({ w: 0, h: 0 });
  const [rotation, setRotation] = useState(0);
  const [manual, setManual] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const sideways = rotation % 2 !== 0;
  const width = sideways ? natural.h : natural.w;
  const height = sideways ? natural.w : natural.h;
  const fit = Math.max(0.001, Math.min(1, (size.w - 32) / (width || 1), (size.h - 32) / (height || 1)));
  const scale = manual ?? fit;
  const pan = width * scale > size.w || height * scale > size.h;
  const zoom = (factor: number) => setManual((n) => bounded((n ?? fit) * factor));
  useLayoutEffect(() => {
    const el = pane.current!;
    const observe = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    observe.observe(el);
    return () => observe.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = pane.current!;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [scale, rotation, width, height]);
  useEffect(() => {
    const el = pane.current!;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoom(Math.exp(-event.deltaY * 0.01));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });
  const percent = Math.round(scale * 100) + "%";
  return (
    <div className="picture-window">
      <div ref={pane} className="picture-pane" data-pan={pan} onDoubleClick={() => setManual(manual === 1 ? null : 1)}
        onPointerDown={(e) => {
          if (!pan || e.button !== 0 || !e.isPrimary) return;
          const el = e.currentTarget;
          start.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, id: e.pointerId };
          el.setPointerCapture(e.pointerId);
        }} onPointerMove={(e) => {
          const d = start.current;
          if (!d || d.id !== e.pointerId) return;
          e.currentTarget.scrollLeft = d.left - (e.clientX - d.x);
          e.currentTarget.scrollTop = d.top - (e.clientY - d.y);
        }} onLostPointerCapture={() => { start.current = null; }}>
        {failed ? <div className="picture-error" role="alert">{ui("图片不可用")}</div> :
          <div className="picture-extent" style={{ width: width * scale, height: height * scale }}>
            <Picture src={src} alt={name} draggable={false} referrerPolicy="no-referrer" style={{
              width: natural.w * scale, height: natural.h * scale, transform: "translate(-50%, -50%) rotate(" + rotation * 90 + "deg)",
            }} onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              onError={() => { setFailed(true); onError?.(); }} />
          </div>}
      </div>
      {!!natural.w && !failed && <div className="picture-tools">
        <button className="icon-btn" aria-label={ui("缩小图片")} title={ui("缩小图片")} onClick={() => zoom(0.8)} disabled={scale <= 0.01}><I.minus /></button>
        <button className="picture-scale" aria-label={ui("原始大小")} title={ui("原始大小")} onClick={() => setManual(1)}>{percent}</button>
        <button className="icon-btn" aria-label={ui("放大图片")} title={ui("放大图片")} onClick={() => zoom(1.25)} disabled={scale >= 8}><I.plus /></button>
        <i />
        <button className="icon-btn" aria-label={ui("适应窗口")} title={ui("适应窗口")} onClick={() => setManual(null)}><I.resize /></button>
        <button className="icon-btn" aria-label={ui("顺时针旋转")} title={ui("顺时针旋转")} onClick={() => setRotation((n) => (n + 1) % 4)}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round">
            <path d="M13 6A5.5 5.5 0 1 0 13 10M13 2v4H9" />
          </svg>
        </button>
        <span>{natural.w} × {natural.h}</span>
      </div>}
    </div>
  );
}

type Props = { src: string; name: string; remove?: () => boolean; close: () => void; ctl: WorkbookController };

export function PictureViewer({ src, name, remove, close, ctl }: Props) {
  const box = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 3600);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useLayoutEffect(() => {
    const el = box.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(
    <dialog className="image-preview" ref={box} aria-label={ui("查看大图")} onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => { if (!canCreateImage(ctl)) e.preventDefault(); }}
      onCopy={(e) => { if (!canCopy(ctl)) e.preventDefault(); }}>
      <div className="image-preview-bar">
        <I.image /><strong>{name}</strong>
        <span className="tb-flex" />
        {canCreateImage(ctl) && !failed && <button className="icon-btn" aria-label={ui("复制图片")} title={ui("复制图片")}
          onClick={() => void copyPicture(ctl, src, setNotice)}><I.copy /></button>}
        {canExport(ctl) && !failed && <button className="icon-btn" aria-label={ui("下载图片")} title={ui("下载图片")}
          onClick={() => void downloadPicture(ctl, src, setNotice)}><I.download /></button>}
        {!ctl.readOnly && remove && <button className="icon-btn" aria-label={ui("删除图片")} title={ui("删除图片")}
          onClick={() => { if (remove()) close(); else setNotice(ui("未能删除图片，请关闭预览后核对图片和编辑权限")); }}><I.trash /></button>}
        <button className="icon-btn" title={ui("关闭")} aria-label={ui("关闭")} onClick={close}><I.close /></button>
      </div>
      <PictureCanvas src={src} name={name} onError={() => setFailed(true)} />
      {notice && <div className="picture-notice" role="status">{notice}</div>}
    </dialog>, document.body,
  );
}
