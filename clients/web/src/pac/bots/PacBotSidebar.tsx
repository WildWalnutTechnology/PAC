import { appUsage } from "../analytics";
import { usePacWorkspaceId } from "../workspaceScope";
import { BotAvatar, buddyStateOf } from "@pac/mascot";
import { CrownIcon, UsersIcon } from "lucide-react";
import { createPortal } from "react-dom";
import { cardPosition } from "./useBotDrag";
import { useGT } from "gt-react";

import { ensureLocalApi } from "~/localApi";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "~/contextMenuSource";
import { openCommandPalette } from "~/commandPaletteBus";
import { useSidebar } from "~/components/ui/sidebar";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { PacSkeleton } from "../PacSkeletons";
import { PacSidebarToolbar } from "../shell/PacSidebarToolbar";
import { PacStatusDot } from "../shell/PacStatusDot";
import { BotGroupAvatar } from "./BotGroupAvatar";
import { StageButton, type StageRow } from "./BotStage";
import { tellBotApp, useBotAppConnected, useBotRoster, type BotRosterItem } from "./botRoster";

import { BotAddMenu, BotGroupMenu, BotSectionList, useBotSections } from "./BotSections";

export function PacBotSidebar() {
  const gt = useGT();
  const { toggleSidebar } = useSidebar();
  const roster = useBotRoster();
  const connected = useBotAppConnected();
  const state = useBotSections(roster.items);
  const { stage } = state;
  const { drag, floating, root, card, grid, panel, pinned } = stage;
  const overStage = typeof drag?.target === "number";
  const renderRow = (item: BotRosterItem) => (
    <BotRow
      key={item.id}
      item={item}
      menus={connected && roster.menus === true}
      active={item.id === roster.selected}
      sections={state}
      {...stage.row(item.id)}
    />
  );
  const newLabel = gt({
    context: "PAC workspace sidebar button: start a conversation",
  })`New chat`;
  return (
    <div
      ref={root}
      data-pac-sidebar-surface=""
      data-pac-bot-sidebar=""
      data-dragging={floating ? "" : undefined}
      className="@container flex h-full min-h-0 w-full flex-col bg-sidebar text-xs text-sidebar-foreground"
    >
      <header className="pac-sidebar-gutter relative flex shrink-0 flex-col">
        {floating && !pinned.size && (
          <div
            data-pin-zone=""
            className={cn(
              "absolute inset-1 z-10 flex items-center rounded-xl bg-sidebar pl-4 text-sidebar-muted-foreground",
              overStage && "bg-sidebar-row-active text-sidebar-foreground",
            )}
          >{gt`Pin`}</div>
        )}
        <PacSidebarToolbar
          title={gt`BOTS`}
          beforeSearch={<BotAddMenu state={state} newChat={newLabel} />}
          onSearch={(event) => {
            event.currentTarget.focus();
            openCommandPalette();
          }}
          onToggleSidebar={toggleSidebar}
        />
      </header>
      {drag &&
        floating &&
        createPortal(
          <div
            ref={card}
            aria-hidden
            data-bot-drag-card=""
            className="pointer-events-none fixed top-0 left-0 z-80 flex w-24 flex-col items-center gap-1 rounded-2xl border border-foreground/10 bg-card/95 px-2 py-2 text-xs text-foreground shadow-2xl backdrop-blur-md select-none will-change-transform"
            style={{ transform: cardPosition(drag.x, drag.y) }}
          >
            <Portrait item={floating} tile floating />
            <span className="w-full truncate text-center">{floating.name}</span>
          </div>,
          document.body,
        )}
      <div
        data-pac-bot-stage=""
        ref={panel}
        style={{ height: drag?.height }}
        className={cn(
          "mx-2 shrink-0 overflow-x-hidden overflow-y-auto overscroll-contain rounded-xl",
          stage.hasList ? "max-h-[55%]" : "max-h-[calc(100%-7rem)]",
          overStage && "bg-sidebar-row-active",
        )}
      >
        {pinned.size > 0 && (
          <ul
            ref={grid}
            className="relative grid grid-cols-3 gap-x-1 gap-y-2 py-2 @[340px]:grid-cols-4"
          >
            {stage.tiles.map((tile) =>
              tile ? (
                renderRow(tile)
              ) : (
                <li key="gap" aria-hidden className="flex flex-col items-center gap-0.5 py-1">
                  <span className="aspect-square w-full max-w-[68px]" />
                  <span className="h-4" />
                </li>
              ),
            )}
          </ul>
        )}
      </div>
      <div
        data-bot-list=""
        className="flex min-h-0 flex-1 flex-col pac-sidebar-gutter overflow-x-hidden overflow-y-auto pb-3"
      >
        {!state.editing && !state.visible.length && roster.items.length === 0 && connected ? (
          <p className="px-2 py-1 text-pac-sm text-sidebar-muted-foreground">{gt`No bots yet`}</p>
        ) : !state.editing && !state.visible.length && roster.items.length === 0 ? (
          // The first visit on this computer: the app's list arrives with the app.
          <div aria-hidden className="flex flex-col">
            {[62, 48, 56].map((width, index) => (
              <div key={width} className="flex h-[54px] items-center gap-2.5 px-2">
                <PacSkeleton index={index} className="size-9 rounded-full" />
                <PacSkeleton index={index} className="h-3" style={{ width: `${width}%` }} />
              </div>
            ))}
          </div>
        ) : (
          <BotSectionList state={state} renderRow={renderRow} />
        )}
      </div>
    </div>
  );
}

function BotRow(
  props: StageRow & {
    readonly sections: ReturnType<typeof useBotSections>;
    readonly menus: boolean;
    readonly item: BotRosterItem;
    readonly active: boolean;
  },
) {
  const gt = useGT();
  const { item, tile } = props;
  const dragging = props.sections.stage.drag;
  const environmentId = usePacWorkspaceId();
  const open = () => {
    if (!props.active)
      appUsage(environmentId).action(
        item.kind === "group" ? "bot_group_selected" : "bot_chat_selected",
      );
    tellBotApp({ type: "open", id: item.id });
  };
  return (
    <li
      className={cn(
        "group/bot relative min-w-0",
        dragging && "pointer-events-none",
        dragging?.id === item.id && (tile ? "opacity-0" : "opacity-30"),
      )}
      data-pac-bot-row={item.id}
      data-drag-source={dragging?.id === item.id ? "" : undefined}
    >
      <button
        type="button"
        {...props.dragProps}
        aria-label={tile ? item.name : undefined}
        data-pac-active={props.active ? "true" : undefined}
        aria-current={props.active ? "page" : undefined}
        className={cn(
          "flex w-full cursor-pointer items-center rounded-pac-card select-none outline-none hover:bg-sidebar-row-hover data-[pac-active=true]:bg-sidebar-row-active focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
          tile
            ? "flex-col gap-0.5 py-1"
            : "min-h-[54px] gap-2.5 px-2 pr-9 text-left group-hover/bot:pr-16 group-has-[:focus-visible]/bot:pr-16 pointer-coarse:pr-16",
        )}
        onClick={open}
        onKeyDown={(event) => {
          props.dragProps.onKeyDown(event);
          openContextMenuFromKeyboard(event);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (props.menus) {
            tellBotApp({
              type: "roster-menu",
              kind: item.kind,
              id: item.id,
              x: event.clientX,
              y: event.clientY,
            });
            return;
          }
          // Older ACO versions only understand open/create.
          const row = event.currentTarget;
          void ensureLocalApi()
            .contextMenu.show(
              [
                { id: "open", label: gt`Open conversation` },
                { id: "copy", label: gt`Copy` },
              ],
              { x: event.clientX, y: event.clientY },
              contextMenuSourceOf(event),
            )
            .then((action) => {
              if (!row.isConnected) return;
              if (action === "open") open();
              if (action === "copy") return navigator.clipboard.writeText(item.name);
            });
        }}
      >
        <Portrait item={item} tile={tile} />
        {tile ? (
          <Tooltip>
            <TooltipTrigger render={<span className="w-full truncate px-1 text-center text-xs" />}>
              {item.name}
            </TooltipTrigger>
            <TooltipPopup>{item.name}</TooltipPopup>
          </Tooltip>
        ) : (
          <>
            <span className="flex min-w-0 flex-1 flex-col gap-px">
              <span
                className={
                  item.unread ? "truncate text-sm font-semibold" : "truncate text-sm font-medium"
                }
              >
                {props.sections.leads.has(item.id) && (
                  <CrownIcon
                    aria-label={gt`Supervisor`}
                    size={14}
                    className="mr-1 inline-block align-text-bottom text-sidebar-muted-foreground"
                  />
                )}
                {item.name}
              </span>
              <span className="truncate text-pac-sm leading-4.5 text-sidebar-muted-foreground">
                {item.preview ||
                  (props.menus ? gt`No messages yet` : item.kind === "group" ? gt`Chat` : gt`Bot`)}
              </span>
            </span>
            {item.busy ? (
              <PacStatusDot status="running" />
            ) : item.unread ? (
              <span
                aria-hidden
                className="mx-0.5 size-2 shrink-0 rounded-full bg-pac-running-blue"
              />
            ) : null}
          </>
        )}
      </button>
      {!tile && <BotGroupMenu state={props.sections} item={item} />}
      <StageButton tile={tile} name={item.name} toggle={props.toggle} />
    </li>
  );
}

function Portrait({
  item,
  tile,
  floating = false,
}: {
  item: BotRosterItem;
  tile: boolean;
  floating?: boolean;
}) {
  const avatar = item.avatar || (item.character ? `cast:${item.character}` : null);
  const pose = buddyStateOf(item.pose ?? (item.busy ? "running" : "idle"));
  return (
    <span
      className={cn(
        "pointer-events-none relative grid shrink-0 place-items-center text-sidebar-muted-foreground",
        tile
          ? "aspect-square w-full max-w-[68px] [&>:first-child]:size-full! [&>svg:first-child]:-translate-y-0.5 [&>svg:first-child]:scale-110"
          : "size-9",
      )}
    >
      {item.kind === "group" ? (
        item.members?.length ? (
          <BotGroupAvatar members={item.members} size={tile ? 76 : 36} />
        ) : (
          <span className="grid place-items-center">
            <UsersIcon size={tile ? 38 : 22} />
          </span>
        )
      ) : (
        <BotAvatar
          bot={{ botId: item.id, name: item.name, avatar }}
          size={tile ? 76 : 36}
          state={pose}
          motion
          interactive={!floating}
          follow={!floating}
          stage={tile}
        />
      )}
      {tile && !floating && (item.busy || item.unread) && (
        <span className="absolute right-0.5 bottom-0.5 grid size-3 place-items-center rounded-full bg-sidebar">
          {item.busy ? (
            <PacStatusDot status="running" />
          ) : (
            <span className="size-2.5 rounded-full bg-pac-running-blue" />
          )}
        </span>
      )}
    </span>
  );
}
