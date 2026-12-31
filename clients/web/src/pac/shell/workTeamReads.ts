import { SPACE } from "@t3tools/pac-contracts";
import type { PacApi } from "../api";
import { currentPacApi, PAC_NAVIGATION_REUSE_MS, prefetchPacRead } from "../cache/pacCache";
import { createTeamQueue } from "./workTeamQueue";

function whenIdle(run: () => void) {
  let cancel: (() => void) | undefined;
  const schedule = () => {
    cancel?.();
    cancel = undefined;
    if (document.hidden) return;
    const start = () => {
      document.removeEventListener("visibilitychange", schedule);
      run();
    };
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(start, { timeout: 900 });
      cancel = () => window.cancelIdleCallback(handle);
    } else {
      const handle = window.setTimeout(start, 60);
      cancel = () => window.clearTimeout(handle);
    }
  };
  document.addEventListener("visibilitychange", schedule);
  schedule();
  return () => {
    cancel?.();
    document.removeEventListener("visibilitychange", schedule);
  };
}

const queues = new WeakMap<PacApi, ReturnType<typeof createTeamQueue>>();

export function workTeamReads(api: PacApi, scope: string) {
  let queue = queues.get(api);
  if (!queue) {
    queue = createTeamQueue(async (id) => {
      if (currentPacApi(api) !== api) return;
      await prefetchPacRead(
        api,
        scope,
        SPACE.collaboration(id),
        {},
        {
          persist: false,
          clearOnError: true,
          reuseMs: PAC_NAVIGATION_REUSE_MS,
        },
      );
    }, whenIdle);
    queues.set(api, queue);
  }
  return queue;
}
