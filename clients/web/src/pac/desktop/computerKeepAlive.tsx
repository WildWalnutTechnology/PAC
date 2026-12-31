import {
  type ComponentProps,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

import { ComputerWindow } from "./ComputerWindow";

/** Long enough for a look at another thread and back; the window then closes as before. */
const PARK_MS = 60_000;
const FILL = "flex min-h-0 min-w-0 flex-1 flex-col";

type WindowProps = ComponentProps<typeof ComputerWindow>;
interface KeptProps {
  readonly api: WindowProps["api"];
  readonly environmentId: WindowProps["environmentId"];
  readonly desktopId: string | undefined;
  readonly visible: boolean;
  readonly compact: boolean;
  readonly previewOnly: boolean;
}

interface Kept {
  readonly node: HTMLDivElement;
  /** The one panel showing the window, or null while it is parked. */
  slot: HTMLElement | null;
  props: KeptProps;
  timer: number | null;
  holding: boolean;
}

interface KeptWindow {
  readonly key: string;
  readonly node: HTMLDivElement;
  readonly props: KeptProps;
}

const kept = new Map<string, Kept>();
const listeners = new Set<() => void>();
let windows: ReadonlyArray<KeptWindow> = [];
let hosted = false;
let parking: HTMLDivElement | null = null;

const publish = () => {
  windows = [...kept].map(([key, entry]) => ({ key, node: entry.node, props: entry.props }));
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const readWindows = () => windows;

function parkingLot(): HTMLDivElement {
  if (parking?.isConnected) return parking;
  parking = document.createElement("div");
  parking.setAttribute("aria-hidden", "true");
  parking.inert = true;
  parking.style.cssText =
    "position:fixed;top:0;left:-100000px;visibility:hidden;pointer-events:none;overflow:hidden";
  document.body.append(parking);
  return parking;
}

/**
 * Gives the window to this panel. False while another panel shows it, or when the panel is in
 * another window (a thread pop-out), whose contexts the host cannot provide: render inline.
 */
function claim(key: string, element: HTMLElement, props: KeptProps): boolean {
  if (!hosted || element.ownerDocument !== document) return false;
  let entry = kept.get(key);
  if (entry?.slot) return false;
  if (!entry) {
    const node = document.createElement("div");
    node.className = FILL;
    entry = { node, slot: null, props, timer: null, holding: false };
    kept.set(key, entry);
  }
  if (entry.timer !== null) window.clearTimeout(entry.timer);
  entry.timer = null;
  entry.slot = element;
  entry.props = props;
  entry.node.style.width = "";
  entry.node.style.height = "";
  element.append(entry.node);
  publish();
  return true;
}

function release(key: string, element: HTMLElement) {
  const entry = kept.get(key);
  if (!entry || entry.slot !== element) return;
  entry.slot = null;
  // Keep the size it had, so the picture and its viewport do not resize while parked.
  const { width, height } = element.getBoundingClientRect();
  if (width > 0 && height > 0) {
    entry.node.style.width = `${width}px`;
    entry.node.style.height = `${height}px`;
  }
  parkingLot().append(entry.node);
  // Preserve the event stream, but a pending retry must see that nobody is watching.
  entry.props = { ...entry.props, visible: false };
  publish();
  // Leaving hands control back, as closing the window always did, unless the same commit
  // gives the window to the next thread's panel for this desktop.
  entry.timer = window.setTimeout(() => close(key, entry), entry.holding ? 0 : PARK_MS);
}

function close(key: string, entry: Kept) {
  if (kept.get(key) !== entry) return;
  if (entry.timer !== null) window.clearTimeout(entry.timer);
  kept.delete(key);
  publish();
  entry.node.remove();
}

function holdControl(key: string, holding: boolean) {
  const entry = kept.get(key);
  if (!entry) return;
  entry.holding = holding;
  // A grant that lands while parked (a queued request) must not hold input nobody sees.
  if (holding && entry.slot === null) close(key, entry);
}

function update(key: string, element: HTMLElement, props: KeptProps) {
  const entry = kept.get(key);
  if (!entry || entry.slot !== element) return;
  entry.props = props;
  publish();
}

/**
 * Holds Agent 电脑 windows open across thread switches: a window keeps its event stream and
 * picture while its slot moves from one thread's panel to the next, and for a minute after the
 * last slot leaves.
 */
export function ComputerKeepAliveHost() {
  const list = useSyncExternalStore(subscribe, readWindows, readWindows);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells slots a host keeps their windows, and closes every kept window with it
  useLayoutEffect(() => {
    hosted = true;
    return () => {
      hosted = false;
      for (const entry of kept.values()) {
        if (entry.timer !== null) window.clearTimeout(entry.timer);
        entry.node.remove();
      }
      kept.clear();
      publish();
    };
  }, []);
  return list.map((entry) =>
    createPortal(
      <ComputerWindow
        {...entry.props}
        onHoldingControl={(holding) => holdControl(entry.key, holding)}
      />,
      entry.node,
      entry.key,
    ),
  );
}

/** An Agent 电脑 window that survives this component for the same desktop's next one. */
export function KeptComputerWindow(props: KeptProps & { readonly keepKey: string }) {
  // The host mounts with the app, ahead of any panel: its layout effect has run before ours.
  const [inline, setInline] = useState(false);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const { keepKey, api, environmentId, desktopId, visible, compact, previewOnly } = props;
  const windowProps: KeptProps = { api, environmentId, desktopId, visible, compact, previewOnly };
  const readProps = useEffectEvent(() => windowProps);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the kept window into this slot, and parks it when the slot goes away
  useLayoutEffect(() => {
    const element = slotRef.current;
    if (!element) return;
    if (!claim(keepKey, element, readProps())) {
      // No host, another window, or a second panel on this desktop: render a window of its own.
      setInline(true);
      return;
    }
    return () => release(keepKey, element);
  }, [keepKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands this slot's props to the kept window
  useLayoutEffect(() => {
    if (slotRef.current)
      update(keepKey, slotRef.current, {
        api,
        environmentId,
        desktopId,
        visible,
        compact,
        previewOnly,
      });
  }, [keepKey, api, environmentId, desktopId, visible, compact, previewOnly]);
  if (inline) return <ComputerWindow {...windowProps} />;
  return <div ref={slotRef} className={FILL} />;
}
