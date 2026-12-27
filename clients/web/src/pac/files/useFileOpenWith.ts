import { appWindowTitle } from "../appNames";
import {
  APPS,
  FILE_ROUTES,
  appDisplayTitle,
  nativeFileApp,
  isSlidesApp,
  SLIDES_FILE,
  type FileEntry,
  type FileOpenWith,
  type InstalledApp,
} from "@t3tools/pac-contracts";
import { usePacResource } from "../usePacApi";

/** Independently installed apps can reach a computer before its ACO file associations update. */
export function useFileOpenWith(entry: FileEntry | null, desktop: boolean) {
  const folder = entry?.type === "dir";
  const query = usePacResource<FileOpenWith>(entry && !folder ? FILE_ROUTES.openWith : null, {
    query: { path: entry?.path ?? "" },
  });
  const result = query.data
    ? {
        ...query.data,
        apps: query.data.apps.map((app) => ({
          ...app,
          title: appWindowTitle(app.appId, appDisplayTitle(app.appId, app.title)),
        })),
      }
    : entry && !folder && query.error
      ? { path: entry.path, preview: null, computer: false, apps: [] }
      : undefined;
  const native = desktop && entry && !folder ? nativeFileApp(entry.path, false) : undefined;
  const slides = desktop && !folder && Boolean(entry && SLIDES_FILE.test(entry.name));
  const nativeLookup =
    native && (folder || (result && !result.apps.some((app) => app.appId === native.appId)));
  const slidesLookup =
    slides && result && !result.apps.some((app) => isSlidesApp(app.appId) && app.installed);
  const installed = usePacResource<{ apps: InstalledApp[] }>(
    nativeLookup || slidesLookup ? APPS.list : null,
  ).data?.apps;
  if (!entry || !installed) return result;
  const candidate = slidesLookup
    ? installed.find((app) => isSlidesApp(app.id))
    : nativeLookup && installed.find((app) => app.id === native.appId);
  if (!candidate) return result;
  return {
    ...(result ?? { path: entry.path, preview: null, computer: false }),
    apps: [
      ...(result?.apps ?? []).filter((app) => !(slides && isSlidesApp(app.appId))),
      {
        appId: candidate.id,
        title: appWindowTitle(candidate.id, appDisplayTitle(candidate.id, candidate.title)),
        installed: true,
      },
    ],
  };
}
