import { observeResize } from "~/lib/observeResize";

// Scroll speed of an overflowing title while the row is hovered, in px per second.
const MARQUEE_SPEED_PX_PER_SECOND = 30;
// The keyframes hold 15% at each end; the remaining 70% is the scroll itself.
const MARQUEE_SCROLL_FRACTION = 0.7;
const MARQUEE_MIN_DURATION_SECONDS = 4;

// Writes the overflow straight to the element: hover alone starts the CSS animation, so no
// render depends on it.
function measureMarquee(outer: HTMLElement) {
  const distance = (outer.firstElementChild?.scrollWidth ?? outer.scrollWidth) - outer.clientWidth;
  if (distance <= 1) {
    delete outer.dataset.marquee;
    return;
  }
  const rtl = getComputedStyle(outer).direction === "rtl";
  const duration = Math.max(
    MARQUEE_MIN_DURATION_SECONDS,
    distance / MARQUEE_SPEED_PX_PER_SECOND / MARQUEE_SCROLL_FRACTION,
  );
  outer.style.setProperty("--marquee-distance", `${rtl ? distance : -distance}px`);
  outer.style.setProperty("--marquee-duration", `${duration.toFixed(2)}s`);
  outer.dataset.marquee = "";
}

// Rows off screen skip layout (content-visibility), so the overflow is measured again when the
// pointer enters the row. Hover also swaps the time label for the wider row buttons, which
// narrows the title, so it is re-measured on every resize too.
function attachMarquee(outer: HTMLSpanElement | null) {
  if (!outer) return;
  const measure = () => measureMarquee(outer);
  // PAC: iPhone titles start after an entrance delay. The first ResizeObserver
  // delivery measures them together without forcing layout during each ref attach.
  if (
    outer.ownerDocument.documentElement.dataset.pacIos !== "phone" ||
    typeof ResizeObserver === "undefined"
  )
    measure();
  const row = outer.closest("[data-sidebar-row]");
  row?.addEventListener("pointerenter", measure);
  const stopObserving = observeResize(outer, measure);
  return () => {
    row?.removeEventListener("pointerenter", measure);
    stopObserving();
  };
}

/**
 * A truncated title that, when its text does not fit, scrolls slowly into view while its
 * sidebar row is hovered (styles in index.css under `[data-marquee]`). Titles that fit stay still.
 */
export function SidebarMarqueeTitle(props: {
  text: string;
  className?: string | undefined;
  dir?: "ltr" | "rtl" | "auto" | undefined;
}) {
  return (
    // Keyed on the text so a renamed title is measured again.
    <span key={props.text} ref={attachMarquee} className={props.className} dir={props.dir}>
      <span data-marquee-track="">{props.text}</span>
    </span>
  );
}
