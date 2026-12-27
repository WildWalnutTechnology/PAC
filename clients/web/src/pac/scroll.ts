import { observeResize } from "~/lib/observeResize";

const VIEWPORTS = [
  "[data-slot='scroll-area-viewport']",
  "[class*='overflow-auto']",
  "[class*='overflow-x-auto']",
  "[class*='overflow-y-auto']",
  "[class*='overflow-scroll']",
  "[class*='overflow-x-scroll']",
  "[class*='overflow-y-scroll']",
  // Virtualized content uses overflow-anchor, not overflow. Observing the
  // inner spacer while the list resizes it creates a second delivery in WebKit.
  "[style*='overflow:']",
  "[style*='overflow-x:']",
  "[style*='overflow-y:']",
  "[style*='overflow-block:']",
  "[style*='overflow-inline:']",
  "pre",
  "textarea",
].join(",");
const STICKY = ".sticky";
const SCROLL_IDLE_MS = 800;
const FADE_LIMIT = 96;
const SCROLLABLE = /^(auto|scroll|overlay)$/;

function pixels(value: number) {
  return `${Math.max(0, Math.round(value))}px`;
}

function edgeGradient(direction: "right" | "bottom", start: number, end: number, pinned = 0) {
  const fadeStart = pinned > 0 ? `black ${pixels(pinned)}, ` : "";
  return `linear-gradient(to ${direction}, ${fadeStart}transparent ${pixels(pinned)}, black ${pixels(pinned + start)}, black calc(100% - ${pixels(end)}), transparent 100%)`;
}

function pinnedHeaderHeight(viewport: HTMLElement, sticky: HTMLElement | null) {
  if (!sticky) return 0;
  const top = viewport.getBoundingClientRect().top + viewport.clientTop;
  const header = sticky.getBoundingClientRect();
  const inset = parseFloat(getComputedStyle(sticky).top);
  return header.top <= top + inset + 1 ? Math.max(0, header.bottom - top) : 0;
}

function measure(viewport: HTMLElement, sticky: HTMLElement | null) {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  if (width === 0 || height === 0) return null;
  const { overflowX, overflowY, direction, borderLeftWidth, borderRightWidth, borderBottomWidth } =
    getComputedStyle(viewport);
  const maxX = SCROLLABLE.test(overflowX) ? Math.max(0, viewport.scrollWidth - width) : 0;
  const maxY = SCROLLABLE.test(overflowY) ? Math.max(0, viewport.scrollHeight - height) : 0;
  if (maxX === 0 && maxY === 0) return null;

  const left = direction === "rtl" ? maxX + viewport.scrollLeft : viewport.scrollLeft;
  const top = viewport.scrollTop;
  const pinnedHeight = maxY > 0 ? Math.min(height, pinnedHeaderHeight(viewport, sticky)) : 0;
  // A long fade makes a setting or the selected model at the list edge look disabled.
  const limit = viewport.closest(
    "[data-pac-settings-body], [data-pac-settings-nav], [data-phone-model-sheet]",
  )
    ? 16
    : FADE_LIMIT;
  const capX = Math.min(limit, width * 0.35);
  const capY = Math.min(limit, height * 0.35, (height - pinnedHeight) / 2);
  const columnLeft = viewport.clientLeft - (parseFloat(borderLeftWidth) || 0);
  const columnRight =
    viewport.offsetWidth - width - viewport.clientLeft - (parseFloat(borderRightWidth) || 0);
  const bottomGutter =
    viewport.offsetHeight - height - viewport.clientTop - (parseFloat(borderBottomWidth) || 0);

  return {
    "--pac-scroll-fade-x": edgeGradient("right", Math.min(left, capX), Math.min(maxX - left, capX)),
    "--pac-scroll-fade-y": edgeGradient(
      "bottom",
      Math.min(top, capY),
      Math.min(maxY - top, capY),
      pinnedHeight,
    ),
    "--pac-scroll-gutter-left": pixels(columnLeft),
    "--pac-scroll-gutter-right": pixels(columnRight),
    "--pac-scroll-gutter-bottom": pixels(bottomGutter),
    "--pac-scroll-pinned-top": pixels(pinnedHeight),
  };
}

/** PAC has both native scrollers and Base UI viewports. Track both without wrapping their content. */
export function installPacScrolling() {
  const tracked = new Map<HTMLElement, { sticky?: HTMLElement | null; unobserve: () => void }>();
  const pending = new Set<HTMLElement>();
  const active = new Map<HTMLElement, number>();
  let frame = 0;

  function flush() {
    frame = 0;
    const updates = Array.from(pending, (viewport) => {
      const entry = tracked.get(viewport);
      if (!entry || !viewport.isConnected) return null;
      if (entry.sticky === undefined) {
        const sticky = viewport.querySelector<HTMLElement>(STICKY);
        entry.sticky = sticky?.parentElement?.closest(VIEWPORTS) === viewport ? sticky : null;
      }
      return { viewport, styles: measure(viewport, entry.sticky) };
    });
    pending.clear();
    for (const update of updates) {
      if (!update) continue;
      const { viewport, styles } = update;
      viewport.toggleAttribute("data-pac-scroll-edges", styles !== null);
      if (styles) {
        for (const [key, value] of Object.entries(styles)) {
          if (viewport.style.getPropertyValue(key) !== value)
            viewport.style.setProperty(key, value);
        }
      }
    }
  }

  function queue(viewport: HTMLElement) {
    if (!tracked.has(viewport)) {
      tracked.set(viewport, { unobserve: observeResize(viewport, () => queue(viewport)) });
    }
    pending.add(viewport);
    if (!frame) frame = requestAnimationFrame(flush);
  }

  function queueAncestors(node: Element | null, visited?: Set<Element>, structureChanged = false) {
    for (let element = node; element; element = element.parentElement) {
      if (visited?.has(element)) break;
      visited?.add(element);
      if (element instanceof HTMLElement && (tracked.has(element) || element.matches(VIEWPORTS))) {
        const entry = tracked.get(element);
        if (entry && structureChanged) delete entry.sticky;
        queue(element);
      }
    }
  }

  function scan(node: Element) {
    if (node instanceof HTMLElement && node.matches(VIEWPORTS)) queue(node);
    if (!node.firstElementChild) return;
    for (const viewport of node.querySelectorAll<HTMLElement>(VIEWPORTS)) queue(viewport);
  }

  const mutations = new MutationObserver((records) => {
    // Rows rendered together share most of their ancestors. A later structural
    // change must still invalidate a sticky header after an earlier text edit.
    const content = new Set<Element>();
    const structure = new Set<Element>();
    let removed = false;
    for (const record of records) {
      let changed = record.attributeName === "class";
      if (record.type === "childList") {
        for (const node of record.removedNodes) {
          if (!(node instanceof Element)) continue;
          removed = true;
          changed = true;
          break;
        }
        for (const node of record.addedNodes) {
          if (!(node instanceof Element) || !node.isConnected) continue;
          scan(node);
          changed = true;
        }
      }
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      if (target?.isConnected) queueAncestors(target, changed ? structure : content, changed);
    }
    if (removed) {
      for (const [viewport, entry] of tracked) {
        if (viewport.isConnected) continue;
        entry.unobserve();
        tracked.delete(viewport);
        pending.delete(viewport);
        clearTimeout(active.get(viewport));
        active.delete(viewport);
        viewport.removeAttribute("data-pac-scrolling");
      }
    }
  });

  function onScroll(event: Event) {
    const viewport = event.target === document ? document.scrollingElement : event.target;
    if (!(viewport instanceof HTMLElement)) return;
    if (event.target !== document) queue(viewport);
    viewport.toggleAttribute("data-pac-scrolling", true);
    clearTimeout(active.get(viewport));
    active.set(
      viewport,
      window.setTimeout(() => {
        viewport.removeAttribute("data-pac-scrolling");
        active.delete(viewport);
      }, SCROLL_IDLE_MS),
    );
  }

  function onContentLoad(event: Event) {
    if (event.target instanceof Element) queueAncestors(event.target);
  }

  mutations.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "hidden"],
  });
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  document.addEventListener("load", onContentLoad, true);
  scan(document.body);

  return () => {
    mutations.disconnect();
    document.removeEventListener("scroll", onScroll, true);
    document.removeEventListener("load", onContentLoad, true);
    cancelAnimationFrame(frame);
    for (const [viewport, timeout] of active) {
      clearTimeout(timeout);
      viewport.removeAttribute("data-pac-scrolling");
    }
    for (const [viewport, entry] of tracked) {
      entry.unobserve();
      viewport.removeAttribute("data-pac-scroll-edges");
    }
  };
}
