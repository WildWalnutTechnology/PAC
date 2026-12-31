import { FILE_ROUTES, type FileEntry } from "@t3tools/pac-contracts";
import type { PacApi } from "../api";
import { currentPacApi } from "../cache/pacCache";
import { contentPath } from "./fileActions";
import { fileKind, isAppShortcut, PHONE_RECENT_SIZE } from "./files.logic";
import { cachedThumbnail, watchThumbnail } from "./thumbnailReads";

/** `version` (the file's mtime) makes a changed file a new thumbnail. */
export const thumbPath = (path: string, size: number, version?: string) =>
  `${FILE_ROUTES.thumb}?path=${encodeURIComponent(path)}&size=${size}${version ? `&v=${encodeURIComponent(version)}` : ""}`;

/** Larger files keep the drawn stand-in: a thumbnail is not worth reading them whole. */
const PDF_THUMB_LIMIT = 20 * 1024 * 1024;
const TEXT_THUMB_LIMIT = 512 * 1024;
/** Enough of the text to fill a card. */
const TEXT_THUMB_CHARS = 2400;
// At most three UTF-8 bytes per UTF-16 code unit plus an optional byte order mark.
const TEXT_THUMB_BYTES = TEXT_THUMB_CHARS * 3 + 3;

export type ContentThumbKind = "pdf" | "markdown" | "text";

export function contentThumbKind(entry: FileEntry): ContentThumbKind | null {
  if (entry.type === "dir") return null;
  const kind = fileKind(entry);
  if (kind === "pdf") return entry.size > 0 && entry.size <= PDF_THUMB_LIMIT ? "pdf" : null;
  if (entry.size === 0 || entry.size > TEXT_THUMB_LIMIT) return null;
  if (/\.(md|markdown|mdx)$/i.test(entry.name)) return "markdown";
  if (kind === "code" || /\.(txt|log|csv|tsv)$/i.test(entry.name)) return "text";
  return null;
}

export const contentThumbWidth = (size: number) => Math.round(size * 1.5);
export const contentThumbKey = (entry: FileEntry, kind: ContentThumbKind, width: number) =>
  JSON.stringify([kind, width, entry.path, entry.mtime]);

export async function readTextStart(
  api: PacApi,
  path: string,
  signal: AbortSignal,
): Promise<string> {
  const response = await api.request("GET", contentPath(path), {
    headers: { Range: `bytes=0-${TEXT_THUMB_BYTES - 1}` },
    signal,
  });
  signal.throwIfAborted();
  const text = await response.text();
  return text.slice(0, TEXT_THUMB_CHARS);
}

async function warmPreview(api: PacApi, entry: FileEntry, visit: AbortSignal) {
  if (entry.type === "dir" || isAppShortcut(entry)) return;
  const image = fileKind(entry) === "image";
  const kind = contentThumbKind(entry);
  // PDF rendering needs the entire file. Only a visible tile should start it.
  if (!image && (!kind || kind === "pdf")) return;
  const key = kind
    ? contentThumbKey(entry, kind, contentThumbWidth(PHONE_RECENT_SIZE))
    : thumbPath(entry.path, PHONE_RECENT_SIZE, entry.mtime);
  if (cachedThumbnail(api, key) !== undefined) return;
  const { promise, resolve } = Promise.withResolvers<void>();
  const finish = () => resolve();
  const stop = watchThumbnail(
    api,
    key,
    (signal) => (image ? api.download(key, { signal }) : readTextStart(api, entry.path, signal)),
    finish,
  );
  visit.addEventListener("abort", finish, { once: true });
  // Release only this reader. A tile may have joined it during navigation.
  await promise;
  visit.removeEventListener("abort", finish);
  stop();
}

/** Two full cards and the leading edge of the third fit the phone strip. */
export async function warmRecentPreviews(
  api: PacApi,
  entries: readonly FileEntry[],
  visit: AbortSignal,
) {
  const queue = entries.slice(0, 3);
  const worker = async () => {
    while (!visit.aborted && currentPacApi(api) === api) {
      const entry = queue.shift();
      if (!entry) return;
      await warmPreview(api, entry, visit);
    }
  };
  await Promise.all([worker(), worker()]);
}
