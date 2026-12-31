import {
  canonicalDesktopAppId,
  DEFAULT_COMPUTER_DESKTOP_ID,
  DESKTOP_TERMINAL_THREAD_ID,
  type InstalledApp,
  type PacActivityItem,
  type PacActivityKind,
  type PacActivityProgram,
} from "@t3tools/pac-contracts";

import { entryKindOf, PAC_APP_IDS } from "../desktop/desktop.logic";
import type { Activity } from "./activityFeed";

/**
 * Everything that runs. The list of installed apps follows the computer's events, so it knows of a
 * start before the next reading, and also with an ACO that cannot tell what runs.
 */
export function allItems(
  { report }: Pick<Activity, "report">,
  apps: readonly InstalledApp[] | undefined,
): PacActivityItem[] {
  const items = [...(report?.items ?? [])];
  const listed = new Set(items.map(({ id }) => id));
  for (const { id: target, kind, state, title } of apps ?? []) {
    const id = `app:${target}`;
    if (kind !== "docker" || listed.has(id) || (state !== "running" && state !== "starting"))
      continue;
    items.push({ id, kind: "app", target, title, ...(state === "starting" && { starting: true }) });
  }
  return items;
}

/** The same without what is on its way out. */
export const liveItems = (
  activity: Pick<Activity, "report" | "ending">,
  apps: readonly InstalledApp[] | undefined,
) => allItems(activity, apps).filter(({ id }) => !activity.ending.has(id));

/**
 * Tells the items that a window shows, and that go on without it. Undefined for a window with
 * nothing behind it.
 */
export function behindWindow({
  appId,
  target,
}: {
  readonly appId: string;
  readonly target?: string | undefined;
}): ((item: PacActivityItem) => boolean) | undefined {
  const is = (id: string) => (item: PacActivityItem) => item.id === id;
  switch (entryKindOf(appId)) {
    case "app":
      return is(`app:${canonicalDesktopAppId(appId)}`);
    case "computer":
      return is(`desktop:${target || DEFAULT_COMPUTER_DESKTOP_ID}`);
    case "browser":
      // The Chrome of the default Agent 电脑. With a target it is a page of a conversation.
      return target ? undefined : is(`desktop:${DEFAULT_COMPUTER_DESKTOP_ID}`);
    case "dev-browser":
      return is("browser");
    case "terminal":
      return ({ kind, threadId }) => kind === "terminal" && threadId === DESKTOP_TERMINAL_THREAD_ID;
    default:
      return undefined;
  }
}

/** The window of the App that shows an item. */
export function windowOf({
  kind,
  target = "",
  threadId,
}: PacActivityItem): { readonly appId: string; readonly target?: string } | undefined {
  if (kind === "app") return { appId: target };
  if (kind === "browser") return { appId: PAC_APP_IDS.devBrowser };
  if (kind === "desktop")
    return {
      appId: PAC_APP_IDS.computer,
      ...(target !== DEFAULT_COMPUTER_DESKTOP_ID && { target }),
    };
  if (kind === "terminal" && threadId === DESKTOP_TERMINAL_THREAD_ID)
    return { appId: PAC_APP_IDS.terminal };
  return undefined;
}

export const programKey = (item: PacActivityItem, { name, stop }: PacActivityProgram) =>
  [item.id, name, stop?.name].join("\n");

export type ActivitySort = "memory" | "cpu";
export type Use = {
  readonly [Key in "cpuPercent" | "memoryBytes"]?: PacActivityItem[Key] | undefined;
};

const valueOf = ({ cpuPercent, memoryBytes }: Use, sort: ActivitySort) =>
  sort === "cpu" ? cpuPercent : memoryBytes;

/** Undefined while none of it has been measured. */
export function totalOf(items: readonly Use[], sort: ActivitySort): number | undefined {
  const known = items.map((item) => valueOf(item, sort)).filter((value) => value !== undefined);
  return known.length ? known.reduce((sum, value) => sum + value) : undefined;
}

/** What each section lists, in order: what a person opened first, the system last. */
const SECTIONS: readonly (readonly PacActivityKind[])[] = [
  ["desktop"],
  ["app", "browser"],
  ["agent"],
  ["terminal"],
  ["container"],
  ["other"],
  ["system"],
];

export interface ActivityGroup {
  /** The first kind of its section. */
  readonly kind: PacActivityKind;
  readonly items: readonly PacActivityItem[];
}

/** Biggest first in every section. A search also matches the programs and windows of an item. */
export function activityGroups(
  items: readonly PacActivityItem[],
  options: {
    readonly nameOf: (item: PacActivityItem) => string;
    readonly query?: string;
    readonly flat?: boolean;
    readonly sort?: ActivitySort;
    /** The rows of an earlier `rowOrder`, to keep where they are. */
    readonly held?: readonly string[];
  },
): ActivityGroup[] {
  const { held = [], nameOf, sort = "memory" } = options;
  const query = options.query?.trim().toLocaleLowerCase() ?? "";
  const matches = (text: string | undefined) => text?.toLocaleLowerCase().includes(query);
  const rank = new Map(held.map((id, index) => [id, index]));
  const sorted = <T extends Use>(list: readonly T[], idOf: (entry: T) => string) =>
    list.toSorted(
      (a, b) =>
        (rank.get(idOf(a)) ?? held.length) - (rank.get(idOf(b)) ?? held.length) ||
        (valueOf(b, sort) ?? 0) - (valueOf(a, sort) ?? 0),
    );
  const shown = items.flatMap((item): PacActivityItem[] => {
    const programs = sorted(item.programs ?? [], (program) => programKey(item, program));
    if (!query || matches(nameOf(item)) || matches(item.agent)) return [{ ...item, programs }];
    const found = programs.filter(({ name }) => matches(name));
    return found.length || item.windows?.some(({ title, app }) => matches(title) || matches(app))
      ? [{ ...item, programs: found }]
      : [];
  });
  if (options.flat) {
    // Keep the two catch-all rows at the end. Sort everything a user started together.
    const ordinary = sorted(
      shown.filter(({ kind }) => kind !== "other" && kind !== "system"),
      ({ id }) => id,
    );
    const tail = shown.filter(({ kind }) => kind === "other" || kind === "system");
    return [
      ...ordinary,
      ...tail.toSorted((a, b) => Number(a.kind === "system") - Number(b.kind === "system")),
    ].map((item) => ({ kind: item.kind, items: [item] }));
  }
  return SECTIONS.map((kinds) => ({
    kind: kinds[0]!,
    items: sorted(
      shown.filter(({ kind }) => kinds.includes(kind)),
      ({ id }) => id,
    ),
  })).filter((group) => group.items.length > 0);
}

export const rowOrder = (groups: readonly ActivityGroup[]): string[] =>
  groups.flatMap(({ items }) =>
    items.flatMap((item) => [
      item.id,
      ...(item.programs ?? []).map((program) => programKey(item, program)),
    ]),
  );
