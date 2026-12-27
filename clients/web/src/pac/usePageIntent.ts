import { type PointerEvent, useEffect, useRef } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";

/** Fly-by pointer movements shouldn't fetch a page. Focus and a primary press are immediate. */
export function usePageIntent(prepare?: () => void, onPressChange?: (pressed: boolean) => void) {
  const hover = useRef<number | undefined>(undefined);
  const cancel = () => window.clearTimeout(hover.current);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the pointer dwell when the entry leaves the navigation.
  useEffect(() => () => window.clearTimeout(hover.current), []);
  const warm = useStableCallback(() => {
    cancel();
    prepare?.();
  });
  const leave = () => {
    cancel();
    onPressChange?.(false);
  };

  return {
    onPointerEnter(event: PointerEvent) {
      if (prepare && event.pointerType !== "touch") {
        cancel();
        hover.current = window.setTimeout(warm, 80);
      }
    },
    onPointerLeave: leave,
    onPointerDown(event: PointerEvent) {
      if (!event.isPrimary || event.button !== 0) return;
      onPressChange?.(true);
      warm();
    },
    onPointerUp: () => onPressChange?.(false),
    onPointerCancel: leave,
    onBlur: leave,
    onFocus: warm,
  };
}
