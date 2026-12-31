import * as Schema from "effect/Schema";
import type { BotRosterItem } from "./botRoster";

export const BotLayout = Schema.Struct({
  groups: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String, keys: Schema.Array(Schema.String) }),
  ),
  order: Schema.Array(Schema.String),
  folded: Schema.Array(Schema.String),
  /** Bots the person put in a department here. It outranks their project. */
  byDepartment: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type BotLayout = typeof BotLayout.Type;
export const emptyBotLayout: BotLayout = { groups: [], order: [], folded: [] };

export interface BotProjectSection {
  readonly id: string;
  readonly name: string;
  readonly members: readonly string[];
  readonly lead: string | undefined;
}

export interface BotSection {
  readonly id: string;
  readonly name: string;
  readonly custom: boolean;
  /** A department this person may rename or delete. */
  readonly department?: boolean;
  readonly items: BotRosterItem[];
}

export function assignBot(layout: BotLayout, key: string, id: string | null): BotLayout {
  if (id && !layout.groups.some((group) => group.id === id)) return layout;
  return {
    ...layout,
    folded: layout.folded.filter((entry) => entry !== id),
    groups: layout.groups.map((group) => {
      if (group.id === id)
        return group.keys.includes(key) ? group : { ...group, keys: [...group.keys, key] };
      return group.keys.includes(key)
        ? { ...group, keys: group.keys.filter((item) => item !== key) }
        : group;
    }),
  };
}

export function createBotGroup(
  layout: BotLayout,
  id: string,
  name: string,
  keys: readonly string[],
): BotLayout {
  const next: BotLayout = {
    ...layout,
    groups: [...layout.groups, { id, name, keys: [] }],
    order: [id, ...layout.order],
  };
  return keys.reduce((current, key) => assignBot(current, key, id), next);
}

const departmentId = (name: string) => "section:" + name;
export const departmentSection = (name: string) => "source:" + departmentId(name);

/** Shows a Bot under the department just chosen for it. A new department goes on top. */
export function moveToDepartment(
  layout: BotLayout,
  key: string,
  name: string,
  created: boolean,
): BotLayout {
  const section = departmentSection(name);
  const next = assignBot(layout, key, null);
  return {
    ...next,
    byDepartment: [...new Set([...(next.byDepartment ?? []), key])],
    order: created ? [section, ...next.order.filter((id) => id !== section)] : next.order,
    folded: next.folded.filter((id) => id !== section),
  };
}

/** Only migrate the layout after the Bot app confirms the rename. */
export function renameSection(layout: BotLayout, name: string, to: string): BotLayout {
  const old = departmentSection(name);
  const next = departmentSection(to);
  const carry = (ids: readonly string[]) =>
    ids.filter((id) => id !== next).map((id) => (id === old ? next : id));
  return { ...layout, order: carry(layout.order), folded: carry(layout.folded) };
}

/** The sidebar places each conversation once. Manual placement wins, then a department chosen
 * here, supervision, membership, the Bot app's own labels and finally Uncategorized. */
export function botSections(
  items: readonly BotRosterItem[],
  projects: readonly BotProjectSection[],
  labels: ReadonlyMap<string, string>,
  layout: BotLayout,
  uncategorized: string,
  departments: readonly string[] = [],
) {
  const auto = new Map<string, string>();
  const leads = new Set<string>();
  const sections = new Map<string, BotSection>();
  function section(id: string, name: string, custom = false) {
    const existing = sections.get(id);
    if (existing) return existing;
    const result: BotSection = { id, name, custom, items: [] };
    sections.set(id, result);
    return result;
  }
  for (const project of projects) {
    section(project.id, project.name);
    if (project.lead && !leads.has(project.lead)) {
      leads.add(project.lead);
      auto.set(project.lead, project.id);
    }
    for (const member of project.members) if (!auto.has(member)) auto.set(member, project.id);
  }
  const manual = new Map<string, string>();
  for (const group of layout.groups) {
    section(group.id, group.name, true);
    for (const key of group.keys) manual.set(key, group.id);
  }
  const byDepartment = new Set(layout.byDepartment);
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const label = item.section?.trim();
    const category = item.kind === "bot" ? labels.get(item.id) : undefined;
    const chosen = label && item.sectionId === departmentId(label) && byDepartment.has(item.id);
    if (chosen || !auto.has(item.id)) {
      const source = label
        ? section("source:" + (item.sectionId || label), label)
        : category
          ? section("category:" + category, category)
          : section("other", uncategorized);
      auto.set(item.id, source.id);
    }
    const target = sections.get(manual.get(item.id) ?? auto.get(item.id)!);
    if (target) target.items.push(item);
  }
  for (const name of departments) {
    const heading = section(departmentSection(name), name);
    sections.set(heading.id, { ...heading, department: true });
  }
  for (const project of projects) {
    const rows = sections.get(project.id)!.items;
    const lead = rows.findIndex((item) => item.id === project.lead);
    if (lead > 0) rows.unshift(...rows.splice(lead, 1));
  }
  const rank = new Map(layout.order.map((id, i) => [id, i]));
  const priority = (id: string) => rank.get(id) ?? (id === "other" ? rank.size + 1 : rank.size);
  const visible = [...sections.values()]
    .filter((s) => s.custom || s.department || s.items.length > 0)
    .sort((a, b) => priority(a.id) - priority(b.id));
  return { sections: visible, auto, manual, leads };
}
