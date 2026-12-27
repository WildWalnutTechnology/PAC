import { ui } from "./i18n.js";
import { useEffect, useEffectEvent, useRef, useState, type PointerEvent } from "react";
import { label, locate, type Placement } from "./model.js";
import type { Box } from "./layout.js";
import type { useTopics } from "./useTopics.js";
import type { useRelations } from "./RelationLayer.js";

type Hover = { id: string; placement: Placement };
type Press = {
  tree: HTMLElement;
  box: Box; pointer: number; x: number; y: number; dot: boolean; repeat: boolean; moved: boolean; drop?: Hover;
  mode?: "range" | "toggle" | "batch";
  link?: string;
};

function speed(point: number, start: number, end: number) {
  const distance = Math.max(0, 36 - Math.min(point - start, end - point));
  return Math.min(14, distance * .4) * (point < (start + end) / 2 ? -1 : 1);
}

// Hit-test only the actual text. A click in the empty part of the row should
// still append at the end, and an icon is not part of the editable label.
function caretAt(button: HTMLElement, x: number, y: number, box: Box) {
  const span = button.querySelector("span");
  const length = label(box.item).length;
  if (!span || !Array.from(span.getClientRects()).some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return length;
  const point = document.caretPositionFromPoint?.(x, y);
  const range = !point && document.caretRangeFromPoint?.(x, y);
  const node = point?.offsetNode ?? (range && range.startContainer);
  if (!node || !span.contains(node)) return length;
  const selection = document.createRange();
  selection.selectNodeContents(span);
  selection.setEnd(node, point?.offset ?? (range ? range.startOffset : 0));
  const prefix = box.item.pacNote?.icon;
  return Math.max(0, selection.toString().length - (prefix ? prefix.length + 1 : 0));
}

export function useTopicDrag(topics: ReturnType<typeof useTopics>, readOnly: boolean, outline: boolean,
  focus: () => void, scrollBy: (dx: number, dy: number) => void, links: ReturnType<typeof useRelations>) {
  const press = useRef<Press | null>(null);
  const [drop, setDrop] = useState<Hover>();
  const [ghost, setGhost] = useState<{ x: number; y: number; dx: number; dy: number; text: string }>();

  function start(e: PointerEvent<HTMLElement>, box: Box, dot: boolean) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault(); // 浏览器的默认按钮焦点会截走树节点的 Tab 和方向键。
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    focus();
    const repeat = topics.selected?.item.id === box.item.id;
    const multi = topics.multi;
    const link = !readOnly ? links.source ?? (e.altKey ? box.item.id : undefined) : undefined;
    const mode = link ? undefined : e.shiftKey ? "range" : (e.ctrlKey || e.metaKey || multi.persistent) ? "toggle" :
      multi.current?.ids.has(box.item.id) ? "batch" : undefined;
    if (!mode && !link) topics.setActive(box.item.id);
    const tree = e.currentTarget.closest<HTMLElement>(".mm-tree")!;
    press.current = { tree, box, dot, pointer: e.pointerId, x: e.clientX, y: e.clientY, repeat, mode, link, moved: false };
  }

  function move(e: PointerEvent<HTMLElement>) {
    const down = press.current;
    if (!down || e.pointerId !== down.pointer) return;
    if (!down.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) return;
    down.moved = true;
    if (readOnly || (!down.link && !down.box.parent) || (down.mode && (down.mode !== "batch" || !topics.multi.current?.movable))) return;
    const { clientX: x, clientY: y } = e;
    const rect = down.tree.getBoundingClientRect();
    const dx = speed(x, rect.left, rect.right), dy = speed(y, rect.top, rect.bottom);
    const text = down.link ? ui("添加关联线") : down.mode === "batch" ? ui("{0} 个分支", topics.multi.current!.roots.length) : down.box.lines.join(" ");
    setGhost({ x, y, dx, dy, text });
    targetAt(down, x, y);
  }

  function targetAt(down: Press, x: number, y: number) {
    const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-topic-id]");
    const target = hit && topics.scene.byId.get(hit.dataset.topicId ?? "");
    let hover: Hover | undefined;
    const allowed = target && (down.link ? down.link !== target.item.id : down.mode === "batch" ? topics.multi.current?.movable && !topics.multi.current.covered.has(target.item.id)
      : !locate(down.box.item, target.item.id));
    if (hit && target && down.tree.contains(hit) && allowed) {
      const rect = hit.getBoundingClientRect();
      const t = topics.scene.vertical && !outline ? (x - rect.left) / rect.width : (y - rect.top) / rect.height;
      const placement = down.link || !target.parent ? "inside" : t < .25 ? "before" : t > .75 ? "after" : "inside";
      hover = { id: target.item.id, placement };
    }
    if (down.drop?.id === hover?.id && down.drop?.placement === hover?.placement) return;
    down.drop = hover;
    setDrop(hover);
  }

  // A stationary pointer near an edge must keep scrolling, including when
  // new drop targets are mounted as the viewport moves.
  const edge = !!(ghost?.dx || ghost?.dy);
  const scroll = useEffectEvent((elapsed: number) => {
    const down = press.current;
    if (!down || !ghost || readOnly) return;
    const dx = ghost.dx * elapsed, dy = ghost.dy * elapsed;
    if (outline) down.tree.scrollBy(dx, dy);
    else scrollBy(dx, dy);
    targetAt(down, ghost.x, ghost.y);
  });
  useEffect(() => {
    if (!edge) return;
    let previous = performance.now();
    function step(time: number) {
      scroll(Math.min(2, Math.max(0, time - previous) / 16.67));
      previous = time;
      frame = requestAnimationFrame(step);
    }
    let frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [edge]);

  function clear() {
    press.current = null;
    setGhost(undefined);
    setDrop(undefined);
  }

  function end(e: PointerEvent<HTMLElement>) {
    const down = press.current;
    if (!down || e.pointerId !== down.pointer) return;
    if (down.moved && !readOnly && (down.link || down.box.parent) && (!down.mode || down.mode === "batch")) targetAt(down, e.clientX, e.clientY);
    clear();
    if (down.link) {
      const to = down.moved ? down.drop?.id : down.box.item.id;
      if (to) links.connect(down.link, to);
      return;
    }
    if (down.mode === "range" || down.mode === "toggle") {
      if (!down.moved) topics.multi.choose(down.box, down.mode === "range");
      return;
    }
    if (down.mode === "batch" && down.drop) topics.multi.move(down.drop.id, down.drop.placement);
    else if (down.drop) topics.relocate(down.box.item.id, down.drop.id, down.drop.placement);
    else if (!down.moved && down.mode === "batch") topics.setActive(down.box.item.id);
    else if (!down.moved && !down.dot) {
      if (outline) topics.edit(down.box.item, { caret: caretAt(e.currentTarget, e.clientX, e.clientY, down.box) });
      // For a mouse, wait for dblclick. Editing an already-selected node on
      // the first release can move its textbox out from under the second click.
      else if (down.repeat && e.pointerType !== "mouse") topics.edit(down.box.item);
    }
  }

  const handlers = (box: Box, dot = false) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => start(e, box, dot),
    onPointerMove: move,
    onPointerUp: end,
    onLostPointerCapture: clear,
    onClick: (e: React.MouseEvent) => {
      if (!e.detail) {
        focus();
        topics.setActive(box.item.id);
      }
    },
    onDoubleClick: (e: React.MouseEvent) => {
      e.stopPropagation();
      if (e.ctrlKey || e.metaKey || e.shiftKey || topics.multi.current) return;
      if (dot) topics.zoomInto(box.item);
      else if (!topics.draft) topics.edit(box.item);
    },
  });
  return { ghost, drop, handlers, clear };
}
