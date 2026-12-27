import type { ScreenInput } from "./remoteScreenSession";

type Point = { x: number; y: number };
type Location = Pick<PointerEvent, "clientX" | "clientY">;

/** A point in the old image and where it should land after scaling. */
export type PinchAnchor = Point & Location;

export interface RemoteViewBehavior {
  /** Incremental change in finger spacing for local zoom. */
  readonly onPinch?: (ratio: number, anchor: PinchAnchor) => void;
  /** Local scroll offsets in CSS pixels. */
  readonly onPan?: (dx: number, dy: number) => void;
}

interface TouchControl {
  trackpad: boolean;
  keyboard?: (() => void) | undefined;
  send: (event: ScreenInput) => void;
  shift: (dx: number, dy: number) => Point | null;
  move: (point: Point) => void;
  flush: () => void;
  scroll: (point: Point, dx: number, dy: number) => void;
}

interface SingleTouch {
  readonly start: PointerEvent;
  readonly clicks: number;
  point: Point;
  action: "pending" | "drag" | "move" | "handled";
}

const distance = (a: Location, b: Location) =>
  Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

function pairGeometry(a: Location, b: Location) {
  return {
    clientX: (a.clientX + b.clientX) / 2,
    clientY: (a.clientY + b.clientY) / 2,
    span: Math.max(8, distance(a, b)),
  };
}

interface TouchPair {
  readonly point: Point;
  readonly start: ReturnType<typeof pairGeometry>;
  previous: ReturnType<typeof pairGeometry>;
  action: "pending" | "pinch" | "scroll";
}

/** Delay the first click until we can distinguish a tap, a drag, a hold and a second finger. */
export function createRemoteTouch(
  project: (location: Location) => Point | null,
  view: RemoteViewBehavior | undefined,
  control?: TouchControl,
) {
  const contacts = new Map<number, PointerEvent>();
  let single: SingleTouch | null = null;
  let pair: TouchPair | null = null;
  // The fingers can lift in either order. Only a stationary pair may click
  // when the last finger leaves, even if both moves fall in one frame.
  let quickTap: { first: SingleTouch; starts: PointerEvent[] } | null = null;
  let pan: Point | null = null;
  let lastTap: (Location & { time: number; clicks: number }) | null = null;
  let hold = 0;
  let frame = 0;

  const button = (touch: SingleTouch, kind: "down" | "up", button = 0) => {
    if (!control) return;
    control.flush();
    control.send({ kind, ...touch.point, button, clicks: touch.clicks });
  };

  const center = () => {
    let x = 0;
    let y = 0;
    for (const event of contacts.values()) {
      x += event.clientX;
      y += event.clientY;
    }
    return { x: x / contacts.size, y: y / contacts.size };
  };
  const updateGesture = () => {
    frame = 0;
    if (pan) {
      const next = center();
      view?.onPan?.(pan.x - next.x, pan.y - next.y);
      pan = next;
      return;
    }
    if (!pair) return;
    const [a, b] = contacts.values();
    if (!a || !b) return;
    const next = pairGeometry(a, b);
    if (pair.action === "pending") {
      const travel = distance(pair.start, next);
      const spread = Math.abs(next.span - pair.start.span);
      if (travel < 6 && spread < 10) return;
      quickTap = null;
      pair.action = spread > travel * 1.3 ? "pinch" : "scroll";
    }
    const prev = pair.previous;
    pair.previous = next;
    if (pair.action === "pinch") {
      if (prev.span === next.span) {
        // Keep following the midpoint after the fingers stop spreading. A pinch
        // stays local until both contacts lift, even over a scrollable remote app.
        view?.onPan?.(prev.clientX - next.clientX, prev.clientY - next.clientY);
      } else if (view?.onPinch) {
        const point = project(prev);
        if (point)
          view.onPinch(next.span / prev.span, {
            ...point,
            clientX: next.clientX,
            clientY: next.clientY,
          });
      }
    } else if (control) {
      control.scroll(pair.point, prev.clientX - next.clientX, prev.clientY - next.clientY);
    } else {
      view?.onPan?.(prev.clientX - next.clientX, prev.clientY - next.clientY);
    }
  };

  const move = (event: PointerEvent) => {
    const previous = contacts.get(event.pointerId);
    if (!previous) return;
    contacts.set(event.pointerId, event);
    if (quickTap) {
      const start = quickTap.starts.find((p) => p.pointerId === event.pointerId);
      if (
        !start ||
        distance(event, start) >= 6 ||
        event.timeStamp - quickTap.first.start.timeStamp > 250
      )
        quickTap = null;
    }
    if (pair || pan) {
      // Both fingers move in separate events; classify their combined motion once per frame.
      if (!frame && distance(event, previous) !== 0) frame = requestAnimationFrame(updateGesture);
      return;
    }
    if (!single || single.action === "handled" || distance(event, previous) === 0) return;
    if (!control) {
      view?.onPan?.(previous.clientX - event.clientX, previous.clientY - event.clientY);
      return;
    }
    let from = previous;
    if (single.action === "pending") {
      if (distance(event, single.start) < 6) return;
      window.clearTimeout(hold);
      from = single.start;
      single.action = control.trackpad && single.clicks === 1 ? "move" : "drag";
      if (single.action === "drag") button(single, "down");
    }
    const point = control.trackpad
      ? control.shift(event.clientX - from.clientX, event.clientY - from.clientY)
      : project(event);
    if (point) {
      single.point = point;
      control.move(point);
    }
  };

  return {
    has: (pointerId: number) => contacts.has(pointerId),
    get active() {
      return contacts.size > 0;
    },
    down(event: PointerEvent, point: Point) {
      if (!contacts.size && !event.isPrimary) return;
      window.clearTimeout(hold);
      // Add a third finger only to an intact, stationary pair. A replacement
      // finger after any lift is never a shortcut.
      if (
        quickTap &&
        pair &&
        contacts.size === 2 &&
        control?.keyboard &&
        event.timeStamp - quickTap.first.start.timeStamp <= 180
      ) {
        quickTap.starts.push(event);
      } else quickTap = null;
      contacts.set(event.pointerId, event);
      if (contacts.size > 1) {
        if (single?.action === "drag") button(single, "up");
        if (single && contacts.size === 2) {
          if (
            (control?.trackpad || control?.keyboard) &&
            single.action === "pending" &&
            event.timeStamp - single.start.timeStamp <= 130
          ) {
            // A second finger changes the gesture, even inside the primary
            // double-click interval. Right-clicks start their own count.
            quickTap = { first: { ...single, clicks: 1 }, starts: [single.start, event] };
          }
          const start = pairGeometry(contacts.get(single.start.pointerId) ?? single.start, event);
          pair = {
            start,
            previous: start,
            action: "pending",
            point: control?.trackpad ? point : (project(start) ?? point),
          };
        } else {
          pan = pair && contacts.size === 3 ? center() : null;
          pair = null;
        }
        single = null;
        return;
      }
      const clicks =
        lastTap && event.timeStamp - lastTap.time < 400 && distance(event, lastTap) < 24
          ? (lastTap.clicks % 3) + 1
          : 1;
      lastTap = null;
      single = { start: event, point, clicks, action: "pending" };
      if (!control) return;
      hold = window.setTimeout(() => {
        if (!single || single.action !== "pending") return;
        if (clicks > 1) {
          single.action = "drag";
          button(single, "down");
        } else {
          single.action = "handled";
          button(single, "down", 2);
          button(single, "up", 2);
        }
      }, 500);
    },
    move,
    up(event: PointerEvent) {
      if (!contacts.has(event.pointerId)) return;
      window.clearTimeout(hold);
      move(event);
      if (frame) {
        cancelAnimationFrame(frame);
        updateGesture();
      }
      contacts.delete(event.pointerId);
      if (quickTap && contacts.size === 0) {
        const { first, starts } = quickTap;
        quickTap = null;
        if (starts.length === 3) control?.keyboard?.();
        else {
          button(first, "down", 2);
          button(first, "up", 2);
        }
      } else if (control && single?.action === "pending") {
        button(single, "down");
        button(single, "up");
        lastTap = {
          clientX: event.clientX,
          clientY: event.clientY,
          time: event.timeStamp,
          clicks: single.clicks,
        };
      } else if (single?.action === "drag") button(single, "up");
      else if (single?.action === "move") control?.flush();
      // Lifting one finger after a scroll must never turn the remaining finger into a tap.
      single = null;
      pair = null;
      pan = null;
    },
    reset() {
      window.clearTimeout(hold);
      cancelAnimationFrame(frame);
      frame = 0;
      single = null;
      pair = null;
      quickTap = null;
      pan = null;
      lastTap = null;
      contacts.clear();
    },
  };
}
