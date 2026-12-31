
import type { DesktopSpace } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CheckIcon,
  EllipsisIcon,
  PencilIcon,
  PinIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import type { PacApi } from "../api";
import type { DesktopTab } from "./desktop.logic";
import {
  type DesktopCache,
  desktopWindowIdentity,
  tabsForSpace,
  isOpeningWindow,
  moveDesktopWindowToSpace,
  removeDesktopSpace,
  updateDesktopSpace,
} from "./desktopStore";
import { DockAppIcon, useEntryTitle } from "./glyphs";

import { customDesktopTitle, useDesktopLabel } from "./useDesktopOrder";

export function DesktopOverviewActions(props: {
  api: PacApi | null;
  computer: string;
  space: DesktopSpace;
  spaces: readonly DesktopSpace[];
  tabs: readonly DesktopTab[];
  cache: DesktopCache;
  overview: boolean;
  active: boolean;
  children: ReactNode;
  onOrder: (target: DesktopSpace, after: boolean) => void;
  onError: (error: unknown) => void;
}) {
  const { api, computer, space, spaces, tabs, overview, cache } = props;
  const gt = useGT();
  const label = useDesktopLabel();
  const titleOf = useEntryTitle();
  const [menu, setMenu] = useState<"button" | DOMRect | null>(null);
  const [action, setAction] = useState<"rename" | "remove" | null>(null);
  const [name, setName] = useState("");
  const [selected, setSelected] = useState("");
  const [saving, setSaving] = useState(false);
  const targets = spaces.filter((item) => !item.agent && item.spaceId !== space.spaceId);
  const canMove = !space.agent && targets.length > 0;
  const index = spaces.indexOf(space);
  const previous = spaces[index - 1];
  const next = spaces[index + 1];
  const rename = action === "rename";
  const moving = tabs.length > 0;
  const deleting = action === "remove";
  const occupied = new Set(tabs.map(desktopWindowIdentity));
  const destinations =
    deleting && moving
      ? targets.filter(
          (item) =>
            !tabsForSpace(cache, item).some((tab) => occupied.has(desktopWindowIdentity(tab))),
        )
      : targets;
  const adjacent =
    spaces.slice(index + 1).find((item) => destinations.includes(item)) ?? destinations.at(-1);
  const destination =
    moving && destinations.some((item) => item.spaceId === selected)
      ? selected
      : (adjacent?.spaceId ?? "");
  const blocked = space.agent
    ? gt`End the desktop task before deleting this desktop.`
    : !targets.length
      ? gt`Keep at least one other idle desktop.`
      : tabs.some(
            (tab) =>
              isOpeningWindow(tab.id) ||
              cache.singleWindowIntents?.some((intent) => intent.windowId === tab.id),
          )
        ? gt`Wait for the windows to finish opening.`
        : !destinations.length
          ? gt`This window is already open on the destination desktop.`
          : null;
  const remove = () => {
    setSelected("");
    setAction("remove");
  };
  const canSubmit = rename ? !!name.trim() : deleting && !blocked && !!destination;
  const BeforeIcon = overview ? ArrowLeftIcon : ArrowUpIcon;
  const AfterIcon = overview ? ArrowRightIcon : ArrowDownIcon;
  const submit = async () => {
    if (saving || !canSubmit) return;
    setSaving(true);
    try {
      if (rename) {
        await updateDesktopSpace(api, computer, space.spaceId, { title: name.trim() });
      } else {
        await removeDesktopSpace(api, computer, space.spaceId, destination);
      }
      setAction(null);
    } catch (error) {
      props.onError(error);
    }
    setSaving(false);
  };

  return (
    <div
      data-pac-space-card={overview ? space.spaceId : undefined}
      className={
        overview
          ? "group/space relative min-w-0"
          : "group/space relative flex w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-pac-action/5 has-aria-pressed:bg-pac-action/10"
      }
      onContextMenu={(event) => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        event.stopPropagation();
        setMenu(new DOMRect(event.clientX, event.clientY));
      }}
    >
      {props.children}
      {!overview && props.active && (
        <CheckIcon
          aria-hidden
          size={16}
          className="shrink-0 group-hover/space:opacity-0 group-focus-within/space:opacity-0"
        />
      )}
      <div
        className={
          overview
            ? "flex items-center gap-2 pt-2"
            : "absolute right-1.5 z-20 flex items-center rounded-lg bg-popover p-0.5 shadow-sm transition-opacity pointer-fine:pointer-events-none pointer-fine:opacity-0 group-hover/space:pointer-events-auto group-hover/space:opacity-100 group-focus-within/space:pointer-events-auto group-focus-within/space:opacity-100 has-data-popup-open:opacity-100"
        }
      >
        {overview && (
          <>
            {space.pinned && <PinIcon size={13} className="shrink-0 text-pac-muted" />}
            <span className="truncate text-pac-sm font-medium text-pac-fg">{label(space)}</span>
          </>
        )}
        {spaces.length > 1 && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={`${gt`Delete desktop`} · ${label(space)}`}
                  data-pac-delete-desktop={space.spaceId}
                  onClick={remove}
                  className={
                    overview
                      ? "absolute top-2 left-2 z-20 grid size-7 cursor-pointer place-items-center rounded-full border border-pac-action/20 bg-pac-card/95 text-pac-fg shadow-sm transition-opacity pointer-fine:pointer-events-none pointer-fine:opacity-0 group-hover/space:pointer-events-auto group-hover/space:opacity-100 group-focus-within/space:pointer-events-auto group-focus-within/space:opacity-100 hover:text-pac-bad"
                      : "grid size-7 cursor-pointer place-items-center rounded-md text-pac-muted hover:bg-pac-bad/10 hover:text-pac-bad"
                  }
                />
              }
            >
              <XIcon size={16} />
            </TooltipTrigger>
            <TooltipPopup>
              {blocked ?? gt`Delete desktop`} · {label(space)}
            </TooltipPopup>
          </Tooltip>
        )}
        <Menu open={menu !== null} onOpenChange={(open) => setMenu(open ? "button" : null)}>
          <MenuTrigger
            aria-label={gt`Desktop options`}
            className="ml-auto"
            render={<Button size="icon-xs" variant="ghost" />}
          >
            <EllipsisIcon size={17} />
          </MenuTrigger>
          <MenuPopup
            align={menu instanceof DOMRect ? "start" : "end"}
            {...(menu instanceof DOMRect && { anchor: { getBoundingClientRect: () => menu } })}
          >
            <MenuItem
              onClick={() => {
                setName(customDesktopTitle(space));
                setAction("rename");
              }}
            >
              <PencilIcon />
              {gt`Rename`}
            </MenuItem>
            <MenuItem
              onClick={() =>
                void updateDesktopSpace(api, computer, space.spaceId, {
                  pinned: !space.pinned,
                }).catch(props.onError)
              }
            >
              <PinIcon />
              {space.pinned ? gt`Unpin` : gt`Pin`}
            </MenuItem>
            {previous?.pinned === space.pinned && (
              <MenuItem onClick={() => props.onOrder(previous, false)}>
                <BeforeIcon />
                {overview ? gt`Move left` : gt`Move up`}
              </MenuItem>
            )}
            {next?.pinned === space.pinned && (
              <MenuItem onClick={() => props.onOrder(next, true)}>
                <AfterIcon />
                {overview ? gt`Move right` : gt`Move down`}
              </MenuItem>
            )}
            {spaces.length > 1 && (
              <>
                <MenuSeparator />
                <MenuItem onClick={remove}>
                  <Trash2Icon />
                  {gt`Delete desktop`}
                </MenuItem>
              </>
            )}
          </MenuPopup>
        </Menu>
      </div>
      {overview && moving && (
        <div className="mt-1 flex flex-wrap gap-1">
          {tabs.map((tab) => {
            const title = tab.target ? tab.title : titleOf(tab.kind, tab.title);
            return (
              <Menu key={tab.id}>
                <MenuTrigger
                  disabled={!canMove || isOpeningWindow(tab.id)}
                  title={title}
                  className="max-w-full"
                  render={<Button variant="secondary" size="compact" />}
                >
                  <DockAppIcon appId={tab.appId} apps={cache.apps} size={16} />
                  <span className="truncate">{title}</span>
                </MenuTrigger>
                <MenuPopup align="start">
                  <div className="px-2 py-1 text-xs text-pac-muted">{gt`Move window to`}</div>
                  {targets.map((target) => (
                    <MenuItem
                      key={target.spaceId}
                      onClick={() =>
                        void moveDesktopWindowToSpace(api, computer, tab.id, target.spaceId).catch(
                          props.onError,
                        )
                      }
                    >
                      {label(target)}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            );
          })}
        </div>
      )}
      <Dialog
        open={action !== null}
        onOpenChange={(open) => {
          if (!open && !saving) setAction(null);
        }}
      >
        <DialogPopup className="max-w-sm" bottomStickOnMobile={false}>
          <form
            className="flex min-h-0 flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <DialogHeader>
              <DialogTitle>{rename ? gt`Rename desktop` : gt`Delete desktop`}</DialogTitle>
              <p className="truncate text-sm text-pac-muted">{label(space)}</p>
            </DialogHeader>
            <DialogPanel>
              {rename ? (
                <Input
                  autoFocus
                  aria-label={gt`Desktop name`}
                  maxLength={80}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              ) : blocked ? (
                <p className="text-sm">{blocked}</p>
              ) : !moving ? (
                <p className="text-sm">{gt`There are no open windows. Files and conversations will be kept.`}</p>
              ) : (
                <div className="grid gap-2 text-sm">
                  {gt`Move all windows to`}
                  <Select
                    items={destinations.map((item) => ({
                      value: item.spaceId,
                      label: label(item),
                    }))}
                    value={destination}
                    onValueChange={(id) => setSelected(id ?? "")}
                  >
                    <SelectTrigger aria-label={gt`Move all windows to`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {destinations.map((item) => (
                        <SelectItem key={item.spaceId} value={item.spaceId}>
                          {label(item)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              )}
            </DialogPanel>
            <DialogFooter className="[@media(max-height:340px)]:flex-row [@media(max-height:340px)]:flex-wrap [@media(max-height:340px)]:justify-end">
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                onClick={() => setAction(null)}
              >
                {(gt`Cancel`)}
              </Button>
              {(rename || !blocked) && (
                <Button
                  type="submit"
                  variant={rename ? "default" : "destructive"}
                  disabled={saving || !canSubmit}
                >
                  {rename ? gt`Save` : moving ? gt`Move and delete` : gt`Delete desktop`}
                </Button>
              )}
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
