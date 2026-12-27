import type { MouseEventHandler, ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { PacCountBadge } from "./PacCountBadge";
import { usePageIntent } from "../usePageIntent";
import { cn } from "~/lib/utils";

export function PacRailButton(props: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly tooltip?: string;
  readonly active: boolean;
  /** The primary rail can preview the destination while aria-current follows the route. */
  readonly highlighted?: boolean;
  readonly onPressChange?: (pressed: boolean) => void;
  readonly onClick: MouseEventHandler<HTMLButtonElement>;
  /** The pointer reached the entry: the place can get ready before the click. */
  readonly onWarm?: () => void;
  /** A count of things waiting for you there (0 or omitted: no badge). */
  readonly badge?: number;
}) {
  const badge = props.badge && props.badge > 0 ? props.badge : 0;
  const highlighted = props.highlighted ?? props.active;
  const intent = usePageIntent(props.onWarm, props.onPressChange);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={badge ? `${props.label} (${badge})` : props.label}
            aria-current={props.active ? "page" : undefined}
            data-pac-highlighted={highlighted ? "" : undefined}
            {...intent}
            onClick={props.onClick}
            className={cn(
              "group/rail relative flex size-11 shrink-0 items-center justify-center rounded-lg outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-foreground motion-reduce:transition-none [&>svg]:shrink-0",
              highlighted
                ? "text-sidebar-foreground"
                : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
              props.active && props.highlighted === undefined && "bg-sidebar-row-active",
            )}
          />
        }
      >
        {props.icon}
        <PacCountBadge placement="rail" count={badge} />
      </TooltipTrigger>
      <TooltipPopup side="right">{props.tooltip ?? props.label}</TooltipPopup>
    </Tooltip>
  );
}
