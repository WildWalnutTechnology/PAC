import { ui } from "./i18n";
import { useEffect, useState } from "react";
import { uid } from "../shared/model.js";
import { canCopy, dispatch, type Ctx } from "./commands";
import { clearInternalClip } from "./clipboard";
import { requestId } from "./creation";
import { toast } from "./ui";
import type { Img, Op } from "./types";

type PictureClip = {
  token: string;
  sheet: string;
  images: Img[];
  cut: boolean;
};

function htmlOf(clip: PictureClip) {
  const span = document.createElement("span");
  span.dataset.pacPictures = clip.token;
  span.textContent = ui("浮动图片 × {0}", clip.images.length);
  return span.outerHTML;
}

function origin(items: Img[]) {
  return items.reduce(({ x, y }, item) => ({ x: Math.min(x, item.x), y: Math.min(y, item.y) }), { x: Infinity, y: Infinity });
}

/** 剪切直到粘贴时才移除源对象。在同一本工作簿内保留图组、原始尺寸和相对位置。 */
export function useImageClipboard(ctx: Ctx, selected: Img[], select: (ids: string[]) => void, clearCells: () => void, focus: () => void) {
  const [clip, setClip] = useState<PictureClip | null>(null);
  const [local, setLocal] = useState(false);
  const { ctl, sheet, layout, sel } = ctx;
  const allowed = canCopy(ctl);
  useEffect(() => { setClip(null); }, [ctl, allowed]);

  const copy = (data: DataTransfer | null, cut: boolean) => {
    if (!canCopy(ctl) || !selected.length || (ctl.readOnly && cut)) return;
    const next = { token: requestId(), sheet: sheet.id, images: selected, cut };
    data?.setData("text/html", htmlOf(next));
    data?.setData("text/plain", ui("浮动图片 × {0}", selected.length));
    clearCells();
    clearInternalClip();
    setClip(next);
    setLocal(!data);
    if (cut) toast(ui("已剪切 {0} 张图片，选择位置后粘贴", selected.length), "info");
    return next;
  };

  const viaMenu = (cut: boolean) => {
    // 菜单有焦点时没有文本选区，直接在本次复制事件写入同一个标识。
    const kind = cut ? "cut" : "copy";
    let fired = false;
    const onCopy = (e: ClipboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      fired = true;
      copy(e.clipboardData, cut);
    };
    document.addEventListener(kind, onCopy, true);
    try { document.execCommand(kind); } finally { document.removeEventListener(kind, onCopy, true); }
    if (!fired) {
      const local = copy(null, cut);
      if (local) toast(ui("图片已暂存，请使用右键菜单粘贴"), "info");
    }
    focus();
  };

  const paste = (html: string, all: boolean) => {
    const token = /data-pac-pictures="([a-f0-9]{32})"/.exec(html)?.[1];
    if (!token) return false;
    if (!all) { toast(ui("浮动图片请使用普通粘贴"), "info"); return true; }
    if (!clip || clip.token !== token || ctl.readOnly || !canCopy(ctl)) {
      toast(ui("图片已失效，请在当前工作簿里重新复制"), "info");
      return true;
    }
    const source = ctl.sheet(clip.sheet);
    if (clip.cut) {
      const current = new Map(source?.images.map((item) => [item.id, item]));
      const stale = clip.images.some((image) => {
        const item = current.get(image.id);
        return !item || item.src !== image.src || item.x !== image.x || item.y !== image.y || item.w !== image.w || item.h !== image.h;
      });
      if (stale) {
        setClip(null);
        toast(ui("原图片已变化，请重新剪切"), "info");
        return true;
      }
    }
    const start = origin(clip.images);
    const cell = layout.cellRect(sel.active.c, sel.active.r);
    const dest = selected.length ? origin(selected) : cell;
    const dx = dest.x - start.x + (selected.length ? 20 : Math.min(4, cell.w / 4));
    const dy = dest.y - start.y + (selected.length ? 20 : Math.min(4, cell.h / 4));
    const ops: Op[] = [];
    const ids: string[] = [];
    for (const img of clip.images) {
      const x = img.x + dx, y = img.y + dy;
      if (clip.cut && clip.sheet === sheet.id) {
        ops.push({ type: "image", sheet: sheet.id, action: "update", item: { id: img.id, x, y } });
        ids.push(img.id);
      } else {
        if (clip.cut) ops.push({ type: "image", sheet: clip.sheet, action: "remove", id: img.id });
        const id = uid("i");
        ops.push({ type: "image", sheet: sheet.id, action: "add", item: { ...img, id, x, y } });
        ids.push(id);
      }
    }
    if (dispatch(ctx, ops, { label: clip.cut ? ui("剪切图片") : ui("粘贴图片"), requireUnchanged: true })) {
      if (clip.cut) setClip(null);
      select(ids);
      focus();
    }
    return true;
  };
  return {
    copy, paste, viaMenu, clear: () => setClip(null),
    html: clip ? htmlOf(clip) : null, local,
    cut: clip?.cut && clip.sheet === sheet.id ? new Set(clip.images.map((i) => i.id)) : undefined,
  };
}
