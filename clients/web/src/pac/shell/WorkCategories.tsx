import { cn, randomUUID } from "~/lib/utils";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { EllipsisIcon, FolderIcon, PencilIcon, PinIcon, Trash2Icon } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { SidebarRowSlot, useSidebarRows, type SidebarRow, type SidebarAnchor } from "./SidebarRows";
import { moveRelative, useOrderedDrag } from "../useOrderedDrag";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { ChevronIcon, PlusIcon } from "./icons";
import { usePaperTouch } from "./pacPhone";
import { spaceSidebarIcon, spaceSidebarRow } from "./spaceSidebarStyles";

export const WorkCategoryList = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    keys: Schema.Array(Schema.String),
    collapsed: Schema.Boolean,
  }),
);

export function useWorkCategories(userKey: string) {
  const [categories, setCategories] = useLocalStorage(
    `pac:work-categories:${userKey}`,
    [],
    WorkCategoryList,
  );
  const [creation, setCreation] = useState<{ key: string | null } | null>(null);
  const startCreating = (key: string | null = null) => setCreation({ key });
  const membership = new Map(categories.flatMap((c) => c.keys.map((key) => [key, c.id] as const)));
  const idFor = (key: string) => membership.get(key) ?? "";
  const assign = (key: string, id: string) => {
    if (idFor(key) === id) return;
    setCategories((current) =>
      current.map((c) => {
        if (c.id === id) return { ...c, collapsed: false, keys: [...c.keys, key] };
        return c.keys.includes(key) ? { ...c, keys: c.keys.filter((k) => k !== key) } : c;
      }),
    );
  };
  const finishCreating = (name: string) => {
    if (name && creation) {
      const { key: source } = creation;
      const id = randomUUID();
      setCategories((current) => [
        ...current.map((c) =>
          source && c.keys.includes(source)
            ? { ...c, keys: c.keys.filter((key) => key !== source) }
            : c,
        ),
        { id, name, keys: source ? [source] : [], collapsed: false },
      ]);
    }
    setCreation(null);
  };
  return {
    categories,
    setCategories,
    idFor,
    assign,
    creating: creation !== null,
    startCreating,
    finishCreating,
  };
}

export function CategoryName(props: {
  readonly name: string;
  readonly onFinish: (name: string) => void;
}) {
  const gt = useGT();
  return (
    <input
      autoFocus
      aria-label={gt`Group name`}
      placeholder={gt`Group name`}
      className="h-8 min-w-0 flex-1 rounded-lg bg-sidebar px-2 text-sm outline-none ring-1 ring-inset ring-pac-focus"
      defaultValue={props.name}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => props.onFinish(e.currentTarget.value.trim())}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key !== "Escape" && e.key !== "Enter") return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") e.currentTarget.value = "";
        e.currentTarget.blur();
      }}
    />
  );
}

interface WorkNode {
  readonly key: string;
}

export function workCategoryLayout<N extends WorkNode>(
  state: ReturnType<typeof useWorkCategories>,
  nodes: readonly N[],
  isCollapsed: (section: string) => boolean,
  isPinned: (node: N) => boolean,
) {
  const pinned: N[] = [];
  const buckets = new Map<string, N[]>();
  for (const node of nodes) {
    // A pin changes placement only. Keep membership for when the workspace is unpinned.
    if (isPinned(node)) {
      pinned.push(node);
      continue;
    }
    const id = state.idFor(node.key);
    const items = buckets.get(id) ?? [];
    items.push(node);
    buckets.set(id, items);
  }
  return [
    {
      kind: "pinned" as const,
      id: "work-pinned",
      collapsed: isCollapsed("work-pinned"),
      items: pinned,
    },
    ...state.categories.map((category) => ({
      kind: "custom" as const,
      ...category,
      items: buckets.get(category.id) ?? [],
    })),
    {
      kind: "uncategorized" as const,
      id: "work-uncategorized",
      collapsed: isCollapsed("work-uncategorized"),
      items: buckets.get("") ?? [],
    },
  ];
}

export type WorkSectionTarget = Pick<ReturnType<typeof workCategoryLayout>[number], "kind" | "id">;

export function WorkCategories<N extends WorkNode>(props: {
  readonly anchor: SidebarAnchor | "selection" | null;
  readonly variant?: "space";
  readonly state: ReturnType<typeof useWorkCategories>;
  readonly layout: ReturnType<typeof workCategoryLayout<N>>;
  readonly createLabel?: string;
  readonly onNewWorkspace: (section: WorkSectionTarget) => void;
  readonly onToggleSection: (section: string) => void;
  /** Stands in for the cards of a collapsed section. */
  readonly renderMark?: (items: readonly N[]) => ReactNode;
  readonly estimateCard: (item: N) => Omit<SidebarRow, "key">;
  readonly renderCard: (node: N, showComputer: boolean, siblings: readonly N[]) => ReactNode;
  readonly draggingKey: string | null;
  readonly onDropDone: () => void;
}) {
  const gt = useGT();
  const { setCategories, assign } = props.state;
  const space = props.variant === "space";
  const touch = usePaperTouch();
  const [editing, setEditing] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const drag = useOrderedDrag();
  const cards = useSidebarRows(
    props.layout.flatMap((section) =>
      section.collapsed
        ? []
        : section.items.map((item) => ({ key: item.key, ...props.estimateCard(item) })),
    ),
    props.anchor,
    space ? 8 : 16,
  );
  const newWorkspace = props.createLabel ?? gt`New workspace`;
  const pinnedLabel = gt({ context: "Work sidebar: pinned workspaces" })`Pinned`;
  const uncategorizedLabel =
    touch && !space && !props.state.categories.length ? gt`Projects` : gt`Uncategorized`;
  return (
    <>
      {props.layout.map((section, index) => {
        const { id, collapsed, items, kind } = section;
        if (touch && !space && kind === "pinned" && items.length === 0) return null;
        const showCards = !collapsed && items.length > 0;
        const custom = kind === "custom";
        const create = newWorkspace;
        const GroupIcon = kind === "pinned" ? PinIcon : FolderIcon;
        const name = custom ? section.name : kind === "pinned" ? pinnedLabel : uncategorizedLabel;
        const canDrop = kind !== "pinned" && props.draggingKey !== null;
        const move = (source: string, after: boolean) =>
          setCategories((current) => {
            const from = current.find((c) => c.id === source);
            const to = current.find((c) => c.id === id);
            return from && to ? moveRelative(current, from, to, after) : current;
          });
        const toggle = () =>
          custom
            ? setCategories((current) =>
                current.map((c) => (c.id === id ? { ...c, collapsed: !c.collapsed } : c)),
              )
            : props.onToggleSection(id);
        return (
          <Fragment key={id}>
            {kind === "uncategorized" && props.state.creating && (
              <li className="flex min-h-8 items-center">
                <CategoryName name="" onFinish={props.state.finishCreating} />
              </li>
            )}
            <li
              data-pac-work-section={kind}
              data-pac-category={custom ? id : undefined}
              className={cn("flex min-w-0 flex-col", space && showCards && "not-last:mb-3")}
            >
              <div
                className={cn(
                  "flex items-center gap-1 rounded-lg text-sidebar-muted-foreground data-[target=true]:bg-sidebar-row-active data-[target=true]:ring-1 data-[target=true]:ring-inset data-[target=true]:ring-pac-focus",
                  space
                    ? "relative h-9 [&_[data-pac-work-section-action]]:relative pr-2 hover:bg-sidebar-row-hover"
                    : "h-8 pr-1",
                )}
                data-pac-work-section-header=""
                data-target={canDrop && target === id}
                onDragOver={(e) => {
                  if (!canDrop || !props.draggingKey) return;
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = "move";
                  setTarget(id);
                }}
                onDragLeave={(e) => {
                  if (!(
                    e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)
                  ))
                    setTarget(null);
                }}
                onDrop={(e) => {
                  if (!canDrop || !props.draggingKey) return;
                  e.preventDefault();
                  e.stopPropagation();
                  assign(props.draggingKey, custom ? id : "");
                  if (!custom && collapsed) props.onToggleSection(id);
                  setTarget(null);
                  props.onDropDone();
                }}
              >
                {editing === id ? (
                  <CategoryName
                    name={name}
                    onFinish={(value) => {
                      if (value)
                        setCategories((current) =>
                          current.map((c) => (c.id === id ? { ...c, name: value } : c)),
                        );
                      setEditing(null);
                    }}
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      {...(custom ? drag.bind("category", id, move) : {})}
                      className={cn(
                        "flex-1 outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus [&[draggable=true]]:cursor-grab [&[draggable=true]]:active:cursor-grabbing border-pac-focus data-[drop-edge=before]:border-t-2 data-[drop-edge=after]:border-b-2",
                        space
                          ? `${spaceSidebarRow} font-normal text-sidebar-foreground after:absolute after:inset-0 after:rounded-lg`
                          : "flex h-8 min-w-0 items-center gap-1 rounded-lg pl-2 text-pac-sm font-semibold",
                      )}
                      aria-expanded={!collapsed}
                      onClick={toggle}
                      aria-keyshortcuts={custom ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
                      onKeyDown={(e) => {
                        if (!custom || !e.altKey || !["ArrowUp", "ArrowDown"].includes(e.key))
                          return;
                        e.preventDefault();
                        const down = e.key === "ArrowDown";
                        const neighbor = props.layout[index + (down ? 1 : -1)];
                        if (neighbor?.kind === "custom") move(neighbor.id, !down);
                      }}
                    >
                      {space && <GroupIcon aria-hidden className={spaceSidebarIcon} />}
                      <span className="truncate">{name}</span>
                      {!space && <ChevronIcon size={12} direction={collapsed ? "right" : "down"} />}
                      {custom && (
                        <span
                          className={
                            space ? "sr-only" : "ml-0.5 text-xs font-normal tabular-nums opacity-70"
                          }
                        >
                          {items.length}
                        </span>
                      )}
                      {collapsed && props.renderMark?.(items)}
                    </button>
                    {custom && (
                      <Popover>
                        <PopoverTrigger
                          aria-label={gt`More options` + " · " + name}
                          render={
                            <button
                              type="button"
                              data-pac-work-section-action=""
                              className="grid size-8 place-items-center rounded-full hover:bg-sidebar-row-hover"
                            />
                          }
                        >
                          <EllipsisIcon size={16} />
                        </PopoverTrigger>
                        <PopoverPopup padding="compact" align="end">
                          <button
                            type="button"
                            className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-sm hover:bg-accent"
                            onClick={() => setEditing(id)}
                          >
                            <PencilIcon size={14} />
                            {gt`Rename`}
                          </button>
                          <button
                            type="button"
                            className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-sm text-destructive hover:bg-accent"
                            onClick={() =>
                              setCategories((current) => current.filter((c) => c.id !== id))
                            }
                          >
                            <Trash2Icon size={14} />
                            {gt`Delete group`}
                          </button>
                        </PopoverPopup>
                      </Popover>
                    )}
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            data-pac-work-section-action=""
                            aria-label={create + " · " + name}
                            className="grid size-8 shrink-0 place-items-center rounded-full outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                            onClick={() => props.onNewWorkspace({ kind, id })}
                          />
                        }
                      >
                        <PlusIcon size={16} />
                      </TooltipTrigger>
                      <TooltipPopup side="top">{create}</TooltipPopup>
                    </Tooltip>
                    {space && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none flex shrink-0 items-center gap-1 text-xs tabular-nums text-sidebar-muted-foreground"
                      >
                        {items.length}
                        <ChevronIcon size={14} direction={collapsed ? "right" : "down"} />
                      </span>
                    )}
                  </>
                )}
              </div>
              {showCards && (
                <ul
                  className={
                    space
                      ? "mt-1 flex flex-col gap-2"
                      : "mt-1 mb-2 flex flex-col gap-pac-sidebar-section"
                  }
                >
                  {items.map((item) => (
                    <SidebarRowSlot
                      key={item.key}
                      row={cards.get(item.key)!}
                      render={() => props.renderCard(item, true, items)}
                    />
                  ))}
                </ul>
              )}
            </li>
          </Fragment>
        );
      })}
    </>
  );
}
