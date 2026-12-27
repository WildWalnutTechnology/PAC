import { flushSync } from "react-dom";

/** Capture both layouts around the React commit so the browser moves the same card between them. */
export function transitionComputerList(change: () => void): void {
  const region = document.querySelector<
    HTMLElement & {
      startViewTransition?: Document["startViewTransition"];
    }
  >("[data-pac-list-region]");
  if (
    !region?.startViewTransition ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    change();
    return;
  }
  region.startViewTransition({
    types: ["pac-computers"],
    update: () => flushSync(change),
  });
}
