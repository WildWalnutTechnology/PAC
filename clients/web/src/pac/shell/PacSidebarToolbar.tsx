import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";

import { useMobileSidebarSheetMounted } from "~/components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { navigateHistory, useCanNavigateHistory } from "~/navigationHistory";

import { PacMorphIcon } from "../PacMorphIcon";
import { BackIcon, ForwardIcon, SearchIcon } from "./icons";
import { usePacCompact } from "./pacPhone";

export function ToolbarButton(props: {
  readonly pressed?: boolean;
  readonly label: string;
  /** Shown after the label in the tooltip only. */
  readonly shortcut?: string | null;
  readonly disabled?: boolean;
  readonly onClick?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={props.label}
            aria-pressed={props.pressed}
            disabled={props.disabled}
            className="grid size-8 shrink-0 place-items-center rounded-full text-sidebar-muted-foreground outline-none enabled:hover:bg-sidebar-row-hover enabled:hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus disabled:opacity-40 pointer-coarse:size-11"
            onClick={props.onClick}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        {props.label}
        {props.shortcut ? ` (${props.shortcut})` : null}
      </TooltipPopup>
    </Tooltip>
  );
}

export function PacHistoryButtons() {
  const gt = useGT();
  const canGoBack = useCanNavigateHistory("back");
  const canGoForward = useCanNavigateHistory("forward");
  return (
    <PacNavigationButtons
      backLabel={gt`Go back`}
      forwardLabel={gt`Go forward`}
      back={canGoBack ? () => navigateHistory("back") : null}
      forward={canGoForward ? () => navigateHistory("forward") : null}
    />
  );
}

export function PacNavigationButtons(props: {
  backLabel: string;
  forwardLabel: string;
  back: (() => void) | null;
  forward: (() => void) | null;
}) {
  return (
    <div data-pac-nav-buttons="" className="flex shrink-0 gap-1">
      <ToolbarButton
        label={props.backLabel}
        disabled={!props.back}
        onClick={props.back ?? undefined}
      >
        <BackIcon />
      </ToolbarButton>
      <ToolbarButton
        label={props.forwardLabel}
        disabled={!props.forward}
        onClick={props.forward ?? undefined}
      >
        <ForwardIcon />
      </ToolbarButton>
    </div>
  );
}

export function PacSidebarToolbar(props: {
  readonly title: ReactNode;
  readonly beforeSearch?: ReactNode;
  readonly onSearch?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
  readonly searchLabel?: string;
  readonly onToggleSidebar: () => void;
}) {
  const gt = useGT();
  const compact = usePacCompact();
  const inSheet = useMobileSidebarSheetMounted();
  if (compact) {
    return (
      <div data-pac-phone-titlebar="" className="flex h-14 items-center justify-between gap-2">
        <h1 className="mr-auto min-w-0 truncate px-2 text-pac-mobile-heading font-bold text-sidebar-foreground">
          {props.title}
        </h1>
        {props.beforeSearch}
        {props.onSearch ? (
          <ToolbarButton label={props.searchLabel ?? gt`Search`} onClick={props.onSearch}>
            <SearchIcon size={20} />
          </ToolbarButton>
        ) : null}
        {inSheet && (
          <ToolbarButton label={gt`Close`} onClick={props.onToggleSidebar}>
            <XIcon size={20} />
          </ToolbarButton>
        )}
      </div>
    );
  }
  return (
    <div className="pac-sidebar-titlebar flex items-center justify-between gap-2">
      <h1 className="min-w-0 truncate px-2 text-base font-semibold text-sidebar-foreground">
        {props.title}
      </h1>
      <div className="ml-auto flex items-center gap-1">
        {props.beforeSearch}
        <ToolbarButton
          label={props.searchLabel ?? gt`Search`}
          disabled={props.onSearch === undefined}
          onClick={props.onSearch}
        >
          <SearchIcon size={16} />
        </ToolbarButton>
        <ToolbarButton label={gt`Collapse sidebar`} onClick={props.onToggleSidebar}>
          <PacMorphIcon name="panel" />
        </ToolbarButton>
      </div>
    </div>
  );
}
