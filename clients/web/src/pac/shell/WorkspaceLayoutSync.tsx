import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect } from "react";
import { subscribeLocalStorageKey } from "~/hooks/useLocalStorage";
import { isPacApiError } from "../api";
import { useSpaceProjects } from "../space/projectSpace";
import { usePacApiFor } from "../usePacApi";
import { projectTreeKey } from "./useWorkspaceTrees";
import { layoutStorageKeys, syncWorkspaceLayout } from "./workspaceLayoutSync";
import { usePacWorkspaceSidebarStore } from "./workspaceSidebarStore";

const POLL_MS = 20_000;
const EDIT_DELAY_MS = 500;

/** Keeps the workspace arrangement of the open computer the same on every device. */
export function WorkspaceLayoutSync({ environmentId }: { environmentId: EnvironmentId }) {
  const api = usePacApiFor(environmentId);
  const user = usePacWorkspaceSidebarStore((state) => state.userKey);
  const treeKeys = useSpaceProjects()
    .filter((project) => project.environmentId === environmentId)
    .map((project) => projectTreeKey(user, project));
  const keys = JSON.stringify([...layoutStorageKeys(user), ...treeKeys]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow edits from this device and from others while the App is visible.
  useEffect(() => {
    if (!api) return;
    let stopped = false;
    let running = false;
    let again = false;
    let edit: number | undefined;
    const run = async () => {
      if (stopped || document.hidden) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        await syncWorkspaceLayout(api, user, environmentId);
      } catch (error) {
        // An older ACO has no shared layout, and a read-only session cannot save one.
        // Anything else is retried on the next poll.
        if (isPacApiError(error) && (error.status === 404 || error.status === 403)) stopped = true;
      } finally {
        running = false;
      }
      if (again) {
        again = false;
        void run();
      }
    };
    const refresh = () => void run();
    const edited = () => {
      window.clearTimeout(edit);
      edit = window.setTimeout(refresh, EDIT_DELAY_MS);
    };
    refresh();
    const unsubscribe = (JSON.parse(keys) as string[]).map((key) =>
      subscribeLocalStorageKey(key, edited),
    );
    const poll = window.setInterval(refresh, POLL_MS);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stopped = true;
      window.clearTimeout(edit);
      window.clearInterval(poll);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      for (const stop of unsubscribe) stop();
    };
  }, [api, user, environmentId, keys]);
  return null;
}
