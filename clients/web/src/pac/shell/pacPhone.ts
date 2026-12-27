/**
 * Compact controls follow the window width. A full-size iPad keeps the same Paper home
 * as a phone, with side-by-side columns and support for a pointer and hardware keyboard.
 */
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { observeResize } from "~/lib/observeResize";

// Phone browsers have no native form factor. Use the screen's short edge, which
// stays stable across rotations and does not shrink when a tablet keyboard opens.
const shortEdge =
  typeof window !== "undefined" && window.screen && !window.__pacFormFactor
    ? Math.min(window.screen.width, window.screen.height)
    : 0;
export const PAC_COMPACT_QUERY =
  shortEdge > 0 && shortEdge <= 500
    ? "(pointer: coarse)"
    : "(max-width: 767px) and (pointer: coarse)";

/** Set on `<html>` while the bottom tab bar is on screen; `pacPhone.css` makes room for it. */
export const PAC_TABBAR_ATTRIBUTE = "data-pac-tabbar";

/** The narrow (phone) layout is on. */
export function usePacCompact(): boolean {
  const compact = useMediaQuery(PAC_COMPACT_QUERY);
  return compact || (typeof window !== "undefined" && window.__pacFormFactor === "phone");
}

declare global {
  interface Window {
    /** Set by the native shell's injected bridge: "phone" on an iPhone, "tablet" on an iPad. */
    __pacFormFactor?: "phone" | "tablet";
  }
}

/** The native shell reports its form factor before React mounts. */
export function usePaperTouch(): boolean {
  const compact = usePacCompact();
  return compact || (typeof window !== "undefined" && window.__pacFormFactor !== undefined);
}

/** Read Dynamic Type without resizing rem-based icons, sheets or canvas coordinates. */
export function trackPhoneTextSize(root: HTMLElement) {
  if (!CSS.supports("font", "-apple-system-body")) return;
  const measure = document.createElement("span");
  measure.setAttribute("aria-hidden", "true");
  measure.style.cssText =
    "position:fixed;visibility:hidden;pointer-events:none;width:1em;height:1em;font:-apple-system-body";
  document.body.appendChild(measure);
  const update = () => {
    const size = measure.getBoundingClientRect().height;
    if (size <= 0) return;
    root.style.setProperty("--pac-ios-body", size + "px");
    root.toggleAttribute("data-pac-large-text", size >= 23);
  };
  update();
  const stop = observeResize(measure, update);
  return () => {
    stop();
    measure.remove();
    root.style.removeProperty("--pac-ios-body");
    root.removeAttribute("data-pac-large-text");
  };
}

/** Local storage key that turns phone behaviour on in a desktop browser, for development. */
const PHONE_OVERRIDE_KEY = "pac_phone_device";

/** Running as the phone App (or the local phone preview). */
export function isPacPhoneDevice(): boolean {
  if (typeof window === "undefined") return false;
  if (window.__pacFormFactor === "phone") return true;
  try {
    return window.localStorage.getItem(PHONE_OVERRIDE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * iOS haptic feedback through the phone App (expo-haptics in clients/ipad): a selection tick for
 * tabs and segments, a light tap for swipes. Does nothing in a browser.
 */
export function pacHaptic(kind: "selection" | "light"): void {
  const native = (window as { ReactNativeWebView?: { postMessage: (data: string) => void } })
    .ReactNativeWebView;
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- React Native WebView's postMessage takes only the message
  native?.postMessage(JSON.stringify({ t: "haptic", kind }));
}
