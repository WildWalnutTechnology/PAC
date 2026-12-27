import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { useStore, type StoreApi } from "zustand";
import { cn } from "~/lib/utils";
import type { DesktopGridCell, DesktopPosition } from "./appearance.logic";
import {
  desktopDragPreview,
  idleDesktopDrag,
  measureDesktopDrag,
  type DesktopCellMetrics,
  type DesktopDragPreview,
  type ReservedZone,
} from "./desktopGrid";
import { useDesktopDragEscape } from "./useDesktopDragEscape";
import { DesktopMotionLayout } from "./DesktopMotion";

type ItemDrag = {
  id: number;
  geometry: ReturnType<typeof measureDesktopDrag> | null;
  x: number;
  y: number;
  clientX: number;
  clientY: number;
  scrolling: boolean;
  viewport: HTMLElement | null;
  initialScrollTop: number;
  autoScrolled: boolean;
};

export function DesktopLayoutItem(props: {
  readonly id: string;
  readonly computerKey: string | null;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly dragMode: "snap" | "none" | "locked";
  readonly metrics: DesktopCellMetrics;
  readonly reservedZones: ReadonlyArray<ReservedZone>;
  readonly previews: StoreApi<DesktopDragPreview>;
  /** Saves where the dragged icons landed (with the rest of the arrangement). */
  readonly onPlace: (
    moved: Readonly<
      Record<
        string,
        { readonly cell: DesktopGridCell | null; readonly free: DesktopPosition | null }
      >
    >,
  ) => void;
  readonly children: ReactNode;
}) {
  const item = useRef<HTMLDivElement>(null);
  const visual = useRef<HTMLDivElement>(null);
  const drag = useRef<ItemDrag | null>(null);
  const escape = useDesktopDragEscape();
  const suppressClick = useRef(false);
  const { previews } = props;
  const preview = useStore(previews, (state) => state.items[props.id]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a removed drag source releases every peer's preview.
  useEffect(
    () => () => {
      if (drag.current) {
        drag.current = null;
        previews.setState(idleDesktopDrag, true);
      }
    },
    [previews],
  );

  const canDrag = props.computerKey !== null;

  function previewAt(clientX: number, clientY: number) {
    const grip = drag.current;
    if (!grip || !item.current) return idleDesktopDrag;
    if (!grip.geometry) {
      grip.geometry = measureDesktopDrag(item.current, props.metrics, props.reservedZones);
    }
    const board = grip.geometry.board;
    const hit = document.elementFromPoint(clientX, clientY);

    if (!hit || !board.contains(hit)) return idleDesktopDrag;
    const area = grip.viewport?.getBoundingClientRect();
    if (
      area &&
      (clientX < area.left || clientX >= area.right || clientY < area.top || clientY >= area.bottom)
    ) {
      return idleDesktopDrag;
    }
    return desktopDragPreview(grip.geometry, clientX - grip.x, clientY - grip.y, {
      mode: props.dragMode,
    });
  }

  function cancelDrag() {
    const session = drag.current;
    if (!session) return;
    drag.current = null;
    if (session.viewport && session.autoScrolled)
      session.viewport.scrollTop = session.initialScrollTop;
    escape.finish();
    suppressClick.current = true;
    previews.setState(idleDesktopDrag, true);
  }

  function scrollWhileDragging(session: ItemDrag) {
    if (session.scrolling) return;
    const viewport = session.viewport;
    if (!viewport || viewport.scrollHeight <= viewport.clientHeight) return;
    session.scrolling = true;
    let last = performance.now();
    const step = (now: number) => {
      session.scrolling = false;
      if (drag.current !== session || !item.current) return;
      const bounds = viewport.getBoundingClientRect();
      const edge = Math.min(40, bounds.height / 4);
      if (!edge) return;
      const speed =
        Math.min(1, Math.max(0, (session.clientY - bounds.bottom + edge) / edge)) -
        Math.min(1, Math.max(0, (bounds.top + edge - session.clientY) / edge));
      if (!speed) return;
      const before = viewport.scrollTop;
      viewport.scrollTop +=
        Math.sign(speed) * Math.max(1, Math.abs(speed) * Math.min(now - last, 32) * 0.6);
      if (before === viewport.scrollTop) return;
      session.autoScrolled = true;
      previews.setState(previewAt(session.clientX, session.clientY), true);
      last = now;
      session.scrolling = true;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  const shownLeft = preview ? preview.movingLeft : props.left;
  const shownTop = preview ? preview.movingTop : props.top;
  const itemStyle: CSSProperties = {
    left: shownLeft + "px",
    top: shownTop + "px",
    width: props.width + "px",
    minHeight: props.height + "px",
  };

  return (
    <>
      <div
        ref={item}
        role="listitem"
        data-layout-item={props.id}
        data-pac-dragging={preview ? "" : undefined}
        className={cn("absolute z-1", canDrag && "touch-none select-none", preview && "z-10")}
        style={itemStyle}
        onPointerDown={(event) => {
          if (
            !event.isPrimary ||
            !canDrag ||
            event.button !== 0 ||
            drag.current ||
            !item.current ||
            event.shiftKey ||
            event.metaKey ||
            event.ctrlKey
          ) {
            return;
          }
          suppressClick.current = false;
          const target = event.target as Element;
          if (
            !item.current.contains(target) ||
            target.closest("input, textarea, select, [contenteditable=true]")
          )
            return;
          const capture = target.closest<HTMLElement>("button, a") ?? item.current;
          const viewport = item.current.closest("[data-pac-layout-board]")?.parentElement ?? null;
          drag.current = {
            viewport,
            initialScrollTop: viewport?.scrollTop ?? 0,
            autoScrolled: false,
            id: event.pointerId,
            clientX: event.clientX,
            clientY: event.clientY,
            scrolling: false,
            x: event.clientX,
            y: event.clientY,
            geometry: null,
          };
          capture.setPointerCapture(event.pointerId);
          escape.listen(cancelDrag);
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!start || start.id !== event.pointerId) return;
          if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4)
            suppressClick.current = true;
          if (suppressClick.current) {
            start.clientX = event.clientX;
            start.clientY = event.clientY;
            previews.setState(previewAt(start.clientX, start.clientY), true);
            scrollWhileDragging(start);
          }
        }}
        onPointerUp={(event) => {
          const start = drag.current;
          if (!start || start.id !== event.pointerId) return;
          if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) {
            suppressClick.current = true;
          }
          if (suppressClick.current && canDrag && props.dragMode !== "locked") {
            const { items: next } = previewAt(event.clientX, event.clientY);
            const moved: Record<
              string,
              { cell: DesktopGridCell | null; free: DesktopPosition | null }
            > = {};
            for (const [id, state] of Object.entries(next)) {
              if (state.snapCell || state.freePos)
                moved[id] = { cell: state.snapCell, free: state.freePos };
            }
            if (Object.keys(moved).length > 0) props.onPlace(moved);
          }
          escape.finish();
          drag.current = null;
          previews.setState(idleDesktopDrag, true);
        }}
        onPointerCancel={(event) => {
          if (drag.current?.id === event.pointerId) cancelDrag();
        }}
        onLostPointerCapture={(event) => {
          if (drag.current?.id === event.pointerId) cancelDrag();
        }}
        onClickCapture={(event) => {
          if (suppressClick.current && event.detail !== 0) {
            event.preventDefault();
            event.stopPropagation();
          }
          suppressClick.current = false;
        }}
      >
        <DesktopMotionLayout
          target={visual}
          boardGeometry={`${props.metrics.boardWidth},${props.metrics.pitchX},${props.metrics.pitchY}`}
          placement={preview ? "drag" : `${Math.round(props.left)},${Math.round(props.top)}`}
        >
          <div ref={visual}>{props.children}</div>
        </DesktopMotionLayout>
      </div>
      {preview && preview.snapLeft !== null && preview.snapTop !== null && (
        <div
          aria-hidden
          data-pac-icon-snap-preview=""
          style={{
            left: preview.snapLeft + "px",
            top: preview.snapTop + "px",
            width: props.width + "px",
            height: preview.height + "px",
          }}
          className="pointer-events-none absolute z-2"
        >
          <span data-pac-placement-guide="icon" />
        </div>
      )}
    </>
  );
}
