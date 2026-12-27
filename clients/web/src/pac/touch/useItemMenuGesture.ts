import { type MouseEvent, type PointerEvent, type TouchEvent, useEffect, useRef } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { usePaperTouch } from "../shell/pacPhone";

/** One pending hold per listing, including when a virtual row is reused. */
export function useItemMenuGesture<Item>(
  keyAttribute: "data-path" | "data-pac-project-key" | "data-pac-thread-key" | "data-touch-app",
  onMenu: (entry: Item, point: { readonly x: number; readonly y: number }) => void,
) {
  const touch = usePaperTouch();
  // iPad can switch between a trackpad and touch at any time, independent of viewport width.
  const pointerType = useRef("");
  // Some touch browsers never dispatch contextmenu on a non-selectable row.
  // Keep a single hold for the listing, and ignore the click synthesized on release.
  const hold = useRef<{
    x: number;
    y: number;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const menuOpened = useRef(false);
  const cancelHold = useStableCallback(() => {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a pending touch timer must not open a menu after navigation.
  useEffect(() => cancelHold, [cancelHold]);

  return {
    cancelHold,
    pointerType,
    bind: (entry: Item, enabled: boolean) => ({
      onPointerDown: (event: PointerEvent) => {
        cancelHold();
        menuOpened.current = false;
        pointerType.current = event.pointerType;
        if (
          !enabled ||
          !touch ||
          !event.isPrimary ||
          event.button !== 0 ||
          (event.pointerType !== "touch" && event.pointerType !== "pen")
        )
          return;
        const { clientX: x, clientY: y, currentTarget } = event;
        const identity = currentTarget.getAttribute(keyAttribute);
        hold.current = {
          x,
          y,
          timer: setTimeout(() => {
            hold.current = null;
            if (!currentTarget.isConnected || currentTarget.getAttribute(keyAttribute) !== identity)
              return;
            menuOpened.current = true;
            onMenu(entry, { x, y });
          }, 500),
        };
      },
      onPointerMove: (event: PointerEvent) => {
        const start = hold.current;
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10)
          cancelHold();
      },
      onPointerCancel: cancelHold,
      onPointerUp: cancelHold,
      onPointerLeave: cancelHold,
      onLostPointerCapture: cancelHold,
      onTouchEnd: (event: TouchEvent) => {
        // The browser hit-tests a synthesized click again. The action sheet may now
        // have an action directly under the finger, outside the original row.
        if (menuOpened.current) event.preventDefault();
      },
      onClickCapture: (event: MouseEvent) => {
        if (menuOpened.current) {
          menuOpened.current = false;
          event.preventDefault();
          event.stopPropagation();
        }
      },
      onContextMenu: (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        cancelHold();
        if (menuOpened.current) return;
        menuOpened.current = pointerType.current === "touch" || pointerType.current === "pen";
        onMenu(entry, { x: event.clientX, y: event.clientY });
      },
    }),
  };
}
