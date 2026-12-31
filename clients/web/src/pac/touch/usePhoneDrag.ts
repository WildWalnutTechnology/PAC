import { useStableCallback } from "~/hooks/useStableCallback";
import { useRef, type PointerEvent, type MouseEvent, useEffect } from "react";
import { pacHaptic } from "../shell/pacPhone";

// Only bind on edit handles. Native scrolling and long-press remain available elsewhere.
export function usePhoneDrag() {
  const active = useRef<{
    id: number;
    x: number;
    y: number;
    key: string;
    target: HTMLElement | null;
    el: HTMLElement;
    frame: number;
    dragging: boolean;
  } | null>(null);
  const suppress = useRef(false);
  const reset = useStableCallback(() => {
    const state = active.current;
    if (!state) return;
    cancelAnimationFrame(state.frame);
    state.target?.removeAttribute("data-phone-drop");
    state.el.removeAttribute("data-phone-lift");
    active.current = null;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop scrolling when the grip unmounts during a drag.
  useEffect(() => reset, [reset]);
  return (
    key: string,
    scope: string,
    attribute: string,
    accept: (id: string) => boolean,
    drop: (id: string) => void,
  ) => ({
    style: { touchAction: "none" },
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.stopPropagation();
      reset();
      suppress.current = false;
      const el = event.currentTarget;
      el.setPointerCapture(event.pointerId);
      active.current = {
        key,
        id: event.pointerId,
        el,
        x: event.clientX,
        y: event.clientY,
        target: null,
        frame: 0,
        dragging: false,
      };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const s = active.current;
      if (!s || event.pointerId !== s.id || s.key !== key) return;
      if (!s.dragging && Math.hypot(s.x - event.clientX, s.y - event.clientY) < 8) return;
      if (!s.dragging) {
        s.dragging = true;
        suppress.current = true;
        pacHaptic("light");
        s.el.setAttribute("data-phone-lift", "");
      }
      const x = event.clientX,
        y = event.clientY;
      const root = s.el.closest<HTMLElement>(scope);
      if (!root) return;
      const update = () => {
        if (active.current !== s) return;
        const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>("[" + attribute + "]");
        const id = hit?.getAttribute(attribute);
        const next = hit && root.contains(hit) && id && accept(id) ? hit : null;
        if (next !== s.target) {
          s.target?.removeAttribute("data-phone-drop");
          s.target = next;
          if (next) {
            next.setAttribute("data-phone-drop", "");
            pacHaptic("selection");
          }
        }
        let scroll: HTMLElement | null = s.el.parentElement;
        const boundary = root.closest("[data-phone-manage]") ?? root;
        while (scroll && boundary.contains(scroll)) {
          if (
            scroll.scrollHeight > scroll.clientHeight &&
            /auto|scroll/.test(getComputedStyle(scroll).overflowY)
          ) {
            const box = scroll.getBoundingClientRect();
            const delta = y < box.top + 36 ? -7 : y > box.bottom - 36 ? 7 : 0;
            const prev = scroll.scrollTop;
            scroll.scrollTop += delta;
            if (prev !== scroll.scrollTop) s.frame = requestAnimationFrame(update);
            break;
          }
          scroll = scroll.parentElement;
        }
      };
      cancelAnimationFrame(s.frame);
      update();
    },
    onPointerCancel: reset,
    onLostPointerCapture: reset,
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      const s = active.current;
      if (!s || s.id !== event.pointerId) return;
      const hit = s.dragging
        ? document.elementFromPoint(event.clientX, event.clientY)?.closest("[" + attribute + "]")
        : null;
      const target = hit?.getAttribute(attribute);
      reset();
      if (s.key === key && target && hit && s.el.closest(scope)?.contains(hit) && accept(target))
        drop(target);
    },
    onClickCapture: (event: MouseEvent) => {
      if (suppress.current && event.detail !== 0) {
        event.preventDefault();
        event.stopPropagation();
        suppress.current = false;
      }
    },
  });
}
