import type { LegendListRef } from "@legendapp/list/react";
import type { RefObject } from "react";

// Shrinking the composer can reveal an unmeasured reply. Legend may request the
// new end before its DOM is tall enough, so the browser clamps the scroll. Wait
// for the batch of measurements, then honor only an existing end target.
export function settleTimelineEnd(
  listRef: RefObject<LegendListRef | null>,
  rows: readonly unknown[],
  pending: RefObject<boolean>,
) {
  const list = listRef.current;
  if (!list || pending.current) return;
  pending.current = true;
  queueMicrotask(() => {
    pending.current = false;
    if (listRef.current !== list) return;
    const state = list.getState();
    if (state.data !== rows) return;
    const viewport = list.getScrollableNode();
    if (!viewport || state.scroll <= viewport.scrollTop + 1) return;
    const end = viewport.scrollHeight - viewport.clientHeight;
    if (state.scroll >= end - 1 && viewport.scrollTop < end - 1) viewport.scrollTop = end;
  });
}
