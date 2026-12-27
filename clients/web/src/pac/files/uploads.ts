/**
 * The page's upload queue: files dropped or picked go up a few at a time; a same-name file
 * waits for the conflict dialog. Lives outside React so an upload survives leaving the page.
 */
import { measureAppOperation } from "../analytics";
import {
  COMPUTER_LINK,
  FILE_ROUTES,
  PAC_UPLOADS_DIR,
  type FileDeviceImportResponse,
  type FileEntry,
  type PacDeviceFileImport,
} from "@t3tools/pac-contracts";

import { isPacApiError, type PacApi } from "../api";
import { pacApiScope } from "../cache/pacCache";
import { pacLinkPath } from "../workspace/computerLink.logic";
import { droppedEntries, walkDropped } from "./dropFiles";
import { runOp } from "./fileActions";
import { joinPath, parentPath } from "./files.logic";
import type { ConflictChoice } from "./uploadQueue.logic";
import { uploadFile } from "./uploadRunner";
import type { UploadSession } from "./uploadSession";
export { uploadsFor, type UploadSession } from "./uploadSession";

let nextId = 0;

/**
 * Queues files for `folder` (home-relative); a file with a `path` keeps it below the folder
 * (a dropped folder). `onLanded` runs after each file arrives.
 */
export function startUploads(
  session: UploadSession,
  api: PacApi,
  files: ReadonlyArray<File | { readonly file: File; readonly path: string }>,
  folder: string,
  onLanded?: () => void,
): void {
  if (files.length === 0) return;
  const { dispatch } = session.store.getState();
  const items = files.map((input) => {
    nextId += 1;
    const file = input instanceof File ? input : input.file;
    const path = input instanceof File ? file.name : input.path;
    return {
      file,
      id: `u${nextId}`,
      name: path,
      size: file.size,
      targetPath: joinPath(folder, path),
    };
  });
  dispatch({ type: "add", items, now: Date.now() });
  for (const item of items) session.enqueue(() => runOne(session, api, item, onLanded));
}

/**
 * Uploads a drop into `folder`, keeping its folders: files go below them, folders with no file
 * are made as they are. The drop is read at once, while its event runs; the walk comes after.
 */
export function uploadDropped(
  session: UploadSession,
  api: PacApi,
  transfer: DataTransfer,
  folder: string,
  onLanded?: () => void,
): Promise<void> {
  const { entries, files } = droppedEntries(transfer);
  if (entries.length === 0) {
    startUploads(session, api, files, folder, onLanded);
    return Promise.resolve();
  }
  return walkDropped(entries).then(async (dropped) => {
    for (const empty of dropped.emptyFolders)
      await runOp(api, { op: "mkdir", path: joinPath(folder, empty) }).catch(() => undefined);
    if (dropped.emptyFolders.length > 0) onLanded?.();
    startUploads(session, api, dropped.files, folder, onLanded);
  });
}

export type RemoteUploadTask =
  | {
      readonly kind: "linked-device";
      readonly slug: string;
      readonly remotePath: string;
      readonly name: string;
      readonly size?: number;
    }
  | {
      readonly kind: "nodes-device";
      readonly deviceId: string;
      readonly remotePath: string;
      readonly name: string;
      readonly size?: number;
    }
  | {
      readonly kind: "download";
      readonly sourceApi: PacApi;
      readonly downloadPath: string;
      readonly downloadQuery: Record<string, string>;
      readonly name: string;
      readonly size?: number;
    };

/**
 * Queues files picked on another connected device or PAC computer into `folder` (home-relative),
 * tracking them in the same upload queue, in-place folder rows and conflict dialog.
 */
export function startRemoteUploads(
  session: UploadSession,
  api: PacApi,
  tasks: ReadonlyArray<RemoteUploadTask>,
  folder: string,
  onLanded?: (entry?: FileEntry) => void,
): void {
  if (tasks.length === 0) return;
  const { dispatch } = session.store.getState();
  const items = tasks.map((task) => {
    nextId += 1;
    return {
      task,
      id: `u${nextId}`,
      name: task.name,
      size: task.size ?? 0,
      targetPath: joinPath(folder, task.name),
    };
  });
  dispatch({ type: "add", items, now: Date.now() });
  for (const item of items)
    session.enqueue(() => runRemoteOne(session, api, item, folder, onLanded));
}

async function runOne(
  session: UploadSession,
  api: PacApi,
  item: {
    readonly file: File;
    readonly id: string;
    readonly name: string;
    readonly targetPath: string;
  },
  onLanded: (() => void) | undefined,
): Promise<void> {
  const { dispatch } = session.store.getState();
  const finish = measureAppOperation(pacApiScope(api), "file_upload");
  try {
    const result = await uploadFile(api, item.file, item.targetPath, {
      onStatus: (status) => dispatch({ type: "status", id: item.id, status }),
      onProgress: (loaded) => dispatch({ type: "progress", id: item.id, loaded }),
      askConflict: (existing) => session.askConflict(item.id, item.name, existing),
    });
    dispatch({
      type: "status",
      id: item.id,
      status: result.skipped ? "skipped" : "done",
      resultPath: result.entry.path,
    });
    finish(result.skipped ? "cancelled" : "success");
    if (!result.skipped) onLanded?.();
  } catch (error) {
    finish(isPacApiError(error) && error.kind === "aborted" ? "cancelled" : "failure");
    dispatch({
      type: "status",
      id: item.id,
      status: isPacApiError(error) && error.kind === "aborted" ? "cancelled" : "failed",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function runRemoteOne(
  session: UploadSession,
  api: PacApi,
  item: {
    readonly task: RemoteUploadTask;
    readonly id: string;
    readonly name: string;
    readonly size: number;
    readonly targetPath: string;
  },
  folder: string,
  onLanded: ((entry?: FileEntry) => void) | undefined,
): Promise<void> {
  const { dispatch } = session.store.getState();
  const { task } = item;
  const finish = measureAppOperation(pacApiScope(api), "file_upload");
  try {
    dispatch({ type: "status", id: item.id, status: "uploading" });
    if (task.kind === "download") {
      const blob = await task.sourceApi.download(task.downloadPath, {
        query: task.downloadQuery,
        onProgress: ({ loaded }) =>
          dispatch({ type: "progress", id: item.id, loaded: Math.floor(loaded / 2) }),
      });
      const file = new File([blob], item.name, {
        type: blob.type || "application/octet-stream",
      });
      const result = await uploadFile(api, file, item.targetPath, {
        onStatus: (status) => dispatch({ type: "status", id: item.id, status }),
        onProgress: (loaded) =>
          dispatch({
            type: "progress",
            id: item.id,
            loaded: Math.floor(file.size / 2 + loaded / 2),
          }),
        askConflict: (existing) => session.askConflict(item.id, item.name, existing),
      });
      dispatch({
        type: "status",
        id: item.id,
        status: result.skipped ? "skipped" : "done",
        resultPath: result.entry.path,
      });
      finish(result.skipped ? "cancelled" : "success");
      if (!result.skipped) onLanded?.(result.entry);
      return;
    }

    const importOnce = (
      policy: "fail" | ConflictChoice,
    ): Promise<PacDeviceFileImport | FileDeviceImportResponse> =>
      task.kind === "linked-device"
        ? api.post<PacDeviceFileImport>(
            pacLinkPath(COMPUTER_LINK.importFile, { slug: task.slug }),
            {
              path: task.remotePath,
              targetDir: folder,
              onConflict: policy,
            },
          )
        : api.post<FileDeviceImportResponse>(FILE_ROUTES.deviceImport, {
            device: task.deviceId,
            path: task.remotePath,
            targetDir: folder,
            onConflict: policy,
          });

    let imported: PacDeviceFileImport | FileDeviceImportResponse;
    try {
      imported = await importOnce("fail");
    } catch (error) {
      if (!isPacApiError(error) || error.status !== 409 || error.code !== "conflict") {
        throw error;
      }
      const existing = (error.details as { existing?: FileEntry } | undefined)?.existing;
      dispatch({ type: "status", id: item.id, status: "conflict" });
      const choice = await session.askConflict(item.id, item.name, existing);
      if (choice === "skip") {
        dispatch({
          type: "status",
          id: item.id,
          status: "skipped",
          resultPath: existing?.path ?? item.targetPath,
        });
        finish("cancelled");
        return;
      }
      imported = await importOnce(choice);
    }

    let finalPath = imported.path;
    let finalEntry = imported.entry;
    if (
      item.task.kind === "linked-device" &&
      !imported.skipped &&
      parentPath(imported.path) !== folder &&
      imported.path.startsWith(`${PAC_UPLOADS_DIR}/`) &&
      folder !== PAC_UPLOADS_DIR
    ) {
      const moved = await runOp(api, {
        op: "move",
        from: imported.path,
        to: folder,
        intoDirectory: true,
      });
      finalPath = moved.entry?.path ?? joinPath(folder, imported.name);
      finalEntry = moved.entry ?? finalEntry;
    }

    dispatch({
      type: "status",
      id: item.id,
      status: imported.skipped ? "skipped" : "done",
      resultPath: finalPath,
    });
    finish(imported.skipped ? "cancelled" : "success");
    if (!imported.skipped) {
      onLanded?.(
        finalEntry ?? {
          path: finalPath,
          name: finalPath.split("/").at(-1) ?? item.name,
          type: "file",
          size: imported.size,
          mtime: new Date().toISOString(),
        },
      );
    }
  } catch (error) {
    finish(isPacApiError(error) && error.kind === "aborted" ? "cancelled" : "failure");
    dispatch({
      type: "status",
      id: item.id,
      status: isPacApiError(error) && error.kind === "aborted" ? "cancelled" : "failed",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
