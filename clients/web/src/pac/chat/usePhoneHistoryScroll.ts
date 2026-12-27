import { useInsertionEffect, useRef } from "react";

/** LegendList uses one estimate before it has measured each row type. On a
 * narrow screen, mounting a buffer of rich replies as if they were one-liners
 * can render several screens of markdown before showing the first one. */
export function estimateTimelineItemSize(
  rows: readonly { readonly kind: string; readonly message?: { readonly text: string } }[],
) {
  const base = 90;
  const sample = 6;
  if (typeof window === "undefined" || window.__pacFormFactor !== "phone" || rows.length < sample) {
    return base;
  }
  // Sample roughly two turns, counting tool rows in the average but not
  // repeated metadata. Cap outliers and round in blocks to limit streaming churn.
  let characters = 0;
  for (let i = rows.length - sample; i < rows.length; i++) {
    const row = rows[i];
    if (row?.kind === "message") characters += Math.min(row.message?.text.length ?? 0, 1080);
  }
  // Roughly one CSS pixel per character for wrapped text on a phone.
  const extra = Math.min(5, Math.round(characters / (sample * base)));
  return base * (1 + extra);
}

/** WKWebView can replay a relative scroll on top of the old momentum position.
 * Stop inertia for the prepend commit, before LegendList's layout effects adjust
 * the anchor. A hidden overflow container still accepts programmatic scrolling. */
export function usePhoneHistoryScroll(
  node: HTMLElement | null,
  rows: readonly { readonly id: string }[],
) {
  const leading = useRef<{ node: HTMLElement; id: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize the native scroller with the list's anchor adjustment before layout.
  useInsertionEffect(() => {
    if (window.__pacFormFactor !== "phone") return;
    const previous = leading.current;
    const id = rows[0]?.id;
    if (previous?.node === node && previous.id === id) return;
    leading.current = node && id ? { node, id } : null;
    // Neither appends nor a switch to an unrelated conversation should interrupt a swipe.
    if (!node || previous?.node !== node || !rows.some((row) => row.id === previous.id)) return;

    const overflow = node.style.overflowY;
    node.style.setProperty("overflow-y", "hidden");
    let pending = true;
    const release = () => {
      pending = false;
      if (node.style.overflowY === "hidden") node.style.setProperty("overflow-y", overflow);
    };
    const frame = requestAnimationFrame(release);
    return () => {
      if (!pending) return;
      cancelAnimationFrame(frame);
      release();
    };
  }, [node, rows]);
}
