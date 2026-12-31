import { PAC_ENERGY_IDLE_MS, type PacEnergyMode } from "@t3tools/pac-contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, LeafIcon, ZapIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import type { PacApi } from "../api";
import { OptimizationResult, useSystemOptimization } from "../desktop/SystemOptimization";
import { useDocumentVisible } from "../useDocumentVisible";
import { activityFeed } from "./activityFeed";

/** Orange only ever means that the performance mode is on. */
export const PERFORMANCE_MARK = "fill-current text-pac-boost";

export function EnergyControls({
  api,
  mode,
  saving,
  idleSleepMs,
  expanded = false,
}: {
  readonly api: PacApi;
  readonly mode: PacEnergyMode;
  readonly saving: boolean;
  readonly expanded?: boolean;
  readonly idleSleepMs: number | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const feed = activityFeed(api);
  const [failed, setFailed] = useState(false);
  const visible = useDocumentVisible();
  const optimization = useSystemOptimization({
    api,
    active: visible,
    disabled: saving,
    onChanged: feed.refresh,
  });
  const descriptions = {
    eco: gt`Keeps every app responsive. Heavy Agent tasks may take longer.`,
    performance: gt`Agents get CPU and memory first. Other apps may slow down.`,
  };
  const idleMs = idleSleepMs ?? PAC_ENERGY_IDLE_MS[mode];
  const duration =
    idleMs % 60_000 === 0 ? gt`${{ minutes: idleMs / 60_000 }}m` : formatDuration(idleMs, messages);
  const select = (next: PacEnergyMode) => {
    if (next === mode) return;
    setFailed(false);
    void feed.setEnergyMode(next).catch(() => setFailed(true));
  };
  const cleanup = !optimization.old && (
    <div className="max-w-full">
      <Button
        size={expanded ? "sm-multiline" : "xs-multiline"}
        variant={expanded ? "outline" : "ghost-muted"}
        className={expanded ? undefined : "-mr-2"}
        disabled={optimization.disabled}
        aria-busy={!!optimization.running}
        onClick={() => void optimization.start("performance")}
      >
        {optimization.running && <Spinner size="sm" />}
        <span aria-live="polite" className={expanded ? undefined : "font-normal"}>
          {optimization.running ? optimization.phase : gt`Stop idle tasks`}
        </span>
      </Button>
    </div>
  );
  return (
    <div className={expanded ? "flex flex-col gap-3" : "flex flex-col gap-2 px-4 pt-3 pb-3"}>
      {expanded ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold">{gt`Power mode`}</h2>
            {cleanup}
          </div>
          <div
            role="group"
            aria-label={gt`Power mode`}
            className="grid gap-3 @md/window:grid-cols-2"
          >
            {(["eco", "performance"] as const).map((key) => {
              const selected = mode === key;
              const Icon = key === "eco" ? LeafIcon : ZapIcon;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={selected}
                  disabled={saving || !!optimization.running}
                  onClick={() => select(key)}
                  className={cn(
                    "flex flex-col rounded-pac-card p-4 text-left outline-none ring-1 ring-inset transition-[background-color,box-shadow] focus-visible:ring-2 focus-visible:ring-pac-focus motion-reduce:transition-none",
                    selected
                      ? "bg-foreground/[0.035] ring-foreground"
                      : "ring-foreground/12 hover:bg-foreground/[0.035]",
                  )}
                >
                  <span className="flex items-center gap-2">
                    <Icon
                      aria-hidden
                      size={18}
                      className={cn(
                        "shrink-0",
                        !selected && "text-muted-foreground",
                        selected && key === "performance" && PERFORMANCE_MARK,
                      )}
                    />
                    <span className="flex-1 text-sm font-semibold">
                      {key === "eco" ? gt`Balanced mode` : gt`Performance mode`}
                    </span>
                    <span
                      aria-hidden
                      className={cn(
                        "grid size-4.5 shrink-0 place-items-center rounded-full",
                        selected
                          ? "bg-foreground text-background"
                          : "ring-1 ring-inset ring-foreground/20",
                      )}
                    >
                      {selected && <CheckIcon size={12} strokeWidth={3} />}
                    </span>
                  </span>
                  <span className="mt-2 text-pac-sm leading-5 text-muted-foreground">
                    {descriptions[key]}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <>
          <div className="flex min-h-6 items-center justify-between gap-2">
            <h3 className="text-xs text-muted-foreground">{gt`Power mode`}</h3>
            {cleanup}
          </div>
          <ToggleGroup
            aria-label={gt`Power mode`}
            className="grid w-full grid-cols-2"
            value={[mode]}
            disabled={saving || !!optimization.running}
            onValueChange={([next]) => {
              if (next === "eco" || next === "performance") select(next);
            }}
          >
            <ToggleGroupItem value="eco" className="h-auto min-h-8">
              <LeafIcon aria-hidden className="size-3.5" />
              <span className="min-w-0 text-pac-sm leading-tight whitespace-normal">{gt`Balanced mode`}</span>
            </ToggleGroupItem>
            <ToggleGroupItem value="performance" className="h-auto min-h-8">
              <ZapIcon
                aria-hidden
                className={cn("size-3.5", mode === "performance" && PERFORMANCE_MARK)}
              />
              <span className="min-w-0 text-pac-sm leading-tight whitespace-normal">{gt`Performance mode`}</span>
            </ToggleGroupItem>
          </ToggleGroup>
        </>
      )}
      <p className="text-xs leading-4.5 text-muted-foreground">
        {!expanded && <span className="block">{descriptions[mode]}</span>}
        {idleMs
          ? gt`Idle Agent computers can sleep after ${{ duration }}.`
          : gt`Auto-sleep is off.`}
      </p>
      {failed && (
        <p role="alert" className="text-xs text-pac-warn-text">{gt`Could not save changes`}</p>
      )}
      {optimization.notice}
      {optimization.result?.mode === "performance" && (
        <OptimizationResult operation={optimization.result} />
      )}
    </div>
  );
}
