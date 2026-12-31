

import { useGT, useLocale } from "gt-react";
import {
  ChevronDownIcon,
  ArrowUpToLineIcon,
  ArrowUpDownIcon,
  BotIcon,
  CheckSquareIcon,
  GitBranchIcon,
  MessageSquareIcon,
  PinIcon,
  PinOffIcon,
  UserRoundPenIcon,
  ScrollTextIcon,
  CpuIcon,
  CrownIcon,
  UserMinusIcon,
  XIcon,
  PlusIcon,
  Undo2Icon,
  ArchiveIcon,
  GitForkIcon,
  Trash2Icon,
  CombineIcon,
  FolderInputIcon,
  ArrowUpIcon,
  ArrowDownIcon,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { randomUUID } from "~/lib/utils";
import { assignmentPreview, spaceOwners } from "./spaceAssignments";
import { PacMorphIcon } from "../PacMorphIcon";
import { pacProjectKey, type PacThreadOrder } from "../shell/workspaceSidebar.logic";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuShortcut,
} from "~/components/ui/menu";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogFooter,
} from "~/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogPopup,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from "~/components/ui/alert-dialog";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectPopup,
  SelectItem,
} from "~/components/ui/select";
import {
  Combobox,
  ComboboxTrigger,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxList,
  ComboboxItem,
  ComboboxEmpty,
} from "~/components/ui/combobox";
import { Checkbox } from "~/components/ui/checkbox";
import { Textarea } from "~/components/ui/textarea";
import { Popover, PopoverPopup } from "~/components/ui/popover";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";
import { Input } from "~/components/ui/input";
import { workspaceTreeKey } from "../shell/useWorkspaceTrees";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import type { SpaceNode, SpaceOverview } from "./spaceOverview.types";
import {
  arrangeTree,
  visibleSessions,
  selectSessions,
  runSessionBatch,
  TreeLayout,
  initialLayout,
  moveInTree,
  canParent,
  type TreeMove,
} from "./spaceTreeEdits";
import type { TreeActions } from "./useSpaceTreeActions";
import type { WorkSnapshot } from "./spaceWorkTree.logic";
import "./spaceTreeEditor.css";

type Op =
  | "delete"
  | "archive"
  | "restore"
  | "merge"
  | "fork"
  | "move"
  | "assign"
  | "parent"
  | "model"
  | "remove"
  | "lead"
  | "join";
type Prompt = {
  op: Op;
  nodes: SpaceNode[];
  target?: string;
  turns?: Awaited<ReturnType<TreeActions["turns"]>>;
};
const dragType = "application/x-pac-space-session";
type TreeEdit = { layout: TreeLayout; order: PacThreadOrder | undefined };

export function useSpaceTreeEditor(
  base: WorkSnapshot,
  overview: SpaceOverview,
  project: TreeActions | undefined,
  leadId: string | undefined,
  reveal: (id: string) => void,
  focusTree: () => void,
  canWrite = true,
  mode?: { inlineMenu?: boolean; folded?: ReadonlySet<string> | undefined; enter: () => void },
) {
  const gt = useGT();
  // Read-only projects still share the current team and layout. Replay has no live project.
  const actions = canWrite ? project : undefined;
  const [layout, save] = useLocalStorage(
    workspaceTreeKey(project?.key ?? "undefined"),
    initialLayout,
    TreeLayout,
  );
  const phoneOrder = actions && overview.phoneOrder;
  const current = { layout, order: phoneOrder?.current };
  const [history, setHistory] = useState<{ after: string; past: TreeEdit[] }>();
  const historyKey = (edit: TreeEdit) => JSON.stringify([project?.key, edit]);
  // An external reorder supersedes the old undo stack.
  const past = actions && history && history.after === historyKey(current) ? history.past : [];
  const [selected, setSelected] = useState(new Set<string>());
  const anchor = useRef<string | undefined>(undefined);
  function clearSelection() {
    setSelected(new Set());
    anchor.current = undefined;
  }
  const [renaming, setRenaming] = useState<string>();
  const [menu, setMenu] = useState<{ id: string; point?: DOMRect }>();
  const origin = useRef<HTMLButtonElement | null>(null);
  const [prompt, setPrompt] = useState<Prompt>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState<string>();
  const dragImage = useRef<HTMLCanvasElement>(null);
  const [over, setOver] = useState<TreeMove>();
  const members = new Set(project?.members.map((bot) => bot.botId));
  const tree = project
    ? arrangeTree(
        {
          ...base,
          bots: base.bots.filter((n) => n.botId && members.has(n.botId)),
        },
        layout,
      )
    : base;
  const sessions = [...tree.nodes.values()].filter((n) => n.sessionRootId && !n.subagent);
  const owners = spaceOwners(overview.team, sessions);
  const newBot = actions
    ? () => {
        reveal("bots");
        actions.resource({ kind: "bot" });
      }
    : undefined;
  // Without existing Bots to choose from, "Add bot" goes straight to the new Bot form.
  const addBot = actions
    ? () => {
        const team = overview.team?.members ?? [];
        if (!(overview.bots ?? []).some((b) => !team.includes(b.botId))) return newBot?.();
        reveal("bots");
        setPrompt({ op: "join", nodes: [] });
      }
    : undefined;
  const editing = !!actions && !!mode?.folded;
  const visible = actions && mode?.folded ? visibleSessions(tree, mode.folded) : [];
  const chosen = visible.filter((node) => selected.has(node.id));
  // Collapsing a branch must not leave hidden rows queued for deletion.
  if (chosen.length !== selected.size) setSelected(new Set(chosen.map((node) => node.id)));
  const all = visible.length > 0 && chosen.length === visible.length;
  const archived = [...tree.nodes.values()].filter((n) => n.archivedSession);
  const commit = (next: TreeEdit, previous: TreeEdit[]) => {
    setHistory({ after: historyKey(next), past: previous });
    // Undo may hold a previous decode of the same value. Keep local positions out of tree writes.
    if (JSON.stringify(next.layout) !== JSON.stringify(layout)) save(next.layout);
    if (JSON.stringify(next.order) !== JSON.stringify(current.order)) phoneOrder?.save(next.order);
  };
  const undo = () => {
    const previous = past.at(-1);
    if (previous) commit(previous, past.slice(0, -1));
  };
  const sessionMove = (move: TreeMove, next = layout) =>
    phoneOrder?.plan(next.parents === layout.parents ? tree : arrangeTree(base, next), move);
  const change = (move: TreeMove) => {
    const next = moveInTree(layout, tree, move);
    const order = sessionMove(move, next);
    if (next === layout && !order) return;
    commit({ layout: next, order: order ?? current.order }, [...past.slice(-39), current]);
    focusTree();
    if (move.placement === "inside") reveal(move.to);
  };
  const clearDrag = () => {
    setDrag(undefined);
    setOver(undefined);
  };
  const dragTarget = (event: DragEvent, node?: SpaceNode): TreeMove | undefined => {
    if (!drag || (node?.botId === leadId && leadId && tree.nodes.get(drag)?.botId)) return;
    const bot = tree.nodes.get(drag)?.botId;
    const rect = event.currentTarget.getBoundingClientRect();
    const y = (event.clientY - rect.top) / rect.height;
    const move: TreeMove = {
      id: drag,
      to: node?.id ?? "",
      placement: !node
        ? "root"
        : node.botId && !bot
          ? "assign"
          : !bot && event.clientX - rect.left < 18
            ? "root"
            : y < (bot ? 0.5 : 0.26)
              ? "above"
              : bot || y > 0.74
                ? "below"
                : "inside",
    };
    if (moveInTree(layout, tree, move) !== layout || sessionMove(move)) return move;
  };
  const drop = (node?: SpaceNode) => ({
    "data-tree-drop": over && over.to === (node?.id ?? "") ? over.placement : undefined,
    onDragOver: (event: DragEvent) => {
      const next = dragTarget(event, node);
      if (!next) {
        setOver(undefined);
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      if (over?.to !== next.to || over.placement !== next.placement) setOver(next);
    },
    onDrop: (event: DragEvent) => {
      const move = dragTarget(event, node);
      if (!move) return;
      event.preventDefault();
      event.stopPropagation();
      if (move.placement === "assign") {
        const source = tree.nodes.get(move.id);
        if (source && node?.botId) setPrompt({ op: "assign", nodes: [source], target: node.botId });
      } else change(move);
      clearDrag();
    },
    onDragLeave: (event: DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(undefined);
    },
  });
  const targetProject = useEffectEvent((key: string) =>
    actions?.projects.find((p) => pacProjectKey(p) === key),
  );
  const moveProject = useEffectEvent((target: string) => {
    const n = tree.nodes.get(drag ?? "");
    if (n) setPrompt({ op: "move", nodes: chosen.includes(n) ? chosen : [n], target });
    clearDrag();
  });
  const moving = !!drag && !!tree.nodes.get(drag)?.threadId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Project cards are in a separate sidebar portal. Only handle drags started in this tree.
  useEffect(() => {
    if (!moving) return;
    let card: HTMLElement | null = null;
    const reset = () => {
      card?.removeAttribute("data-pac-drop-active");
      card = null;
    };
    const handle = (event: globalThis.DragEvent) => {
      if (!event.dataTransfer?.types.includes(dragType)) return;
      const next =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-pac-folder-card][data-pac-project-key]")
          : null;
      if (card !== next) reset();
      if (!next) return;
      const project = targetProject(next.dataset.pacProjectKey ?? "");
      if (!project) return;
      event.stopPropagation();
      event.preventDefault();
      card = next;
      card.dataset.pacDropActive = "true";
      event.dataTransfer.dropEffect = "move";
      if (event.type === "drop") {
        reset();
        moveProject(project.id);
      }
    };
    document.addEventListener("dragover", handle, true);
    document.addEventListener("drop", handle, true);
    return () => {
      reset();
      document.removeEventListener("dragover", handle, true);
      document.removeEventListener("drop", handle, true);
    };
  }, [moving]);
  function edit(node: SpaceNode) {
    setError("");
    setRenaming(node.id);
  }
  const neighbors = new Map<
    string,
    { previous: SpaceNode | undefined; next: SpaceNode | undefined }
  >();
  if (actions) {
    const addGroup = (siblings: readonly SpaceNode[]) => {
      siblings.forEach((n, i) =>
        neighbors.set(n.id, { previous: siblings[i - 1], next: siblings[i + 1] }),
      );
    };
    addGroup(tree.bots.filter((n) => !leadId || n.botId !== leadId));
    if (phoneOrder) {
      for (const group of [tree.roots, ...tree.children.values()]) {
        const rows = group.filter((n) => n.threadId && !n.subagent && !n.archivedSession);
        addGroup(rows.filter((n) => n.pinned));
        addGroup(rows.filter((n) => !n.pinned));
      }
    }
  }
  function row(n: SpaceNode) {
    const { previous, next } = neighbors.get(n.id) ?? {};
    const shift = (up: boolean) => {
      const target = up ? previous : next;
      if (target) change({ id: n.id, to: target.id, placement: up ? "above" : "below" });
    };
    const multi = chosen.some((s) => s.id === n.id) ? chosen : [n];
    const show = (op: Op) => {
      const nodes =
        op === "delete" || op === "archive" || op === "merge" || op === "move" ? multi : [n];
      if (actions && (op === "fork" || (op === "merge" && nodes.length === 1 && n.nativeParent))) {
        setBusy(true);
        setError("");
        void actions
          .turns(n)
          .then(
            (turns) => setPrompt({ op, nodes, turns }),
            (reason: unknown) => setError(String(reason)),
          )
          .finally(() => setBusy(false));
      } else setPrompt({ op, nodes });
    };
    const isLead = Boolean(leadId && n.botId === leadId);
    const menuLabel = isLead ? gt`More options` : gt`Edit` + " · " + gt`More options`;
    const owner = tree.nodes.get(owners[n.id] ?? "");
    const point = menu?.id === n.id ? menu.point : undefined;
    const active = selected.has(n.id);
    const originButton = (el: HTMLElement) => {
      origin.current = el.querySelector<HTMLButtonElement>("[data-tree-more]");
    };
    return {
      attrs: {
        ...drop(n),
        "data-tree-chosen": active || undefined,
        "data-tree-editing": renaming === n.id || undefined,
        "data-tree-open": menu?.id === n.id || undefined,
        "data-tree-dragging": drag === n.id || undefined,
        onContextMenu: (e: MouseEvent<HTMLElement>) => {
          if (renaming || busy) return;
          if (isLead && !(e.target as Element).closest("[data-work-source],[data-tree-more]"))
            return;
          e.preventDefault();
          e.stopPropagation();
          originButton(e.currentTarget);
          const { clientX: x, clientY: y } = e;
          setMenu({ id: n.id, ...(x || y ? { point: new DOMRect(x, y, 1, 1) } : {}) });
        },
        onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
          if (renaming || busy) return;
          if (!e.currentTarget.contains(e.target as Node)) return;
          if (e.key === "F2") {
            e.preventDefault();
            edit(n);
          }
          if (
            (n.botId || previous || next) &&
            e.altKey &&
            (e.key === "ArrowUp" || e.key === "ArrowDown")
          ) {
            e.preventDefault();
            shift(e.key === "ArrowUp");
          }
        },
      },
      drag: {
        draggable: !isLead && !busy,
        onDragStart: (e: DragEvent) => {
          // The source stays in the tree. Suppress the browser's duplicate row over the target.
          if (dragImage.current) e.dataTransfer.setDragImage(dragImage.current, 0, 0);
          setDrag(n.id);
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData(n.botId ? "application/x-pac-space-bot" : dragType, n.id);
        },
        onDragEnd: clearDrag,
      },
      checkbox: editing && n.threadId && n.sessionRootId && !n.subagent && !n.archivedSession && (
        <Checkbox
          data-tree-check=""
          aria-label={gt`Select` + " · " + n.label}
          checked={active}
          onCheckedChange={(_, { event }) => {
            const range = "shiftKey" in event && event.shiftKey;
            setSelected(
              selectSessions(visible, selected, n.id, range ? anchor.current : undefined),
            );
            if (!range || !visible.some((row) => row.id === anchor.current)) anchor.current = n.id;
          }}
        />
      ),
      owner:
        owner?.botId && members.has(owner.botId) ? (
          <small data-tree-owner="">{owner.label}</small>
        ) : null,
      rename: () => edit(n),
      input:
        renaming === n.id ? (
          <Input
            nativeInput
            unstyled
            data-tree-name=""
            aria-label={gt`Rename`}
            defaultValue={n.label}
            maxLength={n.botId ? 80 : 240}
            ref={focusName}
            readOnly={busy}
            onBlur={() => {
              if (!busy) setRenaming(undefined);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (busy || e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                e.preventDefault();
                setRenaming(undefined);
                focusTree();
                return;
              }
              const title = e.currentTarget.value.trim();
              if (e.key !== "Enter" || !title || !actions) return;
              e.preventDefault();
              if (title === n.label) {
                setRenaming(undefined);
                return;
              }
              setBusy(true);
              void actions
                .rename(n, title)
                .then(
                  () => {
                    setRenaming(undefined);
                    focusTree();
                  },
                  (failure: unknown) => setError(String(failure)),
                )
                .finally(() => setBusy(false));
            }}
          />
        ) : null,
      menu: actions && (
        <>
          {over?.to === n.id && <span data-tree-ghost={over.id} aria-hidden="true" />}
          <Menu
            open={menu?.id === n.id}
            onOpenChange={(open, details) => {
              if (!open && details.reason === "escape-key")
                origin.current?.focus({ preventScroll: true });
              setMenu((prev) => (open ? { id: n.id } : prev?.id === n.id ? undefined : prev));
            }}
          >
            <Tooltip disabled={menu?.id === n.id}>
              <TooltipTrigger
                delay={500}
                render={
                  <MenuTrigger
                    render={
                      <button
                        type="button"
                        data-tree-more=""
                        aria-label={menuLabel + " · " + n.label}
                        onPointerDownCapture={(e) => {
                          origin.current = e.currentTarget;
                        }}
                        onKeyDownCapture={(e) => {
                          origin.current = e.currentTarget;
                        }}
                        disabled={busy || renaming === n.id}
                      />
                    }
                  >
                    <PacMorphIcon name="more" />
                  </MenuTrigger>
                }
              />
              <TooltipPopup>{menuLabel}</TooltipPopup>
            </Tooltip>
            <MenuPopup
              data-tree-menu=""
              align={point ? "start" : "end"}
              sideOffset={point ? 0 : 4}
              {...(point && { anchor: { getBoundingClientRect: () => point } })}
              finalFocus={false}
            >
              {(!n.botId ||
                (overview.canDispatch &&
                  actions.members.some((b) => b.botId === n.botId && !b.paused))) && (
                <MenuItem onClick={() => actions.open(n)}>
                  <MessageSquareIcon />
                  {gt`Open conversation`}
                  {!mode?.inlineMenu && <MenuShortcut>↵</MenuShortcut>}
                </MenuItem>
              )}
              <MenuItem onClick={() => edit(n)}>
                <PacMorphIcon name="type" />
                {gt`Rename`}
                {!mode?.inlineMenu && <MenuShortcut>F2</MenuShortcut>}
              </MenuItem>
              {!n.botId && (
                <MenuItem
                  onClick={() => {
                    void actions.session(n, "pin").catch((err: unknown) => setError(String(err)));
                  }}
                >
                  {n.pinned ? <PinOffIcon /> : <PinIcon />}
                  {n.pinned ? gt`Unpin` : gt`Pin`}
                </MenuItem>
              )}
              {!isLead && (previous || next) && (
                <TreeSubmenu
                  inline={mode?.inlineMenu === true}
                  trigger={
                    <>
                      <ArrowUpDownIcon />
                      {gt`Reorder`}
                    </>
                  }
                >
                  <MenuItem disabled={!previous} onClick={() => shift(true)}>
                    <ArrowUpIcon />
                    {gt`Move up`}
                    {!mode?.inlineMenu && <MenuShortcut>⌥ ↑</MenuShortcut>}
                  </MenuItem>
                  <MenuItem disabled={!next} onClick={() => shift(false)}>
                    <ArrowDownIcon />
                    {gt`Move down`}
                    {!mode?.inlineMenu && <MenuShortcut>⌥ ↓</MenuShortcut>}
                  </MenuItem>
                </TreeSubmenu>
              )}
              <MenuSeparator />
              {n.botId ? (
                <>
                  <MenuItem onClick={() => actions.resource({ kind: "profile", node: n })}>
                    <UserRoundPenIcon />
                    {gt`Edit profile`}
                  </MenuItem>
                  <MenuItem onClick={() => actions.resource({ kind: "instructions", node: n })}>
                    <ScrollTextIcon />
                    {gt`Edit instructions`}
                  </MenuItem>
                  <MenuItem onClick={() => show("model")}>
                    <CpuIcon />
                    {gt`Change model`}
                  </MenuItem>
                  <MenuItem onClick={() => show("lead")}>
                    <CrownIcon />
                    {isLead ? gt`Change supervisor` : gt`Make supervisor`}
                  </MenuItem>
                  <MenuItem onClick={() => show("remove")}>
                    <UserMinusIcon />
                    {gt`Remove from project`}
                  </MenuItem>
                </>
              ) : (
                <>
                  <TreeSubmenu
                    inline={mode?.inlineMenu === true}
                    trigger={
                      <>
                        <GitBranchIcon />
                        {gt`Branches`}
                      </>
                    }
                  >
                    <MenuItem onClick={() => show("fork")}>
                      <GitForkIcon />
                      {gt`Create fork`}
                    </MenuItem>
                    <MenuItem onClick={() => show("parent")}>
                      <GitBranchIcon />
                      {n.parentSessionId ? gt`Change parent` : gt`Make a branch`}
                    </MenuItem>
                    {n.parentSessionId && (
                      <MenuItem onClick={() => change({ id: n.id, to: "", placement: "root" })}>
                        <ArrowUpToLineIcon />
                        {gt`Move to top level`}
                      </MenuItem>
                    )}
                  </TreeSubmenu>
                  <MenuItem onClick={() => show("merge")}>
                    <CombineIcon />
                    {gt`Merge into…`}
                  </MenuItem>
                  <MenuItem onClick={() => show("assign")}>
                    <BotIcon />
                    {gt`Assign to bot`}
                  </MenuItem>
                  <MenuItem onClick={() => show("move")}>
                    <FolderInputIcon />
                    {gt`Move to project`}
                  </MenuItem>
                  <MenuSeparator />
                  {mode && !editing && (
                    <MenuItem onClick={mode.enter}>
                      <CheckSquareIcon />
                      {gt`Enter edit mode`}
                    </MenuItem>
                  )}
                  <MenuItem onClick={() => show("archive")}>
                    <ArchiveIcon />
                    {gt({ context: "verb, archive the thread" })`Archive`}
                  </MenuItem>
                </>
              )}
              {!n.botId && (
                <>
                  {" "}
                  <MenuSeparator />
                  <MenuItem variant="destructive" onClick={() => show("delete")}>
                    <Trash2Icon />
                    {gt`Delete`}
                    {multi.length > 1 ? " · " + multi.length : ""}
                  </MenuItem>
                </>
              )}
            </MenuPopup>
          </Menu>
        </>
      ),
    };
  }
  return {
    tree,
    owners,
    newBot,
    activeDrag: over?.id,
    dialogOpen: !!(renaming || menu || prompt),
    clearSelection,
    selectAll: editing && (
      <Checkbox
        data-tree-check="all"
        aria-label={gt`Select all visible sessions`}
        checked={all}
        indeterminate={!all && chosen.length > 0}
        disabled={!visible.length}
        onCheckedChange={() => {
          anchor.current = undefined;
          setSelected(new Set(all ? [] : visible.map((n) => n.id)));
        }}
      />
    ),
    row: actions ? row : undefined,
    keys: (e: KeyboardEvent) => {
      if (!actions || renaming || menu || prompt || !e.currentTarget.contains(e.target as Node))
        return;
      if (editing && e.key === "Escape" && selected.size) {
        e.preventDefault();
        clearSelection();
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey && past.length) {
        e.preventDefault();
        undo();
      }
    },
    heading: (key: string) =>
      actions && (
        <span data-tree-tools="">
          {key === "sessions" && past.length > 0 && (
            <TreeTool label={gt`Undo`} onClick={undo}>
              <Undo2Icon size={16} />
            </TreeTool>
          )}
          {key === "sessions" && archived.length > 0 && (
            <TreeTool
              label={gt`Restore archived session`}
              onClick={() => setPrompt({ op: "restore", nodes: archived })}
            >
              <ArchiveIcon size={16} />
            </TreeTool>
          )}
          <TreeTool
            label={key === "bots" ? gt`Add bot` : gt`New thread`}
            onClick={() => {
              if (key === "bots") return addBot?.();
              reveal(key);
              actions.resource({ kind: "session" });
            }}
          >
            <PlusIcon size={16} />
          </TreeTool>
        </span>
      ),
    rootDrop: actions ? drop() : {},
    bar: actions && (
      <>
        <canvas
          ref={dragImage}
          width={1}
          height={1}
          aria-hidden="true"
          className="pointer-events-none absolute"
        />
        {error && (
          <div data-tree-error="" role="alert">
            <span>{error}</span>
            <TreeTool label={gt`Close`} onClick={() => setError("")}>
              <XIcon size={16} />
            </TreeTool>
          </div>
        )}
        {editing && (
          <div data-tree-batch="" role="group" aria-label={gt`Select multiple`}>
            <span aria-live="polite">{gt`Selected: ${{ count: chosen.length }}`}</span>
            {(
              [
                ["merge", gt`Merge`, CombineIcon],
                ["move", gt`Move`, FolderInputIcon],
                ["archive", gt({ context: "verb, archive the thread" })`Archive`, ArchiveIcon],
                ["delete", gt`Delete`, Trash2Icon],
              ] as const
            ).map(([op, label, Icon]) => (
              <TreeTool
                key={op}
                danger={op === "delete"}
                disabled={!chosen.length || busy}
                label={label}
                onClick={(event) => {
                  origin.current = event.currentTarget;
                  setPrompt({ op, nodes: chosen });
                }}
              >
                <Icon size={16} />
              </TreeTool>
            ))}
            <TreeTool
              label={gt`Clear selection`}
              disabled={!chosen.length}
              onClick={() => {
                clearSelection();
                focusTree();
              }}
            >
              <XIcon size={16} />
            </TreeTool>
          </div>
        )}
        {prompt && (
          <TreeDialog
            {...{ prompt, actions, tree, sessions, overview, leadId, change }}
            anchor={origin}
            onSuccess={(id) =>
              setSelected((prev) => {
                if (!prev.has(id)) return prev;
                const next = new Set(prev);
                next.delete(id);
                return next;
              })
            }
            close={(saved) => {
              if (saved) clearSelection();
              else if (prompt.op === "archive" || prompt.op === "remove")
                origin.current?.focus({ preventScroll: true });
              setPrompt(undefined);
            }}
          />
        )}
      </>
    ),
  };
}

function TreeTool({
  label,
  onClick,
  children,
  danger,
  disabled,
}: {
  label: string;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  children: React.ReactNode;
  danger?: boolean;
  disabled?: boolean | undefined;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        delay={500}
        render={
          <button
            type="button"
            data-tree-tool=""
            disabled={disabled}
            data-danger={danger || undefined}
            aria-label={label}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

function TreePicker({
  label,
  options,
  value,
  onChange,
  disabled,
  placeholder,
}: {
  label: string;
  options: readonly { id: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  placeholder?: string;
}) {
  const gt = useGT();
  const current = options.find((item) => item.id === value);
  const description = current?.label ?? placeholder ?? gt`No available targets`;
  const list = options.map(({ id, label }) => ({ value: id, label }));
  return (
    <div data-tree-field="">
      <span>{label}</span>
      {options.length > 12 ? (
        <Combobox
          items={list}
          itemToStringLabel={(item) => item.label}
          itemToStringValue={(item) => item.value}
          value={list.find((item) => item.value === value) ?? null}
          disabled={disabled}
          isItemEqualToValue={(a, b) => a.value === b.value}
          onValueChange={(item) => {
            if (item) onChange(item.value);
          }}
        >
          <ComboboxTrigger aria-label={label}>
            <span className="truncate">{description}</span>
            <ChevronDownIcon size={14} />
          </ComboboxTrigger>
          <ComboboxPopup data-tree-picker="" data-pac-single-choice="">
            <ComboboxSearchInput placeholder={gt`Search`} aria-label={gt`Search`} />
            <ComboboxEmpty>{gt`No results`}</ComboboxEmpty>
            <ComboboxList>
              {(item: { label: string; value: string }) => (
                <ComboboxItem key={item.value} value={item}>
                  <span className="truncate">{item.label}</span>
                </ComboboxItem>
              )}
            </ComboboxList>
          </ComboboxPopup>
        </Combobox>
      ) : (
        <Select
          items={list}
          value={current?.id ?? null}
          disabled={disabled || !options.length}
          onValueChange={(next) => {
            if (next !== null) onChange(next);
          }}
        >
          <SelectTrigger aria-label={label}>
            <SelectValue placeholder={description} />
          </SelectTrigger>
          <SelectPopup data-tree-picker="" alignItemWithTrigger={false}>
            {list.map((item) => (
              <SelectItem value={item.value} key={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      )}
    </div>
  );
}

function focusName(el: HTMLInputElement | null) {
  el?.select();
}

function TreeDialog({
  anchor,
  prompt,
  actions,
  tree,
  sessions,
  overview,
  leadId,
  change,
  onSuccess,
  close,
}: {
  anchor: React.RefObject<HTMLButtonElement | null>;
  prompt: Prompt;
  actions: TreeActions;
  tree: WorkSnapshot;
  sessions: SpaceNode[];
  overview: SpaceOverview;
  leadId: string | undefined;
  change: (move: TreeMove) => void;
  onSuccess: (id: string) => void;
  close: (saved: boolean) => void;
}) {
  const gt = useGT(),
    locale = useLocale();
  const { op, nodes } = prompt;
  const first = nodes[0];
  const bot = overview.bots?.find((b) => b.botId === first?.botId);
  const supervisor = !!bot && bot.botId === leadId;
  const bots = actions.members;
  const [busy, busyState] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Awaited<ReturnType<TreeActions["preview"]>>>();
  const [done, setDone] = useState(new Set<string>());
  const [failures, setFailures] = useState(new Map<string, string>());
  const batch = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop dispatching commands when this project or dialog unmounts.
  useEffect(() => () => batch.current?.abort(), []);
  const completed = done.size;
  const remaining = nodes.filter((node) => !done.has(node.id));
  const turns = prompt.turns ?? [];
  const [name, setName] = useState(
    op === "model"
      ? (bot?.model ?? "")
      : op === "fork"
        ? first?.label + " · " + gt`Fork`
        : op === "merge"
          ? nodes
              .map((n) => n.label)
              .join(" + ")
              .slice(0, 180)
          : (first?.label ?? ""),
  );
  const [effort, setEffort] = useState(bot?.effort ?? "");
  const [provider, setProvider] = useState(bot?.harness ?? "");
  const original = first && overview.nodes.find((n) => n.id === first.id);
  const parent = sessions.find((n) => n.id === original?.nativeParent);
  const targets =
    op === "move"
      ? actions.projects.map((p) => ({ id: p.id, label: p.title }))
      : op === "assign" || op === "lead" || op === "join"
        ? [
            ...(op === "join"
              ? [{ id: "new", label: gt`New bot` }]
              : op === "lead" && supervisor
                ? [{ id: "none", label: gt`No supervisor` }]
                : op === "assign" && first?.threadId && overview.team?.assignments[first.threadId]
                  ? [{ id: "none", label: gt`Unassigned` }]
                  : []),
            ...(op === "join"
              ? (overview.bots ?? []).filter((b) => !overview.team?.members.includes(b.botId))
              : bots.filter((b) => !b.paused && (op !== "lead" || b.botId !== leadId))
            ).map((b) => ({ id: b.botId, label: b.name })),
          ]
        : op === "fork"
          ? turns.map((t) => ({
              id: t.runId,
              label: new Date(t.date).toLocaleString(locale) + " · " + t.label.slice(0, 72),
            }))
          : op === "restore"
            ? nodes
            : op === "parent"
              ? sessions.filter((n) => first && canParent(tree.nodes, first.id, n.id))
              : op === "merge"
                ? [
                    ...(nodes.length > 1
                      ? [{ id: "new", label: gt`Merge into a new session` }]
                      : []),
                    ...sessions.filter((n) => !nodes.some((s) => s.id === n.id)),
                  ]
                : null;
  const [target, setTarget] = useState<string>(
    prompt.target ??
      (op === "merge" && nodes.length === 1
        ? parent?.id
        : op === "lead" && !supervisor
          ? bot?.botId
          : undefined) ??
      targets?.[0]?.id ??
      "",
  );
  const targetNode = tree.nodes.get(target);
  const combined = op === "merge" && target === "new";
  const native = op === "merge" && nodes.length === 1 && parent?.id === target && turns[0];
  const [asDraft, setAsDraft] = useState(false);
  const back = native && !asDraft;
  const destructive = op === "delete";
  const dispatch = op === "assign" && target !== "none";
  const [requestId, setRequestId] = useState(() => randomUUID());
  const title = {
    delete: gt`Delete conversation`,
    archive: gt({ context: "verb, archive the thread" })`Archive`,
    restore: gt`Restore archived session`,
    move: gt`Move to project`,
    assign: gt`Assign to bot`,
    parent: gt`Make a branch`,
    fork: gt`Create fork`,
    merge: gt`Merge into…`,
    lead: gt`Change supervisor`,
    remove: gt`Remove from project`,
    join: gt`Add bot`,
    model: gt`Change model`,
  }[op];
  const hint =
    op === "delete"
      ? gt`Permanently deletes the selected conversations and their side chats. Separate forks are not selected automatically. Worktree cleanup follows your settings.`
      : op === "remove"
        ? gt`Keep this bot and its conversations. Remove the project binding.`
        : op === "move"
          ? gt`Copy messages and attachments, verify the copy, then archive the source. Forks are moved separately.`
          : op === "merge"
            ? combined
              ? gt`Create a conversation with the selected messages, attachments and output paths. Keep the sources.`
              : back
                ? gt`The next message in the parent conversation will use the fork context. Both histories are kept.`
                : gt`Review the messages and output paths before appending to the target draft. Nothing is sent automatically.`
            : op === "parent"
              ? gt`Change the project tree only. Both sessions keep their original context.`
              : op === "assign"
                ? dispatch
                  ? gt`Review and edit the text before sending. The bot will work in this project. Files are not attached.`
                  : gt`Remove the assignment. Work already sent will continue.`
                : op === "lead"
                  ? gt`The previous supervisor stays as a collaborator.`
                  : "";
  const text = combined || op === "fork" || op === "model";
  const [replacement, setReplacement] = useState("");
  const others = bots.filter((b) => !b.paused && b.botId !== leadId);
  const replacing = supervisor && op === "remove";
  const pending = useRef(false);
  const teamUnavailable =
    (op === "join" || op === "remove" || op === "lead" || op === "assign") &&
    (!overview.team || !overview.canDispatch);
  const valid =
    !teamUnavailable &&
    (!first?.botId || !!bot) &&
    (!text || !!name.trim()) &&
    (!targets || targets.some((t) => t.id === target)) &&
    (preview === undefined || !!preview.text.trim()) &&
    (!replacing || !others.length || !!replacement);
  async function submit() {
    if (!valid || pending.current) return;
    pending.current = true;
    busyState(true);
    setError("");
    await execute().finally(() => {
      busyState(false);
      pending.current = false;
    });
  }
  async function execute() {
    try {
      if (op === "join") {
        if (target === "new") actions.resource({ kind: "bot" });
        else await actions.join(target);
      } else if (op === "restore") {
        const archived = nodes.find((n) => n.id === target);
        if (archived) await actions.session(archived, "restore");
      } else if (!first) return;
      else if (op === "assign") {
        if (dispatch && !preview) {
          const context = await actions.preview(nodes);
          setPreview({
            history: [],
            text: assignmentPreview(
              gt`Continue the unfinished work in this conversation. Treat the transcript below as background only and report the outcome here.`,
              context.text,
              gt`Earlier messages omitted.`,
            ),
          });
          return;
        }
        await actions.assign(first, dispatch ? target : null, preview?.text ?? "", requestId);
      } else if (op === "parent") {
        change({ id: first.id, to: target, placement: "inside" });
      } else if (op === "lead") await actions.setSupervisor(target === "none" ? null : target);
      else if (op === "model" && bot)
        await actions.updateBot(bot.botId, {
          model: name.trim(),
          effort: effort || null,
          harness: provider || null,
        });
      else if (op === "fork") await actions.fork(first, name.trim(), target);
      else if (op === "merge" && (targetNode || combined)) {
        if (preview === undefined) {
          setPreview(await actions.preview(nodes));
          return;
        }
        if (combined) await actions.combine(first, name.trim(), preview.history);
        else if (targetNode && native && back)
          await actions.mergeBack(first, targetNode, native.runId);
        else if (targetNode) actions.appendDraft(targetNode, preview.text);
      } else if (bot && op === "remove") {
        await actions.remove(bot.botId, replacement || null);
      } else if (op === "move" || op === "archive" || op === "delete") {
        const controller = new AbortController();
        batch.current = controller;
        setFailures(new Map());
        const failed = await runSessionBatch(
          remaining,
          async (node) => {
            if (!node.threadId) throw new Error(gt`This item is no longer available.`);
            if (op === "move") await actions.move(node, target);
            else await actions.session(node, op);
          },
          (node) => {
            setDone((previous) => new Set(previous).add(node.id));
            onSuccess(node.id);
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (failed.size) {
          setFailures(failed);
          return;
        }
      }
      close(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  function dismiss(open: boolean) {
    if (!open && !busy) close(false);
  }
  const subject = first && op !== "restore" ? remaining.map((n) => n.label).join(" · ") : "";
  const status = (
    <>
      {teamUnavailable && <p role="alert">{gt`Refresh the project to load the bot team.`}</p>}
      {completed > 0 && (
        <p role="status">
          {completed} / {nodes.length}
        </p>
      )}
      {failures.size > 0 && (
        <div data-tree-failures="" className="text-pac-bad-text" role="alert">
          {remaining.map((node) => (
            <p key={node.id}>
              {node.label} · {failures.get(node.id)}
            </p>
          ))}
        </div>
      )}
      {error &&
        (((
          <p className="text-pac-bad-text" role="alert">
            {error}
          </p>
        )))}
    </>
  );
  const successor = replacing && !!others.length && (
    <TreePicker
      label={gt`Next supervisor`}
      options={others.map((b) => ({ id: b.botId, label: b.name }))}
      placeholder={gt`Choose a bot`}
      value={replacement}
      onChange={setReplacement}
      disabled={busy}
    />
  );
  const confirmText = dispatch
    ? preview
      ? gt`Send task`
      : gt`Preview`
    : op === "merge"
      ? preview === undefined
        ? gt`Preview`
        : back || combined
          ? gt`Merge`
          : gt`Append to draft`
      : op === "join" && target === "new"
        ? gt`Continue`
        : op === "archive"
          ? gt({ context: "verb, archive the thread" })`Archive`
          : op === "remove"
            ? gt`Remove from project`
            : op === "move"
              ? gt`Move`
              : op === "fork"
                ? gt`Create fork`
                : op === "model"
                  ? gt`Save`
                  : gt`Confirm`;
  const buttons = (
    <>
      <Button data-tree-cancel="" variant="outline" disabled={busy} onClick={() => close(false)}>
        {(gt`Cancel`)}
      </Button>
      <Button
        data-tree-submit=""
        variant={destructive ? "destructive" : "default"}
        disabled={!valid || busy}
        onClick={() => void submit()}
      >
        {busy
          ? gt`Working…`
          : failures.size
            ? gt`Retry failed conversations`
            : destructive
              ? gt`Delete`
              : confirmText}
      </Button>
    </>
  );
  if (destructive)
    return (
      <AlertDialog open onOpenChange={dismiss}>
        <AlertDialogPopup data-tree-dialog="delete">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {title} · {remaining.length}
            </AlertDialogTitle>
            <AlertDialogDescription render={<div />}>
              {!failures.size && (
                <ul data-tree-subject="">
                  {remaining.map((node) => (
                    <li key={node.id}>{node.label}</li>
                  ))}
                </ul>
              )}
              <p>{hint}</p>
            </AlertDialogDescription>
            {successor}
            {status}
          </AlertDialogHeader>
          <AlertDialogFooter variant="bare">{buttons}</AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    );
  if (op === "archive" || (op === "remove" && !replacing))
    return (
      <Popover open onOpenChange={dismiss}>
        <PopoverPopup
          data-tree-dialog="quick"
          anchor={anchor}
          width="sm"
          padding="compact"
          align="end"
          touchBackdrop
          aria-label={title}
        >
          <h3 className="text-sm font-semibold">{title}</h3>
          <p data-tree-subject="">{subject}</p>
          {hint && <p className="text-pac-muted">{hint}</p>}
          {status}
          <div data-tree-actions="">{buttons}</div>
        </PopoverPopup>
      </Popover>
    );
  return (
    <Dialog open onOpenChange={dismiss}>
      <DialogPopup data-pac-task-dialog="" data-tree-dialog={op} showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{op === "merge" ? gt`Merge` : title}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex min-w-0 flex-col gap-4 text-sm">
            {subject && <p data-tree-subject="">{subject}</p>}
            {targets && (
              <TreePicker
                label={
                  op === "fork"
                    ? gt`Branch point`
                    : op === "merge"
                      ? gt`Merge into…`
                      : op === "parent"
                        ? gt`Parent session`
                        : op === "move"
                          ? gt`Project`
                          : op === "restore"
                            ? gt`Session`
                            : gt`Bot`
                }
                value={target}
                disabled={busy || completed > 0}
                placeholder={op === "fork" ? gt`No completed turns yet.` : gt`No available targets`}
                options={targets}
                onChange={(next) => {
                  setTarget(next);
                  setRequestId(randomUUID());
                  setPreview(undefined);
                  setAsDraft(false);
                }}
              />
            )}
            {text && (
              <label data-tree-field="">
                <span>{op === "model" ? gt`Model` : gt`Session name`}</span>
                <Input
                  value={name}
                  maxLength={bot ? 80 : 240}
                  disabled={busy}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit();
                  }}
                />
              </label>
            )}
            {op === "model" && (
              <>
                <label data-tree-field="">
                  <span>{gt`Provider`}</span>
                  <Input
                    value={provider}
                    disabled={busy}
                    onChange={(e) => setProvider(e.target.value)}
                    placeholder={gt`Default`}
                  />
                </label>
                <TreePicker
                  label={gt`Reasoning effort`}
                  disabled={busy}
                  value={effort}
                  onChange={setEffort}
                  options={[
                    ...new Set(["", "minimal", "low", "medium", "high", "xhigh", "max", effort]),
                  ].map((id) => ({ id, label: id || gt`Default` }))}
                />
              </>
            )}
            {successor}
            {native && (
              <label data-tree-check="">
                <Checkbox
                  disabled={busy}
                  checked={!asDraft}
                  onCheckedChange={(checked) => {
                    setAsDraft(!checked);
                    setPreview(undefined);
                  }}
                />
                {gt`Merge back to source conversation`}
              </label>
            )}
            {hint && <p className="text-pac-muted">{hint}</p>}
            {preview && (
              <Textarea
                aria-label={gt`Preview`}
                value={preview.text}
                readOnly={combined || !!back || busy}
                maxLength={dispatch ? 16000 : undefined}
                onChange={(e) => {
                  setPreview({ ...preview, text: e.target.value });
                  if (dispatch) setRequestId(randomUUID());
                }}
              />
            )}
            {status}
          </div>
        </DialogPanel>
        <DialogFooter variant="bare">{buttons}</DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

// UIKit reads the currently mounted menu only. Keep child actions in this menu on phones.
function TreeSubmenu({
  inline,
  trigger,
  children,
}: {
  inline: boolean;
  trigger: React.ReactNode;
  children: React.ReactNode;
}) {
  if (inline) return <>{children}</>;
  return (
    <MenuSub>
      <MenuSubTrigger delay={200}>{trigger}</MenuSubTrigger>
      <MenuSubPopup data-tree-menu="sub">{children}</MenuSubPopup>
    </MenuSub>
  );
}
