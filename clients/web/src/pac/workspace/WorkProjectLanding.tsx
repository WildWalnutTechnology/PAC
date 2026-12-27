import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useChatNavigation } from "../shell/chatNavigation";
import { Button } from "~/components/ui/button";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useEnvironmentShellHasSnapshot } from "~/state/shell";
import {
  useAllEnvironmentShellsBootstrapped,
  useDelegatedUnderParent,
  useProjects,
  useVisibleThreadShells,
  useServerConfigs,
} from "~/state/entities";
import { ChatLoadingLogo } from "../chat/ChatLoadingLogo";
import { usePacNewProjectDialog } from "../newProjectDialog";
import { isBotWorkPath, pacPageOfPath, WORK_TASKS_SUBPATH } from "../pages.logic";
import { usePacEnteredComputer } from "../usePacApi";
import { openWorkTarget, resolveWorkLanding } from "./workLanding";

/** Work opens a native project thread. A project without messages opens its own composer draft. */
export function WorkProjectLanding() {
  const gt = useGT();
  const router = useRouter();
  const newThread = useNewThreadHandler();
  const { computer } = usePacEnteredComputer();
  const environmentId = computer?.environmentId ?? null;
  const configs = useServerConfigs();
  const hasSnapshot = useEnvironmentShellHasSnapshot(environmentId);
  const ready = useAllEnvironmentShellsBootstrapped() || hasSnapshot;
  const saved = useChatNavigation().work;
  const draft = useComposerDraftStore((store) =>
    saved?.kind === "draft" ? store.getDraftSession(saved.draftId) : null,
  );
  const promoted = useComposerDraftStore((store) =>
    saved?.kind === "draft" ? store.getPromotedDraftRedirect(saved.draftId) : null,
  );
  const { project, target } = resolveWorkLanding({
    environmentId,
    configs,
    projects: useProjects(),
    threads: useVisibleThreadShells(),
    delegatedUnderParent: useDelegatedUnderParent(),
    saved,
    draft,
    promoted,
  });
  const [failed, setFailed] = useState(false);
  const opening = useRef(false);
  const stillOnWork = useEffectEvent(() => {
    const page = pacPageOfPath(router.latestLocation.pathname);
    return (
      page?.id === "bots" && page.subpath !== WORK_TASKS_SUBPATH && isBotWorkPath(page.subpath)
    );
  });
  const openTarget = useEffectEvent(() => {
    if (!project) return Promise.resolve(null);
    if (target) return openWorkTarget(router, target, true).then(() => true);
    return newThread(scopeProjectRef(project.environmentId, project.id), {
      replace: true,
      pacWorkEntry: true,
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- replace the entry route with the project's actual thread or draft URL.
  useEffect(() => {
    if (failed || !project || opening.current || !stillOnWork()) return;
    opening.current = true;
    void openTarget()
      .then(
        (result) => {
          if (!result && stillOnWork()) setFailed(true);
        },
        () => {
          if (stillOnWork()) setFailed(true);
        },
      )
      .finally(() => {
        opening.current = false;
      });
  }, [failed, project]);
  if (failed || (!project && ready)) {
    return (
      <main className="grid flex-1 place-content-center">
        <Button
          variant="outline"
          onClick={() =>
            failed ? setFailed(false) : usePacNewProjectDialog.getState().open({ workspace: true })
          }
        >
          {failed ? gt`Retry` : gt`New workspace`}
        </Button>
      </main>
    );
  }
  return <ChatLoadingLogo />;
}
