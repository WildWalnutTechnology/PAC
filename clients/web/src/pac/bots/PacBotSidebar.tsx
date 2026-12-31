import { appUsage } from "../analytics";
import { usePacWorkspaceId } from "../workspaceScope";
import { Portrait, BotListLabel } from "./BotListLabel";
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
import { CategoryName } from "../shell/WorkCategories";
import { BotStageGrid, StageButton, type StageRow } from "./BotStage";
import { tellBotApp, useBotAppConnected, useBotRoster, type BotRosterItem } from "./botRoster";

import { BotAddMenu, BotGroupMenu, BotSectionList, useBotSections } from "./BotSections";

export function PacBotSidebar() {
  const gt = useGT();
  const { toggleSidebar } = useSidebar();
  const roster = useBotRoster();
  const connected = useBotAppConnected();
  // Only a connected app can rename or delete a department.
  const state = useBotSections(roster.items, undefined, connected ? roster.departments : undefined);
  const { stage } = state;
  const { drag, floating, root, card, pinned } = stage;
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
          beforeSearch={
            <BotAddMenu
              state={state}
              newChat={newLabel}
              canCreateBot={connected && roster.canCreateBot === true}
            />
          }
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
      <BotStageGrid stage={stage} renderRow={renderRow} />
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
  const { editing } = props.sections;
  if (editing?.kind === "bot" && editing.id === item.id)
    return (
      <li className="min-w-0" data-pac-bot-row={item.id}>
        <div
          className={cn(
            "flex w-full items-center rounded-pac-card",
            tile ? "flex-col gap-0.5 py-1" : "min-h-[54px] gap-2.5 px-2",
            props.active && "bg-sidebar-row-active",
          )}
        >
          <Portrait item={item} tile={tile} />
          <CategoryName
            name={item.name}
            label={gt`Name`}
            maxLength={100}
            tile={tile}
            onFinish={props.sections.finish}
          />
        </div>
      </li>
    );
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
              // Names are typed in this list, not in the app's page.
              names: true,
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
          <BotListLabel item={item} lead={props.sections.leads.has(item.id)} menus={props.menus} />
        )}
      </button>
      {!tile && <BotGroupMenu state={props.sections} item={item} />}
      <StageButton tile={tile} name={item.name} toggle={props.toggle} />
    </li>
  );
}
