/** What the 文件 page reads from the computer, per place: a folder, a view, a tag, a search. */
import {
  FILE_ROUTES,
  FILES,
  type FileEntry,
  type FileListResponse,
  type FileRoot,
  type FileSearchResult,
  type FileTagsResponse,
  type FileWatchEvent,
} from "@t3tools/pac-contracts";
import type { PacApiError } from "../api";
import { PAC_NAVIGATION_REUSE_MS, usePacCachedRead } from "../cache/pacCache";
import { usePacApi, usePacComputer, usePacResource, usePacSubscription } from "../usePacApi";
import { folderListingQuery, RECENT_FILES_QUERY, type FilesLocation } from "./files.logic";

/**
 * Like usePacResource for a POST that only reads (search). A null body sends nothing. The
 * answer is kept for this run of the App, so going back to a tag or a search shows it at once.
 */
export function usePacPost<T>(path: string, body: unknown) {
  const { computer } = usePacComputer();
  const api = usePacApi();
  const read = usePacCachedRead<T>({
    api,
    scope: computer?.environmentId ?? null,
    method: "POST",
    path,
    body: body ?? null,
    persist: false,
  });
  return {
    data: read.data,
    error: read.error,
    // Only a load with nothing to show yet: a saved answer stays on screen while it is re-read.
    loading: read.loading && read.data === undefined,
    reload: read.reload,
  };
}

export function useRoots() {
  return usePacResource<{ roots: FileRoot[] }>(FILES.roots, { reuseMs: PAC_NAVIGATION_REUSE_MS });
}

export function useTags() {
  return usePacResource<FileTagsResponse>(FILE_ROUTES.tags, { reuseMs: PAC_NAVIGATION_REUSE_MS });
}

export interface Listing {
  readonly entries: ReadonlyArray<FileEntry> | undefined;
  readonly error: PacApiError | null;
  readonly loading: boolean;
  readonly reload: () => void;
}

/** Entries for the place the page shows, refreshed when the computer reports a change there. */
export function useListing(
  location: FilesLocation,
  artifactsSince: string,
  query?: string,
  under?: string | null,
  tag?: string | null,
): Listing {
  const text = query?.trim();
  const folder = usePacResource<FileListResponse>(
    !text && location.kind === "folder" ? FILES.list : null,
    {
      query: folderListingQuery(location.kind === "folder" ? location.path : ""),
      ...(location.kind === "folder" && (location.path === "" || window.__pacFormFactor === "phone")
        ? { reuseMs: PAC_NAVIGATION_REUSE_MS, revalidateOnReuse: true }
        : {}),
    },
  );
  const view = usePacResource<FileListResponse>(
    !text &&
      (location.kind === "recent" || location.kind === "artifacts" || location.kind === "trash")
      ? FILES.list
      : null,
    location.kind === "recent"
      ? { query: RECENT_FILES_QUERY, reuseMs: PAC_NAVIGATION_REUSE_MS, revalidateOnReuse: true }
      : {
          query: {
            view: location.kind,
            limit: 500,
            ...(location.kind === "artifacts" ? { since: artifactsSince } : {}),
          },
        },
  );
  const search = usePacPost<{ results: FileSearchResult[] }>(
    FILES.search,
    text
      ? { query: text, limit: 100, ...(under ? { under } : {}), ...(tag ? { tag } : {}) }
      : location.kind === "tag"
        ? { tag: location.tag, limit: 200 }
        : null,
  );
  const active =
    text || location.kind === "tag" ? null : location.kind === "folder" ? folder : view;
  const reload = () => (active ?? search).reload();
  const watchPath =
    !text && location.kind === "folder"
      ? `${FILE_ROUTES.watch}?path=${encodeURIComponent(location.path)}`
      : `${FILE_ROUTES.watch}?path=*`;
  usePacSubscription(watchPath, (event) => {
    if ((event.data as FileWatchEvent | undefined)?.type === "changed") reload();
  });
  if (active === null) {
    return { entries: search.data?.results, error: search.error, loading: search.loading, reload };
  }
  return { entries: active.data?.entries, error: active.error, loading: active.loading, reload };
}
