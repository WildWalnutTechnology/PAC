import type { PacAppWindowsBridge } from "@t3tools/pac-bridge";
import { useGT } from "gt-react";
import { useEffect, useRef } from "react";
import { observeResize } from "~/lib/observeResize";
import { randomUUID } from "~/lib/utils";
import { useStableCallback } from "~/hooks/useStableCallback";
import { dockBackAppWindow } from "./appWindows";
import { registerAppView } from "./liveAppRegistry";

type UpdateView = NonNullable<PacAppWindowsBridge["view"]>;

const overlays = [
  "[data-slot$='-popup']",
  "[data-slot$='-backdrop']",
  "[data-pac-desktop-menu]",
  "[data-pac-appearance-panel]",
  "[data-pac-window-snap-preview]",
  "[role=menu]",
  "[role=dialog]:not([data-pac-window])",
  "[role=alertdialog]",
  "[popover]:popover-open",
].join(",");

// Native views cannot be clipped or covered by DOM siblings. Park the view behind
// a still while another window or a portal covers it, including during a drag.
function viewBounds(slot: HTMLElement, frame: HTMLElement) {
  if (
    frame.hidden ||
    (!frame.hasAttribute("data-focused") && frame.dataset.pacWindow !== "tab") ||
    !slot.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  )
    return null;
  const rect = slot.getBoundingClientRect();
  if (
    rect.width < 1 ||
    rect.height < 1 ||
    rect.left < 0 ||
    rect.top < 0 ||
    rect.right > innerWidth + 1 ||
    rect.bottom > innerHeight + 1
  )
    return null;
  for (const node of document.querySelectorAll(overlays)) {
    if (node.contains(slot)) continue;
    const other = node.getBoundingClientRect();
    if (
      other.width &&
      other.height &&
      other.left < rect.right &&
      other.right > rect.left &&
      other.top < rect.bottom &&
      other.bottom > rect.top
    )
      return null;
  }
  for (const x of [rect.left + 10, rect.right - 10]) {
    for (const y of [rect.top + 10, rect.bottom - 10]) {
      if (!slot.contains(document.elementFromPoint(x, y))) return null;
    }
  }
  const x = Math.ceil(rect.left);
  const y = Math.ceil(rect.top);
  return { x, y, width: Math.floor(rect.right) - x, height: Math.floor(rect.bottom) - y };
}

function followSlot(slot: HTMLDivElement, id: string, update: UpdateView) {
  const frame = slot.closest<HTMLElement>("[data-pac-window]")!;
  let previous = "";
  let scheduled = 0;
  let disposed = false;
  const place = () => {
    scheduled = 0;
    // DesktopMotionLayout moves the frame with the Web Animations API. Its final
    // transform does not fire a ResizeObserver or a CSS animationend event.
    const dragging = frame.hasAttribute("data-window-dragging");
    const moving =
      !dragging &&
      frame
        .getAnimations()
        .some(
          (animation) => animation.playState === "running" && !(animation instanceof CSSAnimation),
        );
    if (moving) scheduled = requestAnimationFrame(place);
    const bounds = moving || dragging ? null : viewBounds(slot, frame);
    const key = JSON.stringify(bounds);
    if (previous === key) return;
    previous = key;
    void update({ type: "place", id, bounds })
      .then((image) => {
        if (!disposed && image) slot.style.backgroundImage = 'url("' + image + '")';
      })
      .catch(() => undefined);
  };
  const schedule = () => {
    // While dragging the still is already in place. Removing the marker
    // schedules a measurement at the final position.
    if (scheduled || (previous === "null" && frame.hasAttribute("data-window-dragging"))) return;
    scheduled = requestAnimationFrame(place);
  };
  const stopResize = observeResize(slot, schedule);
  const intersection = new IntersectionObserver(schedule, { threshold: [0, 1] });
  intersection.observe(slot);
  const changes = new MutationObserver(schedule);
  for (let parent: HTMLElement | null = slot; parent; parent = parent.parentElement) {
    changes.observe(parent, { attributes: true, childList: true });
  }
  const portals = new MutationObserver((records) => {
    if (!frame.hasAttribute("data-focused") || frame.hasAttribute("data-window-dragging")) return;
    if (
      records.some((record) =>
        [...record.addedNodes, ...record.removedNodes].some(
          (node) =>
            node instanceof Element && (node.matches(overlays) || node.querySelector(overlays)),
        ),
      )
    )
      schedule();
  });
  portals.observe(document.body, { subtree: true, childList: true });
  window.addEventListener("scroll", schedule, true);
  window.addEventListener("resize", schedule);
  frame.addEventListener("animationend", schedule);
  schedule();
  return () => {
    disposed = true;
    cancelAnimationFrame(scheduled);
    stopResize();
    intersection.disconnect();
    changes.disconnect();
    portals.disconnect();
    window.removeEventListener("scroll", schedule, true);
    window.removeEventListener("resize", schedule);
    frame.removeEventListener("animationend", schedule);
  };
}

export function LiveAppFrame(props: {
  update: UpdateView;
  environmentId: string;
  appId: string;
  windowId: string;
  title: string;
  target: string | undefined;
  theme: string;
  url: string;
  allow: string;
  frameKey: string;
  active: boolean;
  detached: boolean;
  onLoad: () => void;
  onFallback: (crashed: boolean) => void;
  onMessage: (
    data: unknown,
    ports: readonly MessagePort[],
    navigate: (target: string | null) => void,
  ) => void;
  onAgent: () => void;
  onMcp: () => void;
}) {
  const gt = useGT();
  const slot = useRef<HTMLDivElement>(null);
  const channel = useRef<MessagePort | null>(null);
  const { update, environmentId, appId, windowId, active } = props;
  const id = useRef("");
  const displayedKey = useRef<string | null>(null);
  const display = useStableCallback(() => {
    if (slot.current && displayedKey.current !== props.frameKey) {
      slot.current.style.backgroundImage = "";
      displayedKey.current = props.frameKey;
    }
    channel.current?.postMessage({
      type: "display",
      url: props.url,
      key: props.frameKey,
      allow: props.allow,
      theme: props.theme,
      title: props.title,
      agent: gt`Agent`,
      mcp: gt`CLI MCP`,
      dock: gt`Return to main window`,
    });
  });
  const dock = useStableCallback(() =>
    dockBackAppWindow({
      environmentId,
      appId,
      ...(props.target ? { target: props.target } : {}),
    }),
  );
  const receive = useStableCallback((event: MessageEvent) => {
    const message = event.data;
    if (message.type === "dock" || message.type === "agent" || message.type === "mcp") {
      void dock().then(() => {
        if (message.type === "agent") props.onAgent();
        if (message.type === "mcp") props.onMcp();
      });
      return;
    }
    if (message.key !== props.frameKey) return;
    if (message.type === "loaded") props.onLoad();
    if (message.type === "message") {
      // These actions open PAC UI owned by the main window.
      if (
        props.detached &&
        ["pac.app.askAgent", "pac.app.externalMcp", "pac:open-source"].includes(message.data?.type)
      )
        void dock();
      props.onMessage(message.data, event.ports, (target) => {
        channel.current?.postMessage({ type: "navigate", target });
      });
    }
  });
  const fallback = useStableCallback((crashed: boolean) => {
    if (props.detached) void dock();
    props.onFallback(crashed);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns a sandboxed native view for the lifetime of this desktop app
  useEffect(() => {
    const token = randomUUID();
    id.current = token;
    let disposed = false;
    // A missing preload or a stale frontend may load HTML but never acknowledge the port.
    const timeout = window.setTimeout(() => fallback(false), 5000);
    const connect = (event: MessageEvent) => {
      if (event.source !== window || event.data?.pacAppView !== token) return;
      const port = event.ports[0];
      if (!port) {
        fallback(!!channel.current);
        return;
      }
      port.onmessage = ({ data }) => {
        if (disposed || data?.type !== "ready") return;
        window.clearTimeout(timeout);
        channel.current = port;
        port.onmessage = receive;
        display();
      };
    };
    window.addEventListener("message", connect);
    void update({ type: "mount", id: token, environmentId, appId }).catch(() => {
      if (!disposed) fallback(false);
    });
    return () => {
      disposed = true;
      window.clearTimeout(timeout);
      window.removeEventListener("message", connect);
      channel.current?.close();
      channel.current = null;
      void update({ type: "release", id: token }).catch(() => undefined);
    };
  }, [update, environmentId, appId, receive, display, fallback]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the runtime may replace an optimistic window id without replacing its document
  useEffect(() => registerAppView(environmentId, windowId, id.current), [environmentId, windowId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the iframe address and theme current without replacing the host
  useEffect(display, [display, props.url, props.frameKey, props.theme, props.title, props.allow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only the embedded foreground view follows DOM coordinates
  useEffect(() => {
    if (active && slot.current) return followSlot(slot.current, id.current, update);
    // A hidden slot never consumes a JPEG. Keep the native document alive.
    void update({ type: "place", id: id.current, bounds: null, capture: false }).catch(
      () => undefined,
    );
  }, [active, update]);

  return <div ref={slot} data-pac-live-view="" className="min-h-0 flex-1 bg-cover bg-center" />;
}
