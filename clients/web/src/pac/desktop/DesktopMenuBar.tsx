import { useGT, useLocale } from "gt-react";
import { MonitorIcon } from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "~/contextMenuSource";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import {
  DESKTOP_ICON_ORDERS,
  type DesktopAppearance,
  type DesktopIconOrder,
} from "./appearance.logic";
import { ConnectionReadoutView } from "./ConnectionReadout";
import { useDesktopWallpaperTone } from "./DesktopWallpaper";
import { useDesktopMinute } from "./useDesktopWidget";
import type { ConnectionReadout, DesktopTab } from "./desktop.logic";

/**
 * The macOS menu bar of the desktop: the computer menu, the focused app's name, and the File / Edit
 * / View / Window menus that give every desktop shortcut a visible entry; status on the right.
 */
export function DesktopMenuBar(props: {
  readonly computerLabel: string | null;
  readonly readout: ConnectionReadout;
  readonly activeTitle: string | null;
  readonly appearance: DesktopAppearance;
  readonly selectionCount: number;
  readonly windows: ReadonlyArray<{
    readonly tab: DesktopTab;
    readonly title: string;
    readonly canPopOut?: boolean;
    readonly poppedOut?: boolean;
  }>;
  readonly activeWindowId: string | null;
  readonly canUndo: boolean;
  readonly onAbout: () => void;
  readonly onPersonalize: () => void;
  readonly onOpenSelection: () => void;
  readonly onGetInfo: () => void;
  readonly onSelectAll: () => void;
  readonly onUndo: () => void;
  readonly onIconOrder: (order: DesktopIconOrder) => void;
  readonly onCleanUp: () => void;
  readonly onShowViewOptions: () => void;
  readonly onPopOutWindow?: (() => void) | undefined;
  readonly onPopOutTab?: ((tab: DesktopTab) => void) | undefined;
  readonly onFocusPoppedOutTab?: ((tab: DesktopTab) => void) | undefined;
  readonly onMinimize: (() => void) | undefined;
  readonly onZoom: (() => void) | undefined;
  readonly onCloseWindow: (() => void) | undefined;
  readonly onShowDesktop: () => void;
  readonly onFocusWindow: (windowId: string) => void;
}) {
  const gt = useGT();
  const { appearance } = props;
  const tone = useDesktopWallpaperTone(appearance);
  const sortLabels: Record<DesktopIconOrder, string> = {
    none: gt({ context: "desktop sort by" })`None`,
    snap: gt`Snap to Grid`,
    name: gt`Name`,
    kind: gt`Kind`,
  };
  const hasSelection = props.selectionCount > 0;
  const hasActiveWindowMenu =
    props.activeTitle !== null &&
    Boolean(props.onPopOutWindow || props.onMinimize || props.onZoom || props.onCloseWindow);
  const openActiveWindowContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    if (!hasActiveWindowMenu) return;
    if (!(event.currentTarget as Node).contains(event.target as Node)) return;
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    event.stopPropagation();
    void api.contextMenu
      .show(
        [
          ...(props.onPopOutWindow
            ? [{ id: "pop-out" as const, label: gt`Pop out to separate window` }]
            : []),
          ...(props.onZoom ? [{ id: "zoom" as const, label: gt`Zoom` }] : []),
          ...(props.onMinimize ? [{ id: "minimize" as const, label: gt`Minimize` }] : []),
          ...(props.onCloseWindow ? [{ id: "close" as const, label: gt`Close Window` }] : []),
        ],
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      )
      .then((action) => {
        if (action === "pop-out") props.onPopOutWindow?.();
        else if (action === "zoom") props.onZoom?.();
        else if (action === "minimize") props.onMinimize?.();
        else if (action === "close") props.onCloseWindow?.();
      });
  };
  return (
    <div
      role="menubar"
      aria-label={gt`Menu bar`}
      data-pac-native-titlebar=""
      data-pac-desktop-menubar=""
      data-pac-label-tone={tone ?? "auto"}
      onContextMenu={openActiveWindowContextMenu}
      className="@container/menubar relative z-30 flex h-9 shrink-0 items-center gap-0.5 ps-2 pe-4 pt-1 text-pac-sm/4 font-medium whitespace-nowrap text-pac-fg"
    >
      <BarMenu label={props.computerLabel ?? gt`Computer`} computer strong>
        <MenuItem onClick={props.onAbout}>
          <MenuItemLabel>{gt`About This Computer`}</MenuItemLabel>
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={props.onPersonalize}>
          <MenuItemLabel>{gt`Desktop Settings…`}</MenuItemLabel>
        </MenuItem>
        <MenuItem onClick={props.onShowDesktop}>
          <MenuItemLabel>{gt`Show Desktop`}</MenuItemLabel>
          <MenuShortcut>F11</MenuShortcut>
        </MenuItem>
      </BarMenu>
      <span
        aria-hidden
        className="mx-1 h-3.5 w-px shrink-0 bg-current opacity-25 @max-[520px]/menubar:hidden"
      />
      {props.activeTitle !== null ? (
        <BarMenu
          label={props.activeTitle}
          strong
          dataAttribute="data-pac-menubar-app"
          onContextMenu={openActiveWindowContextMenu}
          onKeyDown={openContextMenuFromKeyboard}
        >
          <MenuItem disabled={!props.onPopOutWindow} onClick={() => props.onPopOutWindow?.()}>
            <MenuItemLabel>{gt`Pop out to separate window`}</MenuItemLabel>
          </MenuItem>
          <MenuSeparator />
          <MenuItem disabled={!props.onMinimize} onClick={() => props.onMinimize?.()}>
            <MenuItemLabel>{gt`Minimize`}</MenuItemLabel>
            <MenuShortcut>⌘M</MenuShortcut>
          </MenuItem>
          <MenuItem disabled={!props.onZoom} onClick={() => props.onZoom?.()}>
            <MenuItemLabel>{gt`Zoom`}</MenuItemLabel>
          </MenuItem>
          <MenuSeparator />
          <MenuItem disabled={!props.onCloseWindow} onClick={() => props.onCloseWindow?.()}>
            <MenuItemLabel>{gt`Close Window`}</MenuItemLabel>
          </MenuItem>
        </BarMenu>
      ) : (
        <span
          className="truncate px-2 font-semibold @max-[480px]/menubar:hidden"
          data-pac-menubar-app=""
        >
          {gt({ context: "the macOS Finder desktop app name" })`Desktop`}
        </span>
      )}
      <BarMenu label={gt({ context: "menu bar menu" })`File`}>
        <MenuItem disabled={!hasSelection} onClick={props.onOpenSelection}>
          <MenuItemLabel>{gt`Open`}</MenuItemLabel>
          <MenuShortcut>⌘O</MenuShortcut>
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={props.onGetInfo}>
          <MenuItemLabel>{gt`Get Info`}</MenuItemLabel>
          <MenuShortcut>⌘I</MenuShortcut>
        </MenuItem>
      </BarMenu>
      <BarMenu label={gt({ context: "menu bar menu" })`Edit`}>
        <MenuItem disabled={!props.canUndo} onClick={props.onUndo}>
          <MenuItemLabel>{gt`Undo`}</MenuItemLabel>
          <MenuShortcut>⌘Z</MenuShortcut>
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={props.onSelectAll}>
          <MenuItemLabel>{gt`Select All`}</MenuItemLabel>
          <MenuShortcut>⌘A</MenuShortcut>
        </MenuItem>
      </BarMenu>
      <BarMenu label={gt({ context: "menu bar menu" })`View`}>
        <MenuSub>
          <MenuSubTrigger inset>{gt`Sort By`}</MenuSubTrigger>
          <MenuSubPopup className="min-w-48">
            <MenuRadioGroup
              value={appearance.iconOrder}
              onValueChange={(value) => props.onIconOrder(value as DesktopIconOrder)}
            >
              {DESKTOP_ICON_ORDERS.map((order) => (
                <MenuRadioItem key={order} value={order}>
                  <MenuRadioItemIndicator className="me-2" />
                  {sortLabels[order]}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuSubPopup>
        </MenuSub>
        {appearance.iconOrder === "none" ? (
          <MenuItem inset onClick={props.onCleanUp}>
            <MenuItemLabel>{gt`Clean Up`}</MenuItemLabel>
          </MenuItem>
        ) : null}
        <MenuSeparator />
        <MenuItem inset onClick={props.onShowViewOptions}>
          <MenuItemLabel>{gt`Show View Options`}</MenuItemLabel>
          <MenuShortcut>⌘J</MenuShortcut>
        </MenuItem>
      </BarMenu>
      <BarMenu label={gt({ context: "menu bar menu" })`Window`}>
        <MenuItem disabled={!props.onPopOutWindow} onClick={() => props.onPopOutWindow?.()}>
          <MenuItemLabel>{gt`Pop out to separate window`}</MenuItemLabel>
        </MenuItem>
        <MenuSeparator />
        <MenuItem disabled={!props.onMinimize} onClick={() => props.onMinimize?.()}>
          <MenuItemLabel>{gt`Minimize`}</MenuItemLabel>
          <MenuShortcut>⌘M</MenuShortcut>
        </MenuItem>
        <MenuItem disabled={!props.onZoom} onClick={() => props.onZoom?.()}>
          <MenuItemLabel>{gt`Zoom`}</MenuItemLabel>
        </MenuItem>
        <MenuItem disabled={!props.onCloseWindow} onClick={() => props.onCloseWindow?.()}>
          <MenuItemLabel>{gt`Close Window`}</MenuItemLabel>
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={props.onShowDesktop}>
          <MenuItemLabel>{gt`Show Desktop`}</MenuItemLabel>
          <MenuShortcut>F11</MenuShortcut>
        </MenuItem>
        {props.windows.length > 0 ? <MenuSeparator /> : null}
        {props.windows.map(({ tab, title, canPopOut, poppedOut }) => (
          <MenuCheckboxItem
            key={tab.id}
            checked={!poppedOut && props.activeWindowId === tab.id}
            onCheckedChange={() => {
              if (poppedOut) props.onFocusPoppedOutTab?.(tab);
              else props.onFocusWindow(tab.id);
            }}
            onContextMenu={(event) => {
              event.stopPropagation();
              if (!canPopOut || !props.onPopOutTab) return;
              const api = readLocalApi();
              if (!api) return;
              event.preventDefault();
              void api.contextMenu
                .show(
                  [{ id: "pop-out" as const, label: gt`Pop out to separate window` }],
                  { x: event.clientX, y: event.clientY },
                  contextMenuSourceOf(event),
                )
                .then((action) => {
                  if (action === "pop-out") props.onPopOutTab?.(tab);
                });
            }}
          >
            {title}
          </MenuCheckboxItem>
        ))}
      </BarMenu>
      <div aria-hidden className="min-w-1 flex-1 self-stretch" />
      <div
        className="flex shrink-0 items-center gap-4 @max-[760px]/menubar:gap-2"
        data-pac-titlebar-control=""
      >
        <ConnectionReadoutView readout={props.readout} menubar />
        <span
          aria-hidden
          className="h-3.5 w-px bg-current opacity-25 @max-[560px]/menubar:hidden"
        />
        <MenuBarClock />
      </div>
    </div>
  );
}

function BarMenu(props: {
  readonly label: string;
  readonly strong?: boolean;
  readonly computer?: boolean;
  readonly dataAttribute?: "data-pac-menubar-app";
  readonly onContextMenu?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  readonly onKeyDown?: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  readonly children: ReactNode;
}) {
  return (
    <Menu>
      <MenuTrigger
        role="menuitem"
        render={
          <button
            type="button"
            {...(props.dataAttribute === "data-pac-menubar-app"
              ? { "data-pac-menubar-app": "" }
              : {})}
            onContextMenu={props.onContextMenu}
            onKeyDown={props.onKeyDown}
            className={cn(
              "flex h-6 items-center gap-2 rounded-md px-2 outline-none @max-[640px]/menubar:px-1.5 hover:bg-current/10 focus-visible:ring-2 focus-visible:ring-current focus-visible:ring-inset data-popup-open:bg-current/15",
              props.strong ? "min-w-0 max-w-[17cqi] font-semibold" : "shrink-0",
            )}
          />
        }
      >
        {props.computer && (
          <MonitorIcon aria-hidden size={18} strokeWidth={1.7} className="shrink-0" />
        )}
        <span className={cn("truncate", props.computer && "@max-[600px]/menubar:sr-only")}>
          {props.label}
        </span>
      </MenuTrigger>
      <MenuPopup align="start" side="bottom" sideOffset={2} className="min-w-56">
        {props.children}
      </MenuPopup>
    </Menu>
  );
}

function MenuBarClock() {
  const locale = useLocale();
  const now = useDesktopMinute();
  const date = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(now);
  const time = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(now);
  return (
    <time className="flex items-baseline gap-2.5 tabular-nums" dateTime={now.toISOString()}>
      <span className="opacity-85 @max-[790px]/menubar:sr-only">{date}</span>
      <span className="font-semibold">{time}</span>
    </time>
  );
}
