import type { WorkspaceLayout, WorkspaceTreeLayout } from "@t3tools/pac-contracts";

/** The arrangement this device holds, across every computer. */
export interface LocalLayout {
  readonly order: readonly string[];
  readonly categories: readonly {
    readonly id: string;
    readonly name: string;
    readonly keys: readonly string[];
    /** Folding stays per device. */
    readonly collapsed: boolean;
  }[];
  readonly assignments: Readonly<Record<string, string>>;
  /** Only this computer's trees, by project id. */
  readonly trees: Readonly<Record<string, WorkspaceTreeLayout>>;
}

/** Projects and sessions are "env:id". Standalone spaces are JSON [env, id]. */
const belongsTo = (environmentId: string) => {
  const space = JSON.stringify([environmentId]).slice(0, -1) + ",";
  return (key: string) => key.startsWith(environmentId + ":") || key.startsWith(space);
};

const sorted = <T>(record: Readonly<Record<string, T>>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

// An ACO owns exactly one layout per account. An older connection to that same
// computer may have used a different id. Keep its prefix on the wire, and only
// translate keys belonging to that computer (never an assignment to another one).
export function workspaceScope(layout: WorkspaceLayout): string | null {
  let scope: string | null = null;
  const inspect = (key: string) => {
    const colon = key.indexOf(":");
    const parsed: unknown = key.startsWith("[") ? JSON.parse(key) : null;
    const id = Array.isArray(parsed) ? parsed[0] : colon > 0 ? key.slice(0, colon) : null;
    if (typeof id !== "string" || !id || (scope !== null && scope !== id))
      throw new Error("Invalid computer scope in workspace layout");
    scope = id;
  };
  layout.order.forEach(inspect);
  for (const group of layout.categories) group.keys.forEach(inspect);
  Object.keys(layout.assignments).forEach(inspect);
  return scope;
}

export function rekeyWorkspace(layout: WorkspaceLayout, from: string, to: string): WorkspaceLayout {
  if (from === to) return layout;
  const space = JSON.stringify([from]).slice(0, -1) + ",";
  const replacement = JSON.stringify([to]).slice(0, -1) + ",";
  const key = (id: string) =>
    id.startsWith(from + ":")
      ? to + id.slice(from.length)
      : id.startsWith(space)
        ? replacement + id.slice(space.length)
        : id;
  return {
    order: layout.order.map(key),
    categories: layout.categories.map((group) => ({ ...group, keys: group.keys.map(key) })),
    assignments: sorted(
      Object.fromEntries(
        Object.entries(layout.assignments).map(([thread, project]) => [key(thread), key(project)]),
      ),
    ),
    trees: layout.trees,
  };
}

/** What one computer stores. Equal arrangements serialize equally. */
export function layoutFor(environmentId: string, local: LocalLayout): WorkspaceLayout {
  const mine = belongsTo(environmentId);
  return {
    order: local.order.filter(mine),
    // A group belongs to the computers it has projects on. An empty one could be meant for any.
    categories: local.categories
      .filter((group) => group.keys.length === 0 || group.keys.some(mine))
      .map(({ id, name, keys }) => ({ id, name, keys: keys.filter(mine) })),
    assignments: sorted(
      Object.fromEntries(Object.entries(local.assignments).filter(([key]) => mine(key))),
    ),
    trees: sorted(
      Object.fromEntries(
        Object.entries(local.trees)
          .map(([id, tree]): [string, WorkspaceTreeLayout] => [
            id,
            {
              // Sessions list by time. Positions saved by older versions are not shared.
              order: tree.order.filter((key) => !key.startsWith("session:")),
              parents: sorted(tree.parents),
              owners: sorted(tree.owners),
            },
          ])
          .filter(
            ([, tree]) =>
              tree.order.length +
                Object.keys(tree.parents).length +
                Object.keys(tree.owners).length >
              0,
          ),
      ),
    ),
  };
}

/** This device's arrangement with one computer's part replaced by `next`. */
export function withLayout(
  environmentId: string,
  local: LocalLayout,
  next: WorkspaceLayout,
): LocalLayout {
  const mine = belongsTo(environmentId);
  const incoming = new Map(next.categories.map((group) => [group.id, group]));
  const kept = local.categories.flatMap((group) => {
    const update = incoming.get(group.id);
    const others = group.keys.filter((key) => !mine(key));
    if (!update) return others.length > 0 ? [{ ...group, keys: others }] : [];
    return [{ ...group, name: update.name, keys: [...others, ...update.keys] }];
  });
  const known = new Map(kept.map((group) => [group.id, group]));
  const added = next.categories
    .filter((group) => !known.has(group.id))
    .map((group) => ({ ...group, collapsed: false }));
  const all = new Map([...kept, ...added].map((group) => [group.id, group]));
  return {
    order: [...next.order, ...local.order.filter((key) => !mine(key))],
    categories: [
      ...next.categories.map((group) => all.get(group.id)!),
      ...kept.filter((group) => !incoming.has(group.id)),
    ],
    assignments: {
      ...Object.fromEntries(Object.entries(local.assignments).filter(([key]) => !mine(key))),
      ...next.assignments,
    },
    trees: next.trees,
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const EMPTY_TREE: WorkspaceTreeLayout = { order: [], parents: {}, owners: {} };

/** Each entry changed here wins. Every other entry follows the computer. */
function mergeRecord<T>(
  base: Readonly<Record<string, T>>,
  local: Readonly<Record<string, T>>,
  remote: Readonly<Record<string, T>>,
): Record<string, T> {
  const merged = { ...remote };
  for (const key of new Set([...Object.keys(base), ...Object.keys(local)])) {
    if (same(base[key], local[key])) continue;
    if (local[key] === undefined) delete merged[key];
    else merged[key] = local[key];
  }
  return sorted(merged);
}

function mergeOrder(base: readonly string[], local: readonly string[], remote: readonly string[]) {
  const [first, second] = same(base, local) ? [remote, local] : [local, remote];
  // Keep an entry only the other side added; drop one it removed.
  const removed = new Set(base.filter((key) => !first.includes(key) || !second.includes(key)));
  return [...new Set([...first, ...second])].filter((key) => !removed.has(key));
}

/** Combines edits made here and on another device since `base`, the last layout both agreed on. */
export function mergeLayouts(
  base: WorkspaceLayout,
  local: WorkspaceLayout,
  remote: WorkspaceLayout,
): WorkspaceLayout {
  const byId = (layout: WorkspaceLayout) =>
    new Map(layout.categories.map((group) => [group.id, group]));
  const before = byId(base);
  const here = byId(local);
  const there = byId(remote);
  const groupOf = (layout: WorkspaceLayout) =>
    Object.fromEntries(layout.categories.flatMap(({ id, keys }) => keys.map((key) => [key, id])));
  // Membership merges per project, so one never ends up in two groups.
  const membership = mergeRecord(groupOf(base), groupOf(local), groupOf(remote));
  const ids = mergeOrder(
    base.categories.map(({ id }) => id),
    local.categories.map(({ id }) => id),
    remote.categories.map(({ id }) => id),
  );
  const keyOrder = [...local.categories, ...remote.categories].flatMap(({ keys }) => keys);
  const trees: Record<string, WorkspaceTreeLayout> = {};
  for (const id of new Set([...Object.keys(local.trees), ...Object.keys(remote.trees)])) {
    const [was, mine, theirs] = [base, local, remote].map((side) => side.trees[id] ?? EMPTY_TREE);
    trees[id] = {
      order: mergeOrder(was!.order, mine!.order, theirs!.order),
      parents: mergeRecord(was!.parents, mine!.parents, theirs!.parents),
      owners: mergeRecord(was!.owners, mine!.owners, theirs!.owners),
    };
  }
  return {
    order: mergeOrder(base.order, local.order, remote.order),
    categories: ids.map((id) => {
      const mine = here.get(id);
      const theirs = there.get(id);
      const renamed = mine && mine.name !== before.get(id)?.name;
      return {
        id,
        name: (renamed ? mine : (theirs ?? mine))!.name,
        keys: [...new Set(keyOrder)].filter((key) => membership[key] === id),
      };
    }),
    assignments: mergeRecord(base.assignments, local.assignments, remote.assignments),
    trees: sorted(trees),
  };
}

/** A device's first sync. The computer's arrangement wins; anything only this device has is added. */
export function joinLayouts(local: WorkspaceLayout, remote: WorkspaceLayout): WorkspaceLayout {
  const grouped = new Set(remote.categories.flatMap(({ keys }) => keys));
  const categories = remote.categories.map((group) => ({ ...group, keys: [...group.keys] }));
  for (const group of local.categories) {
    const keys = group.keys.filter((key) => !grouped.has(key));
    // Two devices often made the same group by hand.
    const match = categories.find((entry) => entry.id === group.id || entry.name === group.name);
    if (match) match.keys.push(...keys);
    else if (keys.length > 0 || group.keys.length === 0) categories.push({ ...group, keys });
  }
  const trees: Record<string, WorkspaceTreeLayout> = { ...local.trees, ...remote.trees };
  for (const [id, mine] of Object.entries(local.trees)) {
    const theirs = remote.trees[id];
    if (!theirs) continue;
    trees[id] = {
      order: [...new Set([...theirs.order, ...mine.order])],
      parents: sorted({ ...mine.parents, ...theirs.parents }),
      owners: sorted({ ...mine.owners, ...theirs.owners }),
    };
  }
  return {
    order: [...new Set([...remote.order, ...local.order])],
    categories,
    assignments: sorted({ ...local.assignments, ...remote.assignments }),
    trees: sorted(trees),
  };
}
