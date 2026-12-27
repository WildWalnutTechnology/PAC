import { pacApiScope } from "../cache/pacCache";
import { trackSubmission } from "../submissionAnalytics";
/** What the menus, keys and buttons of the 文件 page do, as plain calls on the computer's API. */
import {
  APPS,
  FILE_ROUTES,
  SLIDES_FILE,
  isSlidesApp,
  nativeFileApp,
  FILES,
  type FileEntry,
  type FileOp,
  type FileOpExtra,
  type FileOpenRequest,
  type FileOpenWith,
  type InstalledApp,
} from "@t3tools/pac-contracts";

import { isPacApiError, type PacApi } from "../api";
import { saveDownload } from "./downloads";
import { joinPath } from "./files.logic";

export type OpResult = {
  ok: true;
  entry?: FileEntry;
  trashId?: string;
  count?: number;
};

export const runOp = (api: PacApi, op: FileOp | FileOpExtra) => api.post<OpResult>(FILES.ops, op);

export const contentPath = (path: string, versionId?: string) =>
  `${FILES.content}?path=${encodeURIComponent(path)}${versionId ? `&version=${encodeURIComponent(versionId)}` : ""}`;

/** A desktop frame may request only a file explicitly opened in that app on this computer. */
const openedFiles = new WeakMap<PacApi, Map<string, Set<string>>>();
const sheetsFile = /\.(xls|xlsx|xlsm|csv|tsv|ods|numbers)$/i;
const sheetsMaxBytes = 30 * 1024 * 1024;

export function openFileMessage(appId: string) {
  if (isSlidesApp(appId)) return "pac.slides.read-open-file";
  if (appId === "pac.sheets") return "pac.sheets.read-open-file";
  return appId === "pac.docs" ? "pac.docs.read-open-file" : null;
}

export function allowAppFilePath(api: PacApi, appId: string, path: string) {
  const name = path.split("/").at(-1) ?? path;
  const accepted =
    (isSlidesApp(appId) && SLIDES_FILE.test(name)) ||
    (appId === "pac.docs" && /\.(md|markdown|txt)$/i.test(name)) ||
    (appId === "pac.sheets" && sheetsFile.test(name));
  if (!accepted) return;
  const apps = openedFiles.get(api) ?? new Map<string, Set<string>>();
  const paths = apps.get(appId) ?? new Set<string>();
  paths.add(path);
  apps.set(appId, paths);
  openedFiles.set(api, apps);
}

export function allowAppFile(api: PacApi, appId: string, entry: FileEntry) {
  if (entry.type === "dir") return;
  allowAppFilePath(api, appId, entry.path);
}

export function canReadAppFile(api: PacApi, appId: string, path: string) {
  return openedFiles.get(api)?.get(appId)?.has(path) === true;
}

/** The frame supplies a reply port only. Never fetch a path or a URL from its message. */
export async function sendOpenedFile(
  api: PacApi,
  appId: string,
  target: string,
  port: MessagePort,
) {
  const controller = new AbortController();
  let tooLarge = false;
  try {
    if (!canReadAppFile(api, appId, target)) {
      port.postMessage(null);
      return;
    }
    if (appId !== "pac.sheets") {
      port.postMessage(await api.download(contentPath(target)));
      return;
    }
    port.onmessage = () => controller.abort();
    const file = await api.download(contentPath(target), {
      signal: controller.signal,
      onProgress: ({ loaded, total }) => {
        if (Math.max(loaded, total ?? 0) > sheetsMaxBytes) {
          tooLarge = true;
          controller.abort();
        }
      },
    });
    // A reused frame can switch targets while this file is in flight.
    port.postMessage(
      tooLarge || file.size > sheetsMaxBytes ? { target, tooLarge: true } : { target, file },
    );
  } catch {
    port.postMessage(tooLarge ? { target, tooLarge: true } : null);
  } finally {
    port.close();
  }
}

declare global {
  interface Window {
    /** Native iOS Files picker or share sheet, installed by the trusted top-level bridge. */
    __pacExportFile?: (
      file: Blob,
      name: string,
      mode?: "save" | "share" | "pdf" | "print",
    ) => Promise<void>;
  }
}

/**
 * Called only after the host has matched the active frame and its exact origin.
 * Never resolve paths or fetch URLs supplied by a child. The native picker is
 * responsible for the destination, filename hygiene, cancellation and cleanup.
 */
export function offerFrameDownload(value: unknown, appId?: string): void {
  if (!window.__pacFormFactor || !window.__pacExportFile) return;
  if (!value || typeof value !== "object" || !("type" in value)) return;
  const failed = () => {
    window.dispatchEvent(new Event("pac:download-failed"));
  };
  if (value.type === "pac.app.downloadFailed") return failed();
  if (
    !("name" in value) ||
    typeof value.name !== "string" ||
    !value.name.trim() ||
    !("file" in value) ||
    !(value.file instanceof Blob)
  )
    return;
  if (value.type === "pac.app.download") {
    void window.__pacExportFile(value.file, value.name).catch(failed);
  } else if (
    value.type === "pac.app.print" &&
    "mode" in value &&
    (value.mode === "pdf" || value.mode === "print") &&
    value.name.endsWith(".pdf")
  ) {
    const converted =
      appId === "pac.slides" && value.mode === "print" && value.file.type === "application/pdf";
    const snapshot =
      (appId === "pac.docs" || appId === "pac.sheets") &&
      value.file.type === "application/vnd.pac.print+json";
    if (!converted && !snapshot) return;
    if (!value.file.size || value.file.size > (converted ? 64 : 16) * 1024 * 1024) return failed();
    void window.__pacExportFile(value.file, value.name, value.mode).catch(failed);
  }
}

/** Saves a file (or a folder as .tar) from the computer to this device. */
export async function downloadEntry(
  api: PacApi,
  entry: Pick<FileEntry, "type" | "path" | "name">,
  versionId?: string,
): Promise<void> {
  const name = entry.type === "dir" ? `${entry.name}.tar` : entry.name;
  return saveDownload(
    name,
    (signal) => api.request("GET", contentPath(entry.path, versionId), { signal }),
    pacApiScope(api),
  );
}

/** Shows the file in a new browser tab (what the browser can show: text, images, PDF, media). */
export async function openInBrowserTab(api: PacApi, entry: FileEntry): Promise<void> {
  if (window.__pacExportFile) {
    return window.__pacExportFile(await api.download(contentPath(entry.path)), entry.name, "share");
  }
  // Opened before the download so the browser counts it as the click's own window.
  const tab = window.open("about:blank", "_blank");
  try {
    const blob = await api.download(contentPath(entry.path));
    const url = URL.createObjectURL(blob);
    if (tab) tab.location.href = url;
    else window.open(url, "_blank");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    tab?.close();
    throw error;
  }
}

/** The first desktop app that opens this file and is installed, if any. */
export function desktopFileHandler(path: string, apps: readonly Pick<InstalledApp, "id">[]) {
  const native = nativeFileApp(path, false);
  if (native) return apps.find((app) => app.id === native.appId)?.id ?? null;
  return SLIDES_FILE.test(path) ? (apps.find((app) => isSlidesApp(app.id))?.id ?? null) : null;
}

export async function installedAppFor(api: PacApi, path: string): Promise<string | null> {
  const how = await api.get<FileOpenWith>(FILE_ROUTES.openWith, {
    query: { path },
  });
  if (SLIDES_FILE.test(path)) {
    const slides = how.apps.find((app) => app.installed && isSlidesApp(app.appId));
    if (slides) return slides.appId;
    const alternatives = how.apps.find((app) => app.installed)?.appId ?? null;
    try {
      const { apps } = await api.get<{ apps: InstalledApp[] }>(APPS.list);
      return desktopFileHandler(path, apps) ?? alternatives;
    } catch {
      return alternatives;
    }
  }
  const registered = how.apps.find((app) => app.installed)?.appId;
  if (registered || !nativeFileApp(path, false)) return registered ?? null;
  const { apps } = await api.get<{ apps: InstalledApp[] }>(APPS.list);
  return desktopFileHandler(path, apps);
}

export const openOnComputer = (api: PacApi, request: FileOpenRequest) =>
  trackSubmission(
    api,
    "file_open_on_computer",
    () => api.post<{ ok: true; window?: unknown; note?: string }>(FILE_ROUTES.open, request),
    (result) => result.ok,
  );

/** 未命名文件夹, 未命名文件夹 2, ... : the first name not in `taken`. */
export function freeName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = `${base} ${index}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base} ${Date.now()}`;
}

export async function createFolder(
  api: PacApi,
  folder: string,
  name: string,
  taken: ReadonlySet<string>,
): Promise<FileEntry | undefined> {
  return trackSubmission(api, "folder_create", async () => {
    const names = new Set(taken);
    for (;;) {
      const candidate = freeName(name, names);
      try {
        const result = await runOp(api, {
          op: "mkdir",
          path: joinPath(folder, candidate),
          exclusive: true,
        });
        return result.entry;
      } catch (error) {
        if (!isPacApiError(error) || error.code !== "conflict") throw error;
        names.add(candidate);
      }
    }
  });
}

/** Moves each entry to the Trash; the trash ids, for 撤销. */
export async function trashEntries(
  api: PacApi,
  entries: ReadonlyArray<FileEntry>,
  isCurrent: () => boolean,
): Promise<string[]> {
  if (!entries.length || !isCurrent()) return [];
  return trackSubmission(api, "file_trash", async () => {
    const trashIds: string[] = [];
    for (const entry of entries) {
      if (!isCurrent()) break;
      const result = await runOp(api, { op: "trash", path: entry.path });
      if (result.trashId) trashIds.push(result.trashId);
    }
    return trashIds;
  });
}

/** Absolute-looking path for the clipboard (复制路径). */
export const displayPath = (path: string) => (path === "" ? "~" : `~/${path}`);
