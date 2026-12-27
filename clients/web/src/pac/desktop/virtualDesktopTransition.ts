import { flushSync } from "react-dom";
import { useLiveDesktops } from "./liveDesktopSource";

export function visibleDesktopSurface(computer: string) {
  for (const [node, source] of useLiveDesktops.getState().nodes) {
    if (source.computerKey === computer && node.checkVisibility({ visibilityProperty: true }))
      return source.embedded
        ? node
        : (node.closest<HTMLElement>('[data-slot="sidebar-wrapper"]') ?? node);
  }
  return null;
}

/** Give the actual desktop and its preview the same snapshot name across the dialog commit. */
export function transitionDesktopOverview(
  computer: string | null,
  number: number,
  opening: boolean,
  change: () => void | Promise<void>,
) {
  if (
    !computer ||
    !document.startViewTransition ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    void change();
    return;
  }

  const card = () =>
    document.querySelector<HTMLElement>(`[data-pac-desktop-preview-number="${number}"]`);
  const source = opening ? visibleDesktopSurface(computer) : card();
  let destination: HTMLElement | null = null;
  if (source) source.style.viewTransitionName = "pac-virtual-desktop";
  const transition = document.startViewTransition({
    types: opening ? ["pac-desktop-overview"] : ["pac-desktop-overview", "pac-desktop-return"],
    update: async () => {
      source?.style.removeProperty("view-transition-name");
      await flushSync(change);
      destination = source && (opening ? card() : visibleDesktopSurface(computer));
      if (destination) destination.style.viewTransitionName = "pac-virtual-desktop";
    },
  });
  void transition.finished.finally(() => destination?.style.removeProperty("view-transition-name"));
}
