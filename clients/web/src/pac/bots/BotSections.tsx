import { appUsage } from "../analytics";
import { usePacWorkspaceId } from "../workspaceScope";

import type { usePhoneDrag } from "../touch/usePhoneDrag";
import { useGT } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  EllipsisIcon,
  FolderInputIcon,
  ListPlusIcon,
  PencilIcon,
  Trash2Icon,
  MessageSquarePlusIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn, randomUUID } from "~/lib/utils";
import { ChevronIcon, PlusIcon } from "../shell/icons";
import { CategoryName } from "../shell/WorkCategories";
import { usePacWorkspaceSidebarStore } from "../shell/workspaceSidebarStore";
import { moveRelative, useOrderedDrag } from "../useOrderedDrag";
import { onBotMenuPick, pickInBotMenu, tellBotApp, type BotRosterItem } from "./botRoster";
import {
  BotLayout,
  assignBot,
  botSections,
  createBotGroup,
  departmentSection,
  emptyBotLayout,
  moveToDepartment,
  renameSection,
} from "./botSections.logic";
import { useBotProjects } from "./useBotProjects";
import { useBotStage, type StageDefaults } from "./BotStage";

/** The open name field. Without a kind it names one of PAC's own groups. */
interface Naming {
  readonly kind?: "bot" | "department";
  /** The Bot or section to rename. A new section has none. */
  readonly id?: string;
  /** The conversation to put in the new section. */
  readonly source?: string;
}

export function useBotSections(
  items: readonly BotRosterItem[],
  defaults?: StageDefaults,
  departments?: readonly string[],
) {
  const gt = useGT();
  const user = usePacWorkspaceSidebarStore((state) => state.userKey);
  const { projects, labels } = useBotProjects(user);
  const [layout, save] = useLocalStorage("pac:bot-sections:" + user, emptyBotLayout, BotLayout);
  const [editing, setEditing] = useState<Naming | null>(null);
  const editingRef = useRef(false);
  const edit = (next: Naming | null) => {
    editingRef.current = next !== null;
    setEditing(next);
  };
  const { sections, manual, auto, leads } = botSections(
    items,
    projects,
    labels,
    layout,
    gt`Uncategorized`,
    departments,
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
    (source, other) => {
      const created = "custom:" + randomUUID();
      const base = gt`New group`;
      const names = new Set(sections.map((section) => section.name));
      let name = base;
      for (let n = 2; names.has(name); n++) name = base + " " + n;
      save((prev) => createBotGroup(prev, created, name, [other, source]));
    },
    defaults,
  );
  const { pinned } = stage;
  const visible = sections
    .map((section) => ({ ...section, items: section.items.filter((item) => !pinned.has(item.id)) }))
    .filter((section) => section.custom || section.department || section.items.length);
  function assign(key: string, id: string | null) {
    save((prev) => assignBot(prev, key, id));
    if (!id) expand(auto.get(key));
  }
  function move(key: string, id: string | null) {
    assign(key, id);
    stage.reveal(key);
  }
  function focusSection(id: string) {
    requestAnimationFrame(() =>
      stage.root.current
        ?.querySelector<HTMLButtonElement>(`[data-bot-section="${CSS.escape(id)}"] button`)
        ?.focus(),
    );
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the Bot app's menu lives in another document and reports its picks as messages.
  useEffect(() =>
    onBotMenuPick((picked) => {
      if (departments === undefined) return;
      if (picked.pick === "department-renamed") {
        save((prev) => renameSection(prev, picked.from, picked.to));
        return;
      }
      if (!items.some((item) => item.kind === "bot" && item.id === picked.id)) return;
      if (picked.pick === "rename") return edit({ kind: "bot", id: picked.id });
      if (picked.pick === "new-department") return edit({ kind: "department", source: picked.id });
      save((prev) => moveToDepartment(prev, picked.id, picked.name, !!picked.created));
      stage.reveal(picked.id);
    }),
  );
  function finish(name: string) {
    // Enter and Escape keep the keyboard in the list. A click elsewhere has already moved it.
    const here = stage.root.current?.contains(document.activeElement);
    edit(null);
    if (!editing) return;
    const { kind, id, source } = editing;
    if (kind === "bot" && id) {
      const bot = items.find((item) => item.id === id && item.kind === "bot");
      if (bot && name && name !== bot.name) tellBotApp({ type: "rename-bot", id, name });
      if (here) stage.reveal(id);
      return;
    }
    if (kind === "department") {
      const current = sections.find((section) => section.id === id)?.name;
      if (source && name) {
        const created = !sections.some((section) => section.id === departmentSection(name));
        tellBotApp({ type: "add-department", id: source, name });
        pickInBotMenu({ pick: "department", id: source, name, created });
      } else if (current && name && name !== current) {
        tellBotApp({ type: "rename-department", name: current, to: name });
      }
      if (here && source) stage.reveal(source);
      else if (here && id) focusSection(id);
      return;
    }
    if (!name) return;
    if (id) {
      save((prev) => ({
        ...prev,
        groups: prev.groups.map((group) => (group.id === id ? { ...group, name } : group)),
      }));
      return;
    }
    const created = "custom:" + randomUUID();
    save((prev) => createBotGroup(prev, created, name, source ? [source] : []));
    if (source) stage.reveal(source);
    else focusSection(created);
  }
  return {
    stage,
    layout,
    save,
    editing,
    isEditing: () => editingRef.current,
    edit,
    finish,
    move,
    visible,
    manual,
    auto,
    leads,
  };
}
type Sections = ReturnType<typeof useBotSections>;

export function BotAddMenu({
  state,
  newChat,
  canCreateBot,
}: {
  state: Sections;
  newChat: string;
  canCreateBot: boolean;
}) {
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
      <MenuPopup align="end" finalFocus={() => !state.isEditing()}>
        <MenuItem
          onClick={() => {
            appUsage(environmentId).action("bot_new_chat_requested");
            tellBotApp({ type: "create" });
          }}
        >
          <MessageSquarePlusIcon />
          {newChat}
        </MenuItem>
        {canCreateBot && (
          <MenuItem onClick={() => tellBotApp({ type: "sidebar-new-bot" })}>
            <BotIcon />
            {gt`New bot`}
          </MenuItem>
        )}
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
      <MenuPopup align="end" finalFocus={() => !state.isEditing()} className="max-w-64">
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

function SectionName({ state, name }: { state: Sections; name: string }) {
  const gt = useGT();
  return (
    <CategoryName
      name={name}
      onFinish={state.finish}
      {...(state.editing?.kind === "department" && {
        label: gt`Department name`,
        maxLength: 60,
      })}
    />
  );
}

export function BotSectionList({
  phone,
  state,
  renderRow,
}: {
  state: Sections;
  renderRow: (item: BotRosterItem) => ReactNode;
  phone?: {
    manage: (id: string) => void;
    bind: ReturnType<typeof usePhoneDrag>;
  };
}) {
  const gt = useGT();
  const { visible, editing, isEditing, edit, layout, save, stage } = state;
  const drag = useOrderedDrag();

  const ids = visible.map((s) => s.id);
  return (
    <>
      {!phone && editing && !editing.id && (
        <div className="flex min-h-8 items-center">
          <SectionName state={state} name="" />
        </div>
      )}
      {visible.map(({ id, name, custom, department, items }, index) => {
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
              {!phone && editing?.kind !== "bot" && editing?.id === id ? (
                <SectionName state={state} name={name} />
              ) : (
                <>
                  <button
                    type="button"
                    aria-expanded={!folded}
                    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                    {...(phone
                      ? phone.bind(
                          id,
                          "[data-bot-list]",
                          "data-bot-section",
                          (target) => target !== id && ids.includes(target),
                          (target) =>
                            save((prev) => ({
                              ...prev,
                              order: moveRelative(
                                [...new Set([...ids, ...prev.order])],
                                id,
                                target,
                                ids.indexOf(target) > index,
                              ),
                            })),
                        )
                      : drag.bind("bot-section", id, reorder))}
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
                    <span className="truncate">
                      {phone ? name : name}
                    </span>
                    <ChevronIcon direction={folded ? "right" : "down"} size={12} />
                    <span
                      className={cn(
                        "ml-0.5 text-xs font-normal tabular-nums",
                        folded && unread ? "text-pac-running-blue" : "opacity-70",
                      )}
                    >
                      {folded && unread
                        ? unread
                        : custom || items.length !== 1
                          ? items.length
                          : null}
                    </span>
                  </button>
                  {(custom || department) &&
                    (phone ? (
                      <button
                        type="button"
                        aria-label={gt`More options` + " · " + name}
                        className="grid size-11 place-items-center"
                        onClick={() => phone.manage(id)}
                      >
                        <span>
                          <EllipsisIcon size={16} />
                        </span>
                      </button>
                    ) : (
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
                        <MenuPopup align="end" finalFocus={() => !isEditing()}>
                          <MenuItem
                            onClick={() => edit(department ? { kind: "department", id } : { id })}
                          >
                            <PencilIcon />
                            {gt`Rename`}
                          </MenuItem>
                          <MenuItem
                            variant="destructive"
                            onClick={() =>
                              department
                                ? tellBotApp({ type: "delete-department", name })
                                : save((prev) => ({
                                    ...prev,
                                    groups: prev.groups.filter((group) => group.id !== id),
                                    order: prev.order.filter((key) => key !== id),
                                    folded: prev.folded.filter((key) => key !== id),
                                  }))
                            }
                          >
                            <Trash2Icon />
                            {department ? gt`Delete` : gt`Delete group`}
                          </MenuItem>
                        </MenuPopup>
                      </Menu>
                    ))}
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
