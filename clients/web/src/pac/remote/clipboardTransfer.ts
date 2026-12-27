import type { PacRemoteDownload } from "@t3tools/pac-bridge";
import { PAC_SCREEN_MAX_CLIPBOARD_FILES, type PacRemoteScreenBridge } from "@t3tools/pac-contracts";
import { readPastedFiles, type ClipboardFingerprint } from "../connection/remoteScreenClipboard";
import type { UploadSource } from "./remoteFiles.logic";

const bundleName = "PAC Files.zip";
const maxWebContent = 128 * 1024 * 1024;
const pieceSize = 1024 * 1024;

type PasteSelection = {
  readonly fingerprint: readonly ClipboardFingerprint[];
  readonly archive: boolean;
  readonly prepare: () => Promise<readonly UploadSource[]>;
  readonly release?: () => Promise<void>;
};
export type PasteFailure = "files-failed" | "files-folders" | "files-too-many";

async function nativeSelection(
  save: PacRemoteDownload,
  deviceId: string,
): Promise<PasteSelection | PasteFailure | "files" | null> {
  const result = await save({ action: "begin", kind: "paste", deviceId, names: [bundleName] });
  if (result === "empty") return null;
  if (result === "files") return "files";
  if (result === "too-many") return "files-too-many";
  if (!result) return "files-failed";
  const selection = JSON.parse(result) as { ticket?: string; count?: number };
  const { ticket, count } = selection;
  if (!ticket || typeof count !== "number" || !Number.isSafeInteger(count)) return "files-failed";
  return {
    archive: true,
    fingerprint: [{ name: bundleName, size: -1, lastModified: count }],
    release: async () => {
      await save({ action: "end", ticket }).catch(() => null);
    },
    async prepare() {
      const size = Number(await save({ action: "pack", ticket, index: 0 }));
      if (size <= 0 || !Number.isSafeInteger(size)) throw new Error("Clipboard changed");
      return [
        {
          name: bundleName,
          size,
          ephemeral: true,
          async slice(start, end) {
            const pieces: Uint8Array<ArrayBuffer>[] = [];
            for (let offset = start; offset < end; offset += pieceSize) {
              const length = Math.min(pieceSize, end - offset);
              const chunk = await save({ action: "read", ticket, index: 0, offset, length });
              if (!chunk) throw new Error("Clipboard unavailable");
              const binary = atob(chunk);
              if (binary.length !== length) throw new Error("Incomplete clipboard transfer");
              const bytes = new Uint8Array(length);
              for (let i = 0; i < length; i++) bytes[i] = binary.charCodeAt(i);
              pieces.push(bytes);
            }
            return new Blob(pieces);
          },
        },
      ];
    },
  };
}

/** Keep empty directories. The browser hands over a directory in batches, often only 100 at a time. */
export async function browserSelection(
  roots: readonly FileSystemEntry[],
  signal: AbortSignal,
): Promise<PasteSelection> {
  const contents = new Map<string, File | null>();
  const names = new Set<string>();
  const encoder = new TextEncoder();
  let bytes = 0;
  let chars = 0;
  const visit = async (entry: FileSystemEntry, parent: string, depth: number) => {
    signal.throwIfAborted();
    const path = parent + entry.name;
    const key = path.toLowerCase();
    chars += encoder.encode(path).byteLength;
    if (
      !entry.name ||
      entry.name === "." ||
      entry.name === ".." ||
      /[\\/\p{Cc}]/u.test(entry.name) ||
      names.has(key) ||
      depth > 64 ||
      names.size >= 10_000 ||
      chars > 4 * 1024 * 1024
    ) {
      throw new Error("Invalid folder selection");
    }
    names.add(key);
    if (entry.isDirectory) {
      contents.set(path + "/", null);
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        signal.throwIfAborted();
        const list = await new Promise<FileSystemEntry[]>((resolve, reject) =>
          reader.readEntries(resolve, reject),
        );
        if (!list.length) break;
        for (const child of list) await visit(child, path + "/", depth + 1);
      }
    } else if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      );
      bytes += file.size;
      if (bytes > maxWebContent) throw new Error("Folder exceeds the browser limit");
      contents.set(path, file);
    } else throw new Error("Unsupported entry");
  };
  for (const entry of roots) await visit(entry, "", 0);
  return {
    archive: true,
    fingerprint: Array.from(contents, ([name, file]) => ({
      name,
      size: file?.size ?? 0,
      lastModified: file?.lastModified ?? -1,
    })),
    async prepare() {
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();
      for (const [path, file] of contents) {
        signal.throwIfAborted();
        if (file)
          zip.file(path, new Uint8Array(await file.arrayBuffer()), { createFolders: false });
        else zip.file(path, null, { dir: true, createFolders: false });
      }
      const blob = await zip.generateAsync(
        { type: "blob", compression: "STORE", streamFiles: true },
        () => signal.throwIfAborted(),
      );
      return [new File([blob], bundleName)];
    },
  };
}

/** Run directly from the paste shortcut so both the paste event and user activation are still available. */
export async function openClipboardPaste(
  bridge: PacRemoteScreenBridge | null | undefined,
  deviceId: string,
  folders: boolean,
  signal: AbortSignal,
): Promise<PasteSelection | PasteFailure | null> {
  try {
    if (bridge?.supportsFolderPaste && folders && window.desktopBridge?.pac?.remoteDownload) {
      const selection = await nativeSelection(window.desktopBridge.pac.remoteDownload, deviceId);
      if (selection !== "files") return selection;
    }
    const pasted = await readPastedFiles(bridge?.pasteFiles);
    if (!pasted) return null;
    const { files, entries } = pasted;
    if (files.length + pasted.folders > PAC_SCREEN_MAX_CLIPBOARD_FILES) return "files-too-many";
    if (pasted.folders > 0) {
      if (!folders || !entries.length) return "files-folders";
      return await browserSelection(entries, signal);
    }
    return { archive: false, fingerprint: files, prepare: async () => files };
  } catch {
    return "files-failed";
  }
}
