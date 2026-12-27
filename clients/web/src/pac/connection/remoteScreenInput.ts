import { PAC_SCREEN_MAX_PRECISE_SCROLL, type PacLinkedDevice } from "@t3tools/pac-contracts";

import { isPasteShortcut } from "./remoteScreenClipboard";
import type { ScreenInput } from "./remoteScreenSession";
import { createRemoteTouch, type RemoteViewBehavior } from "./remoteScreenTouch";

const PUNCTUATION_KEY_CODES: Record<string, string> = {
  "-": "Minus",
  _: "Minus",
  "=": "Equal",
  "+": "Equal",
  "[": "BracketLeft",
  "{": "BracketLeft",
  "]": "BracketRight",
  "}": "BracketRight",
  "\\": "Backslash",
  "|": "Backslash",
  ";": "Semicolon",
  ":": "Semicolon",
  "'": "Quote",
  '"': "Quote",
  "`": "Backquote",
  "~": "Backquote",
  ",": "Comma",
  "<": "Comma",
  ".": "Period",
  ">": "Period",
  "/": "Slash",
  "?": "Slash",
  " ": "Space",
  Spacebar: "Space",
};

const NAMED_KEY_CODES: Record<string, string> = {
  Enter: "Enter",
  Tab: "Tab",
  Backspace: "Backspace",
  Escape: "Escape",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  CapsLock: "CapsLock",
  NumLock: "NumLock",
};

/**
 * Resolves a physical W3C `KeyboardEvent.code`, falling back to `event.key` and `event.location`
 * when a browser/IME/virtual keyboard leaves `code` empty or `"Unidentified"`.
 */
export function resolveRemoteKeyCode(
  event: Pick<KeyboardEvent, "code" | "key" | "location">,
): string | null {
  if (event.code && event.code !== "Unidentified") return event.code;
  const { key, location } = event;
  if (!key || key === "Unidentified" || key === "Process" || key === "Dead") return null;
  if (/^[a-zA-Z]$/u.test(key)) return "Key" + key.toUpperCase();
  if (/^[0-9]$/u.test(key)) return "Digit" + key;
  const punctuation = PUNCTUATION_KEY_CODES[key];
  if (punctuation !== undefined) return punctuation;
  const named = NAMED_KEY_CODES[key];
  if (named !== undefined) return named;
  if (/^F([1-9]|1[0-9]|20)$/u.test(key)) return key;
  const right = location === 2;
  switch (key) {
    case "Shift":
      return right ? "ShiftRight" : "ShiftLeft";
    case "Control":
      return right ? "ControlRight" : "ControlLeft";
    case "Alt":
      return right ? "AltRight" : "AltLeft";
    case "Meta":
      return right ? "MetaRight" : "MetaLeft";
    default:
      return null;
  }
}

/** The canvas element itself has the bitmap's aspect ratio. Only a captured drag can leave it. */
export function screenPoint(rect: DOMRectReadOnly, clientX: number, clientY: number) {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  return {
    x: clamp((clientX - rect.left) / rect.width),
    y: clamp((clientY - rect.top) / rect.height),
  };
}

/** A click on the viewer and the resulting OS click share one physical mouse on this device.
 * Disarm synchronously before sending the pair. The window that receives it owns the keyboard.
 */
export function bindLocalScreenClick(
  canvas: HTMLCanvasElement,
  deliver: (input: ScreenInput) => void,
  release: () => void,
) {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const finish = () => {
    listeners.abort();
    release();
  };
  const click = (event: MouseEvent) => {
    if (event.button < 0 || event.button > 2 || event.detail === 0) return;
    const point = screenPoint(canvas.getBoundingClientRect(), event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    finish();
    deliver({ kind: "down", ...point, button: event.button, clicks: 1 });
    deliver({ kind: "up", ...point, button: event.button, clicks: 1 });
  };
  canvas.addEventListener("click", click, options);
  canvas.addEventListener("auxclick", click, options);
  canvas.addEventListener("contextmenu", (event) => event.preventDefault(), options);
  canvas.addEventListener(
    "keydown",
    (event) => {
      if (event.code === "Escape" && event.shiftKey) {
        event.preventDefault();
        finish();
      }
    },
    options,
  );
  return () => listeners.abort();
}

export interface RemoteInputPaste {
  /** The controlled system, which decides the paste shortcut. */
  readonly os: PacLinkedDevice["os"];
  /** Optional custom shortcut matcher; defaults to matching `os` via `isPasteShortcut`. */
  readonly match?: (event: KeyboardEvent) => boolean;
  /** Leaves the key press to the browser too, so that it delivers a `paste` event. */
  readonly native?: boolean;
  /**
   * Runs before the paste key goes out (it sends this computer's clipboard); input waits.
   * "skip" drops the paste key: the device does not have the content yet.
   */
  readonly before: (signal: AbortSignal) => Promise<unknown>;
}

function capturePointer(canvas: HTMLCanvasElement, pointerId: number) {
  try {
    canvas.setPointerCapture(pointerId);
    return true;
  } catch {
    // Without capture the matching release may land outside the control surface.
    return false;
  }
}

/** Local view-only gestures have no keyboard, remote input or clipboard capability. */
export function bindRemoteView(canvas: HTMLCanvasElement, behavior: RemoteViewBehavior) {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const point = (event: Pick<PointerEvent, "clientX" | "clientY">) =>
    screenPoint(canvas.getBoundingClientRect(), event.clientX, event.clientY);
  const touch = createRemoteTouch(point, behavior);
  canvas.addEventListener(
    "pointerdown",
    (event) => {
      if (event.pointerType !== "touch") return;
      const p = point(event);
      if (!p || !capturePointer(canvas, event.pointerId)) return;
      event.preventDefault();
      touch.down(event, p);
    },
    options,
  );
  canvas.addEventListener("pointermove", touch.move, options);
  canvas.addEventListener("pointerup", touch.up, options);
  const cancel = (event: PointerEvent) => {
    if (touch.has(event.pointerId)) touch.reset();
  };
  canvas.addEventListener("pointercancel", cancel, options);
  canvas.addEventListener("lostpointercapture", cancel, options);
  window.addEventListener("blur", touch.reset, options);
  // A mouse has no remote job here, so it zooms and moves the local picture.
  canvas.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const p = point(event);
      if (!p) return;
      const step = Math.max(-50, Math.min(50, event.deltaMode ? event.deltaY * 16 : event.deltaY));
      behavior.onPinch?.(Math.exp(-step / 200), {
        ...p,
        clientX: event.clientX,
        clientY: event.clientY,
      });
    },
    { ...options, passive: false },
  );
  canvas.addEventListener(
    "pointerdown",
    (event) => {
      if (event.pointerType !== "touch" && event.button === 0)
        capturePointer(canvas, event.pointerId);
    },
    options,
  );
  canvas.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType !== "touch" && canvas.hasPointerCapture(event.pointerId))
        behavior.onPan?.(-event.movementX, -event.movementY);
    },
    options,
  );
  return () => {
    listeners.abort();
    touch.reset();
  };
}

export interface RemoteInputBehavior extends RemoteViewBehavior {
  readonly touchMode?: "direct" | "trackpad";
  /** Enables the phone/tablet quick taps when its local keyboard can open. */
  readonly onTouchKeyboard?: (() => void) | undefined;
  /** Optional thumb area outside the picture. The canvas keeps capture until release. */
  readonly trackpadSurface?: HTMLElement | null;
  /** Multiplier for trackpad and relative mouse movement only. */
  readonly sensitivity?: number;
  readonly relativeMouse?: boolean;
  readonly swapCtrlMeta?: boolean;
  /** The device takes scroll distances in CSS pixels; otherwise they go out as 40 px lines. */
  readonly preciseScroll?: boolean;
  readonly onCursor?: (point: { x: number; y: number } | null) => void;
  /**
   * When true, window-level key events are captured and routed to the canvas even if focus drifted
   * away from `<canvas>` (e.g. to the letterbox stage or `document.body`).
   */
  readonly captureWindowKeys?: (event: KeyboardEvent) => boolean;
}

function swapCtrlMeta(code: string | null) {
  switch (code) {
    case "ControlLeft":
      return "MetaLeft";
    case "ControlRight":
      return "MetaRight";
    case "MetaLeft":
      return "ControlLeft";
    case "MetaRight":
      return "ControlRight";
    default:
      return code;
  }
}

export function bindRemoteInput(
  canvas: HTMLCanvasElement,
  deliver: (input: ScreenInput) => void,
  escape: () => void,
  paste?: RemoteInputPaste,
  behavior?: RemoteInputBehavior,
) {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  // Input that arrives while the clipboard goes out first waits here, in order.
  let held: ScreenInput[] | null = null;
  let pasteAbort: AbortController | null = null;
  let generation = 0;
  const send = (input: ScreenInput) => {
    if (held) held.push(input);
    else deliver(input);
  };
  let move: ReturnType<typeof screenPoint> = null;
  let raf = 0;
  let scrollX = 0;
  let scrollY = 0;
  let scrollAt = { x: 0.5, y: 0.5 };
  let scrollRaf = 0;
  const trackpad = behavior?.touchMode === "trackpad";
  const gain = behavior?.sensitivity ?? 1;
  const sensitivity = Number.isFinite(gain) ? Math.max(0.25, Math.min(3, gain)) : 1;
  let cursor = { x: 0.5, y: 0.5 };
  let virtual = false;
  let previousMouse: PointerEvent | null = null;
  let mousePointer: number | null = null;
  const mouseButtons = new Map<number, number>();
  let locked = document.pointerLockElement === canvas;
  const hideCursor = () => {
    if (virtual) behavior?.onCursor?.(null);
    virtual = false;
  };
  let lastClick: { t: number; x: number; y: number; button: number; count: number } | undefined;
  const pressedKeys = new Set<string>();
  const handledKeyEvents = new WeakSet<KeyboardEvent>();
  const clearLocalState = () => {
    cancelAnimationFrame(raf);
    raf = 0;
    cancelAnimationFrame(scrollRaf);
    scrollRaf = 0;
    move = null;
    lastClick = undefined;
    scrollX = 0;
    scrollY = 0;
    pressedKeys.clear();
    touch.reset();
    mouseButtons.clear();
    mousePointer = null;
    previousMouse = null;
  };
  /** Immediately aborts any pending paste transaction and resets remote input state. */
  const abortReset = () => {
    generation += 1;
    pasteAbort?.abort();
    pasteAbort = null;
    held = null;
    clearLocalState();
    hideCursor();
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    deliver({ kind: "reset" });
  };
  /** Orders a reset after a pending paste transaction so releasing Meta does not drop ⌘V. */
  const deferredReset = () => {
    clearLocalState();
    send({ kind: "reset" });
  };
  const point = (e: Pick<MouseEvent, "clientX" | "clientY">) =>
    screenPoint(canvas.getBoundingClientRect(), e.clientX, e.clientY);
  const shift = (dx: number, dy: number) => {
    const rect = canvas.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return null;
    return {
      x: Math.max(0, Math.min(1, cursor.x + (dx * sensitivity) / rect.width)),
      y: Math.max(0, Math.min(1, cursor.y + (dy * sensitivity) / rect.height)),
    };
  };
  const mousePoint = (event: PointerEvent) => {
    if (!(behavior?.relativeMouse || locked) || event.pointerType === "pen") {
      hideCursor();
      return point(event);
    }
    virtual = true;
    const prev = previousMouse;
    previousMouse = event;
    if (locked) return shift(event.movementX, event.movementY);
    if (!prev) return cursor;
    return shift(event.clientX - prev.clientX, event.clientY - prev.clientY);
  };
  const sendMove = () => {
    if (move) {
      if (virtual) behavior?.onCursor?.(move);
      send({ kind: "move", ...move });
    }
    move = null;
  };
  /** Sends the whole pixels gathered so far and keeps the rest. False when there are none. */
  const sendPreciseScroll = () => {
    const limit = PAC_SCREEN_MAX_PRECISE_SCROLL;
    const dx = Math.max(-limit, Math.min(limit, Math.trunc(scrollX)));
    const dy = Math.max(-limit, Math.min(limit, Math.trunc(scrollY)));
    if (!dx && !dy) return false;
    scrollX -= dx;
    scrollY -= dy;
    send({ kind: "scroll", ...scrollAt, dx, dy, precise: true });
    return true;
  };
  const sendScrollOnRefresh = () => {
    scrollRaf = sendPreciseScroll() ? requestAnimationFrame(sendScrollOnRefresh) : 0;
  };
  /** Scrolling still waiting for its frame belongs before the next button or key. */
  const flushScroll = () => {
    if (!scrollRaf) return;
    cancelAnimationFrame(scrollRaf);
    scrollRaf = 0;
    // All of it: a rest left behind would only go out with some later, unrelated scroll.
    while (sendPreciseScroll());
  };
  const flushMove = () => {
    flushScroll();
    cancelAnimationFrame(raf);
    raf = 0;
    sendMove();
  };
  const sendMoveOnRefresh = () => {
    raf = 0;
    if (!move) return;
    sendMove();
    raf = requestAnimationFrame(sendMoveOnRefresh);
  };
  const queueMove = (p: typeof cursor) => {
    cursor = p;
    move = p;
    // Scrolling still waiting for its frame must not take the pointer back to where it was.
    scrollAt = p;
    // An idle pointer starts immediately. While it moves, send the newest position per refresh.
    if (!raf) sendMoveOnRefresh();
  };
  const mouseButton = (event: PointerEvent, p: typeof cursor, button: number, down: boolean) => {
    const heldClicks = mouseButtons.get(button);
    if (down === (heldClicks !== undefined)) return;
    flushMove();
    cursor = p;
    if (virtual) behavior?.onCursor?.(p);
    if (heldClicks !== undefined) {
      mouseButtons.delete(button);
      send({ kind: "up", ...p, button, clicks: heldClicks });
      return;
    }
    // Locked pointers report a constant client position even after travelling across the screen.
    const rect = virtual ? canvas.getBoundingClientRect() : null;
    const x = rect ? p.x * rect.width : event.clientX;
    const y = rect ? p.y * rect.height : event.clientY;
    const repeated =
      lastClick &&
      event.timeStamp - lastClick.t < 500 &&
      lastClick.button === button &&
      Math.hypot(x - lastClick.x, y - lastClick.y) < 5;
    const clicks = repeated && lastClick ? (lastClick.count % 3) + 1 : 1;
    lastClick = { t: event.timeStamp, x, y, button, count: clicks };
    mouseButtons.set(button, clicks);
    send({ kind: "down", ...p, button, clicks });
  };
  const scroll = (p: typeof cursor, dx: number, dy: number) => {
    if (behavior?.preciseScroll) {
      scrollAt = p;
      scrollX += dx;
      scrollY += dy;
      // The first pixels go out at once, later ones together once per refresh.
      if (!scrollRaf) sendScrollOnRefresh();
      return;
    }
    scrollX += dx / 40;
    scrollY += dy / 40;
    const whole = (n: number) => Math.max(-120, Math.min(120, Math.trunc(n)));
    const x = whole(scrollX);
    const y = whole(scrollY);
    scrollX %= 1;
    scrollY %= 1;
    if (x || y) send({ kind: "scroll", ...p, dx: x, dy: y });
  };
  const touch = createRemoteTouch(point, behavior, {
    trackpad,
    keyboard: behavior?.onTouchKeyboard,
    send,
    shift,
    move: queueMove,
    flush: flushMove,
    scroll,
  });
  document.addEventListener(
    "pointerlockchange",
    () => {
      const wasLocked = locked;
      locked = document.pointerLockElement === canvas;
      if (wasLocked && !locked) abortReset();
      if (locked) {
        virtual = true;
        behavior?.onCursor?.(cursor);
      }
    },
    options,
  );
  canvas.addEventListener(
    "pointerleave",
    (e) => {
      if (e.pointerType !== "touch" && !e.buttons && !locked) previousMouse = null;
    },
    options,
  );
  canvas.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerType === "touch") return touch.move(e);
      if (!e.isPrimary || touch.active) return;
      if (mousePointer !== null && e.pointerId !== mousePointer) return;
      const p = mousePoint(e);
      if (!p) return;
      // Additional mouse buttons and intermediate releases arrive as pointermove, not down/up.
      if (mousePointer !== null && e.buttons && e.button >= 0 && e.button <= 2) {
        const bit = e.button === 0 ? 1 : e.button === 1 ? 4 : 2;
        const down = (e.buttons & bit) !== 0;
        if (down !== mouseButtons.has(e.button)) return mouseButton(e, p, e.button, down);
      }
      queueMove(p);
    },
    options,
  );
  const beginPointer = (e: PointerEvent) => {
    const isTouch = e.pointerType === "touch";
    if (!isTouch && e.currentTarget !== canvas) return;
    if (mousePointer !== null || (!isTouch && touch.active)) return;
    if (!isTouch && (!e.isPrimary || e.button < 0 || e.button > 2)) return;
    const p = isTouch ? point(e) : mousePoint(e);
    if (!p) return;
    e.preventDefault();
    canvas.focus({ preventScroll: true });
    if (!locked && !capturePointer(canvas, e.pointerId)) return;
    if (isTouch) {
      flushMove();
      previousMouse = null;
      lastClick = undefined;
      if (trackpad) {
        virtual = true;
        behavior?.onCursor?.(cursor);
      } else {
        hideCursor();
        cursor = p;
      }
      touch.down(e, cursor);
      return;
    }
    mousePointer = e.pointerId;
    mouseButton(e, p, e.button, true);
  };
  canvas.addEventListener("pointerdown", beginPointer, options);
  const pad = trackpad && behavior?.trackpadSurface;
  if (pad) {
    pad.addEventListener("pointerdown", beginPointer, options);
    // iOS delivers the release to the original target when there was no move
    // between capture and lift. Both paths consume the same touch exactly once.
    pad.addEventListener("pointerup", touch.up, options);
    pad.addEventListener("pointercancel", abortReset, options);
    // WebKit can synthesize a local click on the pad after a captured drag
    // or long press. That blurs the canvas and hides the virtual pointer.
    pad.addEventListener("mousedown", (event) => event.preventDefault(), options);
  }
  canvas.addEventListener(
    "pointerup",
    (e) => {
      if (e.pointerType === "touch") return touch.up(e);
      if (mousePointer !== e.pointerId) return;
      const p = mousePoint(e);
      if (!p) return abortReset();
      mousePointer = null;
      for (const button of mouseButtons.keys()) mouseButton(e, p, button, false);
    },
    options,
  );
  canvas.addEventListener(
    "lostpointercapture",
    (e) => {
      if (touch.has(e.pointerId) || e.pointerId === mousePointer) abortReset();
    },
    options,
  );
  canvas.addEventListener("pointercancel", abortReset, options);
  canvas.addEventListener("contextmenu", (e) => e.preventDefault(), options);
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const p = behavior?.relativeMouse || locked ? cursor : point(e);
      if (!p) return;
      const factor =
        e.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 40
          : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? canvas.clientHeight
            : 1;
      scroll(p, e.deltaX * factor, e.deltaY * factor);
    },
    { ...options, passive: false },
  );

  const onKeyDown = (e: KeyboardEvent, fromWindow: boolean) => {
    if (handledKeyEvents.has(e)) return;
    const physical = resolveRemoteKeyCode(e);
    const code = behavior?.swapCtrlMeta ? swapCtrlMeta(physical) : physical;
    if (fromWindow) {
      const onCanvas = e.target === canvas || document.activeElement === canvas;
      if (!onCanvas) {
        if (behavior?.captureWindowKeys?.(e) !== true) return;
        canvas.focus({ preventScroll: true });
      }
    }
    handledKeyEvents.add(e);
    const isPaste =
      paste !== undefined &&
      code !== null &&
      (paste.match
        ? paste.match(e)
        : isPasteShortcut(
            {
              code,
              metaKey: behavior?.swapCtrlMeta ? e.ctrlKey : e.metaKey,
              ctrlKey: behavior?.swapCtrlMeta ? e.metaKey : e.ctrlKey,
              altKey: e.altKey,
            },
            paste.os,
          ));
    if (!isPaste || !paste?.native) e.preventDefault();
    e.stopPropagation();
    if (code === "Escape" && e.shiftKey) {
      abortReset();
      escape();
      return;
    }
    if (!code) return;
    flushScroll();
    pressedKeys.add(code);
    if (paste && held === null && !e.repeat && isPaste) {
      const controller = new AbortController();
      pasteAbort = controller;
      const queue: ScreenInput[] = [{ kind: "keydown", code }];
      const current = ++generation;
      held = queue;
      const flush = (result?: unknown) => {
        if (current !== generation) return;
        if (pasteAbort === controller) pasteAbort = null;
        held = null;
        for (const input of queue) {
          const isKey = (input.kind === "keydown" || input.kind === "keyup") && input.code === code;
          if (result !== "skip" || !isKey) deliver(input);
        }
      };
      void paste.before(controller.signal).then(flush, () => flush());
      return;
    }
    send({ kind: "keydown", code });
  };

  const onKeyUp = (e: KeyboardEvent, fromWindow: boolean) => {
    if (handledKeyEvents.has(e)) return;
    const physical = resolveRemoteKeyCode(e);
    const code = behavior?.swapCtrlMeta ? swapCtrlMeta(physical) : physical;
    const releasesMeta = physical === "MetaLeft" || physical === "MetaRight";
    if (fromWindow) {
      const onCanvas = e.target === canvas || document.activeElement === canvas;
      const heldKey = code !== null && pressedKeys.has(code);
      const standaloneMeta = releasesMeta && behavior?.captureWindowKeys?.(e) === true;
      if (!onCanvas && !heldKey && !standaloneMeta) return;
    }
    handledKeyEvents.add(e);
    e.preventDefault();
    e.stopPropagation();
    flushScroll();
    if (code && pressedKeys.delete(code)) send({ kind: "keyup", code });
    // macOS can suppress other key-up events while Command is held.
    if (releasesMeta) deferredReset();
  };

  window.addEventListener("keydown", (e) => onKeyDown(e, true), { ...options, capture: true });
  window.addEventListener("keyup", (e) => onKeyUp(e, true), { ...options, capture: true });
  canvas.addEventListener("keydown", (e) => onKeyDown(e, false), options);
  canvas.addEventListener("keyup", (e) => onKeyUp(e, false), options);
  canvas.addEventListener("blur", abortReset, options);
  window.addEventListener("blur", abortReset, options);
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) abortReset();
    },
    options,
  );
  return () => {
    listeners.abort();
    abortReset();
  };
}
