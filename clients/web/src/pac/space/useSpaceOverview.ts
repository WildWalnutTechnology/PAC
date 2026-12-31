import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { usePacCompact } from "../shell/pacPhone";

import {
  createEnvironmentRpcCommand,
  executeAtomQuery,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  FILES,
  FILE_ROUTES,
  MEMORY_API,
  SPACE,
  type FileArtifact,
  type FileRoot,
  type MemoryItemsPage,
  type ProjectAgentState,
  type SpaceTeam,
} from "@t3tools/pac-contracts";
import { orchestrationEnvironment } from "~/state/orchestration";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useArchivedThreadSnapshots } from "~/lib/archivedThreadsState";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  readDelegatedUnderParent,
  readProjects,
  readThreadShells,
  useDelegatedUnderParent,
  useQuietThreadShells,
  useServerConfigs,
} from "~/state/entities";
import { environmentPresentations } from "~/state/presentation";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "~/state/olderSettledShelf";
import { threadFamilies } from "~/state/threads";
import { pacProjectKey, sortPacThreadsByActivity } from "../shell/workspaceSidebar.logic";
import { useStoredThreadOrders } from "../shell/usePacThreadOrders";

import { usePacWorkspaceSidebarStore } from "../shell/workspaceSidebarStore";
import { confirmedTeam, projectTeamBots, workspaceLead } from "../shell/workspaceTeam.logic";
import { useProjectBotList } from "../bots/ProjectBotRows";
import {
  clientId,
  currentPacApi,
  pacCache,
  usePacCached,
  PAC_NAVIGATION_REUSE_MS,
  prefetchPacRead,
  usePacCachedRead,
} from "../cache/pacCache";
import type { PacApi } from "../api";
import { initialSpaceProject, spaceProjects } from "./projectSpace";
import { PAC_SPACE_COLLABORATION_ENABLED } from "../spaceFeature";
import { findPacLinkedPlace } from "../workspace/computerLink.logic";
import { readPacComputerLinkState, usePacComputerLinks } from "../workspace/useComputerLink";
import {
  buildSpaceOverview,
  reusableCheckpoints,
  type CachedCheckpoints,
  latestSpacePrompt,
  projectSessionRoots,
  projectMemoryScope,
  type SpaceCheckpoints,
  type SpaceRevision,
} from "./spaceOverview.logic";
import { itemsFromMessage } from "./companyContent.logic";
import { sessionEvidence, withSessionEvidence, type SessionEvidence } from "./spaceSessionEvidence";
import type { SpaceOverview, SpaceOverviewInput } from "./spaceOverview.types";

const artifactLimit = 1000;
const readChanges = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "pac:space:checkpoints",
  tag: ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
});

// Bound remote reads even on projects with years of history. Do not start more
// requests once navigation has disposed the view.
async function readWithConcurrencyLimit<T>(
  items: T[],
  signal: AbortSignal,
  read: (item: T) => Promise<void>,
) {
  // Refill each slot independently so one slow transcript only holds one slot.
  const queue = items.values();
  async function worker() {
    while (!signal.aborted) {
      const item = queue.next();
      if (item.done) return;
      await read(item.value);
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, 3) }, worker));
}

function useProjectFamilies(environmentId: EnvironmentId, roots: string, generation: number) {
  const [state, setState] = useState({ roots: "", generation, failed: false });
  const refreshed = useRef(generation);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep omitted idle subagents in the filtered shell list while this project is open.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const releases: Array<() => void> = [];
    const refresh = generation !== refreshed.current;
    let failed = false;
    void readWithConcurrencyLimit(JSON.parse(roots) as ThreadId[], signal, async (root) => {
      if (refresh) threadFamilies.refresh(appAtomRegistry, environmentId, root);
      releases.push(threadFamilies.mount(appAtomRegistry, environmentId, root));
      const result = await executeAtomQuery(
        appAtomRegistry,
        threadFamilies.familyAtom(environmentId, root),
        { signal, reportFailure: false },
      );
      if (result._tag === "Failure") failed = true;
    }).then(() => {
      if (signal.aborted) return;
      refreshed.current = generation;
      setState({ roots, generation, failed });
    });
    return () => {
      controller.abort();
      for (const release of releases) release();
    };
  }, [environmentId, roots, generation]);
  return {
    loading: state.roots !== roots || state.generation !== generation,
    failed: state.roots === roots && state.failed,
  };
}

/** One entry per session, so a new revision replaces the old one. */
type CheckpointCache = Map<ThreadId, CachedCheckpoints>;

function useProjectChanges(
  environmentId: EnvironmentId,
  projectId: string,
  scope: string,
  revisions: string,
  generation: number,
  pending: boolean,
) {
  const refreshed = useRef(generation);
  // Apply the reuse window on return. A single new run during this visit
  // must not refetch all the older, unchanged sessions.
  const [reuseAfter] = useState(() => Date.now() - PAC_NAVIGATION_REUSE_MS);
  const [state, setState] = useState(() => {
    const changes = new Map<string, SpaceCheckpoints>();
    const cache = evidenceReaders.get(scope)?.checkpoints;
    if (cache) {
      for (const row of JSON.parse(revisions) as SpaceRevision[]) {
        const cached = reusableCheckpoints(cache.get(row[0]), row, reuseAfter);
        if (cached) changes.set(row[0], cached);
      }
    }
    return { scope, revisions: "", generation, changes, failed: false };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read only the checkpoint slices, never subscribe to full thread messages or streaming text.
  useEffect(() => {
    if (pending) return;
    const controller = new AbortController();
    const { signal } = controller;
    const rows = JSON.parse(revisions) as SpaceRevision[];
    const changes = new Map<string, SpaceCheckpoints>();
    const cache = evidenceReader(scope).checkpoints;
    if (refreshed.current !== generation) {
      refreshed.current = generation;
      cache.clear();
    }
    const keep = new Set<ThreadId>();
    let failed = false;
    void readWithConcurrencyLimit(rows, signal, async (row) => {
      const [threadId] = row;
      let entry = reusableCheckpoints(cache.get(row[0]), row, reuseAfter);
      if (!entry) {
        const result = await runAtomCommand(
          appAtomRegistry,
          readChanges,
          {
            environmentId,
            input: { threadId, fields: ["checkpoints", "checkpointScopes"] },
          },
          { signal, reportFailure: false },
        );
        if (signal.aborted) return;
        if (
          result._tag === "Failure" ||
          result.value.thread.projectId !== projectId ||
          result.value.thread.id !== threadId
        ) {
          failed = true;
          return;
        }
        const { checkpoints, checkpointScopes } = result.value;
        entry = { checkpoints, checkpointScopes };
        cache.set(threadId, { revision: JSON.stringify(row), value: entry, at: Date.now() });
      }
      keep.add(threadId);
      changes.set(threadId, entry);
    }).then(() => {
      if (signal.aborted) return;
      for (const id of cache.keys()) if (!keep.has(id)) cache.delete(id);
      setState({ scope, revisions, generation, changes, failed });
    });
    return () => controller.abort();
  }, [environmentId, projectId, scope, revisions, generation, pending, reuseAfter]);
  const current = state.scope === scope;
  return {
    changes: current ? state.changes : new Map<string, SpaceCheckpoints>(),
    loading: !current || state.revisions !== revisions || state.generation !== generation,
    failed: current && state.failed,
  };
}

const readCapture = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "pac:space:capture",
  tag: ORCHESTRATION_V2_WS_METHODS.getTurnItem,
});
type EvidenceRequest = readonly [ThreadId, string, boolean];

// Streaming tokens must not invalidate the same run on every update.
function evidenceRequest(thread: EnvironmentThreadShell, human: boolean): EvidenceRequest {
  return [
    thread.id,
    thread.latestRun?.status === "running" ? "running:" + thread.latestRun.runId : thread.updatedAt,
    human,
  ];
}

function evidenceScope(
  api: PacApi,
  environmentId: EnvironmentId,
  projectId: string,
  root: string,
  canWrite: boolean,
) {
  return JSON.stringify([clientId(api), environmentId, projectId, root, canWrite]);
}

// The last prompt can be a status question on an older task. Compare
// the two most recent conversations before picking the initial decision.
const recentRoots = 2;

const previewKey = (scope: string, rows: EvidenceRequest[]) =>
  JSON.stringify(["space-preview", scope, rows.slice(0, recentRoots).filter((row) => row[2])]);
const warming = new Set<string>();

// A bounded message preview can supply the initial decision without
// transferring tool histories, screenshots or long transcripts on idle.
export async function warmSpaceOverview(api: PacApi, scope: string) {
  if (PAC_SPACE_COLLABORATION_ENABLED || currentPacApi(api) !== api) return;
  const configs = appAtomRegistry.get(environmentPresentations.serverConfigsAtom);
  const projects = spaceProjects(readProjects(), configs, scope);
  const project = initialSpaceProject(projects, scope);
  if (!project || !configs.has(project.environmentId)) return;
  void prefetchPacRead(
    api,
    scope,
    SPACE.project(project.id) + "/activity",
    { overview: "1" },
    { reuseMs: PAC_NAVIGATION_REUSE_MS, persist: false },
  );
  const threads = readThreadShells().filter(
    (t) => t.environmentId === scope && t.projectId === project.id && !t.deletedAt,
  );
  const roots = projectSessionRoots(threads, readDelegatedUnderParent());
  const recentThreads = sortPacThreadsByActivity(threads)
    .sort((a, b) => latestSpacePrompt(b) - latestSpacePrompt(a))
    .filter(
      (t) =>
        roots.get(t.id) === "session:" + t.id &&
        !t.lineage.workflowStep &&
        t.lineage.relationshipToParent !== "subagent",
    )
    .slice(0, recentRoots);
  if (!recentThreads.length) return;
  const linked = findPacLinkedPlace(readPacComputerLinkState(scope), project.workspaceRoot);
  const root = linked?.remotePath ?? project.workspaceRoot;
  const key = evidenceScope(api, project.environmentId, project.id, root, true);
  const rows = recentThreads.map((t) => evidenceRequest(t, true));
  const preview = previewKey(key, rows);
  const results = evidenceReaders.get(key)?.results;
  if (
    warming.has(preview) ||
    pacCache.read(preview) ||
    rows.every((row) => results?.has(JSON.stringify(row)))
  )
    return;
  warming.add(preview);
  try {
    const signal = AbortSignal.timeout(PAC_NAVIGATION_REUSE_MS);
    const entries = new Map<string, SessionEvidence>();
    await Promise.all(
      recentThreads.map(async (thread) => {
        const data = await readSessionEvidence(
          project.environmentId,
          project.id,
          root,
          thread.id,
          true,
          signal,
          true,
        );
        if (data) entries.set("session:" + thread.id, data);
      }),
    );
    if (currentPacApi(api) === api && entries.size === rows.length)
      pacCache.write(preview, entries, { persist: false });
  } finally {
    warming.delete(preview);
  }
}

// Hands a finished slot straight to the next waiter, so no new read can overtake it.
function createReadSlots(size: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(read: () => Promise<T>) => {
    if (active < size) active++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await read();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

// Reads outlive one candidate list and one visit. Paging, archives and thread families
// reshape the list while it loads, and a return visit asks for the same revisions.
interface EvidenceReader {
  readonly checkpoints: CheckpointCache;
  readonly results: Map<string, SessionEvidence>;
  readonly inflight: Map<
    string,
    {
      readonly read: Promise<SessionEvidence | null>;
      readonly signal: AbortSignal;
    }
  >;
  readonly slot: ReturnType<typeof createReadSlots>;
}
const evidenceReaders = new Map<string, EvidenceReader>();
const EVIDENCE_READER_LIMIT = 6;

function evidenceReader(key: string) {
  let reader = evidenceReaders.get(key);
  if (reader) evidenceReaders.delete(key);
  else
    reader = {
      checkpoints: new Map(),
      results: new Map(),
      inflight: new Map(),
      slot: createReadSlots(3),
    };
  evidenceReaders.set(key, reader);
  for (const old of evidenceReaders.keys()) {
    if (evidenceReaders.size <= EVIDENCE_READER_LIMIT) break;
    evidenceReaders.delete(old);
  }
  return reader;
}

async function readSessionEvidence(
  environmentId: EnvironmentId,
  projectId: string,
  projectRoot: string,
  threadId: ThreadId,
  humanSession: boolean,
  signal: AbortSignal,
  preview = false,
): Promise<SessionEvidence | null> {
  if (signal.aborted) return null;
  const read = await runAtomCommand(
    appAtomRegistry,
    readChanges,
    {
      environmentId,
      input: {
        threadId,
        fields: preview
          ? ["runs", "messages"]
          : ["runs", "attempts", "providerTurns", "messages", "turnItems"],
        acceptPrunedOffWindowMessages: true,
      },
    },
    { signal, reportFailure: false },
  );
  if (
    signal.aborted ||
    read._tag === "Failure" ||
    read.value.thread.projectId !== projectId ||
    read.value.thread.id !== threadId
  )
    return null;
  if (preview) return sessionEvidence(threadId, { ...read.value, turnItems: [] }, async () => null);
  const data = await sessionEvidence(
    threadId,
    read.value,
    async (item) => {
      if (signal.aborted) return null;
      const detail = await runAtomCommand(
        appAtomRegistry,
        readCapture,
        {
          environmentId,
          input: { threadId, itemId: item.id },
        },
        { signal, reportFailure: false },
      );
      return !signal.aborted && detail._tag === "Success" ? detail.value.item : null;
    },
    projectRoot,
    humanSession
      ? async () => {
          if (signal.aborted) return;
          const transcript = await runAtomCommand(
            appAtomRegistry,
            orchestrationEnvironment.threadTranscript,
            { environmentId, input: { threadId } },
            { signal, reportFailure: false },
          );
          if (!signal.aborted && transcript._tag === "Success") return transcript.value;
        }
      : undefined,
  );
  return signal.aborted ? null : data;
}

async function loadEvidence(
  reader: EvidenceReader,
  environmentId: EnvironmentId,
  projectId: string,
  projectRoot: string,
  row: EvidenceRequest,
  signal: AbortSignal,
): Promise<SessionEvidence | null> {
  const { results, inflight, slot } = reader;
  const rowKey = JSON.stringify(row);
  const cached = results.get(rowKey);
  if (cached) return cached;
  const pending = inflight.get(rowKey);
  if (pending && !pending.signal.aborted) {
    const value = await pending.read;
    // Retry a read from a view that just closed.
    if (value || signal.aborted || pending.signal === signal) return value;
    return loadEvidence(reader, environmentId, projectId, projectRoot, row, signal);
  }
  const read = slot(() =>
    readSessionEvidence(environmentId, projectId, projectRoot, row[0], row[2], signal),
  ).catch(() => null);
  inflight.set(rowKey, { read, signal });
  const value = await read;
  if (inflight.get(rowKey)?.read === read) {
    inflight.delete(rowKey);
    if (value) results.set(rowKey, value);
  }
  return value;
}

function useSessionEvidence(
  environmentId: EnvironmentId,
  projectId: string,
  requests: string,
  generation: number,
  projectRoot: string,
  scope: string,
) {
  // A return visit starts from the sessions already read, so the entrance does not wait again.
  const [state, setState] = useState(() => {
    const rows = JSON.parse(requests) as EvidenceRequest[];
    const results = evidenceReaders.get(scope)?.results;
    const entries = new Map<string, SessionEvidence>();
    for (const row of rows) {
      const data = results?.get(JSON.stringify(row));
      if (data) entries.set("session:" + row[0], data);
    }
    if (rows.slice(0, recentRoots).some(([id, , human]) => human && !entries.has("session:" + id)))
      entries.clear();
    const complete = rows.length > 0 && entries.size === rows.length;
    return {
      requests,
      complete,
      scope,
      generation,
      entries,
    };
  });
  const refreshed = useRef(generation);
  // A newer candidate list joins the reads still in flight. Only leaving the view,
  // another project or a refresh releases them.
  const visit = useRef<{ key: string; controller: AbortController } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release pending transcript reads when navigating away.
  useEffect(() => () => visit.current?.controller.abort(), []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bounded transcript reads for the current candidate list.
  useEffect(() => {
    const rows = JSON.parse(requests) as EvidenceRequest[];
    if (!rows.length) return;
    const reader = evidenceReader(scope);
    const { results } = reader;
    // A refresh reads every session again.
    if (refreshed.current !== generation) {
      refreshed.current = generation;
      results.clear();
    }
    const key = JSON.stringify([scope, generation]);
    if (!visit.current || visit.current.key !== key || visit.current.controller.signal.aborted) {
      visit.current?.controller.abort();
      visit.current = { key, controller: new AbortController() };
    }
    const { signal } = visit.current.controller;
    let stale = false;
    const entries = new Map<string, SessionEvidence>();
    const reads = rows.map(async (row) => {
      const [threadId, , humanSession] = row;
      const data = await loadEvidence(reader, environmentId, projectId, projectRoot, row, signal);
      if (stale || signal.aborted || !data) return;
      entries.set("session:" + threadId, data);
      return humanSession ? data : undefined;
    });
    // Read concurrently but pick the preview in prompt order. A fast
    // response from an old thread must not put the wrong goal on the ruler.
    async function preview() {
      await Promise.all(reads.slice(0, recentRoots).filter((_, i) => rows[i]?.[2]));
      for (const read of reads) {
        const data = await read;
        if (stale || signal.aborted || entries.size === rows.length) return;
        if (!data?.quotes.length || !data.workTurns?.length) continue;
        const snapshot = new Map(entries);
        setState((previous) =>
          previous.scope === scope &&
          previous.generation === generation &&
          [...snapshot].every(([id, value]) => previous.entries.get(id) === value)
            ? previous
            : { scope, requests, generation, entries: snapshot, complete: false },
        );
        return;
      }
    }
    void preview();
    void Promise.all(reads).then(() => {
      if (stale || signal.aborted) return;
      const wanted = new Set(rows.map((row) => JSON.stringify(row)));
      for (const rowKey of results.keys()) if (!wanted.has(rowKey)) results.delete(rowKey);
      const ordered = new Map<string, SessionEvidence>();
      for (const [threadId] of rows) {
        const data = entries.get("session:" + threadId);
        if (data) ordered.set("session:" + threadId, data);
      }
      setState({
        scope,
        requests,
        generation,
        entries: ordered,
        complete: true,
      });
    });
    return () => {
      stale = true;
    };
  }, [environmentId, projectId, requests, generation, projectRoot, scope]);
  // Preserve rows that are still current while an older selection loads.
  const sameProject = state.scope === scope && state.generation === generation;
  const current = sameProject && state.requests === requests;
  let entries = sameProject && requests !== "[]" ? state.entries : undefined;
  if (entries && !current) {
    const revisions = new Set(
      (JSON.parse(requests) as EvidenceRequest[]).map((row) => JSON.stringify(row)),
    );
    entries = new Map(entries);
    for (const row of JSON.parse(state.requests) as EvidenceRequest[]) {
      if (!revisions.has(JSON.stringify(row))) entries.delete("session:" + row[0]);
    }
  }
  const pending = requests !== "[]" && (!current || !state.complete);
  const preview = usePacCached<Map<string, SessionEvidence>>(
    !generation && pending && !entries?.size
      ? previewKey(scope, JSON.parse(requests) as EvidenceRequest[])
      : null,
  );
  return { entries: preview?.data ?? entries, pending, messagePreview: !!preview };
}

// React Compiler keeps a value only while no other hook runs between its plain uses, so each step
// below ends as the result of its own hook. Without that, every stop of the ruler and every
// render of the page would build the whole project again.
function useLinkedPlace(environmentId: EnvironmentId, workspace: string) {
  const links = usePacComputerLinks();
  return findPacLinkedPlace(links[environmentId], workspace);
}

function useSessionRecords(
  recorded: SpaceOverview["events"],
  entries: ReadonlyMap<string, SessionEvidence> | undefined,
  home: string | undefined,
) {
  const gt = useGT();
  const sessions = Array.from(entries?.values() ?? []);
  const workTurns = sessions.flatMap((data) => data.workTurns ?? []);
  const quotes = sessions.flatMap((data) =>
    data.quotes.map((quote) => ({ ...quote, actor: gt`You` })),
  );
  return { sessions, workTurns, quotes, events: withSessionEvidence(recorded, entries, home) };
}

function useProjectThreads(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  connected: boolean,
  shellThreadFamilies: boolean,
  generation: number,
) {
  const phone = usePacCompact();
  const archived = useArchivedThreadSnapshots(connected ? [environmentId] : []);
  const shelf = useOlderSettledShelf({
    scopes: [{ environmentId, projectIds: [projectId] }],
    expanded: true,
    visibleCount: Number.MAX_SAFE_INTEGER,
  });
  const older = shelf.environments.get(environmentId);
  const more = Boolean(older?.older?.counts.get(projectId) && older.pages.frontier);
  const live = useQuietThreadShells().filter(
    (t) => t.environmentId === environmentId && t.projectId === projectId,
  );
  useOlderSettledShelfGrowth({ ...shelf, visibleCount: more ? shelf.visibleCount : 0 }, live);
  const paging = shelf.loading || (more && !shelf.failed);
  const roots = new Set(live.map((t) => t.lineage.rootThreadId));
  const families = useProjectFamilies(
    environmentId,
    JSON.stringify((!paging) && shellThreadFamilies ? [...roots].sort() : []),
    generation,
  );
  const allThreads = [
    ...archived.snapshots.flatMap(({ snapshot }) =>
      snapshot.threads
        .filter((t) => t.projectId === projectId)
        .map((t) => presentThreadShell(environmentId, t)),
    ),
    ...live,
  ];
  const threads = sortPacThreadsByActivity([
    ...new Map(
      ((allThreads)).map((t) => [t.id, t]),
    ).values(),
  ]);
  return { threads, archived, shelf, families, paging };
}

function useProjectRecords(
  input: SpaceOverviewInput & { canWrite: boolean },
  addedFiles: readonly string[],
  generation: number,
) {
  const gt = useGT();
  const { environmentId, workspace, api } = input;
  const phone = usePacCompact();
  const projectId = ProjectId.make(input.projectId);
  const linked = useLinkedPlace(environmentId, workspace);
  const projectRoot = linked?.remotePath ?? workspace;
  const scope = evidenceScope(api, environmentId, projectId, projectRoot, input.canWrite);
  const config = useServerConfigs().get(environmentId);
  const files = useEnvironmentQuery(
    config
      ? projectEnvironment.searchEntries({
          environmentId,
          input: { cwd: workspace, query: "", kind: "file", limit: 200 },
        })
      : null,
  );
  const { threads, archived, shelf, families, paging } = useProjectThreads(
    environmentId,
    projectId,
    !!config,
    !!config?.shellThreadFamilies,
    generation,
  );
  const user = usePacWorkspaceSidebarStore((state) => state.userKey);
  const [orders, setOrders] = useStoredThreadOrders(user);
  const revisions: SpaceRevision[] = threads.map((t) => [
    t.id,
    t.latestRun?.runId ?? null,
    t.latestRun?.status ?? null,
    t.latestRun?.status === "running" ? null : t.updatedAt,
  ]);
  const history = useProjectChanges(
    environmentId,
    projectId,
    scope,
    JSON.stringify(revisions.sort(([a], [b]) => a.localeCompare(b))),
    generation,
    paging || families.loading || archived.isLoading,
  );
  const botList = useProjectBotList(environmentId, true);
  const roster = usePacCachedRead<SpaceTeam>({
    api,
    scope: environmentId,
    path: SPACE.collaboration(projectId),
    reuseMs: PAC_NAVIGATION_REUSE_MS,
    persist: false,
    reportRefreshErrors: true,
  });
  const refreshTeam = useEffectEvent(() => {
    if (!roster.loading && !document.hidden) roster.reload();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh membership and assignments edited on another device.
  useEffect(() => {
    const refresh = () => refreshTeam();
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  const timeoutMs = (undefined);
  const rootsRead = usePacCachedRead<{ roots: FileRoot[] }>({
    api,
    scope: environmentId,
    persist: false,
    path: FILES.roots,
    reuseMs: PAC_NAVIGATION_REUSE_MS,
    revalidateOnReuse: true,
    timeoutMs,
  });
  const artifacts = usePacCachedRead<{ artifacts: FileArtifact[] }>({
    api,
    scope: environmentId,
    persist: false,
    path: FILE_ROUTES.artifacts,
    timeoutMs,
    query: { limit: artifactLimit },
    reuseMs: PAC_NAVIGATION_REUSE_MS,
    revalidateOnReuse: true,
  });
  const memories = usePacCachedRead<MemoryItemsPage>({
    api,
    scope: environmentId,
    persist: false,
    path: MEMORY_API.items,
    query: {
      scope: projectMemoryScope(projectId),
      lifecycle: "active",
      visibility: "project_private",
      limit: 200,
    },
  });
  const historyNotes = usePacCachedRead<ProjectAgentState>({
    api,
    scope: environmentId,
    persist: false,
    path: SPACE.projectAgent(projectId),
  });
  const delegatedUnderParent = useDelegatedUnderParent();
  const project = { environmentId, id: projectId };
  const orderKey = pacProjectKey(project);
  const order = (undefined);
  const bots = botList.data?.bots ?? [];
  const team = roster.error ? undefined : confirmedTeam(roster.data);
  const lead = workspaceLead(
    team,
    bots,
    !!roster.error || (!team && !roster.loading) || botList.failed,
    !!botList.data,
  );
  const homeRoot = rootsRead.data?.roots?.find((root) => root.id === "project:" + projectId)?.path;
  const overview = buildSpaceOverview(
    {
      ...input,
      projectFiles: [...addedFiles, ...(files.data?.entries.map((entry) => entry.path) ?? [])],
      threads,
      threadOrder: order,
      delegatedUnderParent,
      bots,
      defaultBots: projectTeamBots(bots, team),
      linked,
      homeRoot,
      changes: history.changes,
      memories: memories.data?.items,
      messages: historyNotes.data?.messages,
      artifacts: artifacts.data?.artifacts ?? [],
    },
    gt,
  );
  return {
    overview,
    connected: !!config,
    threads,
    archived,
    shelf,
    families,
    paging,
    phone,
    projectId,
    projectRoot,
    scope,
    files,
    order,
    orderKey,
    setOrders,
    history,
    botList,
    roster,
    team,
    leadState: lead.state,
    rootsRead,
    artifacts,
    memories,
    historyNotes,
    homeRoot,
  };
}

export function useSpaceOverview(
  input: SpaceOverviewInput & { canWrite: boolean },
  addedFiles: readonly string[],
  focusedId?: string,
): SpaceOverview {
  const gt = useGT();
  const { environmentId, workspace } = input;
  const [generation, setGeneration] = useState(0);
  const {
    overview,
    connected,
    threads,
    archived,
    shelf,
    families,
    paging,
    phone,
    projectId,
    projectRoot,
    scope,
    files,
    order,
    orderKey,
    setOrders,
    history,
    botList,
    roster,
    team,
    leadState,
    rootsRead,
    artifacts,
    memories,
    historyNotes,
    homeRoot,
  } = useProjectRecords(input, addedFiles, generation);
  // Keep the overview bounded, including forks and bot sessions, without subscribing to chat.
  // Start with the threads already known: the first decision comes from recent
  // sessions, which never wait on older pages or archives.
  const candidates: EvidenceRequest[] = [];
  if (connected) {
    const event = overview.events.find((row) => row.id === focusedId);
    const source = event?.nodeIds.find((id) => id.startsWith("session:"));
    // Recent branches can push the session that delivered the file out of
    // the first page. Include a bounded set of actual delivery owners.
    const deliveries = new Set<string>();
    for (const row of overview.events) {
      if (!row.output) continue;
      const owner = row.nodeIds.find((id) => id.startsWith("session:"));
      if (owner) deliveries.add(owner);
      if (deliveries.size === 4) break;
    }
    // A busy branch must not crowd a user's original session out of the
    // timeline. Keep the recent auxiliary window separate from visible roots.
    const visibleRoots = new Set(
      overview.nodes
        .filter((node) => node.id === node.sessionRootId && !node.subagent)
        .map((node) => node.id),
    );
    const prompts = new Map<ThreadId, number>();
    for (const thread of threads) {
      if (thread.deletedAt || thread.lineage.workflowStep) continue;
      const id = "session:" + thread.id;
      const humanSession = visibleRoots.has(id);
      if (!humanSession && candidates.length >= 8 && id !== source && !deliveries.has(id)) continue;
      if (humanSession) prompts.set(thread.id, latestSpacePrompt(thread));
      candidates.push(evidenceRequest(thread, humanSession));
    }
    // Keep the auxiliary window in activity order behind visible sessions.
    candidates.sort((a, b) => (prompts.get(b[0]) ?? -1) - (prompts.get(a[0]) ?? -1));
  }
  const evidence = useSessionEvidence(
    environmentId,
    projectId,
    JSON.stringify(candidates),
    generation,
    projectRoot,
    scope,
  );
  const home =
    homeRoot && workspace.endsWith("/" + homeRoot)
      ? workspace.slice(0, -homeRoot.length - 1)
      : undefined;
  const { sessions, workTurns, quotes, events } = useSessionRecords(
    overview.events,
    evidence.entries,
    home,
  );
  const partial =
    (roster.error && roster.error.status !== 404) ||
    shelf.failed ||
    families.failed ||
    archived.error ||
    history.failed ||
    files.error ||
    artifacts.error ||
    (memories.error && memories.error.status !== 404) ||
    (historyNotes.error && historyNotes.error.status !== 404) ||
    rootsRead.error;
  const sessionsLoading = paging || archived.isLoading || evidence.pending || families.loading;
  const timelineLoading =
    sessionsLoading || history.loading || artifacts.loading || rootsRead.loading;
  // Without a user prompt, late files and checkpoints cannot create a stop.
  // With one, a delivery might be its only result. Wait for it if the clock
  // has no decision yet, so the one-shot entrance always finds its ruler.
  const entranceReady =
    !timelineLoading || (!sessionsLoading && !sessions.some((data) => data.quotes.length));
  return {
    ...overview,
    generation,
    messagePreview: evidence.messagePreview,
    timelineLoading,
    entranceReady,
    events,
    team,
    leadState,
    retryLead: () => {
      roster.reload();
      void botList.reload();
    },
    canDispatch: input.canWrite && !!team && !roster.error,
    leadId: team?.leadId,
    projectItems: [
      ...sessions.flatMap((data) => data.projectItems ?? []),
      ...threads.flatMap((thread) => {
        const message = thread.source.latestVisibleMessage;
        return message?.role === "assistant" &&
          thread.projectId === projectId &&
          thread.environmentId === environmentId
          ? itemsFromMessage(message.text, thread.id, thread.updatedAt)
          : [];
      }),
      ...(historyNotes.data?.messages ?? []).flatMap((message) =>
        message.user ? [] : itemsFromMessage(message.text, undefined, message.at),
      ),
    ],
    workTurns,
    quotes,
    moreFiles: Boolean(files.data?.truncated),
    homeRoot,
    refresh: () => {
      files.refresh();
      rootsRead.reload();
      artifacts.reload();
      memories.reload();
      historyNotes.reload();
      roster.reload();
      void botList.reload();
      archived.refresh();
      if (shelf.failed) shelf.retry();
      setGeneration((value) => value + 1);
    },
    loading: timelineLoading || memories.loading || historyNotes.loading,
    ...(artifacts.data?.artifacts?.length === artifactLimit && {
      warning: gt`Only the computer’s latest 1,000 outputs were checked.`,
    }),
    ...(partial && { warning: gt`Some project records could not be loaded.` }),
  };
}
