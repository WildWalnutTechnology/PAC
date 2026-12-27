import { useEffect, useRef } from "react";

/** Cancel an active desktop gesture on Escape or when focus leaves the window. */
export function useDesktopDragEscape() {
  const controller = useRef<AbortController | null>(null);
  const finish = () => {
    controller.current?.abort();
    controller.current = null;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the gesture listeners if the desktop item unmounts during a drag.
  useEffect(() => () => controller.current?.abort(), []);
  const listen = (cancel: () => void) => {
    finish();
    const next = new AbortController();
    controller.current = next;
    const interrupt = () => {
      finish();
      cancel();
    };
    window.addEventListener("blur", interrupt, { signal: next.signal });
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape" || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        interrupt();
      },
      { capture: true, signal: next.signal },
    );
  };
  return { listen, finish };
}
