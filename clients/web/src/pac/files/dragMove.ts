/**
 * Dragging files inside the 文件 page: what is being dragged and which place it hovers, shared
 * by the listing, the folder path and the column. A drag from the device (an upload) carries
 * "Files"; a place that takes uploads says so to `dropTarget`.
 */
import type { FileEntry } from "@t3tools/pac-contracts";
import type { DragEvent } from "react";
import { create } from "zustand";

import { displayPath } from "./fileActions";
import type { PacApi } from "../api";

const PAC_FILES_DRAG_TYPE = "application/x-pac-files";

interface DragState {
  readonly sourceApi: PacApi | null;
  readonly dragging: ReadonlyArray<FileEntry> | null;
  /** The key of the drop target under the pointer. */
  readonly over: string | null;
}

export const useDragStore = create<DragState>(() => ({
  dragging: null,
  over: null,
  sourceApi: null,
}));

/** A pill with the count, for a drag of several items. */
function countBadge(count: number): HTMLElement {
  const badge = document.createElement("div");
  badge.textContent = String(count);
  badge.style.cssText =
    "position:fixed;top:-100px;left:-100px;min-width:28px;height:28px;padding:0 9px;" +
    "border-radius:14px;background:#2563eb;color:#fff;font:600 13px/28px system-ui;" +
    "text-align:center;box-sizing:border-box;";
  document.body.append(badge);
  setTimeout(() => badge.remove(), 0);
  return badge;
}

export function beginDrag(
  event: DragEvent,
  entries: ReadonlyArray<FileEntry>,
  sourceApi: PacApi | null = null,
): void {
  const transfer = event.dataTransfer;
  transfer.effectAllowed = "move";
  transfer.setData(PAC_FILES_DRAG_TYPE, JSON.stringify(entries.map((entry) => entry.path)));
  // A drop on a text field elsewhere gets the paths.
  transfer.setData("text/plain", entries.map((entry) => displayPath(entry.path)).join("\n"));
  if (entries.length > 1) transfer.setDragImage(countBadge(entries.length), 14, 14);
  useDragStore.setState({ dragging: entries, over: null, sourceApi });
}

export const endDrag = () => useDragStore.setState({ dragging: null, over: null, sourceApi: null });

/** Files dragged in from the device (Finder, the desktop): an upload, not a move. */
export const carriesDeviceFiles = (event: DragEvent) =>
  useDragStore.getState().dragging === null && event.dataTransfer.types.includes("Files");

/**
 * Handlers that make an element a place to drop dragged files. `accepts` decides per drag (a
 * folder does not take itself); a refused drag passes through, so the page still sees it. With
 * `onUpload`, files dragged in from the device upload into the place as well.
 */
export function dropTarget(
  computerApi: PacApi | null,
  key: string,
  accepts: (entries: ReadonlyArray<FileEntry>) => boolean,
  onDrop: (entries: ReadonlyArray<FileEntry>) => void,
  onUpload?: (transfer: DataTransfer) => void,
) {
  const taking = () => {
    const { dragging, sourceApi } = useDragStore.getState();
    return computerApi && computerApi === sourceApi && dragging !== null && accepts(dragging)
      ? dragging
      : null;
  };
  const uploading = (event: DragEvent) => onUpload !== undefined && carriesDeviceFiles(event);
  return {
    onDragOver: (event: DragEvent) => {
      const upload = uploading(event);
      if (!upload && taking() === null) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = upload ? "copy" : "move";
      if (useDragStore.getState().over !== key) useDragStore.setState({ over: key });
    },
    onDragLeave: (event: DragEvent) => {
      if (useDragStore.getState().over !== key) return;
      const next = event.relatedTarget;
      if (next instanceof Node && event.currentTarget.contains(next)) return;
      useDragStore.setState({ over: null });
    },
    onDrop: (event: DragEvent) => {
      if (uploading(event)) {
        event.preventDefault();
        event.stopPropagation();
        useDragStore.setState({ over: null });
        onUpload?.(event.dataTransfer);
        return;
      }
      const entries = taking();
      if (entries === null) return;
      event.preventDefault();
      event.stopPropagation();
      endDrag();
      onDrop(entries);
    },
  };
}
