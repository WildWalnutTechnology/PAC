import {
  MEMORY,
  MEMORY_API,
  type MemoryItemsPage,
  type MemoryKind,
  type MemoryScope,
  type MemorySearchMethod,
} from "@t3tools/pac-contracts";
import { useEffect, useEffectEvent, useState } from "react";

import { isPacApiError, type PacApi } from "../api";
import { usePacApi } from "../usePacApi";

/** Each explicit submission can invoke a model at most once, even if its view remounts. */
export function createMemorySearch() {
  const controller = new AbortController();
  let result: Promise<MemoryItemsPage> | undefined;
  return {
    read(post: (signal: AbortSignal) => Promise<MemoryItemsPage>) {
      return (result ??= post(controller.signal));
    },
    cancel: () => controller.abort(),
  };
}

export function useMemoryItems({
  scope,
  kind,
  page,
  query,
  method,
  revision,
  live,
  panelSearch,
}: {
  scope: MemoryScope | undefined;
  kind: MemoryKind;
  page: number;
  query: string;
  method: MemorySearchMethod;
  revision: number;
  live: boolean;
  panelSearch?: ReturnType<typeof createMemorySearch> | undefined;
}) {
  const api = usePacApi();
  const id = scope?.id;
  const key = JSON.stringify([id, kind, page, query, method, revision]);
  const [response, setResponse] = useState<{
    api: PacApi;
    key: string;
    denied?: boolean;
    searched: boolean;
    data: MemoryItemsPage | null;
  }>();
  const current = response?.api === api && response?.key === key ? response : undefined;
  const result = current?.data;
  // Searches can invoke a model. Only watch the newest page of a Bot's episode list.
  const watch =
    live && scope?.kind === "bot" && !scope.deleted && kind === "episode" && page === 1 && !query;
  const hasCurrentPage = useEffectEvent(() => !!result);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Each mounted panel owns its private results and cancels reads on scope changes.
  useEffect(() => {
    // Opening an episode stops observation. Do not replace the page under an open detail.
    if (!api || !id || (!watch && hasCurrentPage())) return;
    const request = new AbortController();
    const { signal } = request;
    let timer: number | undefined;
    let waiting = false;
    let loaded = false;
    let pending = false;

    function wake() {
      if (!waiting || document.hidden || !navigator.onLine) return;
      window.clearTimeout(timer);
      waiting = false;
      void read();
    }

    const post = (signal: AbortSignal) =>
      api.post<MemoryItemsPage>(
        MEMORY.search,
        { scope: id, kind, query, method },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(270_000)]) },
      );
    const read = async () => {
      try {
        const data = await (query
          ? (panelSearch?.read(post) ?? post(signal))
          : api.get<MemoryItemsPage>(MEMORY_API.items, {
              signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
              query: { scope: id, kind, page },
            }));
        if (signal.aborted) return;
        loaded = true;
        pending = !!data.botLearning?.pendingDigests;
        setResponse({ api, key, searched: !!query, data });
      } catch (error) {
        if (signal.aborted) return;
        const denied = isPacApiError(error) && (error.status === 401 || error.status === 403);
        const missing = isPacApiError(error) && (error.status === 400 || error.status === 404);
        if (!loaded || denied || missing) {
          setResponse({ api, key, searched: !!query, data: null, denied });
          return;
        }
      }
      // Refresh after completion, so a slow read never overlaps the next one.
      // Retain the previous list and its expanded entries on a transient failure.
      if (watch) {
        waiting = true;
        timer = window.setTimeout(wake, pending ? 4_000 : 30_000);
      }
    };
    if (watch) {
      document.addEventListener("visibilitychange", wake, { signal });
      window.addEventListener("focus", wake, { signal });
      window.addEventListener("online", wake, { signal });
    }
    void read();
    return () => {
      request.abort();
      window.clearTimeout(timer);
    };
  }, [api, id, kind, page, query, method, key, watch, panelSearch]);
  const showSearch = !!query || !!response?.searched || !!response?.data?.total;
  return { result: api ? result : null, showSearch, denied: current?.denied === true };
}
