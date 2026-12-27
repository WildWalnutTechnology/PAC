import { beginSubmission } from "../analytics";
import { trackSubmission } from "../submissionAnalytics";
/** 移动 and 移到回收站 with 撤销, for the menu, the keys and a drag onto a folder or the column. */
import type { FileEntry } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";

import { toastManager } from "~/components/ui/toast";

import type { PacApi } from "../api";
import { pacApiScope } from "../cache/pacCache";
import {
  matchesPacWorkspace,
  subscribePacWorkspaceChange,
  useSelectedComputer,
} from "../workspaceScope";
import { runOp, trashEntries } from "./fileActions";
import { fileDisplayName, joinPath, parentPath } from "./files.logic";

// The toast provider outlives the workspace. Undo survives folder navigation, but not even
// a round trip to another computer. Replacing the set also invalidates in-flight requests.
let fileToasts = new Set<string>();
const currentFileToasts = () => fileToasts;
function retireFileToasts() {
  const previous = fileToasts;
  fileToasts = new Set();
  for (const id of previous) toastManager.close(id);
  previous.clear();
}
const unsubscribe = subscribePacWorkspaceChange(retireFileToasts);
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    unsubscribe();
    retireFileToasts();
  });
}

type FileToast = Pick<
  Parameters<typeof toastManager.add>[0],
  "type" | "title" | "description" | "actionProps"
>;

export function useFileMoves(
  api: PacApi | null,
  onChanged?: () => void | Promise<void>,
  owner = pacApiScope(api),
) {
  const gt = useGT();
  const toasts = useSelectedComputer(currentFileToasts);
  // A retained desktop can still render while another computer is active.
  const isCurrent = () =>
    toasts === currentFileToasts() && (owner === null || matchesPacWorkspace(owner));
  const changed = () => (isCurrent() ? onChanged?.() : undefined);
  const notify = ({ actionProps, ...options }: FileToast) => {
    if (!isCurrent()) return;
    const id = toastManager.add({
      ...options,
      onClose: () => {
        toasts.delete(id);
      },
      actionProps: actionProps && {
        ...actionProps,
        onClick: (event) => {
          if (!isCurrent() || !toasts.delete(id)) return;
          toastManager.close(id);
          actionProps.onClick?.(event);
        },
      },
    });
    toasts.add(id);
  };
  const fail = (title: string) => (error: unknown) =>
    notify({
      type: "error",
      title,
      description: error instanceof Error ? error.message : String(error),
    });

  const restoreTrashed = (trashIds: ReadonlyArray<string>) => {
    if (!api || trashIds.length === 0) return;
    void trackSubmission(api, "file_restore", async () => {
      for (const trashId of trashIds) {
        if (!isCurrent()) return;
        await runOp(api, { op: "restore", trashId });
      }
    }).then(changed, (error: unknown) => {
      changed();
      fail(gt`Could not restore`)(error);
    });
  };

  /** 移到回收站, with 撤销 on the toast that says it happened. */
  const trash = (targets: ReadonlyArray<FileEntry>): Promise<boolean> => {
    if (!api || targets.length === 0) return Promise.resolve(false);
    return trashEntries(api, targets, isCurrent).then(
      (trashIds) => {
        if (!isCurrent()) return false;
        changed();
        notify({
          type: "success",
          title:
            targets.length === 1
              ? gt`Moved “${{ name: targets[0]!.name }}” to Trash`
              : gt`Moved ${{ count: targets.length }} items to Trash`,
          actionProps: trashIds.length
            ? { children: gt`Undo`, onClick: () => restoreTrashed(trashIds) }
            : undefined,
        });
        return true;
      },
      (error: unknown) => {
        changed();
        fail(gt`Could not move to Trash`)(error);
        return false;
      },
    );
  };

  /** Moves into `folder` (shown as `folderLabel`); 撤销 puts each item back where it was. */
  const move = async (
    targets: ReadonlyArray<FileEntry>,
    folder: string,
    folderLabel: string,
  ): Promise<boolean> => {
    if (!api) return false;
    const finish = targets.some((entry) => parentPath(entry.path) !== folder)
      ? beginSubmission(owner, "file_move")
      : null;
    const moved: FileEntry[] = [];
    const errors: string[] = [];
    for (const entry of targets) {
      if (!isCurrent()) return false;
      if (parentPath(entry.path) === folder) continue;
      try {
        await runOp(api, { op: "move", from: entry.path, to: folder, intoDirectory: true });
        moved.push(entry);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    finish?.(errors.length ? "failure" : "success");
    await changed();
    if (!isCurrent()) return false;
    if (errors.length) fail(gt`Could not move`)(errors.join("\n"));
    if (!moved.length) return false;
    const undo = async () => {
      for (const entry of moved) {
        if (!isCurrent()) return;
        try {
          await runOp(api, {
            op: "move",
            from: joinPath(folder, entry.name),
            to: parentPath(entry.path),
            intoDirectory: true,
          });
        } catch (error) {
          fail(gt`Could not move`)(error);
        }
      }
      changed();
    };
    notify({
      type: "success",
      title:
        moved.length === 1
          ? gt`Moved “${{ name: fileDisplayName(moved[0]!) }}” to “${{ folder: folderLabel }}”`
          : gt`Moved ${{ count: moved.length }} items to “${{ folder: folderLabel }}”`,
      actionProps: {
        children: gt`Undo`,
        onClick: () => void undo(),
      },
    });
    return errors.length === 0;
  };

  return { trash, move, restoreTrashed, fail, isCurrent, notify };
}
