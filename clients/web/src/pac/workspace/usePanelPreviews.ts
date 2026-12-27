import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { previewStateAtom } from "~/previewStateStore";
import type { RightPanelSurface } from "~/rightPanelStore";
import { previewSourceRef } from "./sidePreview";

// Only subscribe to threads with a tab in this panel. A hosted tab's display key
// is scoped to its source, but the desktop bridge still uses the original tab id.
const panelPreviews = Atom.family((panel: ScopedThreadRef) =>
  Atom.family((surfaces: readonly RightPanelSurface[]) =>
    Atom.make((get) => {
      const own = get(previewStateAtom(scopedThreadKey(panel)));
      const sessions = { ...own.sessions };
      const desktopByTabId = { ...own.desktopByTabId };
      const runtimeIds = new Map<string, string>();
      for (const surface of surfaces) {
        if (surface.kind !== "preview" || !surface.sourceThreadId) continue;
        const ref = previewSourceRef(panel, surface);
        const state = get(previewStateAtom(scopedThreadKey(ref)));
        const session = state.sessions[surface.resourceId];
        const desktop = state.desktopByTabId[surface.resourceId];
        if (session) sessions[surface.id] = session;
        if (desktop) desktopByTabId[surface.id] = desktop;
        runtimeIds.set(surface.id, previewRuntimeTabId(ref, state.serverEpoch, surface.resourceId));
      }
      return {
        sessions,
        desktopByTabId,
        runtimeTabId: (key: string) =>
          runtimeIds.get(key) ?? previewRuntimeTabId(panel, own.serverEpoch, key),
      };
    }),
  ),
);

export function usePanelPreviews(panel: ScopedThreadRef, surfaces: readonly RightPanelSurface[]) {
  return useAtomValue(panelPreviews(panel)(surfaces));
}
