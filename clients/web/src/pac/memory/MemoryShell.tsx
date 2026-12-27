import { useGT } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  PanelLeftIcon,
  HistoryIcon,
  EllipsisIcon,
  Settings2Icon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Button } from "~/components/ui/button";
import { usePaperTouch } from "../shell/pacPhone";
import { usePacComputer } from "../usePacApi";
import { useOpenMemoryView } from "./useMemoryNav";

export const navRow =
  "flex w-full min-h-9 shrink-0 items-center gap-2 rounded-lg px-3 text-sm hover:bg-sidebar-row-hover aria-[current=page]:bg-sidebar-row-active aria-[current=page]:font-medium pointer-coarse:min-h-11";

export function MemoryShell({
  memory = false,
  back,
  forward,
  sidebar,
  title,
  actions,
  children,
}: {
  memory?: boolean;
  back?: (() => void) | undefined;
  forward?: (() => void) | undefined;
  sidebar: ReactNode;
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const { computer } = usePacComputer();
  const open = useOpenMemoryView();
  const [expanded, setExpanded] = useState(false);
  const touch = usePaperTouch();
  const label = gt({ context: "AIOS saved memories" })`Memory`;
  const ability = gt`Capabilities`;
  const manage = (
    <Menu>
      <MenuTrigger
        render={<Button size="icon" variant="ghost" className={touch ? "size-11" : undefined} />}
        aria-label={gt`Manage`}
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => open("connectors")}>{gt`Connectors`}</MenuItem>
        <MenuItem onClick={() => open("skills")}>{gt`Skills`}</MenuItem>
        <MenuItem onClick={() => open("cli")}>{gt`CLI tools`}</MenuItem>
        <MenuItem onClick={() => open("plugins")}>{gt`Manage plugins`}</MenuItem>
        {touch && (
          <MenuItem onClick={() => open("library/settings")}>{gt`Memory settings`}</MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
  const sections = (
    <nav
      aria-label="AIOS"
      className="flex min-h-10 flex-1 rounded-full bg-foreground/5 p-1 pointer-coarse:min-h-12"
    >
      {(
        [
          [true, label],
          [false, ability],
        ] as const
      ).map(([isMemory, name]) => (
        <button
          key={name}
          type="button"
          aria-current={memory === isMemory ? "page" : undefined}
          onClick={() => {
            setExpanded(false);
            open(isMemory ? "library" : "extensions");
          }}
          className="flex-1 rounded-full text-sm font-medium transition-colors aria-[current=page]:bg-foreground aria-[current=page]:text-background"
        >
          {name}
        </button>
      ))}
    </nav>
  );
  if (touch && !memory) {
    return (
      <div data-aios-workspace="" className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <header className="flex shrink-0 items-center gap-3 px-4 pt-2 pb-1">
          {sections}
          {manage}
        </header>
        <nav
          aria-label={ability}
          data-pac-memory-nav=""
          className="flex shrink-0 items-center gap-2 border-b border-border/60 px-4"
        >
          {sidebar}
        </nav>
        {children}
      </div>
    );
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col @container/aios">
      <div aria-hidden className="pac-native-caption-space pac-native-caption-compact" />
      <div
        data-aios-workspace=""
        className="relative flex min-h-0 flex-1 flex-col @[760px]/aios:flex-row"
      >
        <aside
          data-pac-memory-nav=""
          className="flex min-h-0 shrink-0 flex-col border-border bg-sidebar text-sidebar-foreground max-h-[72%] @[760px]/aios:max-h-none @[760px]/aios:w-[232px] @[1100px]/aios:w-[265px] @[760px]/aios:border-r"
        >
          <header className="pac-sidebar-titlebar hidden shrink-0 items-center gap-2 px-5 @[760px]/aios:flex">
            <span className="mr-auto text-xl font-semibold">AIOS</span>
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                computer ? "bg-pac-ok" : "bg-muted-foreground",
              )}
            />
            <span className="truncate text-xs text-muted-foreground">{computer?.label}</span>
          </header>
          <div className="flex items-center gap-2 px-3 py-2 @[760px]/aios:pt-0">
            <Button
              variant="ghost"
              size="icon"
              className="@[760px]/aios:hidden"
              aria-label={gt`Navigation`}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <PanelLeftIcon />
            </Button>
            {sections}
          </div>
          <div
            className={cn(
              "min-h-0 flex-1 flex-col gap-2 px-3 pb-4 @[760px]/aios:flex",
              expanded ? "flex" : "hidden",
            )}
            onClick={(event) => {
              if ((event.target as Element).closest("[data-aios-target]")) setExpanded(false);
            }}
          >
            {sidebar}
          </div>
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          <header className="flex min-h-12 shrink-0 items-center gap-1 border-b border-foreground/7 px-3 text-sm text-muted-foreground @[760px]/aios:h-16 @[760px]/aios:px-6">
            {(!touch || back) && (
              <Button
                size="icon"
                variant="ghost"
                aria-label={gt`Back`}
                onClick={back ?? (() => window.history.back())}
              >
                <ChevronLeftIcon />
              </Button>
            )}
            {(!touch || forward) && (
              <Button
                size="icon"
                variant="ghost"
                aria-label={gt`Forward`}
                onClick={forward ?? (() => window.history.forward())}
              >
                <ChevronRightIcon />
              </Button>
            )}
            <div className="mx-2 min-w-0 flex-1 truncate">{title}</div>
            {actions ?? (
              <>
                {!touch && (
                  <Button
                    size="icon"
                    variant="ghost"
                    title={gt`Activity`}
                    aria-label={gt`Activity`}
                    onClick={() => open("activity")}
                  >
                    <HistoryIcon />
                  </Button>
                )}
                {manage}
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={gt`Memory settings`}
                  onClick={() => open("library/settings")}
                >
                  <Settings2Icon />
                </Button>
              </>
            )}
          </header>
          {children}
        </div>
      </div>
    </div>
  );
}
