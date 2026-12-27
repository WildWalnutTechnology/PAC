import { FILES, type FileEntry, type FileMeta } from "@t3tools/pac-contracts";
import { isPacApiError, type PacApi } from "../api";
import { APP_SHORTCUT_EXTENSION, isAppShortcut } from "./files.logic";
import { runOp } from "./fileActions";

const marker = ".pac-desktop-app-";
const validId = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function filedAppId(entry: FileEntry) {
  const id = entry.name.slice(marker.length);
  return entry.type === "dir" && entry.name.startsWith(marker) && validId.test(id) ? id : null;
}

const manifests = new WeakMap<
  PacApi,
  Map<string, { revision: string; read: Promise<string | null> }>
>();

export function readAppShortcut(api: PacApi, entry: FileEntry): Promise<string | null> {
  if (!isAppShortcut(entry)) return Promise.resolve(null);
  let cache = manifests.get(api);
  if (!cache) cache = new Map();
  manifests.set(api, cache);
  const revision = entry.mtime + "/" + entry.size;
  const existing = cache.get(entry.path);
  if (existing?.revision === revision) return existing.read;
  const read = api
    .get<{ appId?: unknown; version?: unknown } | null>(FILES.content, {
      query: { path: entry.path },
      headers: { Range: "bytes=0-1023" },
    })
    .then(
      (manifest) =>
        manifest?.version === 1 &&
        typeof manifest.appId === "string" &&
        validId.test(manifest.appId) &&
        !Object.hasOwn(Object.prototype, manifest.appId)
          ? manifest.appId
          : null,
      (error: unknown) => {
        if (isPacApiError(error) && error.kind === "invalid-response") return null;
        throw error;
      },
    );
  const record = { revision, read };
  if (cache.size >= 128) cache.delete(cache.keys().next().value!);
  cache.set(entry.path, record);
  void read.catch(() => {
    if (cache.get(entry.path) === record) cache.delete(entry.path);
  });
  return read;
}

/** Keep a real launcher at the root until its first move succeeds, including after a retry. */
export async function materializeDesktopApp(api: PacApi, appId: string, title: string) {
  if (!validId.test(appId)) throw new Error("Invalid app ID");
  const folder = "Desktop/" + marker + appId;
  const name =
    (title.replaceAll("/", "／").replace(/^\.+/, "").trim() || appId) + APP_SHORTCUT_EXTENSION;
  const root = "Desktop/" + name;
  const meta = async (path: string) =>
    api.get<FileMeta>(FILES.meta, { query: { path } }).then(
      (result) => result.entry,
      (error: unknown) => {
        if (isPacApiError(error) && (error.code === "not_found" || error.status === 404))
          return null;
        throw error;
      },
    );
  const [registered, existing] = await Promise.all([meta(folder), meta(root)]);
  const own = existing && (await readAppShortcut(api, existing)) === appId;
  if (registered) return own ? existing : null;
  const { uploadFile } = await import("./uploadRunner");
  const entry = own
    ? existing
    : (
        await uploadFile(
          api,
          new Blob([JSON.stringify({ version: 1, appId })], { type: "application/json" }),
          root,
          {
            askConflict: async (other) =>
              other && (await readAppShortcut(api, other)) === appId ? "skip" : "keep-both",
          },
        )
      ).entry;
  // The hidden receipt belongs to this ACO. Renaming its folder or moving the file elsewhere
  // must not recreate the original launch icon when this computer is opened on another device.
  await runOp(api, { op: "mkdir", path: folder });
  return entry;
}
