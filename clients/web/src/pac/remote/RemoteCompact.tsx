import type { PacRemoteScreenBridge } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { Maximize2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";

export function useCompactViewer(
  bridge: PacRemoteScreenBridge | null,
  onCompact?: (active: boolean) => void,
) {
  const [opacity, setOpacity] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const owns = useRef(false);
  const setActive = useStableCallback((current: boolean) => onCompact?.(current));
  const change = useStableCallback(async (value: number | null) => {
    if (!bridge?.setCompactWindow || (value === null && !owns.current)) return;
    const current = ++generation.current;
    owns.current = true;
    const accepted = await bridge.setCompactWindow(value).catch(() => false);
    if (generation.current !== current) return;
    setFailed(!accepted);
    if (!accepted) {
      if (opacity === null) owns.current = false;
      return;
    }
    owns.current = value !== null;
    setActive(owns.current);
    setOpacity(value);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native window state must not outlive a session, even with a pending resize
  useEffect(() => {
    const reset = () => {
      generation.current++;
      if (!owns.current) return;
      owns.current = false;
      setActive(false);
      void bridge?.setCompactWindow?.(null).catch(() => false);
    };
    window.addEventListener("pagehide", reset);
    return () => {
      window.removeEventListener("pagehide", reset);
      reset();
    };
  }, [bridge, setActive]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Esc in a floating viewer belongs to the local window
  useEffect(() => {
    if (opacity === null) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      void change(null);
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [opacity, change]);
  return { opacity, failed, change };
}

export function CompactControls({
  opacity,
  change,
}: {
  opacity: number;
  change: (value: number | null) => Promise<void>;
}) {
  const gt = useGT();
  return (
    <div
      data-pac-window-controls=""
      data-pac-native-titlebar=""
      className="absolute inset-x-0 top-0 z-40 flex items-center gap-2 bg-gradient-to-b from-black/85 to-transparent px-3 pt-2 pb-4 text-xs text-white opacity-0 transition-opacity group-hover/compact:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100"
    >
      <label
        data-pac-titlebar-control=""
        className="flex min-w-0 items-center gap-2 rounded-full bg-black/60 px-2.5 py-1.5"
      >
        <span>{gt`Opacity`}</span>
        <input
          className="w-20 min-w-0 accent-white"
          type="range"
          aria-label={gt`Opacity`}
          min="35"
          max="100"
          step="5"
          value={Math.round(opacity * 100)}
          onChange={(e) => void change(Number(e.currentTarget.value) / 100)}
        />
        <span className="tabular-nums">{Math.round(opacity * 100)}%</span>
      </label>
      <button
        type="button"
        data-pac-titlebar-control=""
        className="ml-auto grid size-7 shrink-0 place-items-center rounded-full bg-black/60 hover:bg-black/80"
        aria-label={gt`Restore window`}
        onClick={() => void change(null)}
      >
        <Maximize2Icon className="size-4" />
      </button>
    </div>
  );
}
