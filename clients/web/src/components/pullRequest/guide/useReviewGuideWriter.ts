import type { EnvironmentId, PullRequestRef } from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { useMessages, msg } from "gt-react";
import { useState } from "react";

import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

// PAC: a delayed start failure must not follow the user to another workspace.
import { captureThreadWorkspace } from "~/pac/workspace/threadUndo";
import { addWorkspaceToast } from "~/pac/workspace/workspaceToast";
import { readableFailure } from "../pullRequestDetail.logic";
import { guideRunKey, useGuideRunStore } from "./guideRunStore";

export function useReviewGuideWriter({
  environmentId,
  reference,
  title,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  title: string | null;
}) {
  const m = useMessages();
  const query = useEnvironmentQuery(
    pullRequestEnvironment.reviewGuide({ environmentId, input: reference }),
  );
  const canWrite = useAtomValue(
    pullRequestEnvironment.generateReviewGuide.permissionAtom(environmentId),
  );
  const generate = useAtomCommand(pullRequestEnvironment.generateReviewGuide, {
    reportFailure: false,
  });
  const [starting, setStarting] = useState(false);
  const data = query.data;
  // A failed read keeps the last good answer, whose Running run can no longer be confirmed.
  const running = starting || (query.error === null && data?.run?._tag === "Running");

  // A run reported by the server is watched where its answer lands (state/pullRequests.ts).
  const write = async () => {
    if (running) return;
    const inWorkspace = captureThreadWorkspace();
    if (!inWorkspace({ environmentId })) return;
    setStarting(true);
    const watch = {
      environmentId,
      reference,
      title,
      previousGuideAt: data?.guide?.generatedAt ?? null,
      previousFailedAt: data?.run?._tag === "Failed" ? data.run.failedAt : null,
      since: Date.now(),
    };
    useGuideRunStore.getState().watch(watch);
    const result = await generate({ environmentId, input: reference });
    setStarting(false);
    if (result._tag === "Failure") {
      const key = guideRunKey(environmentId, reference);
      const store = useGuideRunStore.getState();
      const current = inWorkspace({ environmentId });
      if (current || store.watches[key] === watch) store.settle(key);
      if (!current) return;
      addWorkspaceToast({
        type: "error",
        title: m(msg("Could not start a review guide")),
        description: readableFailure(
          squashAtomCommandFailure(result),
          m(msg("Check the review guide model in Settings → Source control & issues.")),
        ),
      });
    }
  };

  return { query, data, running, canWrite, write };
}
