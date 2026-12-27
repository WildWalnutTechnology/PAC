import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { Box } from "./layout.js";

type Pointer = PointerEvent<HTMLDivElement>;
type Press = { pointer: number; startX: number; startY: number; append: boolean; stage: HTMLDivElement };

// Keep the transient rectangle independent of React's topic rendering. Only
// commit the selection on release, so Escape or a cancelled touch is harmless.
export function useMarquee(
  boxes: Box[], camera: { x: number; y: number; zoom: number },
  select: (hits: string[], append: boolean) => void, enabled: boolean,
) {
  const [armed, arm] = useState(false);
  const overlay = useRef<HTMLDivElement>(null);
  const press = useRef<Press | null>(null);
  function clear() {
    const down = press.current;
    press.current = null;
    if (down?.stage.hasPointerCapture(down.pointer)) down.stage.releasePointerCapture(down.pointer);
    overlay.current?.removeAttribute("data-count");
    arm(false);
  }
  useLayoutEffect(() => {
    if (!enabled) { clear(); return; }
    window.addEventListener("blur", clear);
    return () => window.removeEventListener("blur", clear);
  }, [enabled]);
  function start(e: Pointer) {
    if (!enabled || (!armed && !e.shiftKey) || e.button !== 0 || !e.isPrimary) return false;
    const stage = e.currentTarget;
    stage.setPointerCapture(e.pointerId);
    press.current = {
      pointer: e.pointerId, stage, startX: e.clientX, startY: e.clientY, append: e.ctrlKey || e.metaKey,
    };
    return true;
  }
  function move(e: Pointer, finish = false) {
    const down = press.current;
    const rect = overlay.current;
    if (!down || down.pointer !== e.pointerId || !rect) return;
    const { startX, startY, stage } = down;
    const bounds = stage.getBoundingClientRect();
    const width = stage.clientWidth, height = stage.clientHeight;
    if (!bounds.width || !bounds.height || Math.hypot(startX - e.clientX, startY - e.clientY) < 4) {
      rect.removeAttribute("data-count");
      if (finish) clear();
      return;
    }
    const x = (value: number) => Math.min(width, Math.max(0, (value - bounds.left) * width / bounds.width));
    const y = (value: number) => Math.min(height, Math.max(0, (value - bounds.top) * height / bounds.height));
    const left = x(Math.min(startX, e.clientX)), right = x(Math.max(startX, e.clientX));
    const top = y(Math.min(startY, e.clientY)), bottom = y(Math.max(startY, e.clientY));
    const cx = width / 2 + camera.x, cy = height / 2 + camera.y;
    const hits: string[] = [];
    for (const box of boxes) {
      // A rounded touch coordinate can graze the neighbour on a compact
      // layout. Leave a two-pixel margin, capped for very small overviews.
      const mx = cx + box.x * camera.zoom, my = cy + box.y * camera.zoom;
      const w = box.width * camera.zoom / 2, h = box.height * camera.zoom / 2;
      const dx = w - Math.min(2, w / 2), dy = h - Math.min(2, h / 2);
      if (mx + dx >= left && mx - dx <= right && my + dy >= top && my - dy <= bottom) {
        hits.push(box.item.id);
      }
    }
    if (finish) {
      clear();
      select(hits, down.append);
      return;
    }
    Object.assign(rect.style, { left: left + "px", top: top + "px", width: right - left + "px", height: bottom - top + "px" });
    rect.dataset.count = String(hits.length);
  }
  return {
    armed, arm, overlay, start, move, clear,
    active: () => press.current != null,
    cancel: (e: Pointer) => { if (e.pointerId === press.current?.pointer) clear(); },
  };
}
