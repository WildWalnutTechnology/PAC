import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useLayoutEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";

import type { ScreenInput } from "../connection/remoteScreenSession";
import { PAD_CONTROLS, type PadCursor, type PadLayout } from "./remoteGamepad.logic";
import { STICK, touchPadInput, touchPadLayout } from "./remoteTouchPad.logic";

interface RemoteTouchPadProps {
  readonly deviceId: string;
  readonly active: boolean;
  readonly send: (input: ScreenInput) => void;
  readonly onClose: () => void;
  readonly onCursor?: ((point: PadCursor | null) => void) | undefined;
  readonly layout?: PadLayout | undefined;
}

const corners = [
  "col-start-2 row-start-1",
  "col-start-1 row-start-2",
  "col-start-3 row-start-2",
  "col-start-2 row-start-3",
];

const clusters = [
  { shoulders: [4, 6], diamond: [STICK.up, STICK.left, STICK.right, STICK.down] },
  { shoulders: [7, 5], diamond: [3, 2, 1, 0] },
];

const surface =
  "pointer-events-auto inline-flex touch-none items-center justify-center rounded-full border border-white/30 bg-black/50 font-semibold text-white shadow-sm backdrop-blur-sm focus-visible:outline-2 focus-visible:outline-pac-action aria-pressed:bg-pac-action aria-pressed:text-pac-ink aria-pressed:ring-2 aria-pressed:ring-white aria-pressed:ring-inset disabled:opacity-40";

export function RemoteTouchPad(props: RemoteTouchPadProps) {
  if (!props.active) return null;
  return <TouchControls key={JSON.stringify([props.deviceId, props.layout])} {...props} />;
}

function TouchControls(props: RemoteTouchPadProps) {
  const gt = useGT();
  const send = useStableCallback(props.send);
  const cursor = useStableCallback((point: PadCursor | null) => props.onCursor?.(point));
  const [layout] = useState(() => touchPadLayout(props.deviceId, props.layout));
  const [pressed, setPressed] = useState<ReadonlySet<number>>(() => new Set());
  const thumb = useRef<HTMLSpanElement>(null);
  const showStick = useStableCallback((point: PadCursor | null) => {
    if (thumb.current)
      thumb.current.style.transform = point ? `translate(${point.x * 55}%, ${point.y * 55}%)` : "";
  });
  const [input] = useState(() => touchPadInput(layout, send, cursor, setPressed, showStick));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release held inputs even if the gesture ends outside this overlay
  useLayoutEffect(() => {
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    const release = (event: PointerEvent) => input.release(event.pointerId);
    window.addEventListener("pointerup", release, options);
    window.addEventListener("pointercancel", release, options);
    window.addEventListener("blur", input.reset, { signal: listeners.signal });
    window.addEventListener("pagehide", input.reset, options);
    document.addEventListener("visibilitychange", input.reset, options);
    return () => {
      listeners.abort();
      input.reset();
    };
  }, [input]);

  function aim(event: ReactPointerEvent<HTMLButtonElement>, start = false) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    input.aim(
      event.pointerId,
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      ((event.clientY - rect.top) / rect.height) * 2 - 1,
      start,
    );
  }

  function button(index: number, position?: string) {
    const name = PAD_CONTROLS[index];
    const stick = index >= STICK.up;
    // Keyboard activations have a separate identity from browser pointer IDs.
    const keyId = -index - 1;
    return (
      <button
        key={index}
        type="button"
        className={cn(
          surface,
          position ? "size-[var(--pad-key)]" : "h-[max(28px,var(--pad-key)*0.9)] flex-1 text-xs",
          position,
        )}
        disabled={layout[index] === "None"}
        aria-label={name}
        aria-description={layout[index]}
        aria-pressed={pressed.has(index)}
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (event.button !== 0 || document.hidden || !document.hasFocus()) return;
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // Fall back to releasing on exit when the browser cannot capture a pointer.
          }
          input.press(event.pointerId, index);
        }}
        onPointerMove={(event) => {
          if (!stick) return;
          const rect = event.currentTarget.parentElement?.getBoundingClientRect();
          if (!rect?.width || !rect.height) return;
          input.slide(
            event.pointerId,
            ((event.clientX - rect.left) / rect.width) * 2 - 1,
            ((event.clientY - rect.top) / rect.height) * 2 - 1,
          );
        }}
        onPointerLeave={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId))
            input.release(event.pointerId);
        }}
        onLostPointerCapture={(event) => input.release(event.pointerId)}
        onKeyDown={(event) => {
          if (event.key !== " " && event.key !== "Enter") return;
          event.preventDefault();
          if (!event.repeat && !document.hidden && document.hasFocus()) input.press(keyId, index);
        }}
        onKeyUp={(event) => {
          if (event.key === " " || event.key === "Enter") input.release(keyId);
        }}
        onBlur={() => input.release(keyId)}
      >
        {stick ? name?.slice(1) : name}
      </button>
    );
  }

  return (
    <div
      role="toolbar"
      aria-label={gt`On-screen gamepad`}
      className="pointer-events-none absolute inset-0 flex items-end justify-between text-sm select-none [container-name:handpad] [container-type:size] [--pad-key:clamp(24px,min(12cqw,19cqh),56px)] [--pad-edge:min(3cqw,3cqh,16px)]"
    >
      {clusters.map(({ shoulders, diamond }) => (
        <div key={shoulders[0]} className="m-[var(--pad-edge)] flex flex-col gap-1.5">
          <div className="flex gap-1.5">{shoulders.map((index) => button(index))}</div>
          <div className="grid grid-cols-3 rounded-full bg-black/10">
            {diamond.map((index, slot) => button(index, corners[slot]))}
          </div>
        </div>
      ))}
      <button
        type="button"
        className={cn(
          surface,
          "absolute right-[calc(3*var(--pad-key)+var(--pad-edge)+min(2cqw,16px))] bottom-[var(--pad-edge)] size-[clamp(34px,min(17cqw,32cqh),96px)]",
        )}
        aria-label={gt`Right stick`}
        aria-description={gt`The left stick sends keys. The right stick moves the pointer.`}
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (event.button !== 0 || document.hidden || !document.hasFocus()) return;
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // An uncaptured pointer is released on exit.
          }
          aim(event, true);
        }}
        onPointerMove={(event) => aim(event)}
        onPointerLeave={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId))
            input.release(event.pointerId);
        }}
        onLostPointerCapture={(event) => input.release(event.pointerId)}
        onKeyDown={(event) => {
          const x = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
          const y = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
          if (!x && !y) return;
          event.preventDefault();
          if (!event.repeat && !document.hidden && document.hasFocus()) input.aim(-100, x, y, true);
        }}
        onKeyUp={(event) => {
          if (event.key.startsWith("Arrow")) input.release(-100);
        }}
        onBlur={() => input.release(-100)}
      >
        <span
          ref={thumb}
          className="pointer-events-none grid size-[46%] place-items-center rounded-full border border-white/40 bg-white/20 text-xs"
        >
          R
        </span>
      </button>
      <button
        type="button"
        className={cn(
          surface,
          "absolute left-1/2 size-10 -translate-x-1/2 @max-[656px]/handpad:top-1 @min-[656px]/handpad:bottom-2",
        )}
        aria-label={gt`Close on-screen gamepad`}
        onClick={() => {
          input.reset();
          props.onClose();
        }}
      >
        <XIcon className="size-4" />
      </button>
    </div>
  );
}
