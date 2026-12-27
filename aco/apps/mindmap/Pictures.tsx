import { ui } from "./i18n.js";
import React, { useRef, useState } from "react";
import { limits, validPicture, type Picture } from "./attributes.js";
import { label, type Topic } from "./model.js";
import type { Box } from "./layout.js";
import { I } from "./icons.js";
import { Tool } from "./Controls.js";
import { Dialog, Popover, MenuList, type MenuEntry, type Notice } from "./ui.js";

function scaled(src: string, width: number, ratio: number): Picture {
  const w = Math.max(24, Math.min(640, Math.round(width), Math.floor(1024 / ratio)));
  return { src, width: w, height: Math.max(1, Math.round(w * ratio)) };
}

async function load(src: string) {
  const image = new Image();
  image.src = src;
  try { await image.decode(); } catch { throw new Error(ui("无法读取图片，请检查文件格式")); }
  const { naturalWidth: w, naturalHeight: h } = image;
  if (!w || !h || w * h > 40e6 || h > w * 42) throw new Error(ui("图片尺寸过大，请先裁剪"));
  return image;
}

function draw(image: HTMLImageElement, max: number) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, max / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// Store only local raster images. Portable maps and exported SVGs need no network or signed URLs.
export async function readPicture(file: File): Promise<Picture> {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) throw new Error(ui("请选择 PNG、JPG、GIF 或 WebP 图片"));
  if (file.size > 12 * 1024 * 1024) throw new Error(ui("原图超过 12 MB，请先压缩"));
  let src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(ui("图片读取失败")));
    reader.readAsDataURL(file);
  });
  const image = await load(src);
  if (src.length > limits.picture) {
    if (file.type === "image/gif") throw new Error(ui("动图过大，请使用小于 768 KB 的 GIF"));
    for (const max of [1600, 1200, 800, 500]) {
      const canvas = draw(image, max);
      src = canvas.toDataURL(file.type === "image/jpeg" ? "image/jpeg" : "image/webp", .84);
      if (src.length <= limits.picture) break;
    }
  }
  const ratio = image.naturalHeight / image.naturalWidth;
  const result = scaled(src, Math.min(image.naturalWidth, 220, 190 / ratio), ratio);
  if (!validPicture(result)) throw new Error(ui("图片过大，请减小后再试"));
  return result;
}

export function TopicPicture({ box, list, zoom, resize, open, select, remove, replace, copy }: {
  box: Box; list: boolean; zoom: number; resize?: (next: Picture) => void; open: () => void;
  select: () => void; replace?: () => void; remove?: () => void; copy: (cut: boolean) => void;
}) {
  const origin = useRef<{ x: number; y: number; width: number; ratio: number; zoom: number } | null>(null);
  const [menu, setMenu] = useState<HTMLButtonElement | null>(null);
  const [adjust, setAdjust] = useState<Picture>();
  const pic = box.item.pacNote?.picture;
  if (!pic || !box.image) return null;
  const size = adjust ?? (list ? pic : box.image);
  function moving(e: React.PointerEvent) {
    const start = origin.current;
    if (!start || !pic) return;
    const dx = (e.clientX - start.x) / start.zoom;
    const dy = (e.clientY - start.y) / start.zoom / start.ratio;
    return scaled(pic.src, start.width + (Math.abs(dx) > Math.abs(dy) ? dx : dy), start.ratio);
  }
  const title = label(box.item);
  const commands: MenuEntry[] = [
    { label: ui("放大查看图片"), icon: <I.expand />, onClick: open },
    { label: ui("复制图片"), icon: <I.copy />, onClick: () => copy(false) },
  ];
  if (replace) commands.push({ label: ui("替换图片"), icon: <I.image />, onClick: replace });
  if (remove) commands.push(
    { label: ui("剪切图片"), icon: <I.cut />, onClick: () => copy(true) },
    { label: ui("删除图片"), icon: <I.trash />, danger: true, onClick: remove },
  );
  return <div className="mm-picture" data-adjusting={!!adjust || undefined} style={{
    top: list ? undefined : box.image.top, width: size.width, height: size.height,
  }}>
    <button type="button" tabIndex={-1} aria-label={ui("查看图片 {0}", title)} title={ui("选中后拖动右下角调整大小，双击查看")}
      onClick={(e) => {
        e.currentTarget.focus({ preventScroll: true });
        select();
        if (e.detail === 0 || e.detail === 2) open();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (remove && (e.key === "Backspace" || e.key === "Delete")) remove();
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") copy(false);
        else if (remove && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "x") copy(true);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}>
      {(list || adjust) && <img src={pic.src} alt={title} draggable={false} />}
    </button>
    {!adjust && <>
      <button className="mm-photo-more" type="button" tabIndex={-1} title={ui("图片操作")}
        aria-label={ui("图片操作 {0}", title)} aria-expanded={!!menu}
        onClick={(e) => { select(); setMenu(menu ? null : e.currentTarget); }}>
        <I.more size={16} />
      </button>
      {menu && <Popover anchor={menu} placement="bottom-end" onClose={() => setMenu(null)}>
        <MenuList items={commands} onClose={() => setMenu(null)} />
      </Popover>}
    </>}
    {resize && <button className="mm-handle" type="button" tabIndex={-1} title={ui("拖动调整图片大小")} aria-label={ui("调整图片大小 {0}", title)}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.stopPropagation();
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        select();
        origin.current = { x: e.clientX, y: e.clientY, width: pic.width, ratio: pic.height / pic.width, zoom: list ? 1 : zoom };
      }}
      onPointerMove={(e) => { if (origin.current) setAdjust(moving(e)); }}
      onPointerUp={(e) => {
        const next = moving(e);
        if (next && next.width !== pic.width) resize(next);
        origin.current = null;
        setAdjust(undefined);
      }}
      onLostPointerCapture={() => { origin.current = null; setAdjust(undefined); }} />}
    {adjust && <span>{size.width} × {size.height}</span>}
  </div>;
}

async function png(src: string) {
  const canvas = draw(await load(src), 4096);
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(), "image/png"));
}

export async function copyPicture(src: string) {
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png(src) })]);
}

export function PictureViewer({ item, close, remove, allowCopy, toast }: {
  item: Topic; close: () => void; remove?: () => void; allowCopy?: () => boolean; toast: Notice;
}) {
  const [zoom, setZoom] = useState(1);
  const [angle, setAngle] = useState(0);
  const [error, setError] = useState("");
  const offset = useRef<{ x: number; y: number } | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const src = item.pacNote!.picture!.src;
  function reset() {
    setZoom(1);
    setAngle(0);
    setPan({ x: 0, y: 0 });
  }
  const scale = (amount: number) => setZoom((z) => Math.min(8, Math.max(.25, z * amount)));
  async function copy(cut = false) {
    if (allowCopy?.() === false) return;
    try {
      await copyPicture(src);
      if (cut) remove?.();
      else { close(); toast(ui("已复制图片")); }
    } catch {
      setError(ui("无法写入图片，请检查剪贴板权限"));
    }
  }
  return <Dialog className="mm-viewer" title={ui("查看图片")} close={close}
    keys={(e) => {
      if (e.key === "+" || e.key === "=") scale(1.25);
      else if (e.key === "-") scale(.8);
      else if (e.key === "0") reset();
      else if (e.key === "Backspace" || e.key === "Delete") remove?.();
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") void copy();
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "x" && remove) void copy(true);
      else return;
      e.preventDefault();
    }}>
    <div className="mm-view-image" onDoubleClick={() => zoom === 1 ? scale(2) : reset()}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        offset.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
      }}
      onPointerMove={(e) => {
        const start = offset.current;
        if (start && e.currentTarget.hasPointerCapture(e.pointerId)) setPan({ x: e.clientX - start.x, y: e.clientY - start.y });
      }}
      onLostPointerCapture={() => { offset.current = null; }}
      onWheel={(e) => scale(e.deltaY < 0 ? 1.1 : 1 / 1.1)}>
      <img alt={label(item)} draggable={false} src={src} style={{
        transform: `translate(${pan.x}px,${pan.y}px) rotate(${angle}deg) scale(${zoom})`,
      }} />
    </div>
    {error && <div role="alert">{error}</div>}
    <div className="mm-actions">
      <Tool name={ui("缩小图片")} icon={<I.minus />} disabled={zoom <= .25} onClick={() => scale(.8)} />
      <Tool name={ui("重置图片")} text={Math.round(100 * zoom) + "%"} onClick={reset} />
      <Tool name={ui("放大图片")} icon={<I.plus />} disabled={zoom >= 8} onClick={() => scale(1.25)} />
      <Tool name={ui("旋转图片")} icon={<I.restore />} onClick={() => setAngle(angle + 90)} />
      <i className="mm-divider" />
      <Tool name={ui("复制图片")} icon={<I.copy />} onClick={() => void copy()} />
      {remove && <>
        <Tool name={ui("剪切图片")} icon={<I.cut />} onClick={() => void copy(true)} />
        <Tool name={ui("删除图片")} icon={<I.trash />} onClick={remove} />
      </>}
      <Tool name={ui("关闭图片")} icon={<I.close />} onClick={close} />
    </div>
  </Dialog>;
}
