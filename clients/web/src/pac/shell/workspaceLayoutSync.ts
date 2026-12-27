import {
  WORKSPACE_LAYOUT,
  type WorkspaceLayout,
  type WorkspaceLayoutState,
  type WorkspaceLayoutUpdate,
  type WorkspaceTreeLayout,
} from "@t3tools/pac-contracts";
import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { isPacApiError, type PacApi } from "../api";
import { TreeLayout, initialLayout } from "../space/spaceTreeEdits";
import { ProjectAssignments, ProjectOrder } from "./useProjectOrganization";
import { WorkCategoryList } from "./WorkCategories";
import {
  joinLayouts,
  layoutFor,
  mergeLayouts,
  withLayout,
  type LocalLayout,
} from "./workspaceLayout.logic";
import { workspaceTreeId, workspaceTreeKey } from "./useWorkspaceTrees";

const orderKey = (user: string) => `pac:work-order:${user}`;
const legacyOrderKey = (user: string) => `pac:project-order:${user}`;
const categoriesKey = (user: string) => `pac:work-categories:${user}`;
const assignmentsKey = (user: string) => `pac:thread-projects:${user}`;
/** What this device and the computer last agreed on. */
const savedKey = (user: string, environmentId: string) =>
  "pac:layout-sync:" + JSON.stringify([user, environmentId]);

export const layoutStorageKeys = (user: string) => [
  orderKey(user),
  categoriesKey(user),
  assignmentsKey(user),
];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function readTrees(user: string, environmentId: string) {
  const prefix = workspaceTreeKey("");
  const trees: Record<string, WorkspaceTreeLayout> = {};
  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i);
    if (!key?.startsWith(prefix)) continue;
    let id: unknown;
    try {
      id = JSON.parse(key.slice(prefix.length));
    } catch {
      continue;
    }
    if (!Array.isArray(id) || id[0] !== user || id[1] !== environmentId) continue;
    if (typeof id[2] === "string")
      trees[id[2]] = readLocalStorageValue(key, initialLayout, TreeLayout);
  }
  return trees;
}

export function readLocalLayout(user: string, environmentId: string): LocalLayout {
  return {
    order: [
      ...new Set([
        ...readLocalStorageValue(orderKey(user), [], ProjectOrder),
        ...readLocalStorageValue(legacyOrderKey(user), [], ProjectOrder),
      ]),
    ],
    categories: readLocalStorageValue(categoriesKey(user), [], WorkCategoryList),
    assignments: readLocalStorageValue(assignmentsKey(user), {}, ProjectAssignments),
    trees: readTrees(user, environmentId),
  };
}

function writeLocalLayout(
  user: string,
  environmentId: string,
  now: LocalLayout,
  next: LocalLayout,
) {
  if (!same(now.order, next.order))
    writeLocalStorageValue(orderKey(user), next.order, [], ProjectOrder);
  if (!same(now.categories, next.categories))
    writeLocalStorageValue(categoriesKey(user), next.categories, [], WorkCategoryList);
  if (!same(now.assignments, next.assignments))
    writeLocalStorageValue(assignmentsKey(user), next.assignments, {}, ProjectAssignments);
  for (const id of new Set([...Object.keys(now.trees), ...Object.keys(next.trees)])) {
    const tree = next.trees[id] ?? initialLayout;
    if (same(now.trees[id], tree)) continue;
    const key = workspaceTreeKey(workspaceTreeId(user, environmentId, id));
    writeLocalStorageValue(key, tree, initialLayout, TreeLayout);
  }
}

interface Saved {
  readonly revision: string | null;
  readonly layout: WorkspaceLayout;
}

function readSaved(key: string): Saved | null {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? "null") as Saved | null;
  } catch {
    return null;
  }
}

/**
 * Brings this device and one computer to the same layout. Local storage stays the copy the UI
 * reads, so the list works offline and edits made there go out on the next run.
 */
export async function syncWorkspaceLayout(
  api: Pick<PacApi, "get" | "put">,
  user: string,
  environmentId: string,
): Promise<void> {
  const key = savedKey(user, environmentId);
  const query = { user };
  for (let attempt = 0; attempt < 3; attempt++) {
    const remote = await api.get<WorkspaceLayoutState>(WORKSPACE_LAYOUT.layout, { query });
    // Read after the request: the person may have moved something while it was in flight.
    const saved = readSaved(key);
    const local = readLocalLayout(user, environmentId);
    const mine = layoutFor(environmentId, local);
    const next = !remote.layout
      ? mine
      : !saved
        ? joinLayouts(mine, remote.layout)
        : saved.revision === remote.revision
          ? mine
          : mergeLayouts(saved.layout, mine, remote.layout);
    if (!same(mine, next)) {
      writeLocalLayout(user, environmentId, local, withLayout(environmentId, local, next));
      // A full or blocked storage keeps the old layout. Never mistake that for an edit.
      if (!same(layoutFor(environmentId, readLocalLayout(user, environmentId)), next)) return;
    }
    if (remote.layout)
      window.localStorage.setItem(
        key,
        JSON.stringify({ ...remote } satisfies WorkspaceLayoutState),
      );
    if (same(next, remote.layout)) return;
    try {
      const body: WorkspaceLayoutUpdate = { baseRevision: remote.revision, layout: next };
      const written = await api.put<WorkspaceLayoutState>(WORKSPACE_LAYOUT.layout, body, { query });
      window.localStorage.setItem(key, JSON.stringify(written));
      return;
    } catch (error) {
      if (!isPacApiError(error) || error.status !== 409) throw error;
    }
  }
}
