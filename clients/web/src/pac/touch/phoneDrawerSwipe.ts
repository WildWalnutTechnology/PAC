import { PHONE_LIBRARY_DISMISS, requestPhoneLibrary, type PhoneLibrarySection } from "./navigation";

const TRAVEL = 72;

/** A gesture owns the page and the adjoining drawer until release or interruption. */
export function phoneDrawerSwipe(section: PhoneLibrarySection | null, pane: HTMLElement | null) {
  const html = document.documentElement;
  const closing = !!pane;
  const origin = pane?.offsetWidth ?? 0;
  let dragging = false;
  const clear = () => {
    html.removeAttribute("data-pac-drawer-dragging");
    html.style.removeProperty("--pac-drawer-drag");
  };
  return {
    move(dx: number) {
      if (!dragging && (closing ? dx > -8 : dx < 8)) return;
      if (!dragging) {
        if (section && !requestPhoneLibrary(section)) return;
        dragging = true;
        html.setAttribute("data-pac-drawer-dragging", "");
      }
      const x = origin + dx;
      html.style.setProperty("--pac-drawer-drag", x + "px");
    },
    finish(dx: number, cancelled: boolean) {
      if (!dragging) return false;
      const commit = !cancelled && (closing ? -dx : dx) >= TRAVEL;
      const shouldClose = closing ? commit : !commit;
      if (shouldClose) window.dispatchEvent(new Event(PHONE_LIBRARY_DISMISS));
      clear();
      return commit;
    },
  };
}
