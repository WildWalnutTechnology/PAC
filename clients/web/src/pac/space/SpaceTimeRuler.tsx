import { msg, useGT, useLocale, useMessages } from "gt-react";
import { CalendarDaysIcon, RotateCcwIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useNowMinute } from "~/hooks/useNowMinute";
import { observeResize } from "~/lib/observeResize";
import { useClientSettings } from "~/hooks/useSettings";
import { formatFullTimestamp } from "~/timestampFormat";
import "./spaceWorkClock.css";

interface RulerProps {
  readonly showCurrent: boolean;
  readonly decisions?: ReadonlyMap<number, { session?: string }>;
  readonly captions: ReadonlyMap<number, string>;
  readonly moments: readonly number[];
  readonly at: number | null;
  readonly onChange: (at: number | null) => void;
}

export function SpaceTimeRuler({
  moments,
  at,
  onChange,
  captions,
  decisions,
  showCurrent,
}: RulerProps) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const format = useClientSettings((settings) => settings.timestampFormat);
  const track = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(0);
  const [dragging, setDragging] = useState(false);
  const last = Math.max(0, moments.length - 1);
  const committed =
    at === null
      ? last
      : Math.max(
          0,
          moments.findLastIndex((t) => t <= at),
        );
  const pitch = Math.max(56, Math.min(92, Math.round(size / 9)));
  const count = Math.max(1, Math.min(last, Math.floor(size / pitch)));
  const gesture = useRef<{ index: number; x: number; moved: boolean } | null>(null);
  const reel = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const index = Math.min(last, preview ?? committed);
  const clamp = (i: number) => Math.min(last, Math.max(0, i));
  const current = gt`Current`;
  const year = new Date(useNowMinute() + ":00Z").getFullYear();

  const step = (i: number) => {
    if (last === 0) return;
    const next = i >= last ? null : moments[clamp(i)]!;
    if (next !== at) onChange(next);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- match the width of the timeline when the window or its panels resize.
  useLayoutEffect(() => {
    const element = track.current;
    if (!element) return;
    function measure() {
      setSize(element?.clientWidth ?? 0);
    }
    measure();
    return observeResize(element, measure);
  }, []);
  // Only translate the reel between ticks. Crossing a tick updates the local
  // time and accessible value. The full project subscribes to settled stops.
  const wheel = useRef<{ position: number; timer: number } | null>(null);
  function previewPosition(position: number) {
    const raw = clamp(position);
    reel.current?.style.setProperty("--scrub", "translate3d(" + -raw * pitch + "px,0,0)");
    setPreview(Math.round(raw));
    return raw;
  }
  function resetPreview() {
    if (wheel.current) window.clearTimeout(wheel.current.timer);
    wheel.current = null;
    gesture.current = null;
    reel.current?.style.removeProperty("--scrub");
    setPreview(null);
    setDragging(false);
  }
  const moveByWheel = useEffectEvent((delta: number) => {
    if (gesture.current || !delta) return;
    if (wheel.current) window.clearTimeout(wheel.current.timer);
    const position = previewPosition((wheel.current?.position ?? index) - delta / pitch);
    wheel.current = {
      position,
      timer: window.setTimeout(() => {
        resetPreview();
        step(Math.round(position));
      }, 100),
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a non-passive native listener confines wheel scrubbing to the ruler.
  useEffect(() => {
    const element = track.current;
    if (!element) return;
    const scroll = (event: WheelEvent) => {
      if (element.getAttribute("aria-disabled") === "true" || event.ctrlKey || event.metaKey)
        return;
      event.preventDefault();
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? -event.deltaX : event.deltaY;
      moveByWheel(delta * (event.deltaMode === 0 ? 1 : 40));
    };
    element.addEventListener("wheel", scroll, { passive: false });
    return () => {
      element.removeEventListener("wheel", scroll);
      if (wheel.current) window.clearTimeout(wheel.current.timer);
    };
  }, []);
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!last) return;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowLeft":
        step(index - 1);
        break;
      case "ArrowUp":
      case "ArrowRight":
        step(index + 1);
        break;
      case "PageUp":
        step(index + count);
        break;
      case "PageDown":
        step(index - count);
        break;
      case "Home":
        step(0);
        break;
      case "Escape":
        if (gesture.current || wheel.current) break;
        onChange(null);
        break;
      case "End":
        onChange(null);
        break;
      default:
        return;
    }
    resetPreview();
    event.preventDefault();
  }
  const selected = moments[index];
  const radius = Math.ceil(size / pitch / 2) + 2;
  const tickDate = new Intl.DateTimeFormat(locale, {
    month: "2-digit",
    day: "2-digit",
  });
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const fullDate = new Intl.DateTimeFormat(locale, {
    ...(selected !== undefined && new Date(selected).getFullYear() !== year && { year: "numeric" }),
    month: "short",
    day: "numeric",
  });
  const indexAtX = (x: number) => {
    const box = track.current!.getBoundingClientRect();
    return clamp(index + Math.round((x - box.left - box.width / 2) / pitch));
  };
  function drag(x: number) {
    const start = gesture.current;
    if (!start || (!start.moved && Math.abs(x - start.x) < 4)) return;
    start.moved = true;
    return Math.round(previewPosition(start.index - (x - start.x) / pitch));
  }
  return (
    <div data-work-clock="" data-dragging={dragging || preview !== null || undefined}>
      {(showCurrent || at !== null) && (
        <button
          type="button"
          data-clock-return=""
          disabled={at === null}
          aria-label={at === null ? current : m(msg("Jump to latest"))}
          onClick={() => {
            resetPreview();
            onChange(null);
            track.current?.focus({ preventScroll: true });
          }}
        >
          {at === null ? <CalendarDaysIcon size={15} /> : <RotateCcwIcon size={15} />}
          <span>{at === null ? current : m(msg("Jump to latest"))}</span>
        </button>
      )}
      <div
        ref={track}
        className="col-start-2"
        role="slider"
        tabIndex={0}
        data-clock-track=""
        aria-label={gt`Work timeline`}
        aria-orientation="horizontal"
        aria-disabled={!last}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={index}
        aria-valuetext={
          selected === undefined
            ? gt`No dated work records yet.`
            : [
                index === last && current,
                formatFullTimestamp(new Date(selected).toISOString(), format),
                captions.get(selected),
              ]
                .filter(Boolean)
                .join(" · ")
        }
        onKeyDown={keyDown}
        onPointerDown={(e) => {
          if (!last || !e.isPrimary || e.button !== 0) return;
          e.preventDefault();
          e.currentTarget.focus({ preventScroll: true });
          e.currentTarget.setPointerCapture(e.pointerId);
          if (wheel.current) {
            window.clearTimeout(wheel.current.timer);
            wheel.current = null;
          }
          gesture.current = { index, x: e.clientX, moved: false };
          setDragging(true);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) drag(e.clientX);
        }}
        onPointerUp={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          if (!gesture.current) return;
          const next = drag(e.clientX) ?? indexAtX(e.clientX);
          resetPreview();
          e.currentTarget.releasePointerCapture(e.pointerId);
          step(next);
        }}
        onPointerCancel={resetPreview}
        onLostPointerCapture={() => {
          if (gesture.current) resetPreview();
        }}
      >
        <div data-clock-lens="" aria-hidden />
        <div
          ref={reel}
          data-clock-reel=""
          aria-hidden
          style={{
            width: pitch,
            transform: "var(--scrub, translate3d(" + -committed * pitch + "px,0,0))",
          }}
        >
          {Array.from({ length: 2 * radius + 1 }, (_, j) => {
            const i = index + j - radius;
            const moment = moments[i];
            return (
              <div
                key={i}
                data-clock-stop=""
                data-clock-session={
                  moment !== undefined ? decisions?.get(moment)?.session : undefined
                }
                data-selected={i === index || undefined}
                data-empty={moment === undefined || undefined}
                style={{ left: i * 100 + "%", width: "100%" }}
              >
                <span>{moment !== undefined && tickDate.format(moment)}</span>
                <div data-clock-marks="">
                  <i />
                  <i />
                  <i />
                  <i />
                  <i />
                </div>
                <span>{moment !== undefined && clock.format(moment)}</span>
              </div>
            );
          })}
        </div>
        <div data-clock-needle="" aria-hidden />
      </div>
      <div data-clock-reading="" aria-hidden>
        <strong>{selected === undefined ? "--:--" : clock.format(selected)}</strong>
        {selected !== undefined && <span>{fullDate.format(selected)}</span>}
      </div>
    </div>
  );
}
