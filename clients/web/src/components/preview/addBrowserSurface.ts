import {
  mapAtomCommandResult,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  ThreadId,
  type PreviewRuntime,
  type PreviewSessionSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";

import type { BrowserOpenError, OpenPreviewMutation } from "~/browser/openFileInPreview";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

import { openPreviewSession } from "./openPreviewSession";

export async function addBrowserSurface<E>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly openPreview: OpenPreviewMutation<E>;
  readonly url?: string | undefined;
  readonly profileId?: string | undefined;
  /** Overrides where the browser runs; absent keeps the default for this client. */
  readonly runtime?: PreviewRuntime | undefined;
  readonly duplicateFrom?: PreviewSessionSnapshot;
}): Promise<AtomCommandResult<void, E | BrowserOpenError>> {
  const source = input.duplicateFrom;
  // PAC: duplicate on the source thread, even when its parent shows the tab.
  const ref = source
    ? scopeThreadRef(input.threadRef.environmentId, ThreadId.make(source.threadId))
    : input.threadRef;
  const result = await openPreviewSession({
    openPreview: input.openPreview,
    threadRef: ref,
    ...(input.url === undefined ? {} : { url: input.url }),
    ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
    ...(input.runtime === undefined ? {} : { runtime: input.runtime }),
    ...(source === undefined
      ? {}
      : {
          ...(source.navStatus._tag === "Idle" ? {} : { url: source.navStatus.url }),
          ...(source.profileId === undefined ? {} : { profileId: source.profileId }),
          ...(source.viewport === undefined ? {} : { viewport: source.viewport }),
          ...(source.zoomFactor === undefined ? {} : { zoomFactor: source.zoomFactor }),
          ...(source.colorScheme === undefined ? {} : { colorScheme: source.colorScheme }),
          ...(source.pacDevBrowser
            ? { runtime: "server" as const, pacDevBrowser: true }
            : { runtime: source.runtime ?? "desktop" }),
        }),
  });
  return mapAtomCommandResult(result, (snapshot) => {
    useRightPanelStore
      .getState()
      .openBrowser(ref, snapshot.tabId, source ? input.threadRef : undefined);
    if (source) {
      const panels = useRightPanelStore.getState();
      const { surfaces } = selectThreadRightPanelState(panels.byThreadKey, input.threadRef);
      const owner = ref.threadId === input.threadRef.threadId ? undefined : ref.threadId;
      const sourceIndex = surfaces.findIndex(
        (surface) =>
          surface.kind === "preview" &&
          surface.sourceThreadId === owner &&
          surface.resourceId === source.tabId,
      );
      const duplicate = surfaces.find(
        (surface) =>
          surface.kind === "preview" &&
          surface.sourceThreadId === owner &&
          surface.resourceId === snapshot.tabId,
      );
      if (sourceIndex >= 0 && duplicate) {
        panels.moveSurface(input.threadRef, duplicate.id, sourceIndex + 1);
      }
    }
  });
}
