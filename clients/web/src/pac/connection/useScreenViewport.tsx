import { MousePointer2Icon } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import type { ScreenInput, ScreenSession } from "./remoteScreenSession";
import type { PinchAnchor } from "./remoteScreenTouch";

const VIEWPORT_SETTLE_MS = 250;
/** A picture this close to filling the area is shown at its own size, not scaled to fit. */
const EXACT_FILL = 0.99;
const devicePixelRatio = () => window.devicePixelRatio || 1;
/** Encoders cut an odd edge, which would leave the picture a pixel off the area. */
const even = (pixels: number) => Math.floor(pixels / 2) * 2;

interface PixelSize {
  readonly width: number;
  readonly height: number;
}

/** The largest picture an area can show at this zoom, as asked from the device. */
const pictureBox = (area: PixelSize, zoom: number): PixelSize => ({
  width: even(area.width * zoom),
  height: even(area.height * zoom),
});

/** Where the element's content box starts, in CSS pixels, and its size in device pixels. */
function contentBox(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const ratio = devicePixelRatio();
  const padding = (side: string) => Number.parseFloat(style.getPropertyValue(side)) || 0;
  const pixels = (start: number, shown: number, outer: number, inner: number) => {
    // An open or zoom animation scales the rect; the layout size is then the closest.
    const length = Math.abs(shown - outer) < 1 ? shown - outer + inner : inner;
    // Both edges on the pixel grid, as the browser paints them.
    return Math.round((start + length) * ratio) - Math.round(start * ratio);
  };
  const left = rect.left + element.clientLeft + padding("padding-left");
  const top = rect.top + element.clientTop + padding("padding-top");
  const insetX = padding("padding-left") + padding("padding-right");
  const insetY = padding("padding-top") + padding("padding-bottom");
  return {
    left,
    top,
    width: pixels(left, rect.width, element.offsetWidth, element.clientWidth - insetX),
    height: pixels(top, rect.height, element.offsetHeight, element.clientHeight - insetY),
  };
}

/** Set by `fitPicture` while the picture can be shown pixel for pixel; `width` applies otherwise. */
export const pictureStyle = (width: string, aspect: number): CSSProperties => ({
  width: `var(--pac-picture-width, ${width})`,
  height: "var(--pac-picture-height, auto)",
  margin: "var(--pac-picture-margin, auto)",
  aspectRatio: String(aspect),
});

const centerPercent = (offset: number, available: number, size: number) => {
  if (size <= available) return "50%";
  const start = Math.min(size - available, Math.max(0, offset));
  return ((start + available / 2) / size) * 100 + "%";
};

function revealTappedLine(
  area: HTMLDivElement,
  picture: HTMLCanvasElement,
  keys: HTMLDivElement,
  y: number,
) {
  let lift = 0;
  const align = () => {
    const box = area.getBoundingClientRect();
    const image = picture.getBoundingClientRect();
    const visible = keys.getBoundingClientRect().top - (box.top + lift);
    const overlap = Math.max(0, box.height - visible);
    const line = image.top - box.top + image.height * y;
    lift = Math.min(overlap, Math.max(0, line + 32 - visible));
    area.style.translate = lift ? `0 ${-lift}px` : "";
  };
  align();
  const stop = observeResize([area, picture, keys], align);
  return () => {
    stop();
    area.style.translate = "";
  };
}

/** Zoom changes the local picture immediately. Wait for the gesture to settle before
 * requesting a new encoder size so each pinch step doesn't force a new key frame. */
export function useScreenViewport(
  stage: RefObject<HTMLDivElement | null>,
  canvas: RefObject<HTMLCanvasElement | null>,
  session: RefObject<ScreenSession | null>,
  touch: boolean,
) {
  const viewportSize = useRef<PixelSize | null>(null);
  const area = useRef<PixelSize | null>(null);
  const pointer = useRef<HTMLDivElement>(null);
  const anchor = useRef<PinchAnchor | null>(null);
  const [originalSize, setOriginalSize] = useState(false);
  const [zoom, setZoom] = useState(1);

  const lastTap = useRef(new WeakMap<ScreenSession, { x: number; y: number }>());
  const sendInput = useStableCallback((input: ScreenInput) => {
    const current = session.current;
    if (!current) return;
    if (touch && input.kind === "up" && input.button === 0)
      lastTap.current.set(current, { x: input.x, y: input.y });
    current.send(input);
  });

  // The landscape keyboard overlays the video. Lift just enough to see the
  // last click, without changing the encoder viewport or the user's zoom.
  const keyboardRef = useStableCallback((keys: HTMLDivElement | null) => {
    const area = stage.current;
    const picture = canvas.current;
    const y = session.current && lastTap.current.get(session.current)?.y;
    if (!keys || !area || !picture || y == null) return;
    return revealTappedLine(area, picture, keys, y);
  });

  // WebKit may adjust a scroller again after a zoom or rotation. On touch screens
  // keep a point in the picture centered, even as the available area changes.
  const onPan = useStableCallback((dx: number, dy: number) => {
    const element = stage.current;
    if (!element || !canvas.current) return;
    if (!touch) return element.scrollBy(dx, dy);
    if (!originalSize && zoom === 1 && !element.style.getPropertyValue("--pr-image-width")) return;
    const area = element.getBoundingClientRect();
    const rect = canvas.current.getBoundingClientRect();
    element.style.setProperty(
      "--pac-picture-x",
      centerPercent(area.left - rect.left + dx, area.width, rect.width),
    );
    element.style.setProperty(
      "--pac-picture-y",
      centerPercent(area.top - rect.top + dy, area.height, rect.height),
    );
  });
  const showPointer = useStableCallback((point: { x: number; y: number } | null) => {
    const element = pointer.current;
    if (!element) return;
    element.hidden = !point;
    if (point) {
      if (
        touch &&
        stage.current &&
        canvas.current &&
        (zoom > 1 || stage.current.style.getPropertyValue("--pr-image-width"))
      ) {
        const area = stage.current.getBoundingClientRect();
        const rect = canvas.current.getBoundingClientRect();
        const x = rect.left + point.x * rect.width;
        const y = rect.top + point.y * rect.height;
        const dx = x - Math.min(area.right - 20, Math.max(area.left + 20, x));
        const dy = y - Math.min(area.bottom - 20, Math.max(area.top + 20, y));
        if (dx || dy) onPan(dx, dy);
      }
      element.style.left = point.x * 100 + "%";
      element.style.top = point.y * 100 + "%";
    }
  });
  const onPinch = useStableCallback((ratio: number, point: PinchAnchor) => {
    anchor.current = point;
    setOriginalSize(false);
    setZoom((value) => Math.min(4, Math.max(1, value * ratio)));
  });
  const changeZoom = (value: number) => {
    anchor.current = null;
    setOriginalSize(false);
    setZoom(value);
  };

  /**
   * Maps one picture pixel to one device pixel when the device encoded for this area. A picture of
   * another size (a lower quality, or a resize still settling) is scaled to fit as before.
   */
  const fitPicture = useStableCallback(() => {
    const element = stage.current;
    const surface = canvas.current;
    const picture = surface?.parentElement;
    if (!element || !surface || !picture || picture === element) return;
    const { width, height } = surface;
    const box = area.current && pictureBox(area.current, zoom);
    const fill = box ? Math.max(width / box.width, height / box.height) : 0;
    const ratio = devicePixelRatio();
    const set = (name: string, value: string | null) =>
      picture.style.setProperty(`--pac-picture-${name}`, value);
    if (!width || !height || (!originalSize && !(fill <= 1 && fill >= EXACT_FILL))) {
      for (const name of ["width", "height", "margin"]) set(name, null);
      return;
    }
    set("width", width / ratio + "px");
    set("height", height / ratio + "px");
    // Centering can land between two device pixels. A zoomed touch picture is moved by its own
    // translation instead, which starts from automatic margins.
    if (touch && (originalSize || zoom > 1)) return set("margin", null);
    const content = contentBox(element);
    const margin = (start: number, available: number, size: number) =>
      available < size
        ? 0
        : (Math.round(start * ratio + (available - size) / 2) - start * ratio) / ratio;
    const top = margin(content.top, content.height, height);
    const left = margin(content.left, content.width, width);
    set("margin", `${top}px auto auto ${left}px`);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the point between the fingers fixed across the CSS zoom change
  useLayoutEffect(() => {
    fitPicture();
    const point = anchor.current;
    anchor.current = null;
    if (touch && !originalSize && zoom === 1) {
      stage.current?.style.removeProperty("--pac-picture-x");
      stage.current?.style.removeProperty("--pac-picture-y");
    }
    if (!point || originalSize || zoom === 1 || !canvas.current) return;
    const bounds = canvas.current.getBoundingClientRect();
    onPan(
      bounds.left + point.x * bounds.width - point.clientX,
      bounds.top + point.y * bounds.height - point.clientY,
    );
  }, [zoom, originalSize, canvas, stage, touch, onPan, fitPicture]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- report the visible picture area in device pixels to the live encoder
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    let timer: number | undefined;
    const report = () => {
      if (!area.current) return;
      const next = originalSize ? { width: 0, height: 0 } : pictureBox(area.current, zoom);
      if (!originalSize && (!next.width || !next.height)) return;
      viewportSize.current = next;
      session.current?.viewport(next.width, next.height);
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(report, VIEWPORT_SETTLE_MS);
    };
    const measured = (size: PixelSize) => {
      area.current = { width: size.width, height: size.height };
      fitPicture();
      schedule();
    };
    if (area.current === null) area.current = contentBox(element);
    if (viewportSize.current && !originalSize) schedule();
    else report();
    // oxlint-disable-next-line t3code/no-raw-resize-observer -- needs the device pixel box; it styles the picture directly and sets no React state
    const observer = new ResizeObserver(([entry]) => {
      const exact = entry?.devicePixelContentBoxSize?.[0];
      measured(exact ? { width: exact.inlineSize, height: exact.blockSize } : contentBox(element));
    });
    try {
      // Also fires when the window moves to a display with another scale.
      observer.observe(element, { box: "device-pixel-content-box" });
    } catch {
      observer.observe(element);
    }
    // WebKit has no device pixel box: the element keeps its CSS size on a display of another scale.
    const listeners = new AbortController();
    const watchScale = () =>
      window.matchMedia(`(resolution: ${devicePixelRatio()}dppx)`).addEventListener(
        "change",
        () => {
          measured(contentBox(element));
          watchScale();
        },
        { once: true, signal: listeners.signal },
      );
    watchScale();
    return () => {
      observer.disconnect();
      listeners.abort();
      window.clearTimeout(timer);
    };
  }, [originalSize, zoom, stage, session, fitPicture]);

  const zoomed = originalSize || zoom > 1;
  const toggleZoom = () => {
    const rect = canvas.current?.getBoundingClientRect();
    if (zoomed || !rect) return changeZoom(1);
    // Zoom towards the control the user just tapped. Panning clamps at the
    // picture edges, so a corner button stays visible without blank margins.
    const point = session.current && lastTap.current.get(session.current);
    onPinch(2, {
      x: point?.x ?? 0.5,
      y: point?.y ?? 0.5,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    });
  };

  return {
    viewportSize,
    fitPicture,
    sendInput,
    keyboardRef,
    pointer,
    showPointer,
    onPan,
    onPinch,
    zoom,
    zoomed,
    toggleZoom,
    originalSize,
    changeZoom,
    toggleOriginal: () => {
      anchor.current = null;
      setZoom(1);
      setOriginalSize(!originalSize);
    },
  };
}

export function ScreenPointer({ pointer }: { readonly pointer: RefObject<HTMLDivElement | null> }) {
  return (
    <div
      hidden
      ref={pointer}
      aria-hidden="true"
      className="pointer-events-none absolute text-black drop-shadow-sm"
    >
      <MousePointer2Icon className="size-5 -translate-x-1 -translate-y-1 fill-black stroke-white" />
    </div>
  );
}
