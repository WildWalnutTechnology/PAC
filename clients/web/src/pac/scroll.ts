import { observeResize } from "~/lib/observeResize";

import { edgeGradient, scrollAxis } from "./scrollGeometry";
import { measureTouchThumbs, touchIndicators } from "./touchScroll";

// CSS-only overflow does not appear in className. Register the actual scroll
// hosts at mount so they have a bottom fade before the first gesture.
const VIEWPORTS = [
  "[data-pac-scroll-viewport],.messages-timeline-scroll,.virtualized-scroll-fade,.topbar-scroll-fade",
  "[data-phone-settings-root],[data-phone-settings-more],[data-phone-download]",
  "[data-phone-connectors=list],[data-connector-chips],[data-connector-scroll]",
  "[data-phone-network],[data-network-log],[data-phone-system-scroll],[data-phone-cleanup-confirm]",
  "[data-pac-market-scroll],[data-pac-market-details],[data-pac-market-features]",
  "[data-phone-page],[data-pac-touch-pane],[data-phone-groups],[data-phone-index]",
  "[data-phone-spotlight-results],[data-phone-actions],[data-phone-folder],[data-phone-sheet]",
  "[data-phone-linked],[data-phone-windows],[data-phone-notice-list],[data-phone-window-icons]",
  "[data-phone-agenda-content],[data-phone-menu-scroll],[data-phone-panel=devices]",
  "[data-phone-chat-results],[data-phone-chat-filters],[data-bot-scroll],[data-bot-filter]",
  "[data-pac-phone-draft],[data-pac-format-options],[data-chat-composer-body]",
  "[data-slot=composer-context-strip],[data-pac-chat-sheet] [data-slot=popover-viewport]",
  "[data-phone-create] > form,[data-phone-segments],[data-work-search-results]",
  "[data-pac-files-chips],[data-pac-files-places],[data-pac-files-share-empty],[data-file-context-actions]",
  "[data-phone-file-places]",
  "[data-pac-phone-account-panel],[data-pac-touch-patch],[data-pac-preview-tools]",
  "[data-pac-settings-tabs],[data-pac-touch-segments],[data-phone-tab-grid],[data-phone-site-sheet]",
  "[data-phone-stream-sheet],[data-pac-screen-metrics],[data-pac-screen-actions],[data-pac-screen-keyboard]",
  "[data-phone-remote-rows],[data-phone-remote-history],[data-phone-remote-list],[data-phone-stream-keyboard]",
  "[data-pac-phone-entry],[data-pac-entry-content],[data-phone-log-content],[data-phone-recoveries]",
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
const STICKY = ".sticky,[data-phone-chat-sheet-heading],:scope > header,:scope > footer";
const SCROLL_IDLE_MS = 800;
const FADE_LIMIT = 96;
const SCROLLABLE = /^(auto|scroll|overlay)$/;

function pixels(value: number) {
  return `${Math.max(0, Math.round(value))}px`;
}

function pinnedEdges(viewport: HTMLElement, items: HTMLElement[]) {
  let top = 0;
  let bottom = 0;
  if (items.length) {
    const start = viewport.getBoundingClientRect().top + viewport.clientTop;
    const end = start + viewport.clientHeight;
    for (const item of items) {
      const style = getComputedStyle(item);
      if (style.position !== "sticky") continue;
      const rect = item.getBoundingClientRect();
      if (rect.top <= start + parseFloat(style.top) + 1) top = Math.max(top, rect.bottom - start);
      if (rect.bottom >= end - parseFloat(style.bottom) - 1)
        bottom = Math.max(bottom, end - rect.top);
    }
  }
  return { top, bottom };
}

interface ViewportState {
  sticky?: HTMLElement[];
  collapsed: boolean;
  readonly composer: Element | null;
  readonly unobserve: () => void;
}

function measure(
  viewport: HTMLElement,
  entry: ViewportState,
  touch: boolean,
  forced: boolean,
  scrolling: boolean,
) {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  entry.collapsed = width === 0 && height === 0;
  if (width === 0 || height === 0) return null;
  const style = getComputedStyle(viewport);
  const { overflowX, overflowY, direction, borderLeftWidth, borderRightWidth, borderBottomWidth } =
    style;
  const maxX = SCROLLABLE.test(overflowX) ? Math.max(0, viewport.scrollWidth - width) : 0;
  const maxY = SCROLLABLE.test(overflowY) ? Math.max(0, viewport.scrollHeight - height) : 0;
  if (maxX === 0 && maxY === 0) return null;

  const rtl = direction === "rtl";
  const { composer } = entry;
  if (maxY && entry.sticky === undefined) {
    entry.sticky = Array.from(viewport.querySelectorAll<HTMLElement>(STICKY)).filter(
      (node) => node.parentElement?.closest(VIEWPORTS) === viewport,
    );
  }
  const { top, bottom: pinnedBottom } =
    maxY && entry.sticky ? pinnedEdges(viewport, entry.sticky) : { top: 0, bottom: 0 };
  // The timeline continues below the composer. Fade at the visible boundary,
  // including when the composer grows or UIKit clips the underlying transcript.
  let bottom = pinnedBottom;
  if (maxY && composer?.isConnected && !composer.querySelector("[data-pac-phone-draft]")) {
    const overlap = viewport.getBoundingClientRect().bottom - composer.getBoundingClientRect().top;
    if (overlap > bottom && overlap < height - top) bottom = overlap;
  }
  const settings = viewport.closest(
    "[data-pac-settings-body], [data-pac-settings-nav], [data-phone-model-sheet], [data-phone-settings-root], [data-phone-settings-more]",
  );
  const limit = settings ? 16 : FADE_LIMIT;
  const x = scrollAxis(
    width,
    width + maxX,
    rtl ? maxX + viewport.scrollLeft : viewport.scrollLeft,
    limit,
  );
  const y = scrollAxis(
    height,
    height + maxY,
    viewport.scrollTop,
    Math.min(limit, Math.max(0, height - top - bottom) / 2),
  );
  // Some compact lists suppress the native gutter even with a mouse attached.
  const overlay =
    !forced &&
    (touch || style.scrollbarWidth === "none") &&
    !viewport.matches('[data-slot="scroll-area-viewport"]');
  const hint = overlay && viewport.hasAttribute("data-pac-settings-list");
  const thumbs =
    overlay &&
    (scrolling || hint) &&
    style.getPropertyValue("--pac-scroll-indicator").trim() !== "none" &&
    !viewport.closest("[inert],[hidden],[aria-hidden=true]")
      ? measureTouchThumbs(viewport, x, y, rtl, top, bottom)
      : undefined;
  const columnLeft = viewport.clientLeft - (parseFloat(borderLeftWidth) || 0);
  const columnRight =
    viewport.offsetWidth - width - viewport.clientLeft - (parseFloat(borderRightWidth) || 0);
  const bottomGutter =
    viewport.offsetHeight - height - viewport.clientTop - (parseFloat(borderBottomWidth) || 0);

  const sideGutters = columnLeft > 0 || columnRight > 0;
  let edges = "both";
  if (!maxX && !top && !pinnedBottom && bottomGutter <= 0) {
    edges = sideGutters ? "vertical" : "single";
  } else if (!maxY && !sideGutters) {
    edges = bottomGutter > 0 ? "horizontal" : "single";
  }

  return {
    thumbs,
    hint,
    overlay,
    edges,
    styles: {
      "--pac-scroll-fade-x": maxX || edges === "both" ? edgeGradient("right", x.start, x.end) : "",
      "--pac-scroll-fade-y":
        maxY || edges === "both"
          ? edgeGradient("bottom", y.start, y.end, top, bottom, bottom === pinnedBottom)
          : "",
      "--pac-scroll-gutter-left": pixels(columnLeft),
      "--pac-scroll-gutter-right": pixels(columnRight),
      "--pac-scroll-gutter-bottom": pixels(bottomGutter),
      "--pac-scroll-pinned-top": pixels(top),
      "--pac-scroll-pinned-bottom": pixels(pinnedBottom),
    },
  };
}

/** PAC has both native scrollers and Base UI viewports. Track both without wrapping their content. */
export function installPacScrolling() {
  const tracked = new Map<HTMLElement, ViewportState>();
  const pending = new Set<HTMLElement>();
  const active = new Map<HTMLElement, number>();
  const indicators = touchIndicators();
  const coarse = matchMedia("(pointer: coarse)");
  const forced = matchMedia("(forced-colors: active)");
  const canObserve = typeof ResizeObserver !== "undefined";
  let frame: number | undefined;
  let stopLayout: (() => void) | undefined;

  function schedule() {
    if (frame !== undefined || stopLayout || document.hidden) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      // Frame callbacks can still change the list. The first resize delivery runs
      // after layout but before paint. Arm it here, outside any resize delivery.
      if (canObserve) stopLayout = observeResize(document.documentElement, flush);
      else flush();
    });
  }

  function cancelFlush() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    stopLayout?.();
    stopLayout = undefined;
  }

  function flush() {
    stopLayout?.();
    stopLayout = undefined;
    const touch = coarse.matches || document.documentElement.hasAttribute("data-pac-ios");
    const updates = Array.from(pending, (viewport) => {
      const entry = tracked.get(viewport);
      if (!entry || !viewport.isConnected) return null;
      return {
        viewport,
        result: measure(viewport, entry, touch, forced.matches, active.has(viewport)),
      };
    });
    pending.clear();
    for (const update of updates) {
      if (!update) continue;
      const { viewport, result } = update;
      if (!result) {
        viewport.removeAttribute("data-pac-scroll-edges");
        viewport.removeAttribute("data-pac-scroll-overlay");
        indicators.remove(viewport);
        continue;
      }
      if (viewport.getAttribute("data-pac-scroll-edges") !== result.edges)
        viewport.setAttribute("data-pac-scroll-edges", result.edges);
      viewport.toggleAttribute("data-pac-scroll-overlay", result.overlay);
      indicators.draw(viewport, result.thumbs, result.hint);
      for (const [key, value] of Object.entries(result.styles)) {
        if (viewport.style.getPropertyValue(key) !== value) viewport.style.setProperty(key, value);
      }
    }
  }

  function queue(viewport: HTMLElement) {
    // These are paging gestures with a dedicated page indicator, not lists.
    if (viewport.matches("[data-pac-touch-panes],[data-phone-folder-pages]")) return;
    if (!tracked.has(viewport)) {
      const composer = viewport.classList.contains("messages-timeline-scroll")
        ? (viewport
            .closest("[data-pac-phone-conversation]")
            ?.querySelector("[data-chat-composer-overlay]") ?? null)
        : null;
      tracked.set(viewport, {
        collapsed: false,
        composer,
        unobserve: observeResize(composer ? [viewport, composer] : viewport, () => queue(viewport)),
      });
    }
    pending.add(viewport);
    schedule();
  }

  function queueAncestors(node: Element | null, visited?: Set<Element>, structureChanged = false) {
    for (let element = node; element; element = element.parentElement) {
      if (visited?.has(element)) break;
      visited?.add(element);
      // Mount scanning already found the ancestors. A class mutation can
      // introduce a new scroller only at its own target.
      if (
        element instanceof HTMLElement &&
        (tracked.has(element) ||
          (element === node && structureChanged && element.matches(VIEWPORTS)))
      ) {
        const entry = tracked.get(element);
        if (entry && structureChanged) delete entry.sticky;
        // A parked pane can keep receiving messages. Its resize subscription
        // queues a fresh measurement when it has a box again.
        if (!canObserve || !entry?.collapsed) queue(element);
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
      // Animated props are drawn inside a fixed portrait viewBox. Its outer
      // SVG can still be resized or removed like any other item in the list.
      if (
        record.target instanceof SVGElement &&
        record.target.ownerSVGElement?.classList.contains("pac-portrait")
      )
        continue;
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
      if (target?.isConnected) {
        queueAncestors(target, changed ? structure : content, changed);
        // An attribute can reveal the viewport itself. An appended row also
        // targets the viewport, but cannot unhide it on its own.
        if (
          record.type === "attributes" &&
          target instanceof HTMLElement &&
          tracked.get(target)?.collapsed
        )
          queue(target);
        if (record.type === "attributes" && !changed) {
          for (const child of indicators.visible.keys()) {
            if (target.contains(child)) queue(child);
          }
        }
      }
    }
    if (removed) {
      for (const [viewport, entry] of tracked) {
        if (viewport.isConnected) continue;
        entry.unobserve();
        tracked.delete(viewport);
        pending.delete(viewport);
        clearTimeout(active.get(viewport));
        active.delete(viewport);
        indicators.remove(viewport);
        viewport.removeAttribute("data-pac-scrolling");
        viewport.removeAttribute("data-pac-scroll-overlay");
        viewport.removeAttribute("data-pac-scroll-edges");
      }
    }
  });

  function onScroll(event: Event) {
    const viewport = event.target === document ? document.scrollingElement : event.target;
    if (!(viewport instanceof HTMLElement)) return;
    // The phone pager has its own dots. Toggling inherited scrollbar colors
    // here invalidates the entire icon grid even though queue() skips it.
    if (
      document.documentElement.dataset.pacIos === "phone" &&
      viewport.matches("[data-pac-touch-panes],[data-phone-folder-pages]")
    )
      return;
    if (event.target !== document) queue(viewport);
    for (const child of indicators.visible.keys()) {
      if (viewport !== child && viewport.contains(child)) queue(child);
    }
    viewport.toggleAttribute("data-pac-scrolling", true);
    clearTimeout(active.get(viewport));
    active.set(
      viewport,
      window.setTimeout(() => {
        viewport.removeAttribute("data-pac-scrolling");
        active.delete(viewport);
        indicators.fade(viewport);
      }, SCROLL_IDLE_MS),
    );
  }

  function onContentLoad(event: Event) {
    if (event.target instanceof Element) queueAncestors(event.target);
  }

  function refresh() {
    for (const viewport of tracked.keys()) queue(viewport);
  }
  function onVisibilityChange() {
    if (document.hidden) cancelFlush();
    else if (pending.size) schedule();
  }
  document.addEventListener("visibilitychange", onVisibilityChange);
  coarse.addEventListener("change", refresh);
  forced.addEventListener("change", refresh);
  mutations.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "hidden", "inert", "aria-hidden", "open"],
  });
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  document.addEventListener("load", onContentLoad, true);
  scan(document.body);

  return () => {
    mutations.disconnect();
    coarse.removeEventListener("change", refresh);
    forced.removeEventListener("change", refresh);
    document.removeEventListener("scroll", onScroll, true);
    document.removeEventListener("load", onContentLoad, true);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    cancelFlush();
    for (const [viewport, timeout] of active) {
      clearTimeout(timeout);
      viewport.removeAttribute("data-pac-scrolling");
    }
    for (const [viewport, entry] of tracked) {
      entry.unobserve();
      indicators.remove(viewport);
      viewport.removeAttribute("data-pac-scroll-overlay");
      viewport.removeAttribute("data-pac-scroll-edges");
    }
  };
}
