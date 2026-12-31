import { type MouseEvent, type PointerEvent, type TouchEvent, useEffect, useRef } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { usePaperTouch } from "../shell/pacPhone";

/** One pending hold per listing, including when a virtual row is reused. */
export function useItemMenuGesture<Item>(
  keyAttribute:
    | "data-path"
    | "data-pac-project-key"
    | "data-pac-thread-key"
    | "data-touch-app"
    | "data-window-key"
    | "data-pac-touch-bot",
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
    deadline: number;
    open: () => void;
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
        const open = () => {
          hold.current = null;
          if (!currentTarget.isConnected || currentTarget.getAttribute(keyAttribute) !== identity)
            return;
          menuOpened.current = true;
          onMenu(entry, { x, y });
        };
        const delay = 500;
        hold.current = {
          x,
          y,
          deadline: event.timeStamp + delay,
          open,
          timer: setTimeout(open, delay),
        };
      },
      onPointerMove: (event: PointerEvent) => {
        const start = hold.current;
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10)
          cancelHold();
      },
      onPointerCancel: cancelHold,
      onPointerUp: (event: PointerEvent) => {
        const pending = hold.current;
        cancelHold();
        // WebKit can deliver the release before a delayed timer. Only desktop
        // tiles opt in, and movement or cancellation must still win.
        if (
          pending &&
          event.isPrimary &&
          event.timeStamp >= pending.deadline &&
          keyAttribute === "data-touch-app" &&
          event.currentTarget.closest(
            "[data-phone-desktop], [data-phone-panel][data-home-overlay]",
          ) &&
          Math.hypot(event.clientX - pending.x, event.clientY - pending.y) <= 10
        )
          pending.open();
      },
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
