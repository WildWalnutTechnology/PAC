import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import {
  Menu,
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
} from "~/components/ui/menu";
import {
  DESKTOP_ICON_ORDERS,
  DESKTOP_SORT_CRITERIA,
  type DesktopAppearance,
  type DesktopIconOrder,
  type DesktopSortCriterion,
} from "./appearance.logic";
import type { DesktopEntry } from "./desktop.logic";

const pointAnchor = (point: { readonly x: number; readonly y: number }) => ({
  getBoundingClientRect: () => DOMRect.fromRect({ x: point.x, y: point.y, width: 0, height: 0 }),
});

export type DesktopContextSubject =
  | { readonly kind: "blank"; readonly point: { readonly x: number; readonly y: number } }
  | {
      readonly kind: "items";
      readonly point: { readonly x: number; readonly y: number };
      readonly itemId: string;
      readonly entries: ReadonlyArray<DesktopEntry>;
    }
  | {
      readonly kind: "widget";
      readonly point: { readonly x: number; readonly y: number };
      readonly widgetId: string;
    };

function useOptionKeyHeld(active: boolean): boolean {
  const [held, setHeld] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks live Option (Alt) modifier presses while a macOS context menu is open
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => setHeld(event.altKey);
    const onBlur = () => setHeld(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", onBlur);
      setHeld(false);
    };
  }, [active]);
  return active && held;
}

export function DesktopContextMenu(props: {
  readonly subject: DesktopContextSubject | null;
  readonly appearance: DesktopAppearance;
  readonly pinnedAppIds: ReadonlySet<string>;
  readonly onClose: () => void;
  // Blank desktop actions
  readonly onGetDesktopInfo: () => void;
  readonly onDesktopSettings: () => void;
  readonly onIconOrder: (order: DesktopIconOrder) => void;
  readonly onCleanUp: () => void;
  readonly onCleanUpBy: (criterion: DesktopSortCriterion) => void;
  readonly onUndoArrange: (() => void) | undefined;
  readonly onShowViewOptions: () => void;
  readonly onShareDesktop?: (() => void) | undefined;
  // Item actions
  readonly onOpenEntries: (entries: ReadonlyArray<DesktopEntry>) => void;
  readonly onGetEntriesInfo: (entries: ReadonlyArray<DesktopEntry>) => void;
  readonly onRenameSingle: (entry: DesktopEntry) => void;
  readonly onTogglePinApp: (appId: string, title: string) => void;
  readonly onShowInAppCenter: (appId: string) => void;
  readonly onRestoreItemPosition: ((itemId: string) => void) | undefined;
  // Widget actions
  readonly onRemoveWidget: (widgetId: string) => void;
  readonly onToggleWidgetsVisible: () => void;
}) {
  const gt = useGT();
  const optionHeld = useOptionKeyHeld(props.subject !== null);
  const { subject, appearance } = props;

  const act = (fn: () => void) => () => {
    props.onClose();
    fn();
  };

  const sortLabels: Record<DesktopIconOrder, string> = {
    none: gt({ context: "desktop sort by" })`None`,
    snap: gt`Snap to Grid`,
    name: gt`Name`,
    kind: gt`Kind`,
  };

  const cleanUpByLabels: Record<DesktopSortCriterion, string> = {
    name: gt`Name`,
    kind: gt`Kind`,
  };

  return (
    <Menu
      open={subject !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      {subject ? (
        <MenuPopup
          data-pac-desktop-menu=""
          anchor={pointAnchor(subject.point)}
          side="bottom"
          align="start"
          sideOffset={2}
          className="min-w-56"
          finalFocus={false}
        >
          {subject.kind === "blank" ? (
            <>
              <MenuItem onClick={act(props.onGetDesktopInfo)}>
                <MenuItemLabel>{gt`Get Info`}</MenuItemLabel>
                <MenuShortcut>⌘I</MenuShortcut>
              </MenuItem>
              <MenuItem onClick={act(props.onDesktopSettings)}>
                <MenuItemLabel>{gt`Desktop Settings…`}</MenuItemLabel>
              </MenuItem>
              <MenuSeparator />
              <MenuSub>
                <MenuSubTrigger inset>{gt`Sort By`}</MenuSubTrigger>
                <MenuSubPopup className="min-w-48">
                  <MenuRadioGroup
                    value={appearance.iconOrder}
                    onValueChange={(val) => act(() => props.onIconOrder(val as DesktopIconOrder))()}
                  >
                    <MenuRadioItem value="none">
                      <MenuRadioItemIndicator className="me-2" />
                      {sortLabels.none}
                    </MenuRadioItem>
                    <MenuRadioItem value="snap">
                      <MenuRadioItemIndicator className="me-2" />
                      {sortLabels.snap}
                    </MenuRadioItem>
                    <MenuSeparator />
                    {DESKTOP_ICON_ORDERS.filter(
                      (o): o is DesktopSortCriterion => o !== "none" && o !== "snap",
                    ).map((order) => (
                      <MenuRadioItem key={order} value={order}>
                        <MenuRadioItemIndicator className="me-2" />
                        {sortLabels[order]}
                      </MenuRadioItem>
                    ))}
                  </MenuRadioGroup>
                </MenuSubPopup>
              </MenuSub>
              {appearance.iconOrder === "none" ? (
                <MenuItem inset onClick={act(props.onCleanUp)}>
                  <MenuItemLabel>{gt`Clean Up`}</MenuItemLabel>
                </MenuItem>
              ) : null}
              {appearance.iconOrder === "none" ||
              (appearance.iconOrder === "snap" && optionHeld) ? (
                <MenuSub>
                  <MenuSubTrigger inset>{gt`Clean Up By`}</MenuSubTrigger>
                  <MenuSubPopup className="min-w-44">
                    {DESKTOP_SORT_CRITERIA.map((criterion) => (
                      <MenuItem key={criterion} onClick={act(() => props.onCleanUpBy(criterion))}>
                        <MenuItemLabel>{cleanUpByLabels[criterion]}</MenuItemLabel>
                      </MenuItem>
                    ))}
                  </MenuSubPopup>
                </MenuSub>
              ) : null}
              {props.onUndoArrange ? (
                <MenuItem inset onClick={act(() => props.onUndoArrange?.())}>
                  <MenuItemLabel>{gt`Undo Clean Up`}</MenuItemLabel>
                  <MenuShortcut>⌘Z</MenuShortcut>
                </MenuItem>
              ) : null}
              <MenuItem inset onClick={act(props.onShowViewOptions)}>
                <MenuItemLabel>{gt`Show View Options`}</MenuItemLabel>
                <MenuShortcut>⌘J</MenuShortcut>
              </MenuItem>
              {props.onShareDesktop ? (
                <>
                  <MenuSeparator />
                  <MenuItem inset onClick={act(() => props.onShareDesktop?.())}>
                    <MenuItemLabel>{gt`Share Desktop…`}</MenuItemLabel>
                  </MenuItem>
                </>
              ) : null}
            </>
          ) : subject.kind === "widget" ? (
            <>
              <MenuItem onClick={act(() => props.onRemoveWidget(subject.widgetId))}>
                <MenuItemLabel>{gt`Remove Widget`}</MenuItemLabel>
              </MenuItem>
              <MenuSeparator />
              <MenuItem onClick={act(props.onToggleWidgetsVisible)}>
                <MenuItemLabel>{gt`Hide All Widgets`}</MenuItemLabel>
              </MenuItem>
            </>
          ) : (
            <ItemsMenuContent {...props} subject={subject} act={act} />
          )}
        </MenuPopup>
      ) : null}
    </Menu>
  );
}

function ItemsMenuContent(props: {
  readonly subject: Extract<DesktopContextSubject, { readonly kind: "items" }>;
  readonly appearance: DesktopAppearance;
  readonly pinnedAppIds: ReadonlySet<string>;
  readonly act: (fn: () => void) => () => void;
  readonly onOpenEntries: (entries: ReadonlyArray<DesktopEntry>) => void;
  readonly onGetEntriesInfo: (entries: ReadonlyArray<DesktopEntry>) => void;
  readonly onRenameSingle: (entry: DesktopEntry) => void;
  readonly onTogglePinApp: (appId: string, title: string) => void;
  readonly onShowInAppCenter: (appId: string) => void;
  readonly onRestoreItemPosition: ((itemId: string) => void) | undefined;
}) {
  const gt = useGT();
  const { subject, act } = props;
  const entries = subject.entries;
  const single = entries.length === 1 ? entries[0] : undefined;
  const pinned = single && props.pinnedAppIds.has(single.id);
  const hasSavedPos = Boolean(
    single &&
    (props.appearance.gridPositions[subject.itemId] || props.appearance.positions[subject.itemId]),
  );

  return (
    <>
      <MenuItem onClick={act(() => props.onOpenEntries(entries))}>
        <MenuItemLabel>{gt`Open`}</MenuItemLabel>
        <MenuShortcut>⌘O</MenuShortcut>
      </MenuItem>
      {single?.kind === "app" ? (
        <MenuItem onClick={act(() => props.onShowInAppCenter(single.id))}>
          <MenuItemLabel>{gt`Show in App Center`}</MenuItemLabel>
        </MenuItem>
      ) : null}
      <MenuSeparator />
      <MenuItem onClick={act(() => props.onGetEntriesInfo(entries))}>
        <MenuItemLabel>{gt`Get Info`}</MenuItemLabel>
        <MenuShortcut>⌘I</MenuShortcut>
      </MenuItem>
      {single && (
        <MenuItem onClick={act(() => props.onRenameSingle(single))}>
          <MenuItemLabel>{gt`Rename`}</MenuItemLabel>
          <MenuShortcut>↵</MenuShortcut>
        </MenuItem>
      )}
      {hasSavedPos && props.onRestoreItemPosition ? (
        <MenuItem onClick={act(() => props.onRestoreItemPosition?.(subject.itemId))}>
          <MenuItemLabel>{gt`Reset Grid Position`}</MenuItemLabel>
        </MenuItem>
      ) : null}
      {single && (
        <>
          <MenuSeparator />
          <MenuItem onClick={act(() => props.onTogglePinApp(single.id, single.title ?? single.id))}>
            <MenuItemLabel>{pinned ? gt`Remove from Dock` : gt`Keep in Dock`}</MenuItemLabel>
          </MenuItem>
        </>
      )}
    </>
  );
}
