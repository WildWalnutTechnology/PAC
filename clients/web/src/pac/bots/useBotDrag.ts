import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";

type Drop = number | string | { pair: string } | null;
type Drag = { id: string; target: Drop; x: number; y: number; height: number | undefined };

function slotAt(stage: HTMLElement, x: number, y: number) {
  const grid = stage.querySelector("ul");
  const cell = grid?.firstElementChild;
  if (!grid || !cell) return 0;
  const style = getComputedStyle(grid);
  const columns = style.gridTemplateColumns.split(" ").length;
  const gap = parseFloat(style.columnGap);
  const rect = grid.getBoundingClientRect();
  const column = Math.floor(((x - rect.left + gap / 2) * columns) / (rect.width + gap));
  const row = Math.floor(
    (y - rect.top - parseFloat(style.paddingTop) + parseFloat(style.rowGap) / 2) /
      (cell.getBoundingClientRect().height + parseFloat(style.rowGap)),
  );
  return Math.max(0, row) * columns + Math.max(0, Math.min(columns - 1, column));
}

export function cardPosition(x: number, y: number) {
  return `translate3d(${Math.max(4, x - 48)}px, ${Math.max(4, y - 52)}px, 0) scale(1.06)`;
}

export function useBotDrag(
  resolve: (id: string, section: string | undefined) => string | null,
  commit: (id: string, target: NonNullable<Drop>) => void,
  onTouchLift?: () => void,
) {
  const root = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);
  const cancel = useRef<(() => void) | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const destination = useStableCallback(resolve);
  const drop = useStableCallback(commit);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the active pointer and window listeners on sidebar unmount
  useLayoutEffect(() => () => cancel.current?.(), []);

  function press(id: string, event: ReactPointerEvent<HTMLButtonElement>) {
    const sidebar = root.current;
    if (!sidebar || !event.isPrimary || event.button !== 0 || event.ctrlKey) return;
    cancel.current?.();
    suppressClick.current = false;
    const { pointerId, clientX, clientY } = event;
    let x = clientX;
    let y = clientY;
    let active = false;
    let moved = false;
    let target: Drop = null;
    let frame = 0;
    let edge: HTMLElement | null = null;
    let scrollAfter = 0;
    let height: number | undefined;
    let maxStageScroll = 0;
    const listeners = new AbortController();
    const options = { signal: listeners.signal, capture: true };
    const feedback = event.pointerType === "touch" ? onTouchLift : undefined;
    // A stationary hold previews the pickup. Only movement can choose a drop target.
    const hold = feedback ? window.setTimeout(lift, 350) : undefined;

    function lift() {
      if (!sidebar || active) return;
      clearTimeout(hold);
      const stage = sidebar.querySelector("[data-pac-bot-stage]");
      height = stage?.getBoundingClientRect().height;
      if (stage) maxStageScroll = stage.scrollHeight - stage.clientHeight;
      suppressClick.current = true;
      sidebar.setPointerCapture(pointerId);
      active = true;
      setDrag({ id, target: null, x, y, height });
      feedback?.();
    }

    function update() {
      cancelAnimationFrame(frame);
      const hit = document.elementFromPoint(x, y);
      const area = hit?.closest<HTMLElement>(
        "[data-pin-zone], [data-pac-bot-stage], [data-bot-list]",
      );
      let next: Drop = null;
      let scrolling = false;
      if (area && sidebar?.contains(area)) {
        if (!area.hasAttribute("data-bot-list")) {
          next = slotAt(area, x, y);
        } else {
          const pair = hit?.closest<HTMLElement>("[data-bot-pair]")?.dataset.botPair;
          if (pair && pair !== id) {
            next = target && typeof target === "object" && target.pair === pair ? target : { pair };
          } else {
            next = destination(
              id,
              hit?.closest<HTMLElement>("[data-bot-section]")?.dataset.botSection,
            );
          }
        }
        const bounds = area.getBoundingClientRect();
        const dy = Math.max(0, y - bounds.bottom + 24) - Math.max(0, bounds.top + 24 - y);
        const limit = area.hasAttribute("data-pac-bot-stage")
          ? maxStageScroll
          : area.scrollHeight - area.clientHeight;
        if (dy && (dy < 0 ? area.scrollTop > 0 : area.scrollTop < limit)) {
          // Crossing from the list into the grid must not scroll either surface.
          scrolling = true;
          if (area !== edge) {
            edge = area;
            scrollAfter = performance.now() + 180;
          }
          frame = requestAnimationFrame((now) => {
            if (now >= scrollAfter) {
              area.scrollTop = Math.min(
                limit,
                area.scrollTop + Math.sign(dy) * Math.ceil(Math.abs(dy) / 3),
              );
            }
            update();
          });
        }
      }
      if (!scrolling) edge = null;
      if (next !== target) setDrag({ id, target: next, x, y, height });
      target = next;
      if (card.current) card.current.style.transform = cardPosition(x, y);
    }
    function stop() {
      clearTimeout(hold);
      listeners.abort();
      cancelAnimationFrame(frame);
      cancel.current = null;
      if (sidebar?.hasPointerCapture(pointerId)) sidebar.releasePointerCapture(pointerId);
      if (active) setDrag(null);
    }
    cancel.current = stop;
    window.addEventListener(
      "pointermove",
      (e) => {
        if (e.pointerId !== pointerId) return;
        x = e.clientX;
        y = e.clientY;
        if (!moved) {
          if (Math.hypot(x - clientX, y - clientY) < 6) return;
          moved = true;
          lift();
        }
        e.preventDefault();
        update();
      },
      options,
    );
    window.addEventListener(
      "pointerup",
      (e) => {
        if (e.pointerId !== pointerId) return;
        if (moved) {
          x = e.clientX;
          y = e.clientY;
          update();
        }
        stop();
        if (target === null) return;
        drop(id, target);
        // A new group appears first. Show its heading without moving keyboard focus.
        if (typeof target === "object")
          sidebar.querySelector("[data-bot-list]")?.scrollTo({ top: 0 });
      },
      options,
    );
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape" && active) {
          e.preventDefault();
          e.stopPropagation();
          stop();
        }
      },
      options,
    );
    window.addEventListener(
      "pointercancel",
      (e) => {
        if (e.pointerId === pointerId) stop();
      },
      options,
    );
    window.addEventListener("blur", stop, { signal: listeners.signal });
  }
  return { root, card, drag, press, suppressClick };
}

const glide = { duration: 180, easing: "cubic-bezier(0.22,1,0.36,1)" };

export function useTileMotion(order: readonly string[], frozenHeight: number | undefined) {
  const grid = useRef<HTMLUListElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const previous = useRef(new Map<string, { x: number; y: number }>());
  const start = useRef<number | undefined>(undefined);
  const key = order.join("\0");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measure the final height before paint, after the preview has released the frozen panel
  useLayoutEffect(() => {
    const stage = panel.current;
    const from = start.current;
    start.current = frozenHeight;
    if (!stage) return;
    if (frozenHeight !== undefined) {
      stage.getAnimations().forEach((animation) => animation.cancel());
    } else if (
      from !== undefined &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      const to = stage.getBoundingClientRect().height;
      if (from !== to) stage.animate([{ height: from + "px" }, { height: to + "px" }], glide);
    }
  }, [frozenHeight]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read layout coordinates independently of scrolling, and resume interrupted moves at their current visual position
  useLayoutEffect(() => {
    const next = new Map<string, { x: number; y: number }>();
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (key) {
      for (const tile of grid.current?.querySelectorAll<HTMLElement>("[data-pac-bot-row]") ?? []) {
        const id = tile.dataset.pacBotRow!;
        const x = tile.offsetLeft;
        const y = tile.offsetTop;
        next.set(id, { x, y });
        const prev = previous.current.get(id);
        if (tile.hasAttribute("data-drag-source")) {
          tile.getAnimations().forEach((animation) => animation.cancel());
          continue;
        }
        if (!prev || reduce || (prev.x === x && prev.y === y)) continue;
        const offset = new DOMMatrixReadOnly(getComputedStyle(tile).transform);
        tile.getAnimations().forEach((animation) => animation.cancel());
        tile.animate(
          [
            { transform: `translate(${prev.x - x + offset.m41}px,${prev.y - y + offset.m42}px)` },
            { transform: "none" },
          ],
          glide,
        );
      }
    }
    previous.current = next;
  }, [key]);
  return { grid, panel };
}
