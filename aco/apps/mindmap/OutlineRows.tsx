import React, { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Box } from "./layout.js";

// Upper bound on the cumulative heights. The last offset is the total height.
function rowAt(offsets: number[], y: number) {
  let left = 0, right = offsets.length - 1;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (offsets[mid + 1] <= y) left = mid + 1;
    else right = mid;
  }
  return left;
}

export function OutlineRows({ boxes, selected, editing, jump, printing, children }: {
  boxes: Box[]; selected?: Box; editing?: Box; jump: string | null; printing: boolean;
  children: (box: Box) => React.ReactElement;
}) {
  const content = useRef<HTMLDivElement>(null);
  const virtual = !printing && boxes.length >= 200;
  const [heights, setHeights] = useState(new Map<string, number>());
  const [range, setRange] = useState({ start: 0, end: 42 });
  const offsets = useMemo(() => {
    if (!virtual) return [];
    const min = matchMedia("(pointer: coarse)").matches ? 40 : 34;
    const result = [0];
    for (const { item } of boxes) {
      const note = item.pacNote;
      const height = heights.get(item.id) ?? min + (note?.description ? 22 : 0) +
        (note?.picture ? note.picture.height + 9 : 0);
      result.push(result[result.length - 1] + height);
    }
    return result;
  }, [virtual, boxes, heights]);

  const update = useEffectEvent(() => {
    const el = content.current?.parentElement;
    if (!el || !virtual || !el.clientHeight) return;
    const y = el.scrollTop, bottom = y + el.clientHeight;
    // Move the window in chunks. Don't rerender for each pixel of a trackpad scroll.
    if ((range.start === 0 || offsets[range.start] <= y - 160) &&
        (range.end >= boxes.length || offsets[range.end] >= bottom + 160)) return;
    const start = rowAt(offsets, y - 540);
    const end = Math.min(boxes.length, rowAt(offsets, bottom + 540) + 1);
    setRange({ start, end });
  });

  const measure = useEffectEvent((rows: HTMLElement[]) => {
    const el = content.current?.parentElement;
    if (!el || !virtual || !el.clientHeight) return;
    let next: Map<string, number> | undefined;
    let correction = 0;
    for (const row of rows) {
      const i = Number(row.dataset.rowIndex);
      if (!el.contains(row) || boxes[i]?.item.id !== row.dataset.topicId) continue;
      const height = row.getBoundingClientRect().height;
      const delta = height - (offsets[i + 1] - offsets[i]);
      if (!height || Math.abs(delta) < .1) continue;
      next ??= new Map(heights);
      next.set(boxes[i].item.id, height);
      // Rows above the viewport can wrap or acquire a picture. Keep the same
      // line under the pointer while correcting their estimated heights.
      if (offsets[i + 1] <= el.scrollTop) correction += delta;
    }
    if (!next) return;
    const bottom = offsets[boxes.length] + 2 * (content.current?.offsetTop ?? 0);
    if (el.scrollTop > 0 && el.scrollTop + el.clientHeight >= bottom - 1) el.scrollTop = el.scrollHeight;
    else if (correction) el.scrollTop += correction;
    setHeights(next);
  });

  useLayoutEffect(() => {
    const el = content.current?.parentElement;
    if (!el || !virtual) return;
    const watch = new ResizeObserver(() => update());
    watch.observe(el);
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      el.removeEventListener("scroll", update);
      watch.disconnect();
    };
  }, [virtual]);

  useLayoutEffect(() => {
    const el = content.current?.parentElement;
    if (!el || !virtual) return;
    const rows = Array.from(el.querySelectorAll<HTMLElement>(".mm-row"));
    measure(rows);
    const observer = new ResizeObserver((entries) => measure(entries.map((entry) => entry.target as HTMLElement)));
    for (const row of rows) observer.observe(row);
    return () => observer.disconnect();
  }, [virtual, boxes, range, selected?.index, editing?.index]);

  // A long jump first mounts the requested row in isolation. Check it once
  // more after its neighbours mount, since their true heights can move it.
  const seeking = useRef(false);
  useLayoutEffect(() => {
    seeking.current = !!selected;
  }, [selected?.item.id, selected?.index, editing?.item.id, jump]);
  useLayoutEffect(() => {
    const el = content.current?.parentElement;
    if (!el || !selected || !seeking.current || printing) return;
    // The first selected row is the anchor, not necessarily the moving end of
    // a keyboard range. Only the active row is guaranteed to be mounted.
    const row = el.querySelector<HTMLElement>('.mm-row[data-row-index="' + selected.index + '"]');
    if (!row) return;
    const top = row.offsetTop, bottom = top + row.offsetHeight;
    if (top < el.scrollTop || row.offsetHeight > el.clientHeight) el.scrollTop = top - 8;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight + 8;
    const left = row.querySelector<HTMLElement>(".mm-dot")?.offsetLeft ?? 0;
    if (left < el.scrollLeft || left + 120 > el.scrollLeft + el.clientWidth) el.scrollLeft = left - 32;
    if (!virtual || (selected.index >= range.start && selected.index < range.end)) seeking.current = false;
  }, [selected?.item.id, selected?.index, editing?.item.id, jump, printing, virtual, range]);

  useLayoutEffect(() => { update(); }, [offsets, range, selected?.index, jump]);

  if (!virtual) return <div ref={content} role="presentation">{boxes.map(children)}</div>;
  // Flow layout keeps multiline rows and images naturally sized. Stable keys
  // keep a focused input and the pointer-capturing drag source mounted even
  // when they scroll out of the window.
  const rows: React.ReactElement[] = [];
  let cursor = 0;
  function gap(end: number) {
    if (end > cursor) rows.push(<div key={"gap-" + cursor} aria-hidden="true" style={{ height: offsets[end] - offsets[cursor] }} />);
    cursor = end;
  }
  function add(i: number) {
    if (i < cursor || i >= boxes.length) return;
    gap(i);
    rows.push(children(boxes[i]));
    cursor++;
  }
  const pinned = [selected?.index ?? -1, editing?.index ?? -1].sort((a, b) => a - b);
  for (const i of pinned) if (i < range.start) add(i);
  for (let i = range.start; i < Math.min(range.end, boxes.length); i++) add(i);
  for (const i of pinned) if (i >= range.end) add(i);
  gap(boxes.length);
  // WebKit clamps scrollTop if the outgoing spacer disappears before the
  // incoming one is inserted. Keep the scrollable height during that commit.
  return <div ref={content} role="presentation" style={{ minHeight: offsets[boxes.length] }}>{rows}</div>;
}
