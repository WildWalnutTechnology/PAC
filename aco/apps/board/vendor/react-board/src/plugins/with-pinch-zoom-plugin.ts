import {
  BoardTransforms,
  getViewportOrigination,
  MAX_ZOOM,
  MIN_ZOOM,
  PlaitBoard,
  PlaitPointerType,
  Point,
} from '@plait/core';

const pinching = new WeakSet<PlaitBoard>();

export const isTwoFingerMode = (board: PlaitBoard) => pinching.has(board);

function pinch(touches: TouchList) {
  if (touches.length !== 2) return null;
  const [a, b] = touches;
  return {
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
    distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
  };
}

export const withPinchZoom = (board: PlaitBoard) => {
  const { pointerDown, pointerMove, pointerUp, pointerCancel, globalPointerMove, globalPointerUp } = board;
  const { touchStart, touchMove, touchEnd } = board;
  let previous: ReturnType<typeof pinch> = null;
  const skip = (event: PointerEvent) => event.pointerType === 'touch' && pinching.has(board);

  // Some creation tools insert or erase on contact. Wait for a drag or a completed
  // tap before starting those tools, so a two-finger gesture never creates a node.
  let pending: PointerEvent | null = null;
  const start = (event: PointerEvent) => {
    if (pending?.pointerId !== event.pointerId) return;
    const down = pending;
    pending = null;
    pointerDown(down);
  };
  board.pointerCancel = (event) => {
    pending = null;
    pointerCancel(event);
  };

  // Plait consumes pointer events and touch events. End a single-pointer drag when a
  // second finger arrives; never draw or select on the trailing finger of a pinch.
  board.pointerDown = (event) => {
    if (event.pointerType === 'touch' && event.isPrimary) {
      pending = null;
      pinching.delete(board);
    }
    if (event.pointerType === 'touch' && !event.isPrimary) {
      if (!pinching.has(board)) {
        board.pointerCancel(event);
        globalPointerUp(event);
        pinching.add(board);
      }
      return;
    }
    if (skip(event)) return;
    if (event.pointerType === 'touch' &&
        board.pointer !== PlaitPointerType.hand && board.pointer !== PlaitPointerType.selection) {
      pending = event;
      return;
    }
    pointerDown(event);
  };
  board.pointerMove = (event) => {
    if (skip(event)) return;
    if (pending && Math.hypot(pending.x - event.x, pending.y - event.y) < 4) return;
    start(event);
    pointerMove(event);
  };
  board.pointerUp = (event) => {
    if (skip(event)) return;
    const tap = pending?.pointerId === event.pointerId;
    start(event);
    // Text and mind map tools finish on contact. Don't deselect their new,
    // not-yet-rendered node by immediately hit-testing the same location.
    if (tap && board.pointer === PlaitPointerType.selection) return;
    pointerUp(event);
  };
  board.globalPointerMove = (event) => { if (!skip(event)) globalPointerMove(event); };
  board.globalPointerUp = (event) => { if (!skip(event)) globalPointerUp(event); };

  board.touchStart = (event) => {
    previous = pinch(event.touches);
    if (event.touches.length >= 2) pinching.add(board);
    if (!pinching.has(board)) touchStart(event);
  };

  board.touchMove = (event) => {
    if (!pinching.has(board)) return touchMove(event);
    if (event.cancelable) event.preventDefault();
    const next = pinch(event.touches);
    const last = previous;
    previous = next;
    if (!next || !last?.distance || !next.distance) return;
    const origin = getViewportOrigination(board);
    if (!origin) return;

    // Anchor the point under the previous midpoint to the new midpoint. Reading both
    // current touches also supports a stationary finger and simultaneous pan + zoom.
    const rect = PlaitBoard.getBoardContainer(board).getBoundingClientRect();
    const zoom = board.viewport.zoom;
    const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * next.distance / last.distance));
    const nextOrigin: Point = [
      origin[0] + (last.x - rect.left) / zoom - (next.x - rect.left) / scale,
      origin[1] + (last.y - rect.top) / zoom - (next.y - rect.top) / scale,
    ];
    BoardTransforms.updateViewport(board, nextOrigin, scale);
  };

  board.touchEnd = (event) => {
    previous = pinch(event.touches);
    if (!event.touches.length) pinching.delete(board);
    touchEnd(event);
  };

  return board;
};
