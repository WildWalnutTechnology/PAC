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
  rekeyWorkspace,
  workspaceScope,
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
    const shared = next.trees[id] ?? initialLayout;
    // Session positions from older phone builds belong to this device only.
    const sessions = now.trees[id]?.order.filter((item) => item.startsWith("session:")) ?? [];
    const tree = sessions.length ? { ...shared, order: [...shared.order, ...sessions] } : shared;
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
  lease?: { readonly signal: AbortSignal; readonly active: () => boolean },
): Promise<void | "unsupported"> {
  const key = savedKey(user, environmentId);
  const query = { user };
  const options = lease ? { query, signal: lease.signal } : { query };
  for (let attempt = 0; attempt < 3; attempt++) {
    if (lease && !lease.active()) return;
    let remote: WorkspaceLayoutState;
    try {
      remote = await api.get<WorkspaceLayoutState>(WORKSPACE_LAYOUT.layout, options);
    } catch (error) {
      // Only a missing GET route permits the phone to use the older store.
      if (
        lease &&
        isPacApiError(error) &&
        error.status === 404 &&
        error.code === "not_found" &&
        error.originalMessage === "No PAC route " + WORKSPACE_LAYOUT.layout + "."
      )
        return "unsupported";
      throw error;
    }
    if (lease && !lease.active()) return;
    if (
      !(remote.layout === null && remote.revision === null) &&
      !(remote.layout && typeof remote.revision === "string" && remote.revision)
    )
      throw new Error("Invalid workspace layout response");
    const scope = remote.layout ? (workspaceScope(remote.layout) ?? environmentId) : environmentId;
    const shared = remote.layout && rekeyWorkspace(remote.layout, scope, environmentId);
    // Read after the request: the person may have moved something while it was in flight.
    const saved = readSaved(key);
    const local = readLocalLayout(user, environmentId);
    const mine = layoutFor(environmentId, local);
    const next = !shared
      ? mine
      : !saved
        ? joinLayouts(mine, shared)
        : saved.revision === remote.revision
          ? mine
          : mergeLayouts(saved.layout, mine, shared);
    if (!same(mine, next)) {
      writeLocalLayout(user, environmentId, local, withLayout(environmentId, local, next));
      // A full or blocked storage keeps the old layout. Never mistake that for an edit.
      if (!same(layoutFor(environmentId, readLocalLayout(user, environmentId)), next)) return;
    }
    if (shared)
      window.localStorage.setItem(
        key,
        JSON.stringify({
          revision: remote.revision,
          layout: shared,
        } satisfies WorkspaceLayoutState),
      );
    if (same(next, shared)) return;
    try {
      const body: WorkspaceLayoutUpdate = {
        baseRevision: remote.revision,
        layout: rekeyWorkspace(next, environmentId, scope),
      };
      const written = await api.put<WorkspaceLayoutState>(WORKSPACE_LAYOUT.layout, body, options);
      if (lease && !lease.active()) return;
      window.localStorage.setItem(
        key,
        JSON.stringify({ revision: written.revision, layout: next }),
      );
      return;
    } catch (error) {
      if (!isPacApiError(error) || error.status !== 409) throw error;
    }
  }
}
