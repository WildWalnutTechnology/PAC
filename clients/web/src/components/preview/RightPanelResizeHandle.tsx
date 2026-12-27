import type { ComponentProps } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import type { ResizableWidthHandlers } from "~/hooks/useResizableWidth";
import { cn } from "~/lib/utils";

interface Props extends Pick<
  ComponentProps<"div">,
  "tabIndex" | "onKeyDown" | "onDoubleClick" | "aria-valuenow" | "aria-valuemin" | "aria-valuemax"
> {
  handlers: ResizableWidthHandlers;
  className?: string;
  label?: string;
  tooltip?: string;
  "data-pac-right-panel-resize"?: string;
}

export function RightPanelResizeHandle({
  handlers,
  className,
  label,
  tooltip,
  ...separatorProps
}: Props) {
  const handle = (
    <div
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      {...separatorProps}
      className={cn(
        "group absolute inset-y-0 left-0 z-40 w-1 cursor-col-resize touch-none select-none [-webkit-app-region:no-drag] any-pointer-coarse:w-2",
        // PAC: keep the wider desktop handle for PAC page sidebars.
        separatorProps["data-pac-right-panel-resize"] !== undefined &&
          "pointer-fine:-left-2 pointer-fine:w-4",
        className,
      )}
      {...handlers}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-y-0 left-0 w-px -translate-x-1/2 bg-transparent transition-colors duration-150 group-hover:bg-border group-focus-visible:bg-primary/60 group-active:bg-primary/60",
          separatorProps["data-pac-right-panel-resize"] !== undefined &&
            "pointer-fine:left-1/2 pointer-fine:w-[2px] pointer-fine:group-hover:bg-foreground/20",
        )}
      />
    </div>
  );

  if (!tooltip) return handle;
  return (
    <Tooltip>
      <TooltipTrigger render={handle} />
      <TooltipPopup side="left">{tooltip}</TooltipPopup>
    </Tooltip>
  );
}
