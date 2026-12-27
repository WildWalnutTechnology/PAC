import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useRef } from "react";
import { toastManager } from "~/components/ui/toast";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useScratchProject } from "~/hooks/useScratchProject";
import { readProjects, useServerConfigs } from "~/state/entities";
import { useChatNavigation } from "../shell/chatNavigation";
import { trackDraftOpening } from "../workspace/draftOpening";
import { readWorkLanding } from "../workspace/workLanding";
import { matchesPacWorkspace } from "../workspaceScope";
import { PHONE_LIBRARY_EVENT, requestPhoneLibrary } from "./navigation";

/** Start a fresh draft. An empty one can be reused, a populated one stays in the drawer. */
export function usePhoneCompose(computer: EnvironmentId) {
  const gt = useGT();
  const router = useRouter();
  const scratch = useScratchProject();
  const create = useNewThreadHandler();
  const paths = useChatNavigation();
  const configs = useServerConfigs();
  const pending = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an outstanding scratch lookup must yield to a newer destination, including a drawer opening without a route change.
  useEffect(() => {
    const cancel = () => {
      pending.current++;
    };
    const unsubscribe = router.subscribe("onBeforeNavigate", cancel);
    window.addEventListener(PHONE_LIBRARY_EVENT, cancel);
    return () => {
      cancel();
      unsubscribe();
      window.removeEventListener(PHONE_LIBRARY_EVENT, cancel);
    };
  }, [router]);
  return (section: "chats" | "work") => {
    const request = ++pending.current;
    const current = () => request === pending.current && matchesPacWorkspace(computer);
    const start = async () => {
      if (!current()) return;
      const scratchRoot = scratch.scratchWorkspaceRootFor(computer);
      const project =
        section === "work"
          ? readWorkLanding(computer, configs, paths.work).project
          : (readProjects().find(
              (item) =>
                item.environmentId === computer &&
                !item.archivedAt &&
                isScratchProject(item, scratchRoot),
            ) ?? (scratchRoot ? await scratch.openScratchProject(computer) : null));
      if (!current()) return;
      if (!project) {
        if (section === "work") requestPhoneLibrary("work");
        else if (!scratchRoot)
          toastManager.add({ type: "error", title: gt`Could not start without a project` });
        return;
      }
      await create(scopeProjectRef(computer, project.id));
    };
    void trackDraftOpening(start).catch((error: unknown) => {
      if (current())
        toastManager.add({
          type: "error",
          title: gt`An error occurred.`,
          description: error instanceof Error ? error.message : String(error),
        });
    });
  };
}
