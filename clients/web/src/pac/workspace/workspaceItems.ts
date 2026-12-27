import type { ScopedThreadRef } from "@t3tools/contracts";
import type { SpaceLiveContext } from "@t3tools/pac-contracts";
import { isObject } from "effect/Predicate";
import { useComposerDraftStore } from "~/composerDraftStore";
import { readThreadShell } from "~/state/entities";
import { pacCache, pacCacheKey, usePacCached } from "../cache/pacCache";
import { projectItem, type ProjectItem } from "./projectItems.logic";

const itemKey = (environmentId: string, projectId: string) =>
  pacCacheKey(environmentId, "workspace-items:" + projectId);

function readItems(value: unknown): ProjectItem[] {
  if (!Array.isArray(value)) return [];
  const items: ProjectItem[] = [];
  for (const row of value.slice(0, 100)) {
    if (!isObject(row)) continue;
    const item = projectItem(
      row.appId,
      row.target,
      row.title,
      typeof row.threadId === "string" ? row.threadId : undefined,
      typeof row.date === "string" && Number.isFinite(Date.parse(row.date)) ? row.date : undefined,
    );
    if (item) items.push(item);
  }
  return items;
}

// A user can open an app document manually without a tool call or chat link.
// Keep only the object reference from the visible, thread-bound app tab. Never
// store its URL, selection, document body, access ticket or page contents.
export function rememberWorkspaceItem(
  ref: ScopedThreadRef,
  context: Omit<SpaceLiveContext, "updatedAt">,
) {
  if (!context.target) return;
  const thread = readThreadShell(ref);
  const project = thread ?? useComposerDraftStore.getState().getDraftSessionByRef(ref);
  if (!project || project.environmentId !== ref.environmentId) return;
  const item = projectItem(
    context.appId,
    context.target,
    context.title,
    thread?.id,
    new Date().toISOString(),
  );
  if (!item) return;
  const key = itemKey(ref.environmentId, project.projectId);
  const items = readItems(pacCache.read(key)?.data);
  const previous = items.find(
    (entry) => entry.appId === item.appId && entry.target === item.target,
  );
  if (previous && !item.title && previous.title) item.title = previous.title;
  if (
    previous &&
    previous === items[0] &&
    previous.title === item.title &&
    previous.threadId === item.threadId
  )
    return;
  pacCache.write(key, [item, ...items.filter((entry) => entry !== previous)].slice(0, 100));
}

export function useWorkspaceItems(environmentId: string, projectId: string | null) {
  const items = usePacCached<unknown>(projectId ? itemKey(environmentId, projectId) : null);
  return readItems(items?.data);
}
