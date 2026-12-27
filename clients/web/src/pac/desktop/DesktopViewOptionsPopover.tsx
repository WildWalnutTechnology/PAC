import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect, useId } from "react";

import { Switch } from "~/components/ui/switch";
import { Segmented } from "../settings/ui";
import {
  DESKTOP_GRID_STEPS,
  DESKTOP_ICON_ORDERS,
  DESKTOP_TEXT_SIZES,
  ICON_SIZES,
  type DesktopAppearance,
  type DesktopGridStep,
  type DesktopIconOrder,
  type DesktopLabelPosition,
  type DesktopTextSize,
  type IconSize,
} from "./appearance.logic";
import { updateAppearance } from "./appearanceStore";

export function DesktopViewOptionsPopover(props: {
  readonly computerKey: string;
  readonly appearance: DesktopAppearance;
  readonly depth: number;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const titleId = useId();
  const { appearance, computerKey: key, onClose } = props;
  const set = (change: Partial<DesktopAppearance>) =>
    updateAppearance(key, (current) => ({ ...current, ...change }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape or Command+J toggles the non-modal View Options inspector
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const sizeLabels: Record<IconSize, string> = {
    small: gt({ context: "desktop icon size" })`Small`,
    medium: gt({ context: "desktop icon size" })`Medium`,
    large: gt({ context: "desktop icon size" })`Large`,
  };

  const spacingLabels: Record<DesktopGridStep, string> = {
    8: gt({ context: "desktop grid spacing" })`Compact`,
    16: gt({ context: "desktop grid spacing" })`Normal`,
    32: gt({ context: "desktop grid spacing" })`Wide`,
  };

  const sortLabels: Record<DesktopIconOrder, string> = {
    none: gt({ context: "desktop sort by" })`None`,
    snap: gt`Snap to Grid`,
    name: gt`Name`,
    kind: gt`Kind`,
  };

  return (
    <aside
      role="dialog"
      aria-labelledby={titleId}
      data-pac-view-options=""
      style={{ zIndex: props.depth }}
      className="dropdown-glass absolute top-10 right-4 z-40 flex w-76 max-w-[calc(100%-24px)] flex-col gap-3 rounded-2xl border border-input bg-popover/92 p-4 text-popover-foreground shadow-xl backdrop-blur-xl dark:shadow-none"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <header className="flex items-center justify-between gap-2 border-b border-foreground/8 pb-2.5">
        <h2 id={titleId} className="text-sm font-semibold text-foreground">
          {gt`Desktop view options`}
        </h2>
        <button
          type="button"
          aria-label={gt({ context: "button, closes the panel" })`Close`}
          onClick={onClose}
          className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/8 hover:text-foreground"
        >
          <XIcon size={14} />
        </button>
      </header>

      <div className="flex flex-col gap-3 text-xs">
        <label className="flex items-center justify-between gap-3">
          <span className="font-medium text-foreground">{gt`Sort By`}</span>
          <select
            aria-label={gt`Sort By`}
            value={appearance.iconOrder}
            onChange={(event) => set({ iconOrder: event.target.value as DesktopIconOrder })}
            className="h-7 rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {DESKTOP_ICON_ORDERS.map((order) => (
              <option key={order} value={order}>
                {sortLabels[order]}
              </option>
            ))}
          </select>
        </label>

        <div className="h-px bg-foreground/8" />

        <div className="flex flex-col gap-1.5">
          <span className="font-medium text-foreground">{gt`Icon size`}</span>
          <Segmented
            label={gt`Icon size`}
            value={appearance.iconSize}
            options={ICON_SIZES.map((size) => ({ value: size, label: sizeLabels[size] }))}
            onChange={(iconSize) => set({ iconSize })}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="font-medium text-foreground">{gt`Grid spacing`}</span>
          <Segmented
            label={gt`Grid spacing`}
            value={String(appearance.gridStep)}
            options={DESKTOP_GRID_STEPS.map((step) => ({
              value: String(step),
              label: spacingLabels[step],
            }))}
            onChange={(raw) => {
              const gridStep = DESKTOP_GRID_STEPS.find((s) => String(s) === raw);
              if (gridStep) set({ gridStep });
            }}
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <span className="font-medium text-foreground">{gt`Text size`}</span>
          <Segmented
            label={gt`Text size`}
            value={String(appearance.textSize)}
            options={DESKTOP_TEXT_SIZES.map((pt) => ({
              value: String(pt),
              label: `${pt}`,
            }))}
            onChange={(raw) => {
              const textSize = DESKTOP_TEXT_SIZES.find((pt) => String(pt) === raw);
              if (textSize) set({ textSize: textSize as DesktopTextSize });
            }}
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <span className="font-medium text-foreground">{gt`Label position`}</span>
          <Segmented
            label={gt`Label position`}
            value={appearance.labelPosition}
            options={[
              {
                value: "bottom" as DesktopLabelPosition,
                label: gt({ context: "label position" })`Bottom`,
              },
              {
                value: "right" as DesktopLabelPosition,
                label: gt({ context: "label position" })`Right`,
              },
            ]}
            onChange={(labelPosition) => set({ labelPosition })}
          />
        </div>

        <div className="h-px bg-foreground/8" />

        <div className="flex items-center justify-between gap-3">
          <span className="font-medium text-foreground">
            {gt({ context: "desktop icon names" })`Show names`}
          </span>
          <Switch
            size="pac"
            checked={appearance.showLabels}
            onCheckedChange={(showLabels) => set({ showLabels })}
            aria-label={gt({ context: "desktop icon names" })`Show names`}
          />
        </div>
      </div>
    </aside>
  );
}
