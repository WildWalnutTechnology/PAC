import {
  SPACE,
  WORK_SUMMARY_VERSION,
  type ProjectWorkMap,
  type WorkCorrection,
} from "@t3tools/pac-contracts";
import { useEffect, useRef, useState } from "react";
import type { PacApi } from "../api";
import {
  PAC_NAVIGATION_REUSE_MS,
  clientId,
  currentPacApi,
  pacApiScope,
  pacCache,
  usePacCached,
} from "../cache/pacCache";
import type { SpaceOverview } from "./spaceOverview.types";

// An old automatic classification has no authority over this version.
// Keep explicit edits and reports, including links on an edited row.
export function currentWorkMap(map: ProjectWorkMap): ProjectWorkMap {
  if (map.version === WORK_SUMMARY_VERSION) return map;
  return {
    ...map,
    pending: false,
    sessions: map.sessions.map((row) =>
      row.source !== "review"
        ? row
        : {
            ...row,
            source: "pending",
            topic: row.topicLocked ? row.topic : "",
            progress: "",
            contributions: [],
            decisions: [],
            dependencies: row.linksLocked ? row.dependencies : [],
          },
    ),
  };
}

export function useWorkMap(
  {
    api,
    projectId,
    overview,
    canWrite,
    loading,
  }: {
    api: PacApi;
    projectId: string;
    overview: SpaceOverview;
    canWrite: boolean;
    loading: boolean;
  },
  historical: boolean,
) {
  const path = SPACE.workMap(projectId);
  const key = JSON.stringify([
    pacApiScope(api),
    clientId(api),
    path,
    canWrite,
    WORK_SUMMARY_VERSION,
  ]);
  const [openedAt] = useState(() => Date.now());
  const cached = usePacCached<ProjectWorkMap | null>(key);
  const saved = cached && cached.at >= openedAt - PAC_NAVIGATION_REUSE_MS ? cached.data : undefined;
  const writes = useRef(0);
  const [lastEdit, setLastEdit] = useState(0);
  const [unavailable, setUnavailable] = useState<string>();
  // The server already knows the full project. Treat the first complete directory as
  // a baseline, not a new session every time a page of older threads arrives.
  const request = JSON.stringify([key, overview.generation ?? 0]);
  const sessions = loading
    ? undefined
    : JSON.stringify(
        overview.nodes.filter((n) => n.sessionRootId).map((n) => [n.id, n.label, n.date, n.status]),
      );
  const visit = useRef<{
    request: string;
    sessions: string | undefined;
    cancel: () => void;
  }>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep a single request alive across history pages, but never across projects or leases.
  useEffect(() => {
    if (historical) return;
    return () => {
      if (visit.current?.request !== request) return;
      visit.current.cancel();
      visit.current = undefined;
    };
  }, [request, historical]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read existing classifications immediately, then review new work in the background.
  useEffect(() => {
    if (historical || lastEdit !== writes.current) return;
    const active = visit.current;
    if (active?.request === request) {
      if (sessions === undefined || sessions === active.sessions) return;
      if (active.sessions === undefined) {
        active.sessions = sessions;
        return;
      }
      active.cancel();
    }
    const controller = new AbortController();
    const { signal } = controller;
    let previous = pacCache.read(key);
    let latest: ProjectWorkMap | null = null;
    const live = () =>
      !signal.aborted &&
      lastEdit === writes.current &&
      currentPacApi(api) === api &&
      pacCache.read(key) === previous;
    function cancel() {
      controller.abort();
      window.clearTimeout(timeout);
    }
    function finish() {
      if (live()) {
        if (!latest) setUnavailable(request);
        else if (previous?.data !== latest) pacCache.write(key, latest, { persist: false });
      }
      cancel();
    }
    const timeout = window.setTimeout(finish, 12000);
    visit.current = { request, sessions, cancel };
    async function read() {
      const initial = await api.get<ProjectWorkMap>(path, { signal });
      if (!live() || !Array.isArray(initial?.sessions)) return;
      latest = currentWorkMap(initial);
      pacCache.write(key, latest, { persist: false });
      previous = pacCache.read(key);
      // The server reviews a bounded batch. Continue only when it made
      // progress, and publish the reviewed rows together to avoid repeated regrouping.
      while (live() && canWrite && latest.pending) {
        const reviewed = await api.post<ProjectWorkMap>(path, {}, { signal });
        if (!live() || !Array.isArray(reviewed?.sessions)) break;
        const next = currentWorkMap(reviewed);
        if (next.pending && JSON.stringify(next.sessions) === JSON.stringify(latest.sessions))
          break;
        latest = next;
      }
    }
    // Keep the most recent confirmed map if review is unavailable.
    void read().then(finish, finish);
  }, [api, path, key, canWrite, historical, lastEdit, request, sessions]);
  async function correct(patch: WorkCorrection) {
    const revision = ++writes.current;
    const next = await api.patch<ProjectWorkMap>(path, patch).finally(() => {
      if (revision === writes.current) setLastEdit(revision);
    });
    if (revision === writes.current && currentPacApi(api) === api) {
      pacCache.write(key, currentWorkMap(next), { persist: false });
    }
  }
  const map = historical ? undefined : (saved ?? undefined);
  return {
    pending: !historical && saved === undefined && unavailable !== request,
    supported: saved?.version === WORK_SUMMARY_VERSION,
    map,
    correct: canWrite && map ? correct : undefined,
  };
}
