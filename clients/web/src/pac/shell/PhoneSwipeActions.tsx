import {
  type CSSProperties,
  type ReactNode,
  type TouchEvent,
  useEffect,
  useRef,
  useState,
} from "react";

import { cn } from "~/lib/utils";

import { pacHaptic, usePacCompact } from "./pacPhone";

/** Width of one revealed action. */
const ACTION_PX = 76;

export interface PhoneSwipeAction {
  readonly label: string;
  readonly icon: ReactNode;
  readonly tone?: "neutral" | "accent" | "danger";
  readonly run: (anchor: { readonly x: number; readonly y: number }) => void;
}

/** One row open at a time, as in iOS lists. */
let closeOpenRow: (() => void) | null = null;

/**
 * iOS swipe actions on a list row (Mail, Messages): swiping left slides the row and reveals its
 * actions on the right; a tap elsewhere or a swipe back closes it. Only on a phone.
 */
export function usePhoneSwipeRow(actions: ReadonlyArray<PhoneSwipeAction>) {
  const enabled = usePacCompact() && actions.length > 0;
  const width = actions.length * ACTION_PX;
  const [offset, setOffset] = useState(0);
  // Avoid building buttons and SVGs for every closed row. Keep a revealed tray
  // mounted through the closing animation, including an interrupted gesture.
  const [revealed, setRevealed] = useState(false);
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; y: number; from: number; horizontal: boolean | null } | null>(
    null,
  );
  const open = offset !== 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an open row closes when another one opens or the list is tapped elsewhere
  useEffect(() => {
    if (!open) return;
    const close = () => setOffset(0);
    if (closeOpenRow && closeOpenRow !== close) closeOpenRow();
    closeOpenRow = close;
    const onDown = (event: PointerEvent) => {
      if (!(event.target as Element).closest("[data-pac-swipe-open]")) close();
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      if (closeOpenRow === close) closeOpenRow = null;
    };
  }, [open]);
  const handlers = enabled
    ? {
        onTouchStart: (event: TouchEvent) => {
          const touch = event.touches[0];
          if (!touch || touch.clientX < 28) return;
          start.current = { x: touch.clientX, y: touch.clientY, from: offset, horizontal: null };
        },
        onTouchMove: (event: TouchEvent) => {
          const touch = event.touches[0];
          const begun = start.current;
          if (!touch || !begun) return;
          const dx = touch.clientX - begun.x;
          const dy = touch.clientY - begun.y;
          if (begun.horizontal === null) {
            if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
            begun.horizontal = Math.abs(dx) > Math.abs(dy);
          }
          if (!begun.horizontal) return;
          if (!revealed && begun.from + dx < 0) setRevealed(true);
          setDragging(true);
          setOffset(Math.max(-width - 24, Math.min(0, begun.from + dx)));
        },
        onTouchCancel: () => {
          const begun = start.current;
          start.current = null;
          if (!begun?.horizontal) return;
          setDragging(false);
          setOffset(begun.from);
        },
        onTouchEnd: () => {
          const begun = start.current;
          start.current = null;
          if (!begun?.horizontal) return;
          setDragging(false);
          setOffset((current) => {
            const open = current < -width / 2;
            if (open && begun.from === 0) pacHaptic("light");
            return open ? -width : 0;
          });
        },
        onClickCapture: (event: {
          readonly target: EventTarget;
          preventDefault: () => void;
          stopPropagation: () => void;
        }) => {
          // A tap on a row whose actions show closes them instead of opening the row.
          if (open && !(event.target as Element).closest("[data-pac-swipe-actions]")) {
            event.preventDefault();
            event.stopPropagation();
            setOffset(0);
          }
        },
      }
    : {};
  const style = enabled
    ? ({
        "--pac-swipe": `${offset}px`,
        "--pac-swipe-transition": dragging
          ? "none"
          : "translate 320ms cubic-bezier(0.32, 0.72, 0, 1)",
      } as CSSProperties)
    : undefined;
  const tray =
    enabled && revealed ? (
      <span
        data-pac-swipe-actions=""
        aria-hidden={offset === 0 || undefined}
        className="absolute inset-y-0 right-0 z-10 flex overflow-hidden rounded-r-lg"
        style={{
          width: Math.max(0, -offset),
          transition: dragging ? "none" : "width 320ms cubic-bezier(0.32, 0.72, 0, 1)",
        }}
      >
        {actions.map((action) => (
          <button
            key={action.label}
            type="button"
            tabIndex={offset === 0 ? -1 : 0}
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              setOffset(0);
              action.run({ x: rect.left, y: rect.bottom });
            }}
            className={cn(
              "flex min-w-0 flex-1 flex-col items-center justify-center gap-1 overflow-hidden text-center text-(length:--pac-phone-caption) leading-tight font-medium wrap-anywhere [&>svg]:size-5 [&>svg]:shrink-0",
              action.tone === "danger"
                ? "bg-destructive text-white"
                : action.tone === "accent"
                  ? "bg-(--pac-touch-blue) text-(--pac-touch-canvas)"
                  : "bg-(--pac-touch-quiet) text-(--pac-touch-canvas)",
            )}
          >
            {action.icon}
            {action.label}
          </button>
        ))}
      </span>
    ) : null;
  return {
    enabled,
    open,
    rowProps: {
      ...handlers,
      style,
      "data-pac-swipe": enabled ? "" : undefined,
      "data-pac-swipe-open": open ? "" : undefined,
    },
    tray,
  };
}
