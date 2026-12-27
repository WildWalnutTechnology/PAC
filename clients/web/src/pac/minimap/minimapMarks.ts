import {
  resolveTimelineMinimapCurrentIndex,
  resolveTimelineMinimapMarkIndex,
} from "../../components/chat/MessagesTimeline.logic";

// A visible range of turns maps to a contiguous band of marks. Keep one
// reference per painted mark, independent of the number of turns in the chat.
export function createMinimapMarks() {
  const strips = new Map<number, HTMLSpanElement>();
  let count = 0;
  let first = 0;
  let last = -1;

  function paint() {
    if (!strips.size) return;
    const start = resolveTimelineMinimapMarkIndex(first, count, strips.size);
    const end = last < 0 ? -1 : resolveTimelineMinimapMarkIndex(last, count, strips.size);
    for (const [index, strip] of strips) {
      const inView = index >= start && index <= end ? "true" : "false";
      if (strip.dataset.inView !== inView) strip.dataset.inView = inView;
    }
  }

  return {
    strips,
    paint,
    attach(node: HTMLSpanElement | null) {
      if (!node) return;
      const index = Number(node.dataset.minimapStrip);
      strips.set(index, node);
      return () => {
        if (strips.get(index) === node) strips.delete(index);
      };
    },
    highlight(rowIndices: readonly number[], range: { start: number | null; end: number | null }) {
      const turnAt = (row: number | null) =>
        resolveTimelineMinimapCurrentIndex({ rowIndices, visibleStart: row, visibleEnd: row });
      const from = turnAt(range.start) ?? 0;
      const to = turnAt(range.end) ?? -1;
      if (count === rowIndices.length && first === from && last === to) return;
      count = rowIndices.length;
      first = from;
      last = to;
      paint();
    },
  };
}
