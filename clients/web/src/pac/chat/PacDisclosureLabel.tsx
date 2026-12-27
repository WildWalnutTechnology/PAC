import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

export function PacDisclosureLabel({
  expanded,
  children,
}: {
  expanded: boolean;
  children: ReactNode;
}) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 align-bottom">
      <span className="min-w-0 truncate">{children}</span>
      <ChevronRightIcon
        aria-hidden
        data-pac-disclosure={expanded ? "open" : "closed"}
        className="size-3.5 shrink-0 text-icon-muted data-[pac-disclosure=open]:rotate-90 motion-safe:transition-transform motion-safe:duration-100"
      />
    </span>
  );
}
