import { useGT } from "gt-react";
import {
  EllipsisIcon,
  FolderPlusIcon,
  ListPlusIcon,
  PinIcon,
  PinOffIcon,
  UserPlusIcon,
} from "lucide-react";
import { SpaceSidebarCard, SpaceSidebarProject } from "./SpaceSidebarCard";

import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { PAC_SPACE_NAME } from "../spaceFeature";
import { useSpaceSections } from "./useSpaceSections";
import { PacSidebarToolbar } from "../shell/PacSidebarToolbar";
import type { PacWorkspacePanelProps, SpaceProjectSelection } from "../shell/PacWorkspacePanel";
import type { useSidebarVisit } from "../shell/SidebarRows";
import { WorkCategories, type WorkSectionTarget } from "../shell/WorkCategories";
import type {
  PacSidebarModel,
  PacSidebarProject,
  PacSidebarThread,
} from "../shell/workspaceSidebar.logic";
import { moveRelative, useOrderedDrag } from "../useOrderedDrag";
import { SpaceAvatarStack } from "./SpaceAvatarStack";

export function SpaceSidebar<P extends PacSidebarProject, T extends PacSidebarThread>({
  scrollRef,
  anchor,
  ...props
}: {
  readonly scrollRef: ReturnType<typeof useSidebarVisit>["scrollRef"];
  readonly anchor: ReturnType<typeof useSidebarVisit>["anchor"];
  readonly userKey: string;
  readonly selection: SpaceProjectSelection<P>;
  readonly resolveStatus: PacWorkspacePanelProps<P, T>["resolveStatus"];
  readonly model: PacSidebarModel<P, T>;
  readonly order: readonly string[];
  readonly setOrder: (update: (current: readonly string[]) => readonly string[]) => void;
  readonly isCollapsed: (id: string) => boolean;
  readonly setCollapsed: (id: string, value: boolean) => void;
  readonly onCollapse: () => void;
  readonly onNewProject: PacWorkspacePanelProps<P, T>["onNewProject"];
}) {
  const gt = useGT();
  const { userKey, selection, model, order, setOrder, setCollapsed: setFolded } = props;
  const { groups, items, sections, pinned, setPins } = useSpaceSections(
    userKey,
    model.projects,
    selection.additionalSpaces ?? [],
    selection.additionalComputerId,
    order,
    props.isCollapsed,
  );
  const drag = useOrderedDrag();
  type Item = (typeof items)[number];
  const pin = (item: Item, value: boolean) => {
    if ("node" in item) selection.onPin?.(item.node.project, value);
    else setPins((current) => ({ ...current, [item.key]: value }));
    if (value) setFolded("work-pinned", false);
  };
  const assign = (key: string, id: string) => {
    groups.assign(key, id);
    if (!id) setFolded("work-uncategorized", false);
  };
  const create = (target: WorkSectionTarget) => {
    props.onNewProject(target, (key) => {
      if (target.kind === "custom") assign(key, target.id);
      else setFolded(target.id, false);
    });
  };
  const source = items.find((item) => item.key === drag.source?.key);
  const renderCard = (item: Item) => {
    const isPinned = pinned(item);
    const group = groups.idFor(item.key);
    const project = "node" in item ? item.node.project : undefined;
    const canPin = !project || (selection.onPin && (selection.canPin?.(project) ?? true));
    const menu = (
      <Menu>
        <MenuTrigger
          aria-label={gt`More options` + " · " + item.title}
          render={
            <button
              type="button"
              data-pac-plus-btn=""
              data-pac-plus-surface="pocket"
              className="outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
            />
          }
        >
          <EllipsisIcon size={13} />
        </MenuTrigger>
        <MenuPopup align="end" finalFocus={() => !groups.isCreating()}>
          {project && selection.onInvite && (
            <MenuItem
              onClick={() => selection.onInvite?.(project)}
              aria-label={gt`Invite collaborators to ${{ project: project.title }}`}
            >
              <UserPlusIcon />
              {gt`Invite collaborators`}
            </MenuItem>
          )}
          <MenuItem disabled={!canPin} onClick={() => pin(item, !isPinned)}>
            {isPinned ? <PinOffIcon /> : <PinIcon />}
            {isPinned ? gt`Unpin` : gt`Pin`}
          </MenuItem>
          {!isPinned && groups.categories.length > 0 && (
            <MenuSub>
              <MenuSubTrigger>{gt`Move to group`}</MenuSubTrigger>
              <MenuSubPopup>
                {groups.categories.map((category) => (
                  <MenuItem
                    key={category.id}
                    disabled={category.id === group}
                    onClick={() => assign(item.key, category.id)}
                  >
                    {category.name}
                  </MenuItem>
                ))}
                {group && (
                  <>
                    <MenuSeparator />
                    <MenuItem
                      onClick={() => assign(item.key, "")}
                    >{gt`Remove from group`}</MenuItem>
                  </>
                )}
              </MenuSubPopup>
            </MenuSub>
          )}
          {!isPinned && (
            <MenuItem onClick={() => groups.startCreating(item.key)}>
              <ListPlusIcon />
              {gt`New group`}
            </MenuItem>
          )}
        </MenuPopup>
      </Menu>
    );
    const move = (key: string, after: boolean) => {
      if (!isPinned) assign(key, group);
      setOrder((current) =>
        moveRelative(
          Array.from(new Set([...current, ...order, ...items.map((entry) => entry.key)])),
          key,
          item.key,
          after,
        ),
      );
    };
    const { "data-drop-edge": edge, ...dragProps } = drag.bind(
      isPinned ? "pin" : "space",
      item.key,
      move,
    );
    return (
      <li
        key={item.key}
        data-pac-project-order-item={item.key}
        data-project-drop-edge={edge}
        data-pac-project-dragging={source === item ? "true" : undefined}
        {...dragProps}
      >
        {"node" in item ? (
          <SpaceSidebarProject
            node={item.node}
            resolveStatus={props.resolveStatus}
            selected={selection.selectedKey === item.key}
            actions={
              <>
                {selection.renderCollaborators?.(item.node.project)}
                {menu}
              </>
            }
            onOpen={() => selection.onSelect(item.node.project)}
            onOpenBot={(id) => selection.onOpenBot?.(item.node.project, id)}
          />
        ) : (
          <SpaceSidebarCard
            title={item.title}
            selected={selection.selectedSpaceId === item.space.id}
            onOpen={() => selection.onOpenSpace?.(item.space.id)}
            detail={
              item.space.sharedFrom
                ? [item.space.sharedFrom.computer, item.space.sharedFrom.owner]
                    .filter(Boolean)
                    .join(" · ")
                : undefined
            }
            actions={
              <>
                <SpaceAvatarStack
                  members={item.space.members}
                  isShared={Boolean(item.space.sharedFrom)}
                  size="xs"
                  maxVisible={3}
                />
                {menu}
              </>
            }
          />
        )}
      </li>
    );
  };
  return (
    <div
      data-pac-sidebar-surface=""
      data-pac-space-sidebar=""
      className="flex h-full min-h-0 w-full flex-col bg-sidebar text-xs text-sidebar-foreground"
    >
      <header className="pac-sidebar-gutter shrink-0">
        <PacSidebarToolbar
          title={PAC_SPACE_NAME}
          onToggleSidebar={props.onCollapse}
          onSearch={selection.onSearch}
          beforeSearch={
            <Menu>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <MenuTrigger
                      aria-label={gt`New`}
                      render={
                        <button
                          type="button"
                          className="grid size-8 place-items-center rounded-full text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground data-popup-open:bg-sidebar-row-hover"
                        />
                      }
                    />
                  }
                >
                  <FolderPlusIcon size={16} />
                </TooltipTrigger>
                <TooltipPopup side="bottom">{gt`New`}</TooltipPopup>
              </Tooltip>
              <MenuPopup align="end" finalFocus={() => !groups.isCreating()}>
                <MenuItem
                  onClick={() => create({ kind: "uncategorized", id: "work-uncategorized" })}
                >
                  <FolderPlusIcon />
                  {gt`New project`}
                </MenuItem>
                <MenuItem onClick={() => groups.startCreating()}>
                  <ListPlusIcon />
                  {gt`New group`}
                </MenuItem>
              </MenuPopup>
            </Menu>
          }
        />
      </header>
      <div
        ref={scrollRef}
        data-pac-drop-scroll=""
        className="pac-sidebar-gutter flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto pb-3"
      >
        <ul className="flex flex-col">
          <WorkCategories
            anchor={anchor}
            state={groups}
            layout={sections}
            onNewWorkspace={create}
            createLabel={gt`New project`}
            onToggleSection={(id) => setFolded(id, !props.isCollapsed(id))}
            estimateCard={(item) => ({
              title: item.title,
              height: 56,
              active:
                "node" in item
                  ? selection.selectedKey === item.key
                  : selection.selectedSpaceId === item.space.id,
            })}
            renderCard={renderCard}
            draggingKey={source && !pinned(source) ? source.key : null}
            onDropDone={drag.clear}
          />
        </ul>
        {items.length === 0 && selection.additionalSpaces !== undefined ? (
          <p className="px-3 py-6 text-center text-sm text-sidebar-muted-foreground">{gt`No projects yet`}</p>
        ) : null}
      </div>
    </div>
  );
}
