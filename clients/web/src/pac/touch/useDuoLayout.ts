import { useLayoutEffect, useSyncExternalStore } from "react";
import { duoLayout } from "./duoLayout";

function subscribe(notify: () => void) {
  window.addEventListener("pac:window-layout", notify);
  return () => window.removeEventListener("pac:window-layout", notify);
}

function readWindow() {
  return window.__pacFormFactor === "phone" ? window.__pacWindowLayout : undefined;
}

export function useDuoLayout() {
  return duoLayout(useSyncExternalStore(subscribe, readWindow, () => undefined));
}

export function useDuoChrome(enabled: boolean) {
  const layout = useSyncExternalStore(subscribe, readWindow, () => undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a sheet can be portalled outside both panes. Apply the native guides before paint.
  useLayoutEffect(() => {
    const duo = duoLayout(layout);
    if (!enabled || !duo) return;
    const root = document.documentElement;
    root.dataset.pacDuo = duo.edge;
    root.dataset.duoSplit = duo.split ?? "single";
    root.toggleAttribute("data-duo-folded", duo.folded);
    for (const [name, value] of Object.entries(duo.insets))
      root.style.setProperty("--duo-" + name, value + "px");
    return () => {
      delete root.dataset.pacDuo;
      delete root.dataset.duoSplit;
      root.removeAttribute("data-duo-folded");
      for (const name of Object.keys(duo.insets)) root.style.removeProperty("--duo-" + name);
    };
  }, [enabled, layout]);
}
