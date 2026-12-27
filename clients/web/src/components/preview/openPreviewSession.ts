import type {
  EnvironmentId,
  PreviewAppearancePreference,
  PreviewOpenInput,
  PreviewRuntime,
  PreviewSessionSnapshot,
  PreviewViewportSetting,
  PreviewZoomFactor,
  ScopedThreadRef,
} from "@t3tools/contracts";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import {
  type BrowserOpenError,
  isBrowserOpenError,
  preparePreviewOpen,
} from "~/browser/openFileInPreview";
import { applyPreviewServerSnapshot, rememberPreviewUrl } from "~/previewStateStore";

interface OpenPreviewSessionInput<E> {
  openPreview: (input: {
    readonly environmentId: EnvironmentId;
    readonly input: PreviewOpenInput;
  }) => Promise<AtomCommandResult<PreviewSessionSnapshot, E>>;
  threadRef: ScopedThreadRef;
  url?: string;
  viewport?: PreviewViewportSetting;
  profileId?: string;
  zoomFactor?: PreviewZoomFactor;
  colorScheme?: PreviewAppearancePreference;
  runtime?: PreviewRuntime;
  pacDevBrowser?: boolean; // PAC: a dev session can have redirected to an external login.
}

export async function openPreviewSession<E>(
  input: OpenPreviewSessionInput<E>,
): Promise<AtomCommandResult<PreviewSessionSnapshot, E | BrowserOpenError>> {
  // PAC: use the same settings and runtime policy as chat and terminal links.
  const prepared = await preparePreviewOpen(
    input.threadRef.environmentId,
    input.url,
    input.runtime,
    input.pacDevBrowser,
  );
  if (isBrowserOpenError(prepared)) return AsyncResult.failure(Cause.fail(prepared));
  const { defaults, runtime } = prepared;
  const result = await input.openPreview({
    environmentId: input.threadRef.environmentId,
    input: {
      threadId: input.threadRef.threadId,
      ...(input.url === undefined ? {} : { url: input.url }),
      viewport: input.viewport ?? defaults.viewport,
      profileId: input.profileId ?? defaults.profileId,
      ...(runtime === undefined || runtime === "desktop"
        ? {}
        : {
            runtime,
            ...(input.pacDevBrowser ? { pacDevBrowser: true as const } : {}),
            zoomFactor: input.zoomFactor ?? defaults.zoomFactor,
            colorScheme: input.colorScheme ?? defaults.appearance,
          }),
    },
  });
  if (result._tag === "Failure") {
    return result;
  }
  const snapshot = result.value;
  applyPreviewServerSnapshot(input.threadRef, snapshot);
  if (input.url !== undefined) {
    rememberPreviewUrl(
      input.threadRef,
      snapshot.navStatus._tag === "Idle" ? input.url : snapshot.navStatus.url,
    );
  }
  return result;
}
