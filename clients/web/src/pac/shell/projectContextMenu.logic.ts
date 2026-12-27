import { EDITORS, type ContextMenuItem, type EditorId } from "@t3tools/contracts";
import { msg } from "gt-react";

import { revealInFileExplorerLabel } from "~/components/preview/fileExplorerLabel";
import { m, type MessageResolver } from "~/i18n/messages";

export type PacProjectMenuAction =
  | "move-to-group"
  | "new-group"
  | "ungroup"
  | `group:${string}`
  | "new-thread"
  | "rename"
  | "pin"
  | "unpin"
  | "copy-path"
  | "reveal-in-file-manager"
  | "open-with"
  | `editor:${EditorId}`
  | "add-device"
  | "project-settings"
  | "archive"
  | "remove";

export const PAC_EDITOR_LABEL_BY_ID: ReadonlyMap<EditorId, string> = new Map(
  EDITORS.map((editor) => [editor.id, editor.label]),
);

export interface PacProjectMenuState {
  readonly groups?: readonly { readonly id: string; readonly name: string }[] | undefined;
  readonly groupId?: string | undefined;
  /** The Work list: workspaces can be grouped and linked to devices. */
  readonly work?: boolean | undefined;
  readonly canOperate: boolean;
  readonly canOrganize: boolean;
  readonly isPinned: boolean;
  readonly canRevealInFileManager: boolean;
  readonly editorIds: ReadonlyArray<EditorId>;
  readonly platform: string;
}

export function resolvePacProjectPaths(input: {
  readonly project: {
    readonly environmentId: string;
    readonly workspaceRoot: string;
  };
  readonly primaryEnvironmentId: string | null;
  readonly linkedPlace: {
    readonly remotePath: string | null;
    readonly deviceSlug: string;
  } | null;
  readonly localDeviceSlug: string | undefined;
}): {
  readonly copyPath: string;
  readonly localOpenPath: string | null;
} {
  const copyPath = input.linkedPlace?.remotePath ?? input.project.workspaceRoot;
  const localOpenPath =
    input.primaryEnvironmentId !== null &&
    input.project.environmentId === input.primaryEnvironmentId
      ? input.project.workspaceRoot
      : input.linkedPlace !== null &&
          input.localDeviceSlug !== undefined &&
          input.linkedPlace.deviceSlug === input.localDeviceSlug &&
          input.linkedPlace.remotePath !== null
        ? input.linkedPlace.remotePath
        : null;
  return { copyPath, localOpenPath };
}

export function buildPacProjectMenuItems(
  state: PacProjectMenuState,
  resolve: MessageResolver = m,
): readonly ContextMenuItem<PacProjectMenuAction>[] {
  const work = state.work === true;
  const items: ContextMenuItem<PacProjectMenuAction>[] = [
    {
      id: "new-thread",
      label: resolve(msg("New thread")),
      icon: "message-square-plus",
    },
    {
      id: "rename",
      label: resolve(msg("Rename")),
      icon: "pencil",
      disabled: !state.canOperate,
    },
  ];

  if (work && !state.isPinned) {
    const create = { id: "new-group", label: resolve(msg("New group")) } as const;
    if (state.groups?.length) {
      items.push({
        id: "move-to-group",
        label: resolve(msg("Move to group")),
        children: [
          ...state.groups.map((group) => ({
            id: `group:${group.id}` as const,
            label: group.name,
            disabled: group.id === state.groupId,
          })),
          ...(state.groupId
            ? [{ id: "ungroup" as const, label: resolve(msg("Remove from group")) }]
            : []),
          { ...create, separatorBefore: true },
        ],
      });
    } else items.push(create);
  }
  if (state.canOrganize) {
    items.push({
      id: state.isPinned ? "unpin" : "pin",
      label: state.isPinned
        ? work
          ? resolve(msg("Unpin workspace"))
          : resolve(msg("Unpin project"))
        : work
          ? resolve(msg("Pin workspace"))
          : resolve(msg("Pin project")),
      icon: state.isPinned ? "pin-off" : "pin",
      disabled: !state.canOperate,
      separatorBefore: true,
    });
  }

  items.push({
    id: "copy-path",
    label: resolve(msg("Copy path")),
    icon: "copy",
    separatorBefore: true,
  });

  if (state.canRevealInFileManager) {
    items.push({
      id: "reveal-in-file-manager",
      label: revealInFileExplorerLabel(state.platform, resolve),
      icon: "folder",
    });
  }

  const openWithEditors = state.editorIds.filter((id) => id !== "file-manager");
  if (openWithEditors.length > 0) {
    items.push({
      id: "open-with",
      label: resolve(msg("Open with")),
      children: openWithEditors.map((editorId) => ({
        id: `editor:${editorId}` as PacProjectMenuAction,
        label: PAC_EDITOR_LABEL_BY_ID.get(editorId) ?? editorId,
      })),
    });
  }

  if (work) {
    items.push({
      id: "add-device",
      label: resolve(msg("Add device")),
      disabled: !state.canOperate,
    });
  }
  items.push({
    id: "project-settings",
    label: work ? resolve(msg("Workspace settings")) : resolve(msg("Project settings")),
    icon: "settings",
  });

  if (state.canOrganize) {
    items.push({
      id: "archive",
      label: resolve(msg({ context: "verb, archives a project" })`Archive`),
      icon: "archive",
      disabled: !state.canOperate,
      separatorBefore: true,
    });
  }

  items.push({
    id: "remove",
    label: work ? resolve(msg("Remove workspace")) : resolve(msg("Remove project")),
    icon: "trash",
    destructive: true,
    disabled: !state.canOperate,
    ...(!state.canOrganize ? { separatorBefore: true } : {}),
  });

  return items;
}
