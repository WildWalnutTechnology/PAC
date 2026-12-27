import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeIntersection } from "~/lib/observeIntersection";

type Sidebar = "chats" | "work" | "space";
export type SidebarAnchor = { key: string; offset: number };
export type SidebarHistory = Map<
  Sidebar,
  {
    top: number;
    anchor: SidebarAnchor | null;
    activeThreadKey: string | null;
    counts: Record<string, number>;
  }
>;

export type SidebarRow = { key: string; title: string; height: number; active: boolean };

// Budget a screen across groups. Revealing a selection from the top aligns its
// bottom with the viewport, so include the preceding rows in that case.
export function useSidebarRows(
  rows: readonly SidebarRow[],
  anchor: SidebarAnchor | "selection" | null,
  gap: number,
) {
  const [viewport] = useState(() => (typeof window === "undefined" ? 900 : window.innerHeight));
  let top = 0;
  let start = 0;
  const positions = new Map<string, SidebarRow & { top: number; eager: boolean }>();
  for (const row of rows) {
    if (anchor === "selection") {
      if (row.active) start = Math.max(0, top + Math.min(row.height, viewport) - viewport);
    } else if (row.key === anchor?.key) {
      start = Math.max(0, top - anchor.offset);
    }
    positions.set(row.key, { ...row, top, eager: row.active });
    top += row.height + gap;
  }
  for (const row of positions.values()) {
    if (row.top + row.height > start && row.top < start + viewport + 160) row.eager = true;
  }
  return positions;
}

export function SidebarRowSlot(props: {
  readonly row: SidebarRow & { eager: boolean };
  readonly chat?: boolean;
  readonly render: () => ReactNode;
}) {
  const [mounted, setMounted] = useState(
    props.row.eager || typeof IntersectionObserver === "undefined",
  );
  // Keep inputs, menus and drag sources intact once opened during this visit.
  if (!mounted && props.row.eager) setMounted(true);
  if (mounted || props.row.eager) return props.render();
  return (
    <li
      ref={(element) => {
        if (!element) return;
        return observeIntersection(
          element,
          (entry) => {
            if (entry.isIntersecting) setMounted(true);
          },
          { root: element.closest("[data-pac-drop-scroll]"), rootMargin: "420px 0px" },
        );
      }}
      data-pac-pending-row={props.row.key}
      className={
        props.chat
          ? "pac-sidebar-row flex shrink-0 items-center text-sm"
          : "shrink-0 truncate rounded-pac-card bg-sidebar-control-surface px-3 py-3.5 text-sm font-semibold"
      }
      style={props.chat ? undefined : { height: props.row.height }}
    >
      <span className="truncate">{props.row.title}</span>
    </li>
  );
}

function firstVisibleRow(list: HTMLElement, attr: string): SidebarAnchor | null {
  const bounds = list.getBoundingClientRect();
  for (const item of list.querySelectorAll<HTMLElement>(`[${attr}], [data-pac-pending-row]`)) {
    const rect = item.getBoundingClientRect();
    if (rect.bottom <= bounds.top) continue;
    if (rect.top >= bounds.bottom) break;
    return {
      key: item.getAttribute(attr) ?? item.dataset.pacPendingRow!,
      offset: rect.top - bounds.top,
    };
  }
  return null;
}

/** Keep the visible item, even when the order or the heights above it change between visits. */
export function useSidebarVisit(
  history: SidebarHistory | undefined,
  view: Sidebar,
  activeThreadKey: string | null,
) {
  const [saved] = useState(() => history?.get(view));
  const [visibleCountByKey, setVisibleCountByKey] = useState(saved?.counts ?? {});
  const scroller = useRef<HTMLDivElement | null>(null);
  const pendingRestore = useRef(saved?.top ? saved : null);
  const lastThread = useRef(saved?.activeThreadKey ?? null);
  const attr = view === "chats" ? "data-pac-thread-key" : "data-pac-project-order-item";
  const remember = useStableCallback((top: number, anchor: SidebarAnchor | null) => {
    history?.set(view, { top, anchor, activeThreadKey, counts: visibleCountByKey });
  });
  const scrollRef = useStableCallback((list: HTMLDivElement | null) => {
    if (!list || !history) return;
    scroller.current = list;
    // The phone sheet's portal may already be detached when the ref is released.
    // Track only the offset during a gesture and read row geometry once it settles.
    let top = saved?.top ?? 0;
    let anchor = saved?.anchor ?? null;
    const track = () => {
      if (list.scrollTop === top || (!list.scrollTop && !list.clientHeight)) return;
      top = list.scrollTop;
      anchor = null;
    };
    const settle = () => {
      track();
      if (top > 0 && list.clientHeight) anchor = firstVisibleRow(list, attr);
    };
    list.addEventListener("scroll", track, { passive: true });
    list.addEventListener("scrollend", settle);
    return () => {
      list.removeEventListener("scroll", track);
      list.removeEventListener("scrollend", settle);
      if (!pendingRestore.current) {
        if (list.isConnected) settle();
        remember(top, anchor);
      }
      scroller.current = null;
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore before paint when the first snapshot arrives, then follow keyboard changes only.
  useLayoutEffect(() => {
    const list = scroller.current;
    if (!list) return;
    const pending = pendingRestore.current;
    if (pending) {
      // An empty list during reconnect would clamp scrollTop to zero.
      if (!list.querySelector(`[${attr}], [data-pac-pending-row]`)) return;
      pendingRestore.current = null;
      const { anchor } = pending;
      const item =
        anchor && list.querySelector<HTMLElement>(`[${attr}="${CSS.escape(anchor.key)}"]`);
      list.scrollTop =
        item && anchor
          ? list.scrollTop +
            item.getBoundingClientRect().top -
            list.getBoundingClientRect().top -
            anchor.offset
          : pending.top;
    }
    if (!activeThreadKey || view === "space" || lastThread.current === activeThreadKey) return;
    const row = list.querySelector<HTMLElement>(
      `[data-pac-thread-key="${CSS.escape(activeThreadKey)}"]`,
    );
    if (!row) return;
    lastThread.current = activeThreadKey;
    const bounds = list.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    if (rect.top >= bounds.top && rect.bottom <= bounds.bottom) return;
    const card = row.closest("[data-pac-project-order-item]")?.getBoundingClientRect();
    const target = card && card.height <= bounds.height ? card : rect;
    list.scrollTop +=
      target.top < bounds.top ? target.top - bounds.top : target.bottom - bounds.bottom;
  });
  const anchor =
    view !== "space" && activeThreadKey && saved?.activeThreadKey !== activeThreadKey
      ? ("selection" as const)
      : (saved?.anchor ?? null);
  return { visibleCountByKey, setVisibleCountByKey, scrollRef, anchor };
}
