import type { PacAppWindowBounds } from "@t3tools/pac-bridge";
import { useRef, useState, type PointerEvent } from "react";
import { isDesktopWindowTearOffPoint, tearOffWindowBounds } from "./appWindows.logic";
import { type DesktopWindowPlacement, windowSnapTarget } from "./desktopPlacement";
import { useDesktopDragEscape } from "./useDesktopDragEscape";

export const resizeHandles = {
  n: "inset-x-2 top-0 h-1 cursor-n-resize",
  s: "inset-x-2 bottom-0 h-1 cursor-s-resize",
  w: "inset-y-2 left-0 w-1 cursor-w-resize",
  e: "inset-y-2 right-0 w-1 cursor-e-resize",
  nw: "left-0 top-0 size-3 cursor-nw-resize",
  ne: "right-0 top-0 size-3 cursor-ne-resize",
  sw: "left-0 bottom-0 size-3 cursor-sw-resize",
  se: "right-0 bottom-0 size-3 cursor-se-resize",
} as const;
type Gesture = "move" | keyof typeof resizeHandles;
type Rect = { left: number; top: number; width: number; height: number };
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

// Keep a strip of draggable title beside the controls at either end of the window.
const titleBar = { leadingPx: 132, actionsRem: 12, gripPx: 64, heightPx: 44 };

function frameStyle(frame: Rect) {
  const width = `clamp(min(260px, 100%), ${frame.width * 100}%, 100%)`;
  const minLeft = `min(0px, calc(${titleBar.actionsRem}rem + ${titleBar.gripPx}px - ${width}))`;
  return {
    left: `clamp(${minLeft}, ${frame.left * 100}%, max(0px, calc(100% - ${titleBar.leadingPx}px)))`,
    top: `clamp(0px, ${frame.top * 100}%, calc(100% - ${titleBar.heightPx}px))`,
    width,
    height: `clamp(min(140px, 100%), ${frame.height * 100}%, 100%)`,
  };
}

function readFrame(key: string): Rect | null {
  try {
    const rect = JSON.parse(localStorage.getItem(key) ?? "null") as Rect | null;
    if (
      rect &&
      [rect.left, rect.top, rect.width, rect.height].every(Number.isFinite) &&
      rect.width > 0 &&
      rect.width <= 1 &&
      rect.height > 0 &&
      rect.height <= 1
    )
      return rect;
  } catch {
    // Storage is optional for a live desktop.
  }
  return null;
}

export function useDesktopWindowGesture(
  key: string,
  place: (placement: DesktopWindowPlacement) => void,
  onTearOff?: ((bounds: PacAppWindowBounds) => void) | undefined,
) {
  const escape = useDesktopDragEscape();
  const storageKey = "pac:desktop:window-frame:v1:" + key;
  const [frame, setFrame] = useState(() => readFrame(storageKey));
  const [dragging, setDragging] = useState(false);
  const [detached, setDetached] = useState<Rect | null>(null);
  const [tearingOff, setTearingOff] = useState(false);
  const [preview, setPreview] = useState<{
    area: HTMLElement;
    slot: NonNullable<DesktopWindowPlacement>;
  } | null>(null);
  const session = useRef<{
    id: number;
    mode: Gesture;
    startX: number;
    startY: number;
    grabRatioX: number;
    grabOffsetY: number;
    minLeft: number;
    restoreSize: (() => void) | undefined;
    attached: boolean;
    rect: Rect;
    area: HTMLElement;
    box: HTMLElement;
    next: Rect | null;
    snap: DesktopWindowPlacement;
    tearOff: boolean;
  } | null>(null);

  function rememberFrame(next: Rect) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* Memory-only session. */
    }
  }
  function start(event: PointerEvent<HTMLElement>, mode: Gesture, attached = false) {
    if (!event.isPrimary || event.button !== 0 || session.current) return;
    const box = event.currentTarget.closest("section");
    const area = box?.parentElement;
    if (!box || !area?.clientWidth || !area.clientHeight || document.fullscreenElement === box) {
      return;
    }
    const displayed = box.getBoundingClientRect();
    if (!displayed.width) return;
    const grabRatioX = clamp((event.clientX - displayed.left) / displayed.width, 0, 1);
    const grabOffsetY = clamp(event.clientY - displayed.top, 8, titleBar.heightPx);
    const rect = {
      left: box.offsetLeft,
      top: box.offsetTop,
      width: box.offsetWidth,
      height: box.offsetHeight,
    };
    if (attached) {
      const width = frame
        ? clamp(frame.width * area.clientWidth, Math.min(260, area.clientWidth), area.clientWidth)
        : Math.min(1100, 0.86 * area.clientWidth);
      // Keep the grabbed part of the title under the pointer as the window changes width.
      rect.left += (rect.width - width) * grabRatioX;
      rect.width = width;
      rect.height = frame
        ? clamp(
            frame.height * area.clientHeight,
            Math.min(140, area.clientHeight),
            area.clientHeight,
          )
        : 0.84 * area.clientHeight;
    }
    // Resolve the same rem allowance as frameStyle once, after restoring a tiled window.
    const rem = Number.parseFloat(getComputedStyle(box.ownerDocument.documentElement).fontSize);
    const minLeft = Math.min(0, titleBar.actionsRem * rem + titleBar.gripPx - rect.width);
    const { left, top, width, height } = box.style;
    const restoreSize =
      mode === "move" ? undefined : () => Object.assign(box.style, { left, top, width, height });
    session.current = {
      id: event.pointerId,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      grabRatioX,
      grabOffsetY,
      minLeft,
      area,
      box,
      restoreSize,
      rect,
      attached,
      next: null,
      snap: null,
      tearOff: false,
    };
    setDragging(true);
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    handle.setPointerCapture(pointerId);
    escape.listen(() => {
      session.current = null;
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      setDragging(false);
      setDetached(null);
      setTearingOff(false);
      setPreview(null);
      restoreSize?.();
    });
  }
  function move(event: PointerEvent<HTMLElement>) {
    const drag = session.current;
    if (!drag || drag.id !== event.pointerId) return;
    const { area, rect, mode } = drag;
    const viewportWidth = area.clientWidth;
    const viewportHeight = area.clientHeight;
    const screen = area.getBoundingClientRect();
    if (!viewportWidth || !viewportHeight || !screen.width || !screen.height) return;
    const dx = ((event.clientX - drag.startX) * viewportWidth) / screen.width;
    const dy = ((event.clientY - drag.startY) * viewportHeight) / screen.height;
    if (!drag.next && Math.abs(dx) + Math.abs(dy) < 3) return;
    let { left, top, width, height } = rect;
    if (mode === "move") {
      const tearOff =
        onTearOff !== undefined &&
        isDesktopWindowTearOffPoint({
          clientX: event.clientX,
          clientY: event.clientY,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          areaRect: screen,
          altKey: event.altKey,
        });
      if (drag.tearOff !== tearOff) {
        drag.tearOff = tearOff;
        setTearingOff(tearOff);
      }
      const snap = tearOff
        ? null
        : windowSnapTarget(
            event.clientX - screen.left,
            event.clientY - screen.top,
            screen.width,
            screen.height,
            event.altKey,
          );
      if (drag.snap !== snap) {
        drag.snap = snap;
        setPreview(snap ? { area, slot: snap } : null);
      }
      left = clamp(left + dx, drag.minLeft, Math.max(0, viewportWidth - titleBar.leadingPx));
      top = clamp(top + dy, 0, viewportHeight - titleBar.heightPx);
    } else {
      const minWidth = Math.min(260, viewportWidth, width);
      const minHeight = Math.min(140, viewportHeight, height);
      if (mode.includes("w")) {
        left = clamp(left + dx, Math.min(0, left), left + width - minWidth);
        width = rect.left + rect.width - left;
      }
      if (mode.includes("e")) width = clamp(width + dx, minWidth, viewportWidth - left);
      if (mode.includes("n")) {
        top = clamp(top + dy, 0, top + height - minHeight);
        height = rect.top + rect.height - top;
      }
      if (mode.includes("s")) height = clamp(height + dy, minHeight, viewportHeight - top);
    }
    const firstMove = drag.next === null;
    drag.next = {
      left: left / viewportWidth,
      top: top / viewportHeight,
      width: Math.min(1, width / viewportWidth),
      height: Math.min(1, height / viewportHeight),
    };
    // Keep the live resize in the DOM. React owns the final responsive frame
    // on release, and cancellation restores just the four preview properties.
    if (mode !== "move") {
      Object.assign(drag.box.style, frameStyle(drag.next));
      return;
    }
    // Untile once at the desktop origin, then move just the compositor layer.
    if (drag.attached && firstMove) {
      if (event.type === "pointerup") return;
      setDetached({ ...drag.next, left: 0, top: 0 });
    }
    drag.box.style.translate = drag.attached
      ? `${left}px ${top}px`
      : `${left - rect.left}px ${top - rect.top}px`;
  }
  function end(event: PointerEvent<HTMLElement>) {
    const drag = session.current;
    if (!drag || drag.id !== event.pointerId) return;
    // The compositor can coalesce moves. Resolve both resize and move at the actual release point.
    if (event.type === "pointerup") move(event);
    escape.finish();
    setDragging(false);
    session.current = null;
    setDetached(null);
    setTearingOff(false);
    setPreview(null);
    if (!drag.next) return;
    if (event.type !== "pointerup") {
      drag.restoreSize?.();
      return;
    }
    if (drag.mode === "move") {
      if (drag.tearOff && onTearOff) {
        const screen = drag.area.getBoundingClientRect();
        const scaleX = drag.area.clientWidth ? screen.width / drag.area.clientWidth : 1;
        const scaleY = drag.area.clientHeight ? screen.height / drag.area.clientHeight : 1;
        const hasScreenCoords = event.screenX !== 0 || event.screenY !== 0;
        const resolvedScreenX = hasScreenCoords ? event.screenX : window.screenX + event.clientX;
        const resolvedScreenY = hasScreenCoords ? event.screenY : window.screenY + event.clientY;
        onTearOff(
          tearOffWindowBounds({
            screenX: resolvedScreenX,
            screenY: resolvedScreenY,
            grabRatioX: drag.grabRatioX,
            grabOffsetY: drag.grabOffsetY,
            width: drag.rect.width * scaleX,
            height: drag.rect.height * scaleY,
          }),
        );
        return;
      }
      if (drag.snap) {
        place(drag.snap);
        return;
      }
      if (drag.attached) place(null);
    }
    setFrame(drag.next);
    rememberFrame(drag.next);
  }
  function center(element: HTMLElement | null) {
    const area = element?.parentElement;
    if (!area?.clientWidth || !area.clientHeight) return;
    const { clientWidth, clientHeight } = area;
    const nextWidth = frame
      ? clamp(frame.width * clientWidth, Math.min(260, clientWidth), clientWidth) / clientWidth
      : Math.min(1100 / clientWidth, 0.86);
    const nextHeight = frame
      ? clamp(frame.height * clientHeight, Math.min(140, clientHeight), clientHeight) / clientHeight
      : 0.84;
    const next = {
      left: (1 - nextWidth) / 2,
      top: (1 - nextHeight) / 2,
      width: nextWidth,
      height: nextHeight,
    };
    setFrame(next);
    rememberFrame(next);
    place(null);
  }
  const displayed = detached ?? frame;
  return {
    dragging,
    detached: detached !== null,
    tearingOff,
    preview,
    center,
    start,
    events: {
      onPointerMove: move,
      onPointerUp: end,
      onPointerCancel: end,
      onLostPointerCapture: end,
    },
    style: displayed && frameStyle(displayed),
  };
}
