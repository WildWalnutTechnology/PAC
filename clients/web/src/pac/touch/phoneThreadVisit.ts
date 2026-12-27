import type { AnyRouter } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentShell } from "~/state/shell";
import { environmentThreadShells } from "~/state/threads";
import {
  buildThreadRouteParams,
  isThreadRoutePathname,
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteTarget,
} from "~/threadRoutes";
import { readPacSnapshot, subscribePacSnapshot } from "../account/pacAccountState";
import { pacPagePath } from "../pages.logic";
import { mountLiveThread } from "../workspace/workLanding";
import { subscribePacWorkspaceChange } from "../workspaceScope";
import { touchSectionPath } from "./navigation";
import { duoLayout } from "./duoLayout";

const RETURN_WINDOW_MS = 12_000;
const returnPaths = new Set([
  pacPagePath("desktop"),
  touchSectionPath("chats"),
  touchSectionPath("work"),
]);
type Prepare = (ref: ScopedThreadRef) => Promise<boolean> | undefined;
const readers = new WeakMap<AnyRouter, Prepare>();

export async function navigateToThread(router: AnyRouter, threadRef: ScopedThreadRef) {
  const pending = readers.get(router)?.(threadRef);
  if (pending && !(await pending)) return;
  return router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(threadRef),
  });
}

/** Only the tapped conversation gets a reader. Keep it through a quick trip to
 * the list or home without keeping the UI or its read receipts mounted. */
export function trackPhoneThreadVisit(router: AnyRouter) {
  if (window.__pacFormFactor !== "phone") return;
  let visit: { ref: ScopedThreadRef; dispose: () => void } | null = null;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  function release() {
    clearTimeout(expiry);
    expiry = undefined;
    const previous = visit;
    visit = null;
    previous?.dispose();
  }

  readers.set(router, (ref) => {
    const source = router.latestLocation;
    if (document.visibilityState !== "visible") return;
    // The Duo list stays interactive alongside a thread or a new draft.
    // In that case the URL belongs to the detail, not to the library.
    if (!returnPaths.has(source.pathname)) {
      const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
      if (!target || !duoLayout(window.__pacWindowLayout)?.split) return;
      if (isThreadRoutePathname(source.pathname, ref)) return;
    }
    if (visit?.ref.environmentId === ref.environmentId && visit.ref.threadId === ref.threadId)
      return;
    release();
    const shell = environmentThreadShells.quietThreadShellAtom(ref);
    const thread = appAtomRegistry.get(shell);
    if (!thread || thread.archivedAt !== null) return;
    const unmount = mountLiveThread(ref);
    if (!unmount) return;
    const stopStatus = appAtomRegistry.subscribe(
      environmentShell.statusAtom(ref.environmentId),
      (status) => {
        if (!isThreadRouteSnapshotAuthoritative(status)) release();
      },
    );
    const stopThread = appAtomRegistry.subscribe(shell, (next) => {
      if (!next || next.archivedAt !== null) release();
    });
    const account = readPacSnapshot()?.account.user?.email;
    const stopAccount = subscribePacSnapshot(() => {
      const next = readPacSnapshot()?.account;
      if (next?.status !== "signed-in" || (account && next.user?.email !== account)) release();
    });
    const current = {
      ref,
      dispose: () => {
        stopStatus();
        stopThread();
        stopAccount();
        unmount();
      },
    };
    visit = current;
    // A cancelled navigation must also expire. Effect starts the RPC across several
    // tasks. Give it less than one 60 Hz frame before the synchronous editor render.
    expiry = setTimeout(release, RETURN_WINDOW_MS);
    return new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(visit === current && router.latestLocation === source), 12);
    });
  });
  const unsubscribe = router.subscribe("onBeforeLoad", ({ pathChanged, toLocation }) => {
    if (!pathChanged || !visit) return;
    if (isThreadRoutePathname(toLocation.pathname, visit.ref)) {
      clearTimeout(expiry);
      expiry = undefined;
    } else if (returnPaths.has(toLocation.pathname)) {
      expiry ??= setTimeout(release, RETURN_WINDOW_MS);
    } else {
      release();
    }
  });
  const stopWorkspace = subscribePacWorkspaceChange(release);
  document.addEventListener("visibilitychange", release);
  window.addEventListener("pagehide", release);
  return () => {
    readers.delete(router);
    unsubscribe();
    stopWorkspace();
    document.removeEventListener("visibilitychange", release);
    window.removeEventListener("pagehide", release);
    release();
  };
}
