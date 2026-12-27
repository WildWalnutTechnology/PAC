import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import type { SearchMiddleware } from "@tanstack/react-router";
import type { ClosedViewEntry } from "~/closedViewStore";
import { isPacProduct, isPacWeb } from "../product";
import { readPacWorkspaceId, usePacWorkspaceId } from "../workspaceScope";

// The page effects use the ref itself as a dependency. Reuse one per page and computer.
const pageRefs = new Map<string, ScopedThreadRef>();

/** Keep the page sentinel (and its non-persistent suffix), but give each computer its own tabs. */
export function pagePanelRef(page: ScopedThreadRef, id: EnvironmentId | null): ScopedThreadRef {
  if (id === null || !isPacProduct()) return page;
  const key = `${id}:${page.threadId}`;
  const existing = pageRefs.get(key);
  if (existing) return existing;
  const ref = scopeThreadRef(page.environmentId, ThreadId.make(key));
  pageRefs.set(key, ref);
  return ref;
}

export function usePagePanelRef(page: ScopedThreadRef) {
  return pagePanelRef(page, usePacWorkspaceId());
}

export function isPagePanel(ref: ScopedThreadRef, page: ScopedThreadRef): boolean {
  return (
    ref.environmentId === page.environmentId &&
    (ref.threadId === page.threadId ||
      (isPacProduct() && ref.threadId.endsWith(`:${page.threadId}`)))
  );
}

/** The ACO browser client has a single computer per origin. Desktop shares storage across them. */
export function pagePreferenceKey(key: string): string {
  if (!isPacProduct()) return key;
  return `${key}:pac:${isPacWeb() ? "web" : readPacWorkspaceId(null)}`;
}

/** Folders, Space links and list filters can all lack an explicit computer. Keep their history scoped. */
export function scopeListSearch<T extends object>({
  search,
  next,
}: Parameters<SearchMiddleware<T>>[0]) {
  const result = next(search);
  const id = readPacWorkspaceId(null);
  return id === null || "pacWorkspace" in result ? result : { ...result, pacWorkspace: id };
}

/** Skip foreign history without consuming it, including entries from before panels were scoped. */
export function workspaceClosedView(
  entry: ClosedViewEntry,
  id: EnvironmentId | null,
  pages: readonly ScopedThreadRef[],
): ClosedViewEntry | null {
  if (id === null) return entry;
  const surface = entry.kind === "panel-tab" ? entry.surface : null;
  if (surface?.kind === "workflow-run") return surface.environmentId === id ? entry : null;
  const source =
    surface?.kind === "pull-request" || surface?.kind === "issue"
      ? surface.environmentId
      : undefined;
  if (source !== undefined && source !== id) return null;
  const page = pages.find((candidate) => isPagePanel(entry.threadRef, candidate));
  if (!page) return entry.threadRef.environmentId === id ? entry : null;
  const scoped = pagePanelRef(page, id);
  if (entry.threadRef.threadId === scoped.threadId) return entry;
  return entry.threadRef.threadId === page.threadId && source === id
    ? { ...entry, threadRef: scoped }
    : null;
}
