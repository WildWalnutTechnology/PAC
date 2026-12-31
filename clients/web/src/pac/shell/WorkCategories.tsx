import { cn, randomUUID } from "~/lib/utils";
import { Categories } from "./projectLayout.logic";
import { useGT } from "gt-react";
import { CheckIcon, EllipsisIcon, PencilIcon, Trash2Icon, XIcon } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { SidebarRowSlot, useSidebarRows, type SidebarRow, type SidebarAnchor } from "./SidebarRows";
import { moveRelative, useOrderedDrag } from "../useOrderedDrag";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { ChevronIcon, PlusIcon } from "./icons";


export const WorkCategoryList = Categories;

export function useWorkCategories(userKey: string) {
  const [categories, setCategories] = useLocalStorage(
    `pac:work-categories:${userKey}`,
    [],
    WorkCategoryList,
  );
  const [creation, setCreation] = useState<{ key: string | null } | null>(null);
  const creatingRef = useRef(false);
  const startCreating = (key: string | null = null) => {
    creatingRef.current = true;
    setCreation({ key });
  };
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
    creatingRef.current = false;
    setCreation(null);
  };
  return {
    categories,
    setCategories,
    idFor,
    assign,
    creating: creation !== null,
    isCreating: () => creatingRef.current,
    startCreating,
    finishCreating,
  };
}

export function CategoryName(props: {
  readonly name: string;
  readonly onFinish: (name: string) => void;
  readonly label?: string;
  readonly maxLength?: number;
  readonly tile?: boolean;
}) {
  const gt = useGT();
  const label = props.label ?? gt`Group name`;
  const inputRef = useRef<HTMLInputElement>(null);
  const settledRef = useRef(false);
  const finish = (value: string) => {
    if (settledRef.current) return;
    settledRef.current = true;
    props.onFinish(value);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus and select the mounted rename input if popup teardown raced with autoFocus.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    if (document.activeElement !== input) input.focus({ preventScroll: true });
    input.select();
  }, []);
  const input = (
    <input
      ref={inputRef}
      autoFocus
      aria-label={label}
      placeholder={label}
      maxLength={props.maxLength}
      className={cn(
        "h-8 min-w-0 flex-1 rounded-lg bg-sidebar px-2 text-sm text-sidebar-foreground outline-none ring-1 ring-inset ring-pac-focus",
        props.tile && "-my-1 h-6 w-full flex-none rounded-md px-1 text-center text-xs",
      )}
      defaultValue={props.name}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={props.label ? undefined : (e) => finish(e.currentTarget.value.trim())}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key !== "Escape" && e.key !== "Enter") return;
        e.preventDefault();
        e.stopPropagation();
        finish(e.key === "Escape" ? "" : e.currentTarget.value.trim());
      }}
    />
  );
  if (!props.label) return input;
  return (
    <div
      className={cn("flex min-w-0 flex-1 items-center gap-0.5", props.tile && "relative w-full")}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) finish("");
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.stopPropagation();
          finish("");
        }
      }}
    >
      {input}
      <div
        className={cn(
          "flex items-center",
          props.tile &&
            "absolute bottom-full left-1/2 mb-1 -translate-x-1/2 rounded-full bg-sidebar shadow-sm",
        )}
      >
        <button
          type="button"
          aria-label={gt`Save`}
          className="grid size-7 shrink-0 place-items-center rounded-full text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => finish(inputRef.current?.value.trim() ?? "")}
        >
          <CheckIcon size={15} />
        </button>
        <button
          type="button"
          aria-label={gt`Cancel`}
          className="grid size-7 shrink-0 place-items-center rounded-full text-sidebar-muted-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => finish("")}
        >
          <XIcon size={15} />
        </button>
      </div>
    </div>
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

  const [editing, setEditing] = useState<string | null>(null);
  const editingRef = useRef(false);
  const startEditing = (id: string) => {
    editingRef.current = true;
    setEditing(id);
  };
  const [target, setTarget] = useState<string | null>(null);
  const drag = useOrderedDrag();
  const cards = useSidebarRows(
    props.layout.flatMap((section) =>
      section.collapsed
        ? []
        : section.items.map((item) => ({ key: item.key, ...props.estimateCard(item) })),
    ),
    props.anchor,
    16,
  );
  const newWorkspace = props.createLabel ?? gt`New workspace`;
  const pinnedLabel = gt({ context: "Work sidebar: pinned workspaces" })`Pinned`;
  const uncategorizedLabel =
    (gt`Uncategorized`);
  return (
    <>
      {props.layout.map((section, index) => {
        const { id, collapsed, items, kind } = section;

        const showCards = !collapsed && items.length > 0;
        const custom = kind === "custom";
        const create = newWorkspace;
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
              className="flex min-w-0 flex-col"
            >
              <div
                className="flex h-8 items-center gap-1 rounded-lg pr-1 text-sidebar-muted-foreground data-[target=true]:bg-sidebar-row-active data-[target=true]:ring-1 data-[target=true]:ring-inset data-[target=true]:ring-pac-focus"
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
                      editingRef.current = false;
                      if (value && value !== name)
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
                      className="flex h-8 min-w-0 flex-1 items-center gap-1 rounded-lg border-pac-focus pl-2 text-pac-sm font-semibold outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus data-[drop-edge=before]:border-t-2 data-[drop-edge=after]:border-b-2 [&[draggable=true]]:cursor-grab [&[draggable=true]]:active:cursor-grabbing"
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
                      <span className="truncate">{name}</span>
                      <ChevronIcon size={12} direction={collapsed ? "right" : "down"} />
                      {custom && (
                        <span className="ml-0.5 text-xs font-normal tabular-nums opacity-70">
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
                        <PopoverPopup
                          padding="compact"
                          align="end"
                          finalFocus={() => !editingRef.current}
                        >
                          <button
                            type="button"
                            className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-sm hover:bg-accent"
                            onClick={() => startEditing(id)}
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
                  </>
                )}
              </div>
              {showCards && (
                <ul className="mt-1 mb-2 flex flex-col gap-pac-sidebar-section">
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
