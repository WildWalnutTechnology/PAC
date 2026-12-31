import { clipboard, ClipboardItem } from "electron";

/** The list of paths macOS keeps for copied files. Unlike a copied link, it is only there for files. */
const MAC_FILES = 'electron application/osclipboard;format="NSFilenamesPboardType"';

/** Whether files or folders (not their text or pictures) are on this computer's clipboard. */
export const clipboardHasFiles = (mac: boolean): Promise<boolean> =>
  clipboard.has(mac ? MAC_FILES : "text/uri-list").catch(() => false);

const escapeXml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function fileNamesPlist(paths: readonly string[]): string {
  const items = paths.map((path) => `<string>${escapeXml(path)}</string>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><array>${items}</array></plist>`;
}

/** macOS only: Electron has no way to write several files elsewhere. */
export async function copyFilesToMacClipboard(paths: readonly string[]): Promise<boolean> {
  try {
    await clipboard.write([new ClipboardItem({ [MAC_FILES]: new Blob([fileNamesPlist(paths)]) })]);
    return true;
  } catch {
    return false;
  }
}
