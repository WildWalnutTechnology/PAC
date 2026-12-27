import type { InstalledApp } from "@t3tools/pac-contracts";
import { MonitorIcon, PaintbrushIcon, XIcon } from "lucide-react";
import { useGT } from "gt-react";
import type { ReactNode } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { ConnectionReadoutView } from "./ConnectionReadout";
import { DESKTOP_TAB, type ConnectionReadout, type DesktopTab } from "./desktop.logic";
import { DesktopGlyph, useEntryTitle } from "./glyphs";

export function DesktopHeader(props: {
  readonly tabs: ReadonlyArray<DesktopTab>;
  readonly apps: ReadonlyArray<InstalledApp> | undefined;
  readonly active: string;
  readonly online: boolean;
  readonly accented: boolean;
  readonly readout: ConnectionReadout;
  readonly personalizationOpen?: boolean;
  readonly onSelect?: (tab: string) => void;
  readonly onClose?: (tab: DesktopTab) => void;
  readonly onPersonalize?: () => void;
}) {
  const gt = useGT();
  const entryTitle = useEntryTitle();
  return (
    <header className="relative z-10 flex h-12 shrink-0 items-end justify-between gap-4 border-b border-foreground/6 bg-background/80 pr-6 pl-3 pointer-coarse:h-14">
      <div
        role="tablist"
        aria-label={gt`Open windows`}
        className="flex min-w-0 items-end gap-0.5 overflow-x-auto"
      >
        <TabButton
          selected={props.active === DESKTOP_TAB}
          onSelect={() => props.onSelect?.(DESKTOP_TAB)}
          icon={<MonitorIcon aria-hidden size={16} />}
          title={gt({ context: "PAC section name: the app desktop" })`Desktop`}
          trailing={
            <span
              aria-hidden
              className={cn(
                "size-1.5 rounded-full",
                props.online ? "bg-success" : "bg-muted-foreground",
              )}
            />
          }
          fixed
          accented={props.accented}
        />
        {props.tabs.map((tab) => (
          <TabButton
            key={tab.id}
            selected={props.active === tab.id}
            onSelect={() => props.onSelect?.(tab.id)}
            icon={
              <DesktopGlyph
                kind={tab.kind}
                appId={tab.appId}
                icon={props.apps?.find((app) => app.id === tab.appId)?.icon}
                size={16}
                artworkSize={24}
              />
            }
            title={
              tab.kind === "app" || (tab.kind === "computer" && tab.target)
                ? tab.title
                : entryTitle(tab.kind, null)
            }
            onClose={() => props.onClose?.(tab)}
            accented={props.accented}
          />
        ))}
      </div>
      <div className="flex h-12 items-center gap-2">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={gt`Desktop Settings`}
                aria-pressed={props.personalizationOpen}
                className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/6 hover:text-foreground aria-pressed:text-(--pac-accent)"
                onClick={props.onPersonalize}
              />
            }
          >
            <PaintbrushIcon size={16} />
          </TooltipTrigger>
          <TooltipPopup side="bottom">{gt`Desktop Settings`}</TooltipPopup>
        </Tooltip>
        <ConnectionReadoutView readout={props.readout} />
      </div>
    </header>
  );
}

function TabButton(props: {
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly icon: ReactNode;
  readonly title: string;
  readonly trailing?: ReactNode;
  readonly onClose?: () => void;
  /** The 桌面 tab: sized to its label, no close button. */
  readonly fixed?: boolean;
  /** Marks the selected tab with the desktop's accent colour. */
  readonly accented?: boolean;
}) {
  const gt = useGT();
  return (
    <div
      className={cn(
        "relative flex h-[38px] shrink-0 touch-manipulation items-center gap-2 rounded-t-lg border-x border-t text-sm text-foreground select-none pointer-coarse:h-12 [&>button]:backdrop-filter-none!",
        props.fixed ? "pr-3.5 pl-3" : "w-[156px] pr-2 pl-3",
        props.selected
          ? "border-foreground/6 bg-card"
          : "border-transparent hover:bg-foreground/4 has-[>[role=tab]:active]:bg-foreground/8",
      )}
    >
      {props.selected && props.accented ? (
        <span
          aria-hidden
          className="absolute inset-x-3 -top-px h-0.5 rounded-full bg-(--pac-accent)"
        />
      ) : null}
      <button
        type="button"
        role="tab"
        aria-selected={props.selected}
        onClick={props.onSelect}
        onAuxClick={(event) => {
          if (event.button === 1 && props.onClose) props.onClose();
        }}
        className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-t-md outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {props.icon}
        <span className={cn("truncate", props.selected && props.fixed && "font-medium")}>
          {props.title}
        </span>
        {props.trailing}
      </button>
      {props.onClose ? (
        <button
          type="button"
          aria-label={gt`Close ${{ name: props.title }}`}
          onClick={props.onClose}
          className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <XIcon size={14} />
        </button>
      ) : null}
    </div>
  );
}
