import { useGT } from "gt-react";

import { useTheme } from "~/hooks/useTheme";
import { cn } from "~/lib/utils";

import { moveGroupFocus } from "./ui";

function ModePane({ mode }: { readonly mode: "light" | "dark" }) {
  return (
    <span data-pac-mode-pane={mode}>
      <span>
        <i />
        <i />
        <i />
      </span>
      <span>
        <i />
        <i />
        <i data-composer="" />
      </span>
    </span>
  );
}

/** Desktop choice between following the system, light and dark, shown as miniature windows. */
export function ColourModeCards() {
  const gt = useGT();
  const { appearanceMode, setAppearanceMode } = useTheme();
  const options = [
    { mode: "system", label: gt`System`, panes: ["light", "dark"] },
    { mode: "light", label: gt`Light`, panes: ["light"] },
    { mode: "dark", label: gt`Dark`, panes: ["dark"] },
  ] as const;
  return (
    <div
      data-pac-settings-plain=""
      role="radiogroup"
      aria-label={gt`Colour mode`}
      onKeyDown={moveGroupFocus}
      className="grid grid-cols-3 gap-4"
    >
      {options.map(({ mode, label, panes }) => {
        const active = mode === appearanceMode;
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            onClick={() => setAppearanceMode(mode)}
            className="group flex min-w-0 flex-col items-center gap-2 outline-none"
          >
            <span
              aria-hidden
              className={cn(
                "flex h-29 w-full rounded-2xl border-2 p-0.75 transition-colors group-focus-visible:ring-2 group-focus-visible:ring-inset group-focus-visible:ring-pac-focus",
                active
                  ? "border-pac-action"
                  : "border-transparent group-hover:border-foreground/15",
              )}
            >
              <span className="flex min-w-0 flex-1 overflow-hidden rounded-xl border border-foreground/12">
                {panes.map((pane) => (
                  <ModePane key={pane} mode={pane} />
                ))}
              </span>
            </span>
            <span
              className={cn(
                "text-pac-sm leading-5",
                active
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground group-hover:text-foreground",
              )}
            >
              {label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
