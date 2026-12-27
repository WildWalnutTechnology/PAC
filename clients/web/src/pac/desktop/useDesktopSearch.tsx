import { useRouter } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  FILES,
  FILE_ROUTES,
  isNativeDesktopPath,
  type FileEntry,
  type EverythingQueryResponse,
} from "@t3tools/pac-contracts";
import { useGT, useMessages } from "gt-react";
import {
  AppWindowIcon,
  FileIcon,
  FolderIcon,
  MessagesSquareIcon,
  SettingsIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { buildThreadRouteParams } from "~/threadRoutes";
import { isPacApiError, type PacApi } from "../api";
import { pacPagePath } from "../pages.logic";
import { agentLink } from "../settings/agentTargets.logic";
import { searchPacSettings } from "../settings/settingsSearch.logic";
import { useDesktopConversations } from "./DesktopActivityWidgets";
import { matchesAppTitle, type DesktopEntry } from "./desktop.logic";
import { DesktopGlyph } from "./glyphs";

export interface DesktopSearchScope {
  api: PacApi | null;
  environmentId: EnvironmentId | null;
  computerLabel: string | null;
  windows: readonly { id: string; title: string; open: () => void }[];
  openFile: (path: string, title: string) => void;
}

interface Hit {
  key: string;
  title: string;
  detail?: string;
  category: string;
  icon: ReactNode;
  open: () => void;
}

function useFileMatches(api: PacApi | null, query: string) {
  const [reply, setReply] = useState<{
    api: PacApi;
    signal: AbortSignal;
    query: string;
    files: FileEntry[] | null;
  }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel both the debounce and the ACO request when the query or computer changes.
  useEffect(() => {
    if (!api || !query) return;
    const controller = new AbortController();
    const { signal } = controller;
    const search = async () => {
      const body = { query, limit: 12 };
      try {
        return await api.post<EverythingQueryResponse>(FILE_ROUTES.everything, body, { signal });
      } catch (error) {
        // Older ACO versions have only the file index, which skips directories.
        if (
          signal.aborted ||
          !isPacApiError(error) ||
          (error.status !== 404 && error.status !== 405)
        )
          throw error;
        return api.post<{ results: FileEntry[] }>(FILES.search, body, { signal });
      }
    };
    const timer = window.setTimeout(() => {
      void search()
        .then(({ results }) => {
          if (!signal.aborted)
            setReply({
              api,
              signal,
              query,
              files: results.filter((file) => isNativeDesktopPath(file.path)),
            });
        })
        .catch(() => {
          if (!signal.aborted) setReply({ api, signal, query, files: null });
        });
    }, 220);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [api, query]);
  return reply?.api === api && reply.query === query && !reply.signal.aborted
    ? reply.files
    : undefined;
}

export function useDesktopSearch(
  query: string,
  props: {
    scope: DesktopSearchScope | undefined;
    entries: readonly DesktopEntry[];
    titleOf: (entry: DesktopEntry) => string;
    onOpen: ((entry: DesktopEntry) => void) | undefined;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter({ warn: !!props.scope });
  const { scope } = props;
  const api = scope?.api ?? null;
  const files = useFileMatches(api, query);
  const { visible } = useDesktopConversations(query ? (scope?.environmentId ?? null) : null);
  const hits: Hit[] = [];
  if (!query) return { hits, status: null };
  const needle = query.toLocaleLowerCase();
  const matches = (title: string) => title.toLocaleLowerCase().includes(needle);
  for (const entry of props.entries) {
    const title = props.titleOf(entry);
    if (matchesAppTitle(entry.id, title, needle, entry.aliases))
      hits.push({
        key: "app:" + entry.id,
        title,
        category: gt`Apps`,
        icon: (
          <DesktopGlyph
            kind={entry.kind}
            appId={entry.id}
            icon={entry.icon}
            size={28}
            artworkSize={28}
          />
        ),
        open: () => props.onOpen?.(entry),
      });
  }
  if (!scope) return { hits, status: null };
  for (const tab of scope.windows) {
    if (matches(tab.title))
      hits.push({ ...tab, key: "window:" + tab.id, category: gt`Window`, icon: <AppWindowIcon /> });
  }
  for (const thread of visible.filter((thread) => matches(thread.title)).slice(0, 8)) {
    hits.push({
      key: "chat:" + thread.id,
      title: thread.title,
      category: gt`Chats`,
      icon: <MessagesSquareIcon />,
      open: () =>
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
        }),
    });
  }
  // Only PAC destinations. The full settings row index subscribes to other environments.
  for (const hit of searchPacSettings(query, [], m).slice(0, 6)) {
    hits.push({
      key: "settings:" + hit.key,
      title: hit.title,
      category: gt`Settings`,
      icon: <SettingsIcon />,
      ...(hit.sectionLabel !== hit.title && { detail: hit.sectionLabel }),
      open: () => {
        void router.navigate({
          ...(hit.subpath.startsWith("agents/")
            ? agentLink(scope.environmentId, hit.subpath.slice(7))
            : { to: pacPagePath("settings", hit.subpath) }),
          hash: hit.targetId ?? "",
          hashScrollIntoView: false,
        });
      },
    });
  }
  for (const file of files ?? []) {
    const folder = file.type === "dir";
    hits.push({
      key: "file:" + file.path,
      title: file.name,
      detail: file.path,
      category: folder ? gt`Folder` : gt`File`,
      icon: folder ? <FolderIcon /> : <FileIcon />,
      open: () => scope.openFile(file.path, file.name),
    });
  }
  const status = !api
    ? gt`Offline`
    : files === null
      ? gt`Search failed`
      : files === undefined
        ? gt`Searching…`
        : null;
  return { hits, status };
}
