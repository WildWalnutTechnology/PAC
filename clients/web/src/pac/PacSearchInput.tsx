import { useGT } from "gt-react";
import { SearchIcon, XIcon } from "lucide-react";
import type { ComponentPropsWithRef } from "react";

import { cn } from "~/lib/utils";

type PacSearchInputProps = Omit<
  ComponentPropsWithRef<"input">,
  "placeholder" | "children" | "type"
> & {
  readonly "aria-label": string;
  readonly type?: "text" | "search";
  readonly onClear?: () => void;
  readonly showEnterHint?: boolean;
};

export function PacSearchInput({
  className,
  onClear,
  showEnterHint,
  ...input
}: PacSearchInputProps) {
  const gt = useGT();
  const clearable = onClear && Boolean(input.value);
  return (
    <div className={cn("@container/search relative flex min-w-0 items-center", className)}>
      <SearchIcon
        size={14}
        aria-hidden
        className="pointer-events-none absolute left-3 text-pac-dim @max-[80px]/search:left-1.5"
      />
      <input
        {...input}
        placeholder={gt`Search`}
        className={cn(
          "h-9 w-full min-w-0 rounded-full border border-border bg-card pr-3 pl-9 text-sm text-foreground outline-none transition-colors placeholder:text-pac-dim focus-visible:border-pac-focus focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus light:border-foreground/16 dark:bg-secondary/60 pointer-coarse:h-11 pointer-coarse:text-base",
          "@max-[80px]/search:pr-1 @max-[80px]/search:pl-6",
          onClear && "[&::-webkit-search-cancel-button]:hidden",
          clearable && "pr-9",
          showEnterHint && "@min-[112px]/search:pr-8",
        )}
      />
      {clearable ? (
        <button
          type="button"
          aria-label={gt`Clear search`}
          onClick={onClear}
          className="absolute right-0.5 grid size-8 place-items-center rounded-full text-pac-dim hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
        >
          <XIcon size={14} />
        </button>
      ) : showEnterHint ? (
        <kbd className="pointer-events-none absolute right-3 hidden rounded border border-border px-1 text-3xs text-muted-foreground @min-[112px]/search:block">
          ↵
        </kbd>
      ) : null}
    </div>
  );
}
