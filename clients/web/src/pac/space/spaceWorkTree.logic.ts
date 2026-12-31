import { summarizeWork, workTitle } from "./spaceWorkSummary.logic";
import { boardAt, turnKey } from "./spaceTimeline.logic";
import type { SpaceEvent, SpaceNode, SpaceRecords } from "./spaceOverview.types";
import {
  pacThreadKey,
  planPacThreadOrder,
  type PacSidebarThread,
  type PacThreadOrder,
} from "../shell/workspaceSidebar.logic";
import type { TreeMove } from "./spaceTreeEdits";

// The work tree calls this group Session on every device, alongside BOTS.
export const SPACE_SESSION_GROUP = "Session";

function source(event: SpaceEvent) {
  return event.nodeIds.find((id) => id.startsWith("session:"));
}

export interface WorkMoment {
  key: string;
  time: number;
  records: SpaceEvent[];
}

/** Group deliveries only when their recorded turn agrees. A reused title or
 * a neighboring timestamp isn't enough to attribute work to a session. */
export function workMoments(records: readonly SpaceEvent[]) {
  const turns = new Map<string, WorkMoment>();
  for (const event of records) {
    const time = Date.parse(event.date);
    if (!Number.isFinite(time)) continue;
    const key = turnKey(event) ?? event.id;
    const current = turns.get(key);
    if (current) {
      current.time = Math.max(time, current.time);
      current.records.push(event);
    } else turns.set(key, { key, time, records: [event] });
  }
  return [...turns.values()].sort((a, b) => b.time - a.time);
}

// Retain substantive completed turns even after a follow-up replaces the
// session preview. A registered output already owns its stop on the ruler.
export function treeRecords(overview: SpaceRecords, records: readonly SpaceEvent[]) {
  const turns = overview.workTurns;
  if (!turns?.length) return records;
  const existing = new Set(records.map(turnKey));
  const sessions = new Map(
    overview.events.filter((e) => e.id.startsWith("session:")).map((e) => [e.id, e]),
  );
  const roots = new Set(overview.nodes.filter((n) => n.id === n.sessionRootId).map((n) => n.id));
  const added: SpaceEvent[] = [];
  for (const turn of turns) {
    const source = sessions.get(turn.sessionId);
    if (!source || !roots.has(source.id)) continue;
    const row = {
      id: "work:" + JSON.stringify([source.id, turn.runId]),
      nodeIds: source.nodeIds,
      runId: turn.runId,
      model: turn.model,
      date: turn.date,
      title: source.title,
    };
    if (existing.has(turnKey(row))) continue;
    const summary = summarizeWork(workTitle(source), turn);
    if (summary.body) added.push(row);
  }
  return added.length
    ? [...records, ...added].sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    : records;
}

export function workSnapshot(
  overview: SpaceRecords,
  records: readonly SpaceEvent[],
  at: number | null,
  table = false,
) {
  const nodes = new Map(overview.nodes.map((n) => [n.id, n]));
  const current = table && at === null ? records : boardAt(records, at);
  const moments = workMoments(current);
  const sources = new Set<string>();
  const models = new Map<string, string>();
  for (const event of current) {
    const id = source(event);
    if (id) {
      sources.add(id);
      if (event.model && !models.has(id)) models.set(id, event.model);
    }
  }
  const sessions = overview.nodes.filter(
    (n) =>
      n.sessionRootId &&
      (at === null || sources.has(n.id) || Date.parse(n.sessionCreatedAt ?? n.date ?? "") <= at),
  );
  const roots = sessions.filter((n) => n.id === n.sessionRootId);
  const children = new Map<string, SpaceNode[]>();
  const shown = new Set(sessions.map((n) => n.id));
  for (const node of sessions) {
    if (node.id === node.sessionRootId) continue;
    // Work groups every visible branch under the root returned by groupProjectThreadsWithBranches.
    const parent =
      !table &&
      node.parentSessionId &&
      shown.has(node.parentSessionId) &&
      !nodes.get(node.parentSessionId)?.subagent
        ? node.parentSessionId
        : node.sessionRootId!;
    const group = children.get(parent) ?? [];
    group.push(node);
    children.set(parent, group);
  }
  const bots = overview.nodes.filter((n) => n.kind === "bot");
  const replies = new Map<string, string>();
  for (const event of overview.events) {
    const key = turnKey(event);
    if (
      key &&
      event.id.startsWith("session:") &&
      event.body &&
      (at === null || Date.parse(event.date) <= at)
    )
      replies.set(key, event.body);
  }
  // Branches may have completed turns but no separate result on the ruler.
  // Use only dated work up to this replay cutoff, never a node's current mtime.
  const latestWork = new Map<string, number>();
  function remember(id: string, time: number) {
    if ((at === null || time <= at) && time > (latestWork.get(id) ?? -Infinity))
      latestWork.set(id, time);
  }
  const evidence = new Map(
    (overview.workTurns ?? []).map((turn) => {
      if (!turn.replay) remember(turn.sessionId, Date.parse(turn.date));
      return [JSON.stringify([turn.sessionId, turn.runId]), turn] as const;
    }),
  );
  const work = moments.map((moment) => {
    const head = moment.records[0]!;
    const ids = new Set<string>();
    const files = new Map<string, SpaceNode>();
    const thread = source(head);
    if (thread) remember(thread, moment.time);
    for (const item of moment.records
      .slice()
      .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))) {
      const session = source(item);
      if (session && shown.has(session)) ids.add(session);
      for (const id of item.nodeIds) {
        const node = nodes.get(id);
        if (node?.kind === "bot") ids.add(id);
        if (node?.kind === "file") files.set(id, node);
      }
    }
    const activity = evidence.get(moment.key);
    const baseTitle = workTitle(
      moment.records.length > 1 && thread
        ? { ...head, title: nodes.get(thread)?.label ?? head.title }
        : head,
    );
    const descriptions = moment.records.flatMap((r) =>
      r.body && r.body !== baseTitle && !(activity && r.id.startsWith("session:")) ? [r.body] : [],
    );
    const reply = replies.get(moment.key);
    const details =
      activity && (at === null || Date.parse(activity.date) <= at) ? activity : undefined;
    const { title, body } =
      thread || head.output
        ? summarizeWork(
            baseTitle,
            details && !descriptions.length
              ? details
              : {
                  ...details,
                  replies: [...descriptions, ...(details?.replies ?? (reply ? [reply] : []))],
                },
            table ? "table" : "history",
          )
        : { title: baseTitle, body: descriptions[0] };
    return { ...moment, head, title, body, ids: [...ids], files: [...files.values()] };
  });
  return { work, roots, children, bots, models, nodes, latestWork };
}

export type WorkSnapshot = ReturnType<typeof workSnapshot>;

/** Plan against the displayed siblings, including any parent changes from the computer. */
export function planPhoneSessionOrder(
  tree: WorkSnapshot,
  { id, to, placement }: TreeMove,
  threads: readonly PacSidebarThread[],
  order: PacThreadOrder | undefined,
) {
  if (placement !== "above" && placement !== "below") return null;
  const source = tree.nodes.get(id);
  const target = tree.nodes.get(to);
  if (!source?.threadId || !target?.threadId || source.parentSessionId !== target.parentSessionId)
    return null;
  const siblings = source.parentSessionId
    ? (tree.children.get(source.parentSessionId) ?? [])
    : tree.roots;
  const rows = new Map<string, PacSidebarThread>(threads.map((row) => [row.id, row]));
  const from = rows.get(source.threadId);
  const dest = rows.get(target.threadId);
  if (!from || !dest) return null;
  return planPacThreadOrder({
    threads: siblings.flatMap((row) => {
      if (!row.threadId || row.subagent || row.archivedSession || !!row.pinned !== !!source.pinned)
        return [];
      const thread = rows.get(row.threadId);
      return thread ? [thread] : [];
    }),
    order,
    sourceKey: pacThreadKey(from),
    targetKey: pacThreadKey(dest),
    after: placement === "below",
    pinned: source.pinned,
  });
}
