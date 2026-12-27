import { useGT } from "gt-react";
import { Maximize2Icon, PanelsLeftRightIcon, ScanIcon, Undo2Icon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import {
  Popover,
  PopoverClose,
  PopoverCreateHandle,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "~/components/ui/popover";
import { usePaperTouch } from "../shell/pacPhone";

import {
  desktopSlotArea,
  WINDOW_ARRANGEMENTS,
  WINDOW_SLOTS,
  type DesktopWindowPlacement,
  type WindowArrangement,
} from "./desktopPlacement";

export const windowControlClass =
  "grid size-8 shrink-0 place-items-center rounded-full text-pac-muted transition-colors hover:text-pac-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-pac-focus pointer-coarse:size-11";

export function DesktopWindowLayoutMenu(props: {
  placement: DesktopWindowPlacement;
  visibleCount: number;
  onPlace: (placement: DesktopWindowPlacement) => void;
  onArrange: (arrangement: WindowArrangement) => void;
  onCenter: () => void;
  onFullscreen: (() => void) | undefined;
}) {
  const gt = useGT();
  const touch = usePaperTouch();
  const [menu] = useState(() => PopoverCreateHandle());
  const pressed = useRef(false);
  const maximized = props.placement === "maximized";
  const toggleFill = () => props.onPlace(maximized ? null : "maximized");
  const fillLabel = maximized ? gt`Restore panel size` : gt`Fill desktop`;
  const slots = {
    left: gt`Tile window left`,
    right: gt`Tile window right`,
    top: gt`Tile window at the top`,
    bottom: gt`Tile window at the bottom`,
    "top-left": gt`Tile window at the top left`,
    "top-right": gt`Tile window at the top right`,
    "bottom-left": gt`Tile window at the bottom left`,
    "bottom-right": gt`Tile window at the bottom right`,
  };
  const arrangements = {
    columns: gt`Arrange side by side`,
    rows: gt`Arrange top and bottom`,
    three: gt`Arrange three windows`,
    quarters: gt`Arrange four windows`,
  };
  return (
    <Popover
      handle={menu}
      onOpenChange={(open, details) => {
        // A pending hover can fire while the separate window is still loading.
        if (open && details.reason === "trigger-hover" && pressed.current) details.cancel();
      }}
    >
      {touch && (
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={gt`Window layout`}
              data-pac-touch-layout=""
              className={windowControlClass}
            >
              <PanelsLeftRightIcon size={16} />
            </button>
          }
        />
      )}
      <PopoverTrigger
        openOnHover={!touch}
        delay={300}
        closeDelay={180}
        onPointerEnter={() => {
          pressed.current = false;
        }}
        onClick={(event) => {
          event.preventBaseUIHandler();
          pressed.current = true;
          menu.close();
          (props.onFullscreen ?? toggleFill)();
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          menu.open(event.currentTarget.id);
        }}
        render={
          <button
            type="button"
            aria-label={props.onFullscreen ? gt`Full screen` : fillLabel}
            aria-description={gt`Window layout`}
            aria-keyshortcuts="ArrowDown"
            data-pac-window-action="zoom"
            data-pac-window-control=""
            className={windowControlClass}
          >
            <Maximize2Icon size={14} />
          </button>
        }
      />
      <PopoverPopup
        data-pac-window-layout=""
        align="start"
        padding="compact"
        width={touch ? "md" : "sm"}
        touchBackdrop={touch}
        render={(attributes, state) => (
          <div {...attributes} inert={!state.open} aria-hidden={state.open ? undefined : true} />
        )}
      >
        <div className="flex flex-col gap-2">
          <div className="px-1 py-1.5">
            <PopoverTitle>{gt`Window layout`}</PopoverTitle>
          </div>
          <LayoutSection title={gt`Move & resize`}>
            {WINDOW_SLOTS.map((slot) => (
              <LayoutOption
                key={slot}
                label={slots[slot]}
                selected={props.placement === slot}
                onClick={() => props.onPlace(props.placement === slot ? null : slot)}
              >
                <LayoutGlyph slots={[slot]} />
              </LayoutOption>
            ))}
          </LayoutSection>
          <LayoutSection title={gt`Fill & arrange`} columns={5}>
            <LayoutOption label={gt`Fill desktop`} selected={maximized} onClick={toggleFill}>
              <LayoutGlyph slots={["maximized"]} />
            </LayoutOption>
            {(Object.keys(WINDOW_ARRANGEMENTS) as WindowArrangement[]).map((arrangement) => {
              const areas = WINDOW_ARRANGEMENTS[arrangement];
              return (
                <LayoutOption
                  key={arrangement}
                  label={arrangements[arrangement]}
                  disabled={props.visibleCount < areas.length}
                  onClick={() => props.onArrange(arrangement)}
                >
                  <LayoutGlyph slots={areas} />
                </LayoutOption>
              );
            })}
          </LayoutSection>
          <div className="flex flex-col border-t border-border pt-1">
            <LayoutCommand onClick={props.onCenter} icon={<ScanIcon size={15} />}>
              {gt`Center window`}
            </LayoutCommand>
            {props.placement && (
              <LayoutCommand onClick={() => props.onPlace(null)} icon={<Undo2Icon size={15} />}>
                {gt`Restore panel size`}
              </LayoutCommand>
            )}
            {props.onFullscreen && (
              <LayoutCommand onClick={props.onFullscreen} icon={<Maximize2Icon size={15} />}>
                {gt`Full screen`}
              </LayoutCommand>
            )}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function LayoutSection(props: { title: string; children: ReactNode; columns?: 4 | 5 }) {
  return (
    <section aria-label={props.title} className="flex flex-col gap-1 border-t border-border pt-2">
      <p className="px-1 text-xs font-medium text-pac-muted">{props.title}</p>
      <div className={props.columns === 5 ? "grid grid-cols-5" : "grid grid-cols-4"}>
        {props.children}
      </div>
    </section>
  );
}

function LayoutOption(props: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  selected?: boolean;
  disabled?: boolean;
}) {
  return (
    <PopoverClose
      aria-label={props.label}
      aria-pressed={props.selected}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
      render={
        <button
          type="button"
          className="grid h-9 place-items-center rounded-lg text-pac-muted hover:bg-foreground/8 hover:text-pac-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-pac-focus aria-pressed:bg-foreground/10 aria-pressed:text-pac-fg disabled:opacity-40 pointer-coarse:h-11"
        />
      }
    >
      {props.children}
    </PopoverClose>
  );
}

function LayoutCommand(props: { onClick: () => void; icon: ReactNode; children: ReactNode }) {
  return (
    <PopoverClose
      onClick={props.onClick}
      render={
        <button
          type="button"
          className="flex min-h-9 items-center gap-2 rounded-lg px-2 text-left text-pac-sm/4.5 hover:bg-foreground/8 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-pac-focus pointer-coarse:min-h-11"
        />
      }
    >
      {props.icon}
      {props.children}
    </PopoverClose>
  );
}

function LayoutGlyph(props: { slots: readonly NonNullable<DesktopWindowPlacement>[] }) {
  return (
    <span aria-hidden className="relative block h-4.5 w-6 rounded-sm border border-current p-0.5">
      <span className="relative block size-full">
        {props.slots.map((slot) => (
          <span
            key={slot}
            className="absolute rounded-xs border border-transparent bg-current bg-clip-padding"
            style={desktopSlotArea(slot)}
          />
        ))}
      </span>
    </span>
  );
}
