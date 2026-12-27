import {
  APPS,
  isNativeDesktopPath,
  nativeFileApp,
  type InstalledApp,
} from "@t3tools/pac-contracts";
import type { PacApi } from "../api";
import { openDesktopWindow } from "./desktopStore";

export async function openEverythingSelection(
  api: PacApi,
  computerKey: string,
  selection: unknown,
) {
  if (
    !selection ||
    typeof selection !== "object" ||
    !("path" in selection) ||
    typeof selection.path !== "string" ||
    !isNativeDesktopPath(selection.path) ||
    !("directory" in selection) ||
    typeof selection.directory !== "boolean" ||
    !("action" in selection) ||
    (selection.action !== "open" && selection.action !== "locate")
  )
    return;

  const { path, directory, action } = selection;
  let appId = "pac.files";
  if (action === "open" && !directory && nativeFileApp(path, false)?.appId === "pac.vlc") {
    const { apps } = await api.get<{ apps: InstalledApp[] }>(APPS.list);
    if (apps.some((app) => app.id === "pac.vlc")) appId = "pac.vlc";
  }
  await openDesktopWindow({
    api,
    key: computerKey,
    appId,
    target: action === "locate" ? `locate:${path}` : path,
    title: path.split("/").at(-1) ?? path,
  });
}
