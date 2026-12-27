import type { ComponentProps } from "react";
import { PlusIcon } from "./icons";

export function PacSidebarAddButton(props: ComponentProps<"button">) {
  return (
    <button
      {...props}
      type="button"
      className="grid size-9 place-items-center rounded-full border border-sidebar-foreground/20 text-sidebar-foreground outline-none transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus pointer-coarse:size-11 motion-reduce:transition-none dark:border-sidebar-foreground/32"
    >
      <PlusIcon />
    </button>
  );
}
