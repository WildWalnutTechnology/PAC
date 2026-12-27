import type { PacScreenCodec, PacScreenQuality } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";

export function ScreenGestureHint({ trackpad, quick }: { trackpad: boolean; quick: boolean }) {
  const gt = useGT();
  if (quick)
    return trackpad
      ? gt`Slide to move the pointer. Tap to click, double-tap and drag to move items. Tap with two fingers to right-click or three for the keyboard. Swipe with two to scroll and pinch to zoom.`
      : gt`Tap to click, drag to move, or hold to right-click. Tap with two fingers to right-click or three for the keyboard. Swipe with two to scroll and pinch to zoom.`;
  return trackpad
    ? gt`Slide to move the pointer. Tap to click. Hold or tap with two fingers to right-click. Swipe with two fingers to scroll.`
    : gt`Tap to click, drag to move, hold to right-click, or scroll with two fingers.`;
}

export interface TouchStream {
  readonly quality: PacScreenQuality;
  readonly codec: PacScreenCodec | null;
  readonly offer2K: boolean;
  readonly choose: (quality: PacScreenQuality) => void;
}

/** A target is a ceiling. Keep it separate from the decoded size and measured frame rate. */
export function ScreenStreamChoices({
  stream,
  resolution,
  fps,
  stalled,
  phone,
}: {
  stream: TouchStream;
  resolution?: string | null | undefined;
  fps?: number | null | undefined;
  stalled?: boolean | undefined;
  phone?: boolean;
}) {
  const gt = useGT();
  const choices = [
    ["auto", gt({ context: "remote screen quality" })`Auto`],
    ["smooth", gt({ context: "remote screen quality" })`Smooth`],
    ["high", stream.offer2K ? "2K · 60" : gt({ context: "remote screen quality" })`High`],
  ] as const;
  const codec = stream.codec === "h264" ? "H.264" : stream.codec === "jpeg" ? "JPEG" : null;
  return (
    <div className="mb-3 min-w-0" data-pac-stream-choices="">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-1 text-xs">
        <span className="font-medium">{gt`Quality`}</span>
        <span className="tabular-nums opacity-75" dir="ltr">
          {[codec, resolution, !stalled && fps != null ? `${fps} fps` : null]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      <div
        role="group"
        aria-label={gt`Quality`}
        data-phone-stream-modes={phone ? "" : undefined}
        data-pac-screen-mode={phone ? undefined : ""}
      >
        {choices.map(([value, label]) => (
          <button
            type="button"
            key={value}
            disabled={stalled}
            aria-pressed={stream.quality === value}
            onClick={() => stream.choose(value)}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
