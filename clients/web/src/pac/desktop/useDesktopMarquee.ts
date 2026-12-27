import { useRef, useState, type PointerEvent } from "react";
import { EMPTY_SELECTION, selectEntry, type Selection } from "../files/files.logic";
import { useDesktopDragEscape } from "./useDesktopDragEscape";

type Box = { left: number; top: number; width: number; height: number };

type Drag = {
  board: HTMLDivElement;
  pointer: number;
  x: number;
  y: number;
  previous: Selection;
  extend: boolean;
  moving: boolean;
};

export function useDesktopMarquee(enabled: boolean) {
  const [selection, setSelection] = useState(EMPTY_SELECTION);
  const [box, setBox] = useState<Box | null>(null);
  const drag = useRef<Drag | null>(null);
  const escape = useDesktopDragEscape();

  function finish(cancel: boolean) {
    const session = drag.current;
    if (!session) return;
    drag.current = null;
    escape.finish();
    if (cancel) setSelection(session.previous);
    setBox(null);
    if (session.board.hasPointerCapture(session.pointer))
      session.board.releasePointerCapture(session.pointer);
  }

  function update(event: PointerEvent<HTMLDivElement>) {
    const session = drag.current;
    if (!session || event.pointerId !== session.pointer) return;
    const bounds = session.board.getBoundingClientRect();
    const x = Math.max(0, Math.min(bounds.width, event.clientX - bounds.left));
    const y = Math.max(0, Math.min(bounds.height, event.clientY - bounds.top));
    if (!session.moving && Math.hypot(x - session.x, y - session.y) < 3) return;
    session.moving = true;
    const left = Math.min(session.x, x);
    const top = Math.min(session.y, y);
    const width = Math.abs(x - session.x);
    const height = Math.abs(y - session.y);
    const next = new Set(session.extend ? session.previous.paths : []);
    for (const icon of session.board.querySelectorAll<HTMLElement>("[data-pac-desktop-icon]")) {
      const rect = icon.getBoundingClientRect();
      if (
        rect.right > bounds.left + left &&
        rect.left < bounds.left + left + width &&
        rect.bottom > bounds.top + top &&
        rect.top < bounds.top + top + height
      ) {
        next.add(icon.dataset.pacDesktopIcon!);
      }
    }
    setSelection({ paths: next, anchor: next.values().next().value ?? null });
    // Pointer coordinates and icon bounds are in the viewport. The overlay is positioned inside the board.
    const scaleX = session.board.offsetWidth / bounds.width;
    const scaleY = session.board.offsetHeight / bounds.height;
    setBox({
      left: left * scaleX,
      top: top * scaleY,
      width: width * scaleX,
      height: height * scaleY,
    });
  }

  return {
    selected: selection.paths,
    select: (
      id: string,
      modifiers: { toggle?: boolean; range?: boolean } = {},
      order: readonly string[] = [],
    ) => setSelection((current) => selectEntry(current, id, modifiers, order)),
    selectAll: (order: readonly string[]) =>
      setSelection({ paths: new Set(order), anchor: order[0] ?? null }),
    box,
    events: {
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (
          !enabled ||
          drag.current ||
          !event.isPrimary ||
          event.button !== 0 ||
          (event.target as Element).closest("[data-layout-item],button,a,input,textarea,select")
        )
          return;
        if (event.pointerType !== "mouse") {
          setSelection(EMPTY_SELECTION);
          return;
        }
        const board = event.currentTarget;
        const bounds = board.getBoundingClientRect();
        const extend = event.shiftKey || event.metaKey || event.ctrlKey;
        drag.current = {
          board,
          pointer: event.pointerId,
          x: event.clientX - bounds.left,
          y: event.clientY - bounds.top,
          previous: selection,
          extend,
          moving: false,
        };
        event.preventDefault();
        board.parentElement?.focus({ preventScroll: true });
        board.setPointerCapture(event.pointerId);
        if (!extend) setSelection(EMPTY_SELECTION);
        escape.listen(() => finish(true));
      },
      onPointerMove: update,
      onPointerUp(event: PointerEvent<HTMLDivElement>) {
        if (drag.current?.pointer !== event.pointerId) return;
        update(event);
        finish(false);
      },
      onPointerCancel(event: PointerEvent<HTMLDivElement>) {
        if (drag.current?.pointer === event.pointerId) finish(true);
      },
      onLostPointerCapture(event: PointerEvent<HTMLDivElement>) {
        if (drag.current?.pointer === event.pointerId) finish(true);
      },
    },
  };
}
