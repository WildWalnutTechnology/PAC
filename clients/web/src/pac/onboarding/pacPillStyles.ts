import { cn } from "~/lib/utils";

export function pacPillStyles(variant: "primary" | "outline") {
  return cn(
    "inline-flex h-10 shrink-0 items-center justify-center gap-2.5 rounded-full px-5 text-sm font-medium whitespace-nowrap outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-40",
    variant === "primary"
      ? "bg-pac-action text-pac-ink hover:bg-pac-action/90 focus-visible:ring-pac-running-blue"
      : "border border-pac-fg/20 bg-pac-base/55 text-pac-fg hover:bg-pac-base/75 focus-visible:ring-pac-focus",
  );
}
