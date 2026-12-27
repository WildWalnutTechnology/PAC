import { Component, useEffect, useRef, type ReactNode, type RefObject } from "react";
import "./desktopMotion.css";

type LayoutProps = {
  target: RefObject<HTMLElement | null>;
  placement: string;
  boardGeometry?: string;
  minimized?: boolean;
  restoreFromDock?: (() => Animation | undefined) | undefined;
  children: ReactNode;
};

// Capture the rendered bounds before React commits a new placement. The real layout
// settles immediately, while the compositor moves the same surface into place.
export class DesktopMotionLayout extends Component<LayoutProps> {
  private animation: Animation | undefined;
  private dragOrigin?: string;

  override getSnapshotBeforeUpdate(previous: LayoutProps) {
    if (previous.boardGeometry !== this.props.boardGeometry) return null;
    if (previous.placement === this.props.placement || this.props.placement === "drag") return null;
    if (previous.placement === "drag" && this.props.placement === this.dragOrigin) return null;
    const node = this.props.target.current;
    if (!node || matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
    return node.getBoundingClientRect();
  }

  override componentDidUpdate(previous: LayoutProps, _: unknown, before: DOMRect | null) {
    if (previous.minimized && !this.props.minimized && this.props.restoreFromDock) {
      this.animation?.cancel();
      this.animation = this.props.restoreFromDock();
      return;
    }
    if (
      previous.placement === this.props.placement &&
      previous.boardGeometry === this.props.boardGeometry
    )
      return;
    if (this.props.placement === "drag") this.dragOrigin = previous.placement;
    this.animation?.cancel();
    const node = this.props.target.current;
    if (!node || !before?.width || !before.height) return;
    const after = node.getBoundingClientRect();
    if (!after.width || !after.height) return;
    const x = before.left - after.left;
    const y = before.top - after.top;
    if (!x && !y && before.width === after.width && before.height === after.height) return;
    this.animation = node.animate(
      [
        {
          transformOrigin: "0 0",
          transform: `translate(${x}px, ${y}px) scale(${before.width / after.width}, ${before.height / after.height})`,
        },
        { transformOrigin: "0 0", transform: "none" },
      ],
      motionTiming(node, "settle"),
    );
  }

  override componentWillUnmount() {
    this.animation?.cancel();
  }

  override render() {
    return this.props.children;
  }
}

function motionTiming(node: HTMLElement, phase: "settle" | "exit" | "dock") {
  const style = getComputedStyle(node);
  return {
    duration: parseFloat(style.getPropertyValue("--pac-desktop-" + phase)),
    easing: style.getPropertyValue("--pac-desktop-ease").trim(),
  };
}

// A second click during exit must not close a window twice. Unmounting cancels
// the pending action, e.g. when switching computers halfway through dismissal.
export function useDesktopDismiss() {
  const active = useRef<Animation | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the running exit animation when the component unmounts
  useEffect(() => () => active.current?.cancel(), []);
  return (
    node: HTMLElement | null,
    commit: () => void,
    kind: "close" | "minimize" | "panel" = "close",
    motion?: () => Animation | undefined,
  ) => {
    if (active.current) return;
    if (!node?.isConnected || node.hidden || document.hidden) {
      commit();
      return;
    }
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const transform = kind === "panel" ? "translateX(12px)" : "scale(.98)";
    const animation =
      motion?.() ??
      node.animate(
        [
          { opacity: getComputedStyle(node).opacity },
          { opacity: 0, ...(!reduced && kind !== "minimize" && { transform }) },
        ],
        motionTiming(node, "exit"),
      );
    active.current = animation;
    const listeners = new AbortController();
    const finish = () => {
      listeners.abort();
      if (active.current !== animation) return;
      active.current = null;
      commit();
    };
    // Finish a pending dismissal before a Dock click can reopen the same window.
    window.addEventListener(
      "pointerdown",
      (event) => {
        if (event.target instanceof Node && !node.contains(event.target)) animation.finish();
      },
      { capture: true, signal: listeners.signal },
    );
    void animation.finished.then(finish, () => {
      listeners.abort();
      if (active.current === animation) active.current = null;
    });
  };
}

// Keep the live surface and its continuous, constant-weight stroke on the same trajectory.
export function useDockFlight() {
  const cancel = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the running Dock flight animation when the component unmounts
  useEffect(() => () => cancel.current?.(), []);
  return (
    frame: HTMLElement | null,
    target: { computer: string; window: string },
    direction: "normal" | "reverse" = "normal",
  ) => {
    cancel.current?.();
    if (!frame || document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const dock = `[data-pac-dock-computer="${CSS.escape(target.computer)}"]`;
    const button = `[data-pac-dock-window="${CSS.escape(target.window)}"]`;
    const desktop = frame.closest("[data-pac-desktop]");
    const candidates = [
      desktop?.querySelector<HTMLElement>(`${dock} ${button}`),
      ...document.querySelectorAll<HTMLElement>(`${dock}[data-pac-dock="rail"] ${button}`),
    ];
    const icon = candidates.find((candidate) => {
      if (!candidate?.checkVisibility()) return false;
      const rect = candidate.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      return candidate.contains(document.elementFromPoint(x, y));
    });
    if (!icon) return;
    const start = frame.getBoundingClientRect();
    const tile = icon.querySelector<HTMLElement>("[data-pac-dock-tile]");
    if (!tile) return;
    const end = tile.getBoundingClientRect();
    if (!start.width || !start.height || !end.width || !end.height) return;
    const outline = document.createElement("div");
    outline.setAttribute("aria-hidden", "true");
    outline.setAttribute("data-pac-dock-outline", "");
    const targetRadius = parseFloat(getComputedStyle(tile).borderTopLeftRadius);
    const initialRadius = parseFloat(getComputedStyle(frame).borderTopLeftRadius) || 0;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const stroke = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    stroke.setAttribute("width", String(start.width));
    stroke.setAttribute("height", String(start.height));
    stroke.setAttribute("vector-effect", "non-scaling-stroke");
    svg.append(stroke);
    outline.append(svg);
    const timing = {
      ...motionTiming(frame, "dock"),
      direction,
      easing: "linear",
      fill: "both",
    } as const;
    const travelX = end.x + end.width / 2 - (start.x + start.width / 2);
    const travelY = end.y + end.height / 2 - (start.y + start.height / 2);
    // Drive arc travel, size and corner rounding with the same accelerating progress.
    const distance = Math.hypot(travelX, travelY);
    const lift = Math.min(36, distance * 0.06);
    const arcRadius = lift ? (distance * distance) / (8 * lift) + lift / 2 : 0;
    const halfAngle = 2 * Math.atan2(2 * lift, distance);
    const dx = distance ? travelX / distance : 0;
    const dy = distance ? travelY / distance : 0;
    const bend = dx < 0 ? 1 : -1;
    // Sample the moving portion at 120 Hz so the corner radius follows the clip
    // even during the last few frames, where the surface changes size fastest.
    const travelFraction = 0.9;
    const intervals = Math.max(1, Math.ceil((timing.duration * travelFraction * 120) / 1000));
    const path = Array.from({ length: intervals + 1 }, (_, i) => {
      const time = i / intervals;
      // Peak speed at two thirds of the journey, then arrive at zero velocity.
      const t = time ** 3 * (4 - 3 * time);
      const angle = (2 * t - 1) * halfAngle;
      const along = distance / 2 + arcRadius * Math.sin(angle);
      const across = bend * arcRadius * (Math.cos(angle) - Math.cos(halfAngle));
      const width = start.width + (end.width - start.width) * t;
      const height = start.height + (end.height - start.height) * t;
      return {
        offset: time * travelFraction,
        width,
        height,
        corner: initialRadius + (targetRadius - initialRadius) * t,
        x: start.x + (start.width - width) / 2 + along * dx - across * dy,
        y: start.y + (start.height - height) / 2 + along * dy + across * dx,
      };
    });

    const translate = (x: number, y: number) => `translate3d(${x}px, ${y}px, 0)`;
    // Promote the live window above both desktop and rail without reparenting its iframe.
    // Pin its viewport bounds while the top layer supplies a different containing block.
    frame.style.setProperty("--flight-left", start.left + "px");
    frame.style.setProperty("--flight-top", start.top + "px");
    frame.style.setProperty("--flight-width", start.width + "px");
    frame.style.setProperty("--flight-height", start.height + "px");
    frame.popover = "manual";
    frame.showPopover();
    outline.popover = "manual";
    document.body.append(outline);
    outline.showPopover();
    const contentKeys = path.map(({ x, y, offset, width, height, corner }) => ({
      offset,
      opacity: 1,
      transformOrigin: "0 0",
      transform:
        translate(x - start.x, y - start.y) +
        ` scale(${width / start.width}, ${height / start.height})`,
      clipPath: `inset(0 round ${(100 * corner) / width}% / ${(100 * corner) / height}%)`,
    }));
    const content = frame.animate(
      [...contentKeys, { ...contentKeys[contentKeys.length - 1], offset: 1, opacity: 0 }],
      timing,
    );
    const strokeKeys = path.map(({ x, y, width, height, corner, offset }) => ({
      offset,
      transform: translate(x, y) + ` scale(${width / start.width}, ${height / start.height})`,
      rx: (corner * start.width) / width + "px",
      ry: (corner * start.height) / height + "px",
    }));
    const border = stroke.animate(
      [...strokeKeys, { ...strokeKeys[strokeKeys.length - 1], offset: 1 }],
      timing,
    );
    const animations = [content, border];
    const listeners = new AbortController();
    const cleanup = () => {
      if (listeners.signal.aborted) return;
      listeners.abort();
      outline.remove();
      frame.removeAttribute("popover");
      for (const property of ["left", "top", "width", "height"])
        frame.style.removeProperty("--flight-" + property);
      for (const animation of animations) animation.cancel();
      if (cancel.current === cleanup) cancel.current = null;
    };
    cancel.current = cleanup;
    const finish = () => {
      for (const animation of animations) animation.finish();
    };
    window.addEventListener("pointerdown", finish, { capture: true, signal: listeners.signal });
    window.addEventListener("keydown", finish, { capture: true, signal: listeners.signal });
    window.addEventListener("resize", finish, { signal: listeners.signal });
    void content.finished.then(cleanup, cleanup);
    return content;
  };
}
