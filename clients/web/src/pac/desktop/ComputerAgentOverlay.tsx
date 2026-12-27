import type { ComputerEvent } from "@t3tools/pac-contracts";
import { type Ref, useEffect, useImperativeHandle, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import "./computerAgentOverlay.css";

export type ComputerPointer = Extract<ComputerEvent, { type: "pointer" }>;

// Both video and noVNC center their canvas. Match its painted size, excluding letterboxing.
function followPicture(layer: HTMLDivElement) {
  const picture = layer.parentElement?.querySelector("canvas");
  if (!picture) return;
  return observeResize(picture, ([entry]) => {
    if (!entry) return;
    layer.style.width = `${entry.contentRect.width}px`;
    layer.style.height = `${entry.contentRect.height}px`;
  });
}

export function ComputerAgentOverlay(props: {
  readonly showPointer: Ref<(point: ComputerPointer) => void>;
  readonly working: boolean;
  /** View-only video already has the X11 cursor composited into its frames. */
  readonly embeddedCursor: boolean;
}) {
  const [point, setPoint] = useState<ComputerPointer | null>(null);
  // Keep drag updates local to the picture, away from the task panel and media session.
  useImperativeHandle(
    props.showPointer,
    () => (next) => {
      if (
        Number.isFinite(next.x) &&
        Number.isFinite(next.y) &&
        next.x >= 0 &&
        next.x < 1 &&
        next.y >= 0 &&
        next.y < 1
      )
        setPoint(next);
    },
    [],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expire the last live input even if no more events arrive
  useEffect(() => {
    if (!point) return;
    const timer = window.setTimeout(() => setPoint(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [point]);

  if (!props.working && !point) return null;
  return (
    <div
      ref={followPicture}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 m-auto size-0 overflow-hidden [container-type:size]"
      data-pac-computer-aura=""
    >
      <div data-pac-computer-halo="" />
      {point && (
        <div
          data-pac-computer-cursor={props.embeddedCursor ? "ring" : "arrow"}
          className="absolute motion-safe:transition-[left,top] motion-safe:duration-75"
          style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
        >
          {!props.embeddedCursor && (
            <svg
              width="22"
              height="22"
              viewBox="0 0 22 22"
              style={{
                scale: `${point.x > 0.95 ? -1 : 1} ${point.y > 0.95 ? -1 : 1}`,
              }}
            >
              <path
                d="M2.5 2L17 10.6L10.3 12.2L7.3 18.8L2.5 2Z"
                fill="var(--color-pac-computer-violet)"
                stroke="var(--color-white)"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </div>
      )}
    </div>
  );
}
