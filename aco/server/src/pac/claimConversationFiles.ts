import type { OrchestrationV2Command, ThreadId } from "@t3tools/contracts";
import { remapComposerContextAttachments } from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as AttachmentClaims from "../orchestration-v2/AttachmentClaims.ts";

type History = NonNullable<
  Extract<OrchestrationV2Command, { type: "thread.create" }>["pacHistory"]
>;
export const claimConversationFiles = Effect.fn("PAC.claimConversationFiles")(function* (
  threadId: ThreadId,
  messages: History,
) {
  const paths: string[] = [];
  const history = yield* Effect.forEach(messages, (message) =>
    Effect.gen(function* () {
      const before = message.attachments ?? [];
      if (before.some((attachment) => !AttachmentClaims.attachmentIsPendingUpload(attachment))) {
        return yield* new AttachmentClaims.AttachmentClaimError({
          message: "Transferred files require a fresh upload.",
        });
      }
      const claimed = yield* AttachmentClaims.claimPendingAttachments({
        threadId,
        attachments: before,
      });
      paths.push(...claimed.claimedPaths);
      return {
        ...message,
        attachments: claimed.attachments,
        context: remapComposerContextAttachments(message.context, before, claimed.attachments),
      };
    }),
  ).pipe(Effect.onError(() => AttachmentClaims.releaseClaimedAttachments(paths)));
  return { paths, history };
});
