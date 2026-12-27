import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";

import { isWebUrl, resolveBrowserLinkTargetPreference } from "~/browser/browserLinkTarget";
import {
  type OpenPreviewMutation,
  openUrlInPreview,
  previewUnavailableError,
} from "~/browser/openFileInPreview";
import { isPreviewAvailableFor } from "~/browser/previewRuntime";
import { recordVisitForThread } from "~/browserHistoryStore";
import { pacDevRuntime } from "~/pac/workspace/chatLinks"; // PAC: terminal links to development servers.
import { openPreviewSession } from "./openPreviewSession";

const terminalLinkErrorContext = {
  environmentId: Schema.String,
  threadId: Schema.String,
  targetOrigin: Schema.String,
  cause: Schema.Defect(),
};

export class TerminalLinkPreviewOpenError extends Schema.TaggedError<TerminalLinkPreviewOpenError>()(
  "TerminalLinkPreviewOpenError",
  terminalLinkErrorContext,
) {
  override get message(): string {
    return `Failed to open terminal link ${this.targetOrigin} in preview for thread ${this.threadId}.`;
  }
}

// PAC: desktop terminals share a shell session but show links in the current host.
export interface TerminalDevPreview {
  readonly threadId: ThreadId;
  readonly reveal?: () => void | Promise<void>;
}

interface OpenTerminalLinkInPreviewInput<E> {
  readonly url: string;
  readonly threadRef: ScopedThreadRef;
  readonly openPreview: OpenPreviewMutation<E>;
  readonly fallbackToBrowser: () => void;
  readonly forceBrowser: boolean;
  readonly canOperatePreview: boolean;
  readonly devPreview?: TerminalDevPreview | undefined;
}

export async function openTerminalLinkInPreview<E>(
  input: OpenTerminalLinkInPreviewInput<E>,
): Promise<void> {
  const devServer = !!pacDevRuntime(input.url);
  const supportsPreview =
    !input.forceBrowser &&
    input.canOperatePreview &&
    isWebUrl(input.url) &&
    isPreviewAvailableFor(input.threadRef.environmentId) &&
    input.threadRef.threadId.length > 0 &&
    (devServer || (await resolveBrowserLinkTargetPreference()) === "app");

  if (!supportsPreview) {
    if (devServer && !input.forceBrowser) throw await previewUnavailableError();
    input.fallbackToBrowser();
    return;
  }

  const errorContext = {
    environmentId: input.threadRef.environmentId,
    threadId: input.threadRef.threadId,
    targetOrigin: new URL(input.url).origin,
  };

  const target = devServer ? input.devPreview : undefined;
  const threadRef = target ? { ...input.threadRef, threadId: target.threadId } : input.threadRef;
  const result = target?.reveal
    ? await openPreviewSession({ ...input, threadRef })
    : await openUrlInPreview({ ...input, threadRef });
  if (result._tag === "Failure") {
    if (isAtomCommandInterrupted(result)) {
      return;
    }
    if (devServer) throw squashAtomCommandFailure(result);
    console.error(
      new TerminalLinkPreviewOpenError({
        ...errorContext,
        cause: result.cause,
      }),
    );
    input.fallbackToBrowser();
    return;
  }
  await target?.reveal?.();
  recordVisitForThread(threadRef, input.url);
}
