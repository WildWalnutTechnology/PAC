import { cn } from "~/lib/utils";

export function PacCountBadge({
  count,
  placement,
}: {
  readonly count: number;
  readonly placement: "rail" | "tab" | "dock";
}) {
  if (count <= 0) return null;
  const limit = placement === "dock" ? 99 : 9;
  return (
    <span
      aria-hidden
      data-pac-rail-badge={placement === "rail" ? "" : undefined}
      data-pac-tab-badge={placement === "tab" ? "" : undefined}
      data-pac-dock-badge={placement === "dock" ? "" : undefined}
      className={cn(
        "pointer-events-none grid shrink-0 place-items-center rounded-full bg-pac-running-blue px-1 font-semibold text-pac-ink tabular-nums ring-1 ring-sidebar",
        placement === "dock"
          ? "absolute -top-1 right-[5%] min-w-5 text-xs leading-5"
          : "min-w-4 text-3xs leading-4",
        placement === "rail" && "absolute top-0.5 right-0.5",
        placement === "tab" && "absolute top-1 left-[calc(50%+6px)]",
      )}
    >
      {count > limit ? `${limit}+` : count}
    </span>
  );
}
