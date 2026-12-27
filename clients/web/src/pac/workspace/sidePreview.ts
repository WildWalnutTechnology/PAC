import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import type { RightPanelSurface, ThreadRightPanelState } from "~/rightPanelStore";

export type BrowserSurface =
  | { id: `browser:${string}`; kind: "preview"; resourceId: string; sourceThreadId?: never }
  | { id: "browser:new"; kind: "preview"; resourceId: null; sourceThreadId?: never }
  | { id: `side-browser:${string}`; kind: "preview"; resourceId: string; sourceThreadId: ThreadId };

export function browserSurface(tabId: string | null, sourceThreadId?: ThreadId): BrowserSurface {
  if (tabId && sourceThreadId) {
    return {
      id: `side-browser:${encodeURIComponent(sourceThreadId)}:${tabId}`,
      kind: "preview",
      resourceId: tabId,
      sourceThreadId,
    };
  }
  return tabId
    ? { id: `browser:${tabId}`, kind: "preview", resourceId: tabId }
    : { id: "browser:new", kind: "preview", resourceId: null };
}

export function previewSourceRef(panel: ScopedThreadRef, surface: BrowserSurface): ScopedThreadRef {
  return surface.sourceThreadId
    ? scopeThreadRef(panel.environmentId, surface.sourceThreadId)
    : panel;
}

export const panelPreviewKey = (surface: BrowserSurface) =>
  surface.sourceThreadId ? surface.id : surface.resourceId;

// The side chat unmounts as soon as its browser is selected. Only preview routing
// lives as long as the parent's tabs, independent of the active pane's other actions.
const previewHosts = new Map<string, ScopedThreadRef>();

export function hostSidePreview(source: ScopedThreadRef, panel: ScopedThreadRef) {
  const key = scopedThreadKey(source);
  previewHosts.set(key, panel);
  return () => {
    if (previewHosts.get(key) === panel) previewHosts.delete(key);
  };
}

export function sidePreviewHost(source: ScopedThreadRef) {
  return previewHosts.get(scopedThreadKey(source));
}

export function sidePreviewThreadIds(surfaces: readonly RightPanelSurface[]) {
  const ids = new Set<ThreadId>();
  for (const surface of surfaces) {
    if (surface.kind === "thread") ids.add(surface.threadId);
    if (surface.kind === "preview" && surface.sourceThreadId) ids.add(surface.sourceThreadId);
  }
  return [...ids];
}

// A server close can arrive while another conversation is on screen.
export function panelsShowingSidePreview(
  panels: Record<string, ThreadRightPanelState>,
  source: ScopedThreadRef,
) {
  const hosts: ScopedThreadRef[] = [];
  for (const [key, panel] of Object.entries(panels)) {
    if (
      !panel.surfaces.some(
        (surface) => surface.kind === "preview" && surface.sourceThreadId === source.threadId,
      )
    )
      continue;
    const host = parseScopedThreadKey(key);
    if (host?.environmentId === source.environmentId) hosts.push(host);
  }
  return hosts;
}
