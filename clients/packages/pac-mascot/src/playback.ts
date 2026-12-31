import { useSyncExternalStore } from "react";
import type { Buddy } from "./portrait/buddy.js";

export type Playback = "hidden" | "still" | "resting" | "active";
type ActivityListener = (playback: Playback) => void;

// Picker grids can mount dozens of still portraits. Skip the media query for
// those, and use one native change listener for all live avatars in a window.
const preferences = new WeakMap<Window, ReturnType<typeof createPreference>>();
function createPreference(view: Window) {
  const query = view.matchMedia("(prefers-reduced-motion: reduce)");
  const listeners = new Set<() => void>();
  const refresh = () => {
    for (const listener of listeners) listener();
  };
  return {
    enabled: () => !query.matches,
    subscribe(listener: () => void) {
      if (!listeners.size) query.addEventListener("change", refresh);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) query.removeEventListener("change", refresh);
      };
    },
  };
}

function preferenceFor(view: Window) {
  let preference = preferences.get(view);
  if (!preference) {
    preference = createPreference(view);
    preferences.set(view, preference);
  }
  return preference;
}

const disabled = () => false;
const skip = () => () => {};
export function useAvatarMotion(requested: boolean) {
  const preference = requested && typeof window !== "undefined" ? preferenceFor(window) : null;
  return useSyncExternalStore(
    preference?.subscribe ?? skip,
    preference?.enabled ?? disabled,
    disabled,
  );
}

const watchers = new WeakMap<Document, ReturnType<typeof createWatcher>>();

// A pop-out can be active while the main window rests. Share observers and
// listeners between the sprites and portraits belonging to the same document.
function createWatcher(doc: Document) {
  const view = doc.defaultView ?? window;
  const motion = preferenceFor(view);
  const listeners = new Map<Element, ActivityListener>();
  const visible = new Set<Element>();
  const notify = (element: Element) => {
    const listener = listeners.get(element);
    if (!listener) return;
    if (!visible.has(element) || doc.hidden) listener("hidden");
    else if (!motion.enabled()) listener("still");
    else if (doc.documentElement.hasAttribute("data-pac-window-resting")) listener("resting");
    else listener("active");
  };
  const refresh = () => {
    for (const element of listeners.keys()) notify(element);
  };
  const observer = new view.IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!listeners.has(entry.target)) continue;
      if (entry.isIntersecting) visible.add(entry.target);
      else visible.delete(entry.target);
      notify(entry.target);
    }
  });
  const rest = new view.MutationObserver(refresh);
  rest.observe(doc.documentElement, { attributeFilter: ["data-pac-window-resting"] });
  const unsubscribeMotion = motion.subscribe(refresh);
  doc.addEventListener("visibilitychange", refresh);
  return (element: Element, listener: ActivityListener) => {
    listeners.set(element, listener);
    observer.observe(element);
    return () => {
      observer.unobserve(element);
      listeners.delete(element);
      visible.delete(element);
      if (listeners.size) return;
      observer.disconnect();
      rest.disconnect();
      unsubscribeMotion();
      doc.removeEventListener("visibilitychange", refresh);
      watchers.delete(doc);
    };
  };
}

export function watchPlayback(element: Element, listener: ActivityListener) {
  const doc = element.ownerDocument;
  let watch = watchers.get(doc);
  if (!watch) {
    watch = createWatcher(doc);
    watchers.set(doc, watch);
  }
  return watch(element, listener);
}

// The desktop and embedded BOTS views use the same frame and pointer lifecycle.
export function watchPortrait(element: SVGSVGElement, buddy: Buddy) {
  const view = element.ownerDocument.defaultView ?? window;
  let frame = 0;
  let last = 0;
  function tick(ms: number) {
    buddy.step(last ? Math.min((ms - last) / 1000, 0.05) : 0, ms);
    last = ms;
    frame = view.requestAnimationFrame(tick);
  }
  function sync(playback: Playback) {
    view.cancelAnimationFrame(frame);
    last = 0;
    buddy.setPlayback(playback);
    if (playback === "active") frame = view.requestAnimationFrame(tick);
  }
  const stop = watchPlayback(element, sync);
  return () => {
    view.cancelAnimationFrame(frame);
    stop();
  };
}
