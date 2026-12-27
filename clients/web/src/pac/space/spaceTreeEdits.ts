import * as Schema from "effect/Schema";
import type { WorkSnapshot } from "./spaceWorkTree.logic";
import type { SpaceNode } from "./spaceOverview.types";

// These links organize the project. Provider lineage still determines native merge-back.
export const TreeLayout = Schema.Struct({
  order: Schema.Array(Schema.String),
  parents: Schema.Record(Schema.String, Schema.String),
  owners: Schema.Record(Schema.String, Schema.String),
});
export type TreeLayout = typeof TreeLayout.Type;
export const initialLayout: TreeLayout = { order: [], parents: {}, owners: {} };
export type Placement = "above" | "below" | "inside" | "root" | "assign";
export type TreeMove = { id: string; to: string; placement: Placement };

/** Same order as the expanded rows, excluding the agent strips and archived threads. */
export function visibleSessions(tree: WorkSnapshot, folded: ReadonlySet<string>) {
  const rows: SpaceNode[] = [];
  function visit(nodes: readonly SpaceNode[]) {
    for (const node of nodes) {
      if (node.subagent || node.archivedSession) continue;
      if (node.threadId && node.sessionRootId) rows.push(node);
      if (!folded.has(node.id)) visit(tree.children.get(node.id) ?? []);
    }
  }
  if (!folded.has("sessions")) visit(tree.roots);
  return rows;
}

export function selectSessions(
  rows: readonly SpaceNode[],
  selected: ReadonlySet<string>,
  id: string,
  anchor?: string,
) {
  const from = rows.findIndex((n) => n.id === anchor);
  const to = rows.findIndex((n) => n.id === id);
  const next = new Set(selected);
  if (to < 0) return next;
  if (from < 0 || from === to) {
    if (!next.delete(id)) next.add(id);
  } else {
    for (const row of rows.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(row.id);
  }
  return next;
}

// Run in order: thread commands share navigation and worktree state. Only
// failures remain eligible for a retry, even if live rows change mid-batch.
export async function runSessionBatch(
  rows: readonly SpaceNode[],
  apply: (node: SpaceNode) => Promise<void>,
  succeeded: (node: SpaceNode) => void,
  signal: AbortSignal,
) {
  const failed = new Map<string, string>();
  for (const row of rows) {
    if (signal.aborted) break;
    try {
      await apply(row);
      succeeded(row);
    } catch (reason) {
      failed.set(row.id, reason instanceof Error ? reason.message : String(reason));
    }
  }
  return failed;
}

function withSiblingOrder(layout: TreeLayout, order: readonly string[]): TreeLayout {
  const moved = new Set(order);
  return { ...layout, order: [...order, ...layout.order.filter((key) => !moved.has(key))] };
}

type SessionLink = Pick<
  SpaceNode,
  "id" | "parentSessionId" | "subagent" | "pinned" | "sessionRootId"
>;

export function canParent(nodes: ReadonlyMap<string, SessionLink>, id: string, parent: string) {
  const visited = new Set([id]);
  let current: string | undefined = parent;
  while (current) {
    const node = nodes.get(current);
    if (visited.has(current) || !node?.sessionRootId || node.subagent) return false;
    visited.add(current);
    current = node.parentSessionId;
  }
  return true;
}

// Work and Space project the same display hierarchy without changing provider lineage.
// Siblings keep the caller's order: a device's saved layout decides parents, never positions.
// Only visible sessions can be parents. An archived or missing parent promotes its children.
export function arrangeSessions<T extends SessionLink>(sessions: readonly T[], layout: TreeLayout) {
  const nodes = new Map<string, T>();
  const available = new Set(sessions.filter((n) => !n.subagent).map((n) => n.id));
  for (const n of sessions) {
    const custom = layout.parents[n.id];
    const parent = custom !== undefined && !n.subagent ? custom : n.parentSessionId;
    const { parentSessionId: _, ...rest } = n;
    nodes.set(
      n.id,
      (parent && available.has(parent) ? { ...rest, parentSessionId: parent } : rest) as T,
    );
  }
  const children = new Map<string, T[]>(),
    roots: T[] = [];
  for (const n of nodes.values()) {
    const parent = n.parentSessionId;
    if (parent && canParent(nodes, n.id, parent)) {
      const group = children.get(parent) ?? [];
      group.push(n);
      children.set(parent, group);
    } else {
      if (parent) {
        const { parentSessionId: _, ...root } = n;
        nodes.set(n.id, root as T);
      }
      roots.push(nodes.get(n.id)!);
    }
  }
  // A pinned fork travels with its ancestors, even across a page boundary.
  const rank = new Map([...nodes.keys()].map((id, i) => [id, i]));
  const pinned = new Map<string, number>();
  for (const row of nodes.values()) {
    if (!row.pinned) continue;
    let id: string | undefined = row.id;
    while (id && !pinned.has(id)) {
      pinned.set(id, rank.get(row.id)!);
      id = nodes.get(id)?.parentSessionId;
    }
  }
  const compare = (a: T, b: T) =>
    Number(pinned.has(b.id)) - Number(pinned.has(a.id)) ||
    (pinned.get(a.id) ?? rank.get(a.id)!) - (pinned.get(b.id) ?? rank.get(b.id)!);
  for (const group of children.values()) group.sort(compare);
  return { nodes, roots: roots.sort(compare), children };
}

export function arrangeTree(base: WorkSnapshot, layout: TreeLayout): WorkSnapshot {
  const parents = new Map<string, string>();
  for (const [parent, group] of base.children)
    for (const child of group) parents.set(child.id, parent);
  const rootIds = new Set(base.roots.map((n) => n.id));
  const sessions: SpaceNode[] = [];
  for (const n of base.nodes.values()) {
    const parent = parents.get(n.id);
    if (!parent && !rootIds.has(n.id)) continue;
    const { parentSessionId: _, ...rest } = n;
    sessions.push(parent ? { ...rest, parentSessionId: parent } : rest);
  }
  const { roots, children, nodes: arranged } = arrangeSessions<SpaceNode>(sessions, layout);
  const nodes = new Map(base.nodes);
  for (const [id, row] of arranged) nodes.set(id, row);
  const rank = new Map(layout.order.map((key, i) => [key, i]));
  const bots = [...base.bots].sort(
    (a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size),
  );
  return { ...base, roots, children, nodes, bots };
}

export function moveInTree(
  layout: TreeLayout,
  tree: WorkSnapshot,
  { id, to, placement }: TreeMove,
): TreeLayout {
  const source = tree.nodes.get(id),
    target = tree.nodes.get(to);
  if (!source || id === to || source.subagent || (!source.sessionRootId && source.kind !== "bot"))
    return layout;
  if (placement === "assign") {
    if (!source.sessionRootId || (to && !target?.botId)) return layout;
    return { ...layout, owners: { ...layout.owners, [id]: to } };
  }
  const bot = source.kind === "bot";
  const insert = placement === "above" || placement === "below";
  if (bot && (!insert || target?.kind !== "bot")) return layout;
  if (insert && !!source.pinned !== !!target?.pinned) return layout;
  if (!bot && placement !== "root" && (!target?.sessionRootId || target.subagent)) return layout;
  const parent =
    placement === "inside" ? to : placement === "root" ? "" : (target?.parentSessionId ?? "");
  if (parent && !canParent(tree.nodes, id, parent)) return layout;
  if (!bot) {
    // Sessions list by time. A drop can only change which session they belong to.
    if (parent === (source.parentSessionId ?? "")) return layout;
    return { ...layout, parents: { ...layout.parents, [id]: parent } };
  }
  const order = tree.bots.map((n) => n.id).filter((key) => key !== id);
  if (!order.includes(to)) return layout;
  order.splice(order.indexOf(to) + Number(placement === "below"), 0, id);
  return withSiblingOrder(layout, order);
}
