/** Blend only the content that replaced a visible placeholder, never a cache hit. */
export function revealAfterPhoneWait(element: HTMLElement | null, since: number | null) {
  if (
    !element ||
    since === null ||
    window.__pacFormFactor !== "phone" ||
    performance.now() - since < 150 ||
    document.visibilityState !== "visible" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return;
  element.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: 150, easing: "ease-out" });
}
