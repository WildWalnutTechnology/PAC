import { isBotThread } from "../bots/botProjects.logic";
import { arrangeSessions, initialLayout, type TreeLayout } from "../space/spaceTreeEdits";
import {
  filterVisibleThreadListThreads,
  type VisibleThreadListThread,
} from "@t3tools/client-runtime/state/thread-list";
import { toServerClock } from "@t3tools/client-runtime/clock";
import {
  resolveThreadActivityTimestamp,
  sortPinnedThreadsByOrderKey,
  toSortableTimestamp,
} from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentId, EnvironmentMachineKind } from "@t3tools/contracts";

import { hasUnseenRunFailure } from "@t3tools/client-runtime/state/thread-settled";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { resolveThreadProviderStack } from "@t3tools/client-runtime/state/models";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { SidebarThreadSummary } from "../../types";
import { compareDisplayNames } from "../messages";

export const PAC_THREADS_INITIAL_COUNT = 5;
export const PAC_THREADS_PAGE_COUNT = 10;

export type PacGrouping = "project" | "computer";

/** The sidebar's top-level view: conversations in the computers' chat folders, or the workspace. */

/** What a thread row says on its right edge; `idle` rows show their last activity time. */
export type PacThreadStatus =
  | "running"
  | "background"
  | "decision"
  | "plan"
  | "done"
  | "failed"
  | "limited"
  | "idle";

type PacThreadStatusInput = Parameters<typeof resolveThreadListRowStatus>[0] &
  Pick<SidebarThreadSummary, "interactionMode" | "hasActionableProposedPlan">;

export function resolvePacThreadStatus(thread: PacThreadStatusInput): PacThreadStatus {
  switch (resolveThreadListRowStatus(thread)) {
    case "approval":
    case "input":
    case "request":
      return "decision";
    case "preparing":
    case "working":
      return "running";
    case "failed":
      return "failed";
    case "limited":
      return "limited";
    case "waiting":
      if (thread.runtime?.status === "running") return "running";
      break;
    case "ready":
      break;
  }
  if (hasUnseenRunFailure(thread)) return "failed";
  // The turn ended but a subagent, command or monitor it started still runs.
  // A pull request watch is no process.
  if ((thread.pendingBackgroundTasks ?? []).some((task) => !isPullRequestWatchTask(task))) {
    return "background";
  }
  if (thread.interactionMode === "plan" && thread.hasActionableProposedPlan) return "plan";
  return thread.latestRun?.status === "completed" && hasUnseenCompletion(thread) ? "done" : "idle";
}

export type PacAttention = "decision" | "plan" | "limited" | "failed" | "todo" | "done";

/** What a session wants from the user. Badges, the task overview and sidebar marks share this rule. */
export function pacThreadAttention(status: PacThreadStatus, todo: boolean): PacAttention | null {
  switch (status) {
    case "decision":
    case "plan":
    case "limited":
    case "failed":
      return status;
    case "done":
      return todo ? "todo" : status;
    case "idle":
    case "running":
    case "background":
      return todo ? "todo" : null;
  }
}

/**
 * Attention a session contributes to navigation badges, the task overview and collapsed sidebar marks.
 * Subagent branches never count separately (blocking requests bubble to the parent session),
 * and a runtime failure without a failed run cannot be marked read so it never counts.
 */
export function resolvePacThreadAttention(
  thread: PacThreadStatusInput & Partial<Pick<SidebarThreadSummary, "lineage">>,
  todo: boolean,
): PacAttention | null {
  if (thread.lineage?.relationshipToParent === "subagent") return null;
  const status = resolvePacThreadStatus(thread);
  const settled = (status === "failed" || status === "limited") && !hasUnseenRunFailure(thread);
  return pacThreadAttention(settled ? "idle" : status, todo);
}

const ATTENTION_ORDER: readonly PacAttention[] = [
  "decision",
  "plan",
  "limited",
  "failed",
  "todo",
  "done",
];

/** The one mark a collapsed group shows for the sessions it hides. */
export function mostUrgentAttention(items: Iterable<PacAttention | null>): PacAttention | null {
  const found = new Set(items);
  return ATTENTION_ORDER.find((attention) => found.has(attention)) ?? null;
}

// Filter before grouping so a Bot's internal subagents cannot become standalone sessions.
export function projectListThreads<
  T extends VisibleThreadListThread & Parameters<typeof isBotThread>[0],
>(threads: readonly T[], delegatedUnderParent: ReadonlySet<string>) {
  return workspaceListThreads(
    threads.filter((thread) => !isBotThread(thread) && !thread.lineage.workflowStep),
    delegatedUnderParent,
    true,
  );
}

export function workspaceListThreads<T extends VisibleThreadListThread>(
  allQuietThreads: readonly T[],
  delegatedUnderParent: ReadonlySet<string>,
  projectsOnly: boolean,
): T[] {
  const visibleBaseThreads = filterVisibleThreadListThreads(allQuietThreads, {
    delegatedUnderParent,
  });
  // In the Work sidebar, include non-sideChat subagent branches whose parent is visible so they
  // render together under their parent session. Side chats stay excluded.
  if (!projectsOnly) return visibleBaseThreads;
  let baseKeys: Set<string> | undefined;
  const subagentBranches = allQuietThreads.filter((thread) => {
    if (thread.archivedAt != null || thread.lineage?.sideChat === true) return false;
    if (thread.lineage?.relationshipToParent !== "subagent" || !thread.lineage.parentThreadId)
      return false;
    baseKeys ??= new Set(visibleBaseThreads.map(pacThreadKey));
    if (baseKeys.has(pacThreadKey(thread))) return false;
    return baseKeys.has(
      pacThreadKey({ environmentId: thread.environmentId, id: thread.lineage.parentThreadId }),
    );
  });
  return subagentBranches.length > 0
    ? [...visibleBaseThreads, ...subagentBranches]
    : visibleBaseThreads;
}

export function runningWorkStatus(thread: PacThreadStatusInput) {
  const status = resolvePacThreadStatus(thread);
  if (status === "background") return status;
  if (
    status !== "running" ||
    thread.runtime?.status === "queued" ||
    thread.runtime?.status === "waiting"
  )
    return null;
  return status;
}

export interface PacComputer {
  readonly id: EnvironmentId;
  readonly label: string;
  /** The computer this App runs on. */
  readonly isLocal: boolean;
  readonly phase: EnvironmentConnectionPhase | "unverified" | "checking" | "check-failed";
  readonly machine: EnvironmentMachineKind;
  readonly os: string | null;
}

export type PacSidebarThread = Pick<
  SidebarThreadSummary,
  | "environmentId"
  | "id"
  | "projectId"
  | "title"
  | "pinnedAt"
  | "pinOrderKey"
  | "createdAt"
  | "updatedAt"
  | "latestUserMessageAt"
  | "latestRun"
> &
  Partial<
    Pick<
      SidebarThreadSummary,
      | "modelSelection"
      | "providerInstanceId"
      | "providerInstanceHistory"
      | "runtime"
      | "lineage"
      | "titleRegeneration"
    >
  >;

export type PacModelKind = "claude" | "gemini" | "openai" | "generic";

export function resolvePacModelKindFromText(
  parts: readonly (string | null | undefined)[],
): PacModelKind {
  const haystack = parts
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ")
    .toLowerCase();
  if (!haystack) return "generic";
  if (haystack.includes("claude") || haystack.includes("anthropic")) return "claude";
  if (haystack.includes("gemini") || haystack.includes("google")) return "gemini";
  if (
    haystack.includes("codex") ||
    haystack.includes("openai") ||
    haystack.includes("gpt") ||
    /\bo[134]\b/u.test(haystack)
  ) {
    return "openai";
  }
  return "generic";
}

/** Resolves a monochrome model mark from a thread's model selection or provider instance. */
export function resolvePacThreadModelKind(thread: {
  readonly modelSelection?: PacSidebarThread["modelSelection"] | undefined;
  readonly providerInstanceId?: PacSidebarThread["providerInstanceId"] | undefined;
}): PacModelKind {
  return resolvePacModelKindFromText([
    thread.modelSelection?.model,
    thread.modelSelection?.instanceId,
    thread.providerInstanceId,
  ]);
}

const PAC_MODEL_STACK_LIMIT = 3;

/**
 * Resolves up to 3 provider instance IDs used in a thread, oldest first and current last.
 */
export function resolvePacThreadProviderStack(thread: {
  readonly modelSelection?: PacSidebarThread["modelSelection"] | undefined;
  readonly providerInstanceId?: PacSidebarThread["providerInstanceId"] | undefined;
  readonly providerInstanceHistory?: PacSidebarThread["providerInstanceHistory"] | undefined;
  readonly runtime?: PacSidebarThread["runtime"] | undefined;
}): readonly string[] {
  if (thread.modelSelection !== undefined) {
    return resolveThreadProviderStack({
      providerInstanceHistory: thread.providerInstanceHistory ?? [],
      modelSelection: thread.modelSelection,
      runtime: thread.runtime ?? null,
    }).slice(-PAC_MODEL_STACK_LIMIT);
  }
  const history = thread.providerInstanceHistory ?? [];
  const current = thread.runtime?.providerInstanceId ?? thread.providerInstanceId ?? null;
  if (current === null) {
    return Array.from(new Set(history)).slice(-PAC_MODEL_STACK_LIMIT);
  }
  const previous = Array.from(new Set(history.filter((id) => id !== current)));
  return [...previous.slice(-(PAC_MODEL_STACK_LIMIT - 1)), current];
}

/**
 * Resolves the stacked monochrome model marks for a thread that used multiple models/providers.
 * Ordered oldest-first so the current/most-recent model sits on top (rightmost).
 */
export function resolvePacThreadModelKinds(thread: {
  readonly modelSelection?: PacSidebarThread["modelSelection"] | undefined;
  readonly providerInstanceId?: PacSidebarThread["providerInstanceId"] | undefined;
  readonly providerInstanceHistory?: PacSidebarThread["providerInstanceHistory"] | undefined;
  readonly runtime?: PacSidebarThread["runtime"] | undefined;
}): readonly PacModelKind[] {
  const currentKind = resolvePacThreadModelKind(thread);
  const history = thread.providerInstanceHistory;
  if ((!history || history.length === 0) && !thread.runtime) {
    return [currentKind];
  }
  const providerStack =
    thread.modelSelection !== undefined
      ? resolveThreadProviderStack({
          providerInstanceHistory: history ?? [],
          modelSelection: thread.modelSelection,
          runtime: thread.runtime ?? null,
        })
      : (history ?? []);
  const kinds: PacModelKind[] = [];
  const pushUnique = (kind: PacModelKind) => {
    const existingIndex = kinds.indexOf(kind);
    if (existingIndex !== -1) {
      kinds.splice(existingIndex, 1);
    }
    kinds.push(kind);
  };
  const currentInstanceId = thread.modelSelection?.instanceId ?? thread.providerInstanceId ?? null;
  for (const instanceId of providerStack) {
    const kind =
      instanceId === currentInstanceId ? currentKind : resolvePacModelKindFromText([instanceId]);
    pushUnique(kind);
  }
  if (kinds.length === 0) {
    return [currentKind];
  }
  if (currentKind !== "generic" && kinds[kinds.length - 1] !== currentKind) {
    pushUnique(currentKind);
  }
  return kinds.slice(-PAC_MODEL_STACK_LIMIT);
}

export interface PacThreadBranchGroup<T extends PacSidebarThread> {
  readonly root: T;
  readonly branches: readonly T[];
  readonly parentByThread?: ReadonlyMap<string, string>;
}

export function isPacBranchThread(thread: Pick<PacSidebarThread, "lineage">): boolean {
  const relation = thread.lineage?.relationshipToParent;
  return relation === "fork" || relation === "subagent";
}

export function canForkPacThread(thread: Pick<PacSidebarThread, "lineage" | "latestRun">): boolean {
  return (
    thread.lineage?.sideChat !== true &&
    !isPacBranchThread(thread) &&
    Boolean(thread.latestRun?.runId)
  );
}

function isSidebarBranch(thread: PacSidebarThread): boolean {
  return (
    thread.lineage?.sideChat !== true &&
    Boolean(thread.lineage?.parentThreadId) &&
    isPacBranchThread(thread)
  );
}

/**
 * Groups direct fork and sub-agent threads under their visible parent session in the same project.
 * Side chats are excluded from the left sidebar; orphan branches are promoted to top-level sessions.
 */
export function groupProjectThreadsWithBranches<T extends PacSidebarThread>(
  threads: readonly T[],
): PacThreadBranchGroup<T>[] {
  const visible = threads.filter((thread) => thread.lineage?.sideChat !== true);
  if (!visible.some(isSidebarBranch)) {
    return visible.map((root) => ({ root, branches: [] }));
  }
  const byKey = new Map<string, T>(visible.map((thread) => [pacThreadKey(thread), thread]));

  const resolveRootKey = (thread: T): string => {
    const visited = new Set<string>([pacThreadKey(thread)]);
    let current: T = thread;
    while (isSidebarBranch(current)) {
      const parentId = current.lineage?.parentThreadId;
      if (!parentId) break;
      const parentKey = pacThreadKey({ environmentId: current.environmentId, id: parentId });
      if (visited.has(parentKey)) break;
      const parent = byKey.get(parentKey);
      if (!parent) break;
      visited.add(parentKey);
      current = parent;
    }
    return pacThreadKey(current);
  };

  const branchesByRoot = new Map<string, T[]>();
  const roots: T[] = [];
  for (const thread of visible) {
    const key = pacThreadKey(thread);
    const rootKey = resolveRootKey(thread);
    if (rootKey === key) {
      roots.push(thread);
    } else {
      const list = branchesByRoot.get(rootKey);
      if (list) list.push(thread);
      else branchesByRoot.set(rootKey, [thread]);
    }
  }
  return roots.map((root) => ({
    root,
    branches: branchesByRoot.get(pacThreadKey(root)) ?? [],
  }));
}

/** Each fork keeps a vertical row. Its agents share a single horizontal branch below it. */
export function workspaceBranchRows<T extends PacSidebarThread>(group: PacThreadBranchGroup<T>) {
  if (!group.branches.length) return [];
  const rows: Array<{ key: string; threads: readonly T[]; agents: boolean; depth: number }> = [];
  if (group.parentByThread) {
    const depths = new Map([[pacThreadKey(group.root), 0]]);
    for (const thread of group.branches) {
      const key = pacThreadKey(thread);
      const parent = group.parentByThread.get(key) ?? pacThreadKey(group.root);
      const depth = (depths.get(parent) ?? 0) + 1;
      depths.set(key, depth);
      if (thread.lineage?.relationshipToParent !== "subagent") {
        rows.push({ key, threads: [thread], agents: false, depth });
      } else {
        const strip = "agents:" + parent;
        const last = rows.at(-1);
        if (last?.key === strip) last.threads = [...last.threads, thread];
        else rows.push({ key: strip, threads: [thread], agents: true, depth });
      }
    }
    return rows;
  }
  const forks = group.branches.filter(
    (branch) => branch.lineage?.relationshipToParent !== "subagent",
  );
  const parents = new Set(forks.map((fork) => fork.id));
  const byParent = new Map<T["id"], T[]>();
  for (const branch of group.branches) {
    if (branch.lineage?.relationshipToParent !== "subagent") continue;
    const parent = branch.lineage.parentThreadId;
    const id = parent && parents.has(parent) ? parent : group.root.id;
    const siblings = byParent.get(id);
    if (siblings) siblings.push(branch);
    else byParent.set(id, [branch]);
  }
  for (const parent of [group.root, ...forks]) {
    const key = pacThreadKey(parent);
    if (parent !== group.root) rows.push({ key, threads: [parent], agents: false, depth: 1 });
    const agents = byParent.get(parent.id);
    if (agents) rows.push({ key: "agents:" + key, threads: agents, agents: true, depth: 1 });
  }
  return rows;
}

function pagePacBranchGroups<T extends PacSidebarThread>(
  groups: readonly PacThreadBranchGroup<T>[],
  visibleCount: number,
  activeThreadKey: string | null,
): { readonly visible: PacThreadBranchGroup<T>[]; readonly hiddenCount: number } {
  const visible = groups.slice(0, visibleCount);
  if (activeThreadKey !== null && groups.length > visibleCount) {
    const active = groups.findIndex(
      (group) =>
        pacThreadKey(group.root) === activeThreadKey ||
        group.branches.some((branch) => pacThreadKey(branch) === activeThreadKey),
    );
    if (active >= visibleCount) visible.push(groups[active]!);
  }
  return { visible, hiddenCount: groups.length - visible.length };
}

export interface PacSidebarProject {
  readonly workspaceRoot?: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly title: string;
  readonly pinnedAt?: string | null | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly createdAt: string;
}

export function workProjectComparator(order: readonly string[] = []) {
  type Item = { readonly key: string; readonly project: PacSidebarProject };
  const projectRank = new Map(order.map((key, index) => [key, index]));
  return (left: Item, right: Item) => {
    const pinnedDiff =
      Number(right.project.pinnedAt != null) - Number(left.project.pinnedAt != null);
    if (pinnedDiff !== 0) return pinnedDiff;
    const leftRank = projectRank.get(left.key);
    const rightRank = projectRank.get(right.key);
    if (leftRank !== undefined || rightRank !== undefined) {
      if (leftRank === undefined) return 1;
      if (rightRank === undefined) return -1;
      if (leftRank !== rightRank) return leftRank - rightRank;
    }
    const leftCreated = toSortableTimestamp(left.project.createdAt) ?? Number.POSITIVE_INFINITY;
    const rightCreated = toSortableTimestamp(right.project.createdAt) ?? Number.POSITIVE_INFINITY;
    if (leftCreated !== rightCreated) return leftCreated - rightCreated;
    return (
      compareDisplayNames(left.project.title, right.project.title) ||
      left.key.localeCompare(right.key)
    );
  };
}

export function pacProjectKey(project: {
  readonly environmentId: string;
  readonly id: string;
}): string {
  return `${project.environmentId}:${project.id}`;
}

/** Matches `scopedThreadKey`, so a key from the route compares equal. */
export function pacThreadKey(thread: {
  readonly environmentId: string;
  readonly id: string;
}): string {
  return `${thread.environmentId}:${thread.id}`;
}

// Thread shells are immutable snapshots reused across route changes. Cache only
// their raw timestamps: clock corrections still apply on every sort.
const activityTimes = new WeakMap<PacSidebarThread, number>();
function activityMs(thread: PacSidebarThread): number {
  const saved = activityTimes.get(thread);
  if (saved !== undefined) return saved;
  const time =
    toSortableTimestamp(resolveThreadActivityTimestamp(thread) ?? undefined) ??
    toSortableTimestamp(thread.createdAt) ??
    Number.NEGATIVE_INFINITY;
  activityTimes.set(thread, time);
  return time;
}

export function sortPacThreadsByActivity<T extends PacSidebarThread>(threads: readonly T[]): T[] {
  return (
    threads
      // Server timestamps from linked computers need a common clock for a merged list.
      .map((thread) => ({
        thread,
        at: activityMs(thread) - toServerClock(thread.environmentId, 0),
      }))
      .sort(
        (left, right) =>
          right.at - left.at ||
          (left.thread.id < right.thread.id ? 1 : left.thread.id > right.thread.id ? -1 : 0),
      )
      .map(({ thread }) => thread)
  );
}

/**
 * The first `visibleCount` threads. The open thread stays listed when it is further down, so
 * the row the user is on never disappears behind "Show more".
 */
export function pagePacThreads<T extends { readonly environmentId: string; readonly id: string }>(
  threads: readonly T[],
  visibleCount: number,
  activeThreadKey: string | null,
): { readonly visible: T[]; readonly hiddenCount: number } {
  const visible = threads.slice(0, visibleCount);
  if (activeThreadKey !== null && threads.length > visibleCount) {
    const active = threads.findIndex((thread) => pacThreadKey(thread) === activeThreadKey);
    if (active >= visibleCount) visible.push(threads[active]!);
  }
  return { visible, hiddenCount: threads.length - visible.length };
}

export function nextPacVisibleCount(current: number | undefined): number {
  return (current ?? PAC_THREADS_INITIAL_COUNT) + PAC_THREADS_PAGE_COUNT;
}

/** `null` means every computer. Ids of computers that are gone are dropped. */
export function sanitizeComputerSelection(
  selected: readonly string[] | null,
  knownIds: readonly string[],
): string[] | null {
  if (selected === null) return null;
  const kept = knownIds.filter((id) => selected.includes(id));
  return kept.length === 0 || kept.length === knownIds.length ? null : kept;
}

/** Unchecking the last computer is refused: an empty list would hide every project. */
export function toggleComputerSelection(
  selected: readonly string[] | null,
  id: string,
  knownIds: readonly string[],
): string[] | null {
  const current = sanitizeComputerSelection(selected, knownIds) ?? [...knownIds];
  const next = current.includes(id)
    ? current.filter((candidate) => candidate !== id)
    : knownIds.filter((candidate) => candidate === id || current.includes(candidate));
  if (next.length === 0) return sanitizeComputerSelection(selected, knownIds);
  return next.length === knownIds.length ? null : next;
}

export interface PacProjectNode<P extends PacSidebarProject, T extends PacSidebarThread> {
  readonly key: string;
  readonly project: P;
  readonly computer: PacComputer | null;
  readonly expanded: boolean;
  /** Rows to render; empty while the project is collapsed. */
  readonly threads: readonly T[];
  readonly visibleGroups: readonly PacThreadBranchGroup<T>[];
  readonly allGroups?: readonly PacThreadBranchGroup<T>[];
  readonly allThreads: readonly T[];
  readonly threadCount: number;
  /** Threads behind "Show more". */
  readonly hiddenCount: number;
}

export interface PacComputerGroup<P extends PacSidebarProject, T extends PacSidebarThread> {
  readonly computer: PacComputer;
  readonly projects: ReadonlyArray<PacProjectNode<P, T>>;
}

export interface PacSidebarModel<P extends PacSidebarProject, T extends PacSidebarThread> {
  readonly pinned: readonly T[];
  readonly scratch: {
    readonly threads: readonly T[];
    readonly allThreads: readonly T[];
    readonly total: number;
    readonly hiddenCount: number;
  };
  /** Every listed project in order; the by-project view renders this. */
  readonly projects: ReadonlyArray<PacProjectNode<P, T>>;
  /** The same projects under their computers; the by-computer view renders this. */
  readonly computerGroups: ReadonlyArray<PacComputerGroup<P, T>>;
  readonly projectCountByComputer: ReadonlyMap<string, number>;
  /** `null` when every computer is shown. */
  readonly selectedComputerIds: readonly string[] | null;
  readonly hidden: { readonly projectCount: number; readonly computerCount: number };
  /** Rendered thread rows top to bottom, for previous/next and jump shortcuts. */
  readonly orderedThreadKeys: readonly string[];
}

export const PAC_PINNED_SECTION_KEY = "section:pinned";
export const PAC_SCRATCH_SECTION_KEY = "section:scratch";

/** Paging key for the conversation list, the chats view's one thread list. */
export const PAC_CHAT_SECTION_KEY = "section:chats";

export interface PacChatModel<T extends PacSidebarThread> {
  readonly allThreads: readonly T[];
  readonly threads: readonly T[];
  readonly total: number;
  readonly hiddenCount: number;
  /** Rendered thread rows top to bottom, for previous/next and jump shortcuts. */
  readonly orderedThreadKeys: readonly string[];
}

interface PacThreadOrderEntry {
  readonly key: string;
  /** Raw host time at the last drag. Pins and unloaded legacy rows have no baseline. */
  readonly activityMs?: number | undefined;
}

export type PacThreadOrder = readonly string[] | readonly PacThreadOrderEntry[];

/** Raw activity is persisted so a later server clock correction cannot release a manual order. */
export function pacThreadActivityMs(thread: PacSidebarThread): number {
  const at = activityMs(thread);
  return Number.isFinite(at) ? at : 0;
}

function orderEntry(entry: string | PacThreadOrderEntry): PacThreadOrderEntry {
  return typeof entry === "string" ? { key: entry } : entry;
}

function threadOrderRanks(order: PacThreadOrder | undefined) {
  return new Map(
    order?.map((entry, rank) => {
      const { key, activityMs } = orderEntry(entry);
      return [key, { rank, activityMs }] as const;
    }),
  );
}

/** Reorder the occupied slots. Unseen history and newly active sessions retain their natural slots. */
function applyThreadOrder<T extends PacSidebarThread>(
  threads: readonly T[],
  ranks: ReturnType<typeof threadOrderRanks>,
  pinned = false,
): readonly T[] {
  if (ranks.size === 0 || threads.length < 2) return threads;
  const slots: number[] = [];
  const ranked: Array<{ thread: T; rank: number }> = [];
  for (const [index, thread] of threads.entries()) {
    const entry = ranks.get(pacThreadKey(thread));
    if (!entry) continue;
    if (!pinned && entry.activityMs !== undefined && pacThreadActivityMs(thread) > entry.activityMs)
      continue;
    slots.push(index);
    ranked.push({ thread, rank: entry.rank });
  }
  ranked.sort((a, b) => a.rank - b.rank);
  const result = threads.slice();
  for (const [index, slot] of slots.entries()) result[slot] = ranked[index]!.thread;
  return result;
}

export function orderPhoneThreads<T extends PacSidebarThread>(
  rows: readonly T[],
  order: PacThreadOrder | undefined,
  pinned: boolean,
) {
  return applyThreadOrder(rows, threadOrderRanks(order), pinned);
}

/** Record an actual drop against the complete ordered sibling list, before the destination shell changes. */
export function planPacThreadOrder(input: {
  readonly threads: readonly PacSidebarThread[];
  readonly order?: PacThreadOrder | undefined;
  readonly sourceKey: string;
  readonly targetKey?: string | null | undefined;
  readonly after?: boolean | undefined;
  readonly incoming?: boolean | undefined;
  readonly sourceActivityMs?: number | undefined;
  readonly pinned?: boolean | undefined;
}): PacThreadOrder | null {
  const { sourceKey, targetKey } = input;
  const rows = new Map(input.threads.map((thread) => [pacThreadKey(thread), thread]));
  if (!input.incoming && (!rows.has(sourceKey) || !targetKey || !rows.has(targetKey))) return null;
  if (sourceKey === targetKey) return null;
  const keys = [...rows.keys()].filter((key) => key !== sourceKey);
  const anchor = targetKey ? keys.indexOf(targetKey) : -1;
  const dest = anchor < 0 ? 0 : anchor + Number(input.after === true);
  keys.splice(dest, 0, sourceKey);
  if (!input.incoming && keys.every((key, index) => key === pacThreadKey(input.threads[index]!))) {
    return null;
  }
  const entries = keys.map((key): PacThreadOrderEntry => {
    if (input.pinned) return { key };
    const row = rows.get(key);
    if (key === sourceKey && input.sourceActivityMs !== undefined)
      return { key, activityMs: input.sourceActivityMs };
    return row ? { key, activityMs: pacThreadActivityMs(row) } : { key };
  });
  // An offline environment or a different branch can have saved rows outside this drop's scope.
  const scope = new Set(keys);
  const oldEntries = (input.order ?? []).map(orderEntry);
  const lastSlot = oldEntries.findLastIndex((entry) => scope.has(entry.key));
  if (lastSlot < 0) return [...oldEntries, ...entries];
  const result: PacThreadOrderEntry[] = [];
  let next = 0;
  for (const [index, entry] of oldEntries.entries()) {
    if (!scope.has(entry.key)) result.push(entry);
    else if (index === lastSlot) result.push(...entries.slice(next));
    else if (next < entries.length) result.push(entries[next++]!);
  }
  return result;
}

/**
 * Chats includes project and scratch sessions across computers, newest activity first.
 * Pinned rows keep their pin but order with the rest.
 */
export function buildPacChatModel<T extends PacSidebarThread>(input: {
  readonly threads: readonly T[];
  readonly visibleCount: number;
  readonly order?: PacThreadOrder | undefined;
  readonly activeThreadKey: string | null;
}): PacChatModel<T> {
  const sorted = applyThreadOrder(
    sortPacThreadsByActivity(input.threads),
    threadOrderRanks(input.order),
  );
  const paged = pagePacThreads(sorted, input.visibleCount, input.activeThreadKey);
  return {
    allThreads: sorted,
    threads: paged.visible,
    total: sorted.length,
    hiddenCount: paged.hiddenCount,
    orderedThreadKeys: paged.visible.map(pacThreadKey),
  };
}

/**
 * Pins by their synced key, then newest activity. Both come from the host, so every device
 * lists a project's sessions in the same order.
 */
export function sortPacProjectThreads<T extends PacSidebarThread>(
  threads: readonly T[],
  order?: PacThreadOrder,
): T[] {
  const byActivity = sortPacThreadsByActivity(threads);
  const pins = byActivity.filter((thread) => thread.pinnedAt != null);
  if (pins.length === 0 && !order?.length) return byActivity;
  const ranks = threadOrderRanks(order);
  return [
    ...applyThreadOrder(sortPinnedThreadsByOrderKey(pins), ranks, true),
    ...applyThreadOrder(
      byActivity.filter((thread) => thread.pinnedAt == null),
      ranks,
    ),
  ];
}

/** `all` is already in display order. With `pinsFirst`, a pinned branch lifts its whole family. */
export function orderedProjectGroups<T extends PacSidebarThread>(
  all: readonly T[],
  pinsFirst: boolean,
) {
  const groups = groupProjectThreadsWithBranches(all);
  if (!pinsFirst || !all.some((thread) => thread.pinnedAt != null)) return groups;
  const rank = new Map(
    all.filter((thread) => thread.pinnedAt != null).map((thread, index) => [thread, index]),
  );
  const groupRank = ({ root, branches }: PacThreadBranchGroup<T>) =>
    Math.min(
      rank.get(root) ?? rank.size,
      branches[0] ? (rank.get(branches[0]) ?? rank.size) : rank.size,
    );
  return groups.sort((a, b) => groupRank(a) - groupRank(b));
}

function workspaceTreeGroups<T extends PacSidebarThread>(
  groups: readonly PacThreadBranchGroup<T>[],
  layout: TreeLayout,
  all: readonly T[],
): PacThreadBranchGroup<T>[] {
  const sessions = groups.flatMap(({ root, branches }) => {
    const rootId = "session:" + root.id;
    const parents = new Set(
      branches.filter((b) => b.lineage?.relationshipToParent !== "subagent").map((b) => b.id),
    );
    return [root, ...branches].map((thread) => {
      const direct = thread.lineage?.parentThreadId;
      return {
        id: "session:" + thread.id,
        thread,
        sessionRootId: rootId,
        ...(thread !== root && {
          parentSessionId: direct && parents.has(direct) ? "session:" + direct : rootId,
        }),
        pinned: thread.pinnedAt != null,
        subagent: thread !== root && thread.lineage?.relationshipToParent === "subagent",
      };
    });
  });
  // A session moved out of its family sorts among its new siblings, not beside the old parent.
  const rank = new Map(all.map((thread, index) => [thread, index]));
  sessions.sort((a, b) => rank.get(a.thread)! - rank.get(b.thread)!);
  const { roots, children } = arrangeSessions(sessions, layout);
  return roots.map((root) => {
    const branches: T[] = [];
    const parentByThread = new Map<string, string>();
    // Keep each subtree contiguous. Both views put a parent's agent strip below its forks.
    const stack = [root];
    while (stack.length) {
      const parent = stack.pop()!;
      if (parent !== root) branches.push(parent.thread);
      const rows = children.get(parent.id);
      if (!rows) continue;
      for (const row of rows)
        parentByThread.set(pacThreadKey(row.thread), pacThreadKey(parent.thread));
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.subagent) stack.push(rows[i]!);
      for (let i = rows.length - 1; i >= 0; i--) if (!rows[i]!.subagent) stack.push(rows[i]!);
    }
    return { root: root.thread, branches, parentByThread };
  });
}

export function buildPacSidebarModel<
  P extends PacSidebarProject,
  T extends PacSidebarThread,
>(input: {
  readonly projects: readonly P[];
  readonly threads: readonly T[];
  readonly computers: readonly PacComputer[];
  readonly scratchProjectKeys: ReadonlySet<string>;
  readonly pinnedPlacement?: "separate" | "inline" | "first";
  readonly computerIdByProjectKey?: ReadonlyMap<string, string> | undefined;
  readonly grouping: PacGrouping;
  readonly selectedComputerIds: readonly string[] | null;
  readonly collapsedProjectKeys: Readonly<Record<string, boolean>>;
  readonly projectByThread?: Readonly<Record<string, string>>;
  readonly projectOrder?: readonly string[] | undefined;
  readonly threadOrderByProject?: Readonly<Record<string, PacThreadOrder>> | undefined;
  readonly treeLayouts?: Readonly<Record<string, TreeLayout>>;
  readonly visibleCountByKey: Readonly<Record<string, number>>;
  readonly activeThreadKey: string | null;
}): PacSidebarModel<P, T> {
  const computerById = new Map(
    input.computers.map((computer) => [computer.id as string, computer]),
  );
  const selectedComputerIds = sanitizeComputerSelection(
    input.selectedComputerIds,
    input.computers.map((computer) => computer.id),
  );
  const isComputerShown = (environmentId: string) =>
    selectedComputerIds === null || selectedComputerIds.includes(environmentId);

  const pinned: T[] = [];
  const scratch: T[] = [];
  const byProject = new Map<string, T[]>();
  const available = new Set(input.projects.filter((p) => p.archivedAt == null).map(pacProjectKey));
  for (const thread of input.threads) {
    if (thread.lineage?.sideChat === true) continue;
    const original = pacProjectKey({ environmentId: thread.environmentId, id: thread.projectId });
    const assigned = input.projectByThread?.[pacThreadKey(thread)];
    const placed =
      assigned !== undefined && (assigned === PAC_SCRATCH_SECTION_KEY || available.has(assigned));
    const key = placed ? assigned : original;
    if ((input.pinnedPlacement ?? "separate") === "separate" && thread.pinnedAt != null) {
      if (isComputerShown(input.computerIdByProjectKey?.get(key) ?? thread.environmentId)) {
        pinned.push(thread);
      }
      continue;
    }
    if (key === PAC_SCRATCH_SECTION_KEY || input.scratchProjectKeys.has(key)) {
      if (isComputerShown(thread.environmentId)) scratch.push(thread);
    } else {
      const list = byProject.get(key);
      if (list) list.push(thread);
      else byProject.set(key, [thread]);
    }
  }

  const page = (key: string, threads: readonly T[]) =>
    pagePacThreads(
      threads,
      input.visibleCountByKey[key] ?? PAC_THREADS_INITIAL_COUNT,
      input.activeThreadKey,
    );

  const sortedScratch = sortPacThreadsByActivity(scratch);
  const scratchPage = page(PAC_SCRATCH_SECTION_KEY, sortedScratch);

  const projectCountByComputer = new Map<string, number>();
  const hiddenComputers = new Set<string>();
  let hiddenProjectCount = 0;
  const nodes: Array<PacProjectNode<P, T>> = [];
  for (const project of input.projects) {
    const key = pacProjectKey(project);
    if (project.archivedAt != null || input.scratchProjectKeys.has(key)) continue;
    const computerId = input.computerIdByProjectKey?.get(key) ?? project.environmentId;
    projectCountByComputer.set(computerId, (projectCountByComputer.get(computerId) ?? 0) + 1);
    if (!isComputerShown(computerId)) {
      hiddenProjectCount += 1;
      hiddenComputers.add(computerId);
      continue;
    }
    const pinsFirst = input.pinnedPlacement === "first";
    const projectThreads = byProject.get(key) ?? [];
    const all = pinsFirst
      ? sortPacProjectThreads(projectThreads, input.threadOrderByProject?.[key])
      : sortPacThreadsByActivity(projectThreads);
    const expanded = input.collapsedProjectKeys[key] !== true;
    const naturalGroups = orderedProjectGroups(all, pinsFirst);
    const groups = input.treeLayouts
      ? workspaceTreeGroups(naturalGroups, input.treeLayouts[key] ?? initialLayout, all)
      : naturalGroups;
    const { visible, hiddenCount } = expanded
      ? pagePacBranchGroups(
          groups,
          input.visibleCountByKey[key] ?? PAC_THREADS_INITIAL_COUNT,
          input.activeThreadKey,
        )
      : { visible: [], hiddenCount: 0 };
    const allGroupedThreads = groups.flatMap((group) => [group.root, ...group.branches]);
    nodes.push({
      key,
      project,
      computer: computerById.get(computerId) ?? null,
      expanded,
      visibleGroups: visible,
      allGroups: groups,
      threads:
        visible.length === groups.length
          ? allGroupedThreads
          : visible.flatMap((group) => [group.root, ...group.branches]),
      allThreads: allGroupedThreads,
      threadCount: allGroupedThreads.length,
      hiddenCount,
    });
  }
  nodes.sort(workProjectComparator(input.projectOrder));

  const shownComputers = input.computers
    .filter((computer) => isComputerShown(computer.id))
    .toSorted(
      (left, right) =>
        Number(right.isLocal) - Number(left.isLocal) ||
        compareDisplayNames(left.label, right.label),
    );
  const computerGroups = shownComputers.map((computer) => ({
    computer,
    projects: nodes.filter((node) => node.computer?.id === computer.id),
  }));

  const sortedPinned = sortPinnedThreadsByOrderKey(pinned);
  const projectOrder =
    input.grouping === "computer" ? computerGroups.flatMap((group) => group.projects) : nodes;
  return {
    pinned: sortedPinned,
    scratch: {
      threads: scratchPage.visible,
      allThreads: sortedScratch,
      total: sortedScratch.length,
      hiddenCount: scratchPage.hiddenCount,
    },
    projects: nodes,
    computerGroups,
    projectCountByComputer,
    selectedComputerIds,
    hidden: { projectCount: hiddenProjectCount, computerCount: hiddenComputers.size },
    orderedThreadKeys: [
      ...sortedPinned,
      ...scratchPage.visible,
      ...projectOrder.flatMap((node) => node.threads),
    ].map(pacThreadKey),
  };
}
