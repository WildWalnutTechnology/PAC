import { appUsage } from "../analytics";
import { usePacWorkspaceId } from "../workspaceScope";
import { useGT } from "gt-react";
import {
  CheckIcon,
  EllipsisIcon,
  FolderInputIcon,
  ListPlusIcon,
  PencilIcon,
  Trash2Icon,
  MessageSquarePlusIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn, randomUUID } from "~/lib/utils";
import { ChevronIcon, PlusIcon } from "../shell/icons";
import { CategoryName } from "../shell/WorkCategories";
import { usePacWorkspaceSidebarStore } from "../shell/workspaceSidebarStore";
import { moveRelative, useOrderedDrag } from "../useOrderedDrag";
import { tellBotApp, type BotRosterItem } from "./botRoster";
import { BotLayout, assignBot, botSections, emptyBotLayout } from "./botSections.logic";
import { useBotProjects } from "./useBotProjects";
import { useBotStage } from "./BotStage";

export function useBotSections(items: readonly BotRosterItem[]) {
  const gt = useGT();
  const user = usePacWorkspaceSidebarStore((state) => state.userKey);
  const { projects, labels } = useBotProjects(user);
  const [layout, save] = useLocalStorage("pac:bot-sections:" + user, emptyBotLayout, BotLayout);
  const [editing, edit] = useState<{ id?: string; source?: string } | null>(null);
  const { sections, manual, auto, leads } = botSections(
    items,
    projects,
    labels,
    layout,
    gt`Uncategorized`,
  );
  const expand = (id: string | undefined) => {
    if (id && layout.folded.includes(id))
      save((prev) => ({ ...prev, folded: prev.folded.filter((key) => key !== id) }));
  };
  const stage = useBotStage(
    items,
    (key) => expand(manual.get(key) ?? auto.get(key)),
    (key, id) => id.startsWith("custom:") || (manual.has(key) && auto.get(key) === id),
    assign,
  );
  const { pinned } = stage;
  const visible = sections
    .map((section) => ({ ...section, items: section.items.filter((item) => !pinned.has(item.id)) }))
    .filter((section) => section.custom || section.items.length);
  function assign(key: string, id: string | null) {
    save((prev) => assignBot(prev, key, id));
    if (!id) expand(auto.get(key));
  }
  function move(key: string, id: string | null) {
    assign(key, id);
    stage.reveal(key);
  }
  function finish(name: string) {
    edit(null);
    if (!editing || !name) return;
    const { id, source } = editing;
    if (id) {
      save((prev) => ({
        ...prev,
        groups: prev.groups.map((group) => (group.id === id ? { ...group, name } : group)),
      }));
      return;
    }
    const created = "custom:" + randomUUID();
    save((prev) => {
      const next = {
        ...prev,
        groups: [...prev.groups, { id: created, name, keys: [] }],
        order: [created, ...prev.order],
      };
      return source ? assignBot(next, source, created) : next;
    });
    if (source) stage.reveal(source);
    else
      requestAnimationFrame(() =>
        stage.root.current
          ?.querySelector<HTMLButtonElement>(`[data-bot-section="${created}"] button`)
          ?.focus(),
      );
  }
  return { stage, layout, save, editing, edit, finish, move, visible, manual, auto, leads };
}
type Sections = ReturnType<typeof useBotSections>;

export function BotAddMenu({ state, newChat }: { state: Sections; newChat: string }) {
  const environmentId = usePacWorkspaceId();
  const gt = useGT();
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              aria-label={gt`New`}
              render={
                <button
                  type="button"
                  className="grid size-8 shrink-0 place-items-center rounded-full text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus pointer-coarse:size-11"
                />
              }
            />
          }
        >
          <PlusIcon />
        </TooltipTrigger>
        <TooltipPopup side="bottom">{gt`New`}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" finalFocus={!state.editing}>
        <MenuItem
          onClick={() => {
            appUsage(environmentId).action("bot_new_chat_requested");
            tellBotApp({ type: "create" });
          }}
        >
          <MessageSquarePlusIcon />
          {newChat}
        </MenuItem>
        <MenuItem onClick={() => state.edit({})}>
          <ListPlusIcon />
          {gt`New group`}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

export function BotGroupMenu({ state, item }: { state: Sections; item: BotRosterItem }) {
  const gt = useGT();
  const label = gt`Move to group`;
  const current = state.manual.get(item.id);
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              aria-label={label}
              aria-description={item.name}
              render={
                <button
                  type="button"
                  className="absolute top-1/2 right-8 grid size-7 -translate-y-1/2 cursor-pointer place-items-center rounded-full text-sidebar-muted-foreground opacity-0 pointer-events-none group-hover/bot:pointer-events-auto group-hover/bot:opacity-100 group-has-[:focus-visible]/bot:pointer-events-auto group-has-[:focus-visible]/bot:opacity-100 hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 data-popup-open:opacity-100"
                />
              }
            />
          }
        >
          <FolderInputIcon size={14} />
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" finalFocus={!state.editing} className="max-w-64">
        {state.layout.groups.length > 0 && (
          <>
            {state.layout.groups.map((group) => (
              <MenuItem key={group.id} onClick={() => state.move(item.id, group.id)}>
                <span className="min-w-0 flex-1 truncate">{group.name}</span>
                {current === group.id && <CheckIcon aria-hidden />}
              </MenuItem>
            ))}
            <MenuSeparator />
          </>
        )}
        {current && (
          <MenuItem onClick={() => state.move(item.id, null)}>{gt`Remove from group`}</MenuItem>
        )}
        <MenuItem onClick={() => state.edit({ source: item.id })}>
          <ListPlusIcon />
          {gt`New group`}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

export function BotSectionList({
  state,
  renderRow,
}: {
  state: Sections;
  renderRow: (item: BotRosterItem) => ReactNode;
}) {
  const gt = useGT();
  const { visible, editing, edit, finish, layout, save, stage } = state;
  const drag = useOrderedDrag();

  const ids = visible.map((s) => s.id);
  return (
    <>
      {editing && !editing.id && (
        <div className="flex min-h-8 items-center">
          <CategoryName name="" onFinish={finish} />
        </div>
      )}
      {visible.map(({ id, name, custom, items }, index) => {
        const folded = layout.folded.includes(id);
        const toggle = () =>
          save((prev) => ({
            ...prev,
            folded: folded ? prev.folded.filter((key) => key !== id) : [...prev.folded, id],
          }));
        const reorder = (source: string, after: boolean) =>
          save((prev) => {
            const order = [...new Set([...ids, ...prev.order])];
            return { ...prev, order: moveRelative(order, source, id, after) };
          });
        const unread = items.filter((item) => item.unread).length;
        return (
          <section key={id} data-bot-section={id} className="not-first:mt-2">
            <div
              className={cn(
                "group/section flex h-8 items-center gap-1 rounded-lg pr-1 text-sidebar-muted-foreground",
                stage.drag?.target === id && "bg-sidebar-row-active text-sidebar-foreground",
              )}
            >
              {editing?.id === id ? (
                <CategoryName name={name} onFinish={finish} />
              ) : (
                <>
                  <button
                    type="button"
                    aria-expanded={!folded}
                    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                    {...drag.bind("bot-section", id, reorder)}
                    onClick={toggle}
                    onKeyDown={(event) => {
                      if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
                      event.preventDefault();
                      event.stopPropagation();
                      const down = event.key === "ArrowDown";
                      const neighbor = ids[index + (down ? 1 : -1)];
                      if (neighbor)
                        save((prev) => ({
                          ...prev,
                          order: moveRelative(
                            [...new Set([...ids, ...prev.order])],
                            id,
                            neighbor,
                            down,
                          ),
                        }));
                    }}
                    className="flex h-8 min-w-0 flex-1 cursor-grab items-center gap-1 rounded-lg pl-2 text-pac-sm font-semibold outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus active:cursor-grabbing relative after:absolute after:inset-x-2 after:h-0.5 after:rounded-full data-[drop-edge=before]:after:top-0 data-[drop-edge=after]:after:bottom-0 data-drop-edge:after:bg-current"
                  >
                    <span className="truncate">{name}</span>
                    <ChevronIcon direction={folded ? "right" : "down"} size={12} />
                    <span
                      className={cn(
                        "ml-0.5 text-xs font-normal tabular-nums",
                        folded && unread ? "text-pac-running-blue" : "opacity-70",
                      )}
                    >
                      {folded && unread ? unread : custom || items.length > 1 ? items.length : null}
                    </span>
                  </button>
                  {custom && (
                    <Menu>
                      <MenuTrigger
                        aria-label={gt`More options` + " · " + name}
                        render={
                          <button
                            type="button"
                            className="grid size-8 place-items-center rounded-full outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                          />
                        }
                      >
                        <EllipsisIcon size={16} />
                      </MenuTrigger>
                      <MenuPopup align="end" finalFocus={!editing}>
                        <MenuItem onClick={() => edit({ id })}>
                          <PencilIcon />
                          {gt`Rename`}
                        </MenuItem>
                        <MenuItem
                          variant="destructive"
                          onClick={() =>
                            save((prev) => ({
                              ...prev,
                              groups: prev.groups.filter((group) => group.id !== id),
                              order: prev.order.filter((key) => key !== id),
                              folded: prev.folded.filter((key) => key !== id),
                            }))
                          }
                        >
                          <Trash2Icon />
                          {gt`Delete group`}
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  )}
                </>
              )}
            </div>
            {items.length > 0 && (
              <ul className={folded ? "hidden" : "flex flex-col gap-px"}>{items.map(renderRow)}</ul>
            )}
          </section>
        );
      })}
    </>
  );
}
