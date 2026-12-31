import type { ProjectLayout } from "@t3tools/pac-contracts";
import * as Schema from "effect/Schema";

export const Categories = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    keys: Schema.Array(Schema.String),
    collapsed: Schema.Boolean,
  }),
);
export const ProjectOrder = Schema.Array(Schema.String);
export type LocalGroups = typeof Categories.Type;

export const sameLayout = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// The connection id is local to a PAC App install. ACO only sees its own project ids.
export function layoutForComputer(
  host: string,
  groups: LocalGroups,
  order: readonly string[],
): ProjectLayout {
  const prefix = host + ":";
  const ids = (keys: readonly string[]) =>
    keys.filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
  return {
    groups: groups.flatMap(({ id, name, keys }) => {
      const projects = ids(keys);
      return projects.length ? [{ id, name, projects }] : [];
    }),
    order: ids(order),
  };
}

export function applyLayout(
  host: string,
  groups: LocalGroups,
  order: readonly string[],
  next: ProjectLayout,
) {
  const prefix = host + ":";
  const outside = (key: string) => !key.startsWith(prefix);
  const key = (id: string) => prefix + id;
  const existing = new Map(groups.map((group) => [group.id, group]));
  const scoped = next.groups.map(({ id, name, projects }) => {
    const local = existing.get(id);
    existing.delete(id);
    return {
      id,
      name,
      keys: [...(local?.keys.filter(outside) ?? []), ...projects.map(key)],
      collapsed: local?.collapsed ?? false,
    };
  });
  // Retain empty local groups and memberships on other computers. Reuse the
  // previous slots so a refresh doesn't move unrelated computer sections.
  const merged: LocalGroups[number][] = [];
  let position = 0;
  for (const group of groups) {
    const keys = group.keys.filter(outside);
    if (existing.has(group.id) && (keys.length || !group.keys.length))
      merged.push({ ...group, keys });
    else if (position < scoped.length) merged.push(scoped[position++]!);
  }
  merged.push(...scoped.slice(position));
  let i = 0;
  const workOrder = order.flatMap((k) =>
    outside(k) ? [k] : i < next.order.length ? [key(next.order[i++]!)] : [],
  );
  return { groups: merged, order: [...workOrder, ...next.order.slice(i).map(key)] };
}

function placements(layout: ProjectLayout) {
  return new Map(
    layout.groups.flatMap((group) => group.projects.map((project) => [project, group.id] as const)),
  );
}

// Three-way merge by project, not whole group. On first connection keep both
// devices' memberships, preferring the saved copy for a conflicting placement.
export function reconcileLayout(
  base: ProjectLayout | null,
  local: ProjectLayout,
  remote: ProjectLayout,
): ProjectLayout {
  if (sameLayout(local, remote) || sameLayout(local, base)) return remote;
  if (sameLayout(remote, base)) return local;
  const previous = base ? placements(base) : new Map<string, string>();
  const here = placements(local);
  const there = placements(remote);
  const members = new Map<string, string[]>();
  for (const project of new Set([...there.keys(), ...here.keys()])) {
    const id = base
      ? (here.get(project) !== previous.get(project) ? here : there).get(project)
      : (there.get(project) ?? here.get(project));
    if (!id) continue;
    const keys = members.get(id) ?? [];
    keys.push(project);
    members.set(id, keys);
  }
  const before = new Map(base?.groups.map((g) => [g.id, g.name]));
  const names = new Map(remote.groups.map((g) => [g.id, g.name]));
  const ids = (layout: ProjectLayout) => layout.groups.map((g) => g.id);
  const preferLocal = base && !sameLayout(ids(local), ids(base));
  for (const { id, name } of local.groups) {
    if (!names.has(id) || (base && before.get(id) !== name)) names.set(id, name);
  }
  const groupOrder = preferLocal
    ? [...ids(local), ...ids(remote)]
    : [...ids(remote), ...ids(local)];
  const groups = [...new Set(groupOrder)].flatMap((id) => {
    const projects = members.get(id);
    return projects ? [{ id, name: names.get(id)!, projects }] : [];
  });
  const order = base
    ? sameLayout(local.order, base.order)
      ? remote.order
      : local.order
    : [...new Set([...remote.order, ...local.order])];
  return { groups, order };
}
