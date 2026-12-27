import type { AnyRouter } from "@tanstack/react-router";
import type { ThreadRouteTarget } from "~/threadRoutes";
import { pacPagePath } from "../pages.logic";
import { usePacComputer } from "../usePacApi";
import { usePacAccount } from "./accountBridge";
import type { SidebarHistory } from "./SidebarRows";

// A rail click supersedes older work immediately, even during the frame before
// the router starts navigating. Other windows have their own router and visits.
const railVisits = new WeakMap<AnyRouter, symbol>();

export function captureRailVisit(router: AnyRouter) {
  const visit = railVisits.get(router);
  return () => railVisits.get(router) === visit;
}

export function beginRailVisit(router: AnyRouter) {
  railVisits.set(router, Symbol());
  return captureRailVisit(router);
}

interface SectionPaths {
  readonly scope: string;
  readonly sidebars: SidebarHistory;
  plain: string;
  /**
   * Always the Bot page itself. A Bot link is a one-time destination, and returning via BOTS
   * resumes the live conversation, which may have changed without changing the PAC route.
   */
  readonly multi: string;
  work: ThreadRouteTarget | null;
  rememberWork(target: ThreadRouteTarget): void;
  rememberChat(path: string): void;
}

const pathsByScope = new Map<string, SectionPaths>();

function createSectionPaths(scope: string): SectionPaths {
  const paths: SectionPaths = {
    scope,
    sidebars: new Map(),
    plain: "/",
    multi: pacPagePath("bots", "chats"),
    work: null,
    rememberWork(target) {
      paths.work = target;
    },
    rememberChat(path) {
      paths.plain = path;
    },
  };
  return paths;
}

/** Last visited addresses are local to this window, account and computer. */
export function useChatNavigation(): SectionPaths {
  const account = usePacAccount();
  const { computer } = usePacComputer();
  const scope = JSON.stringify([account?.id, computer?.environmentId]);
  let paths = pathsByScope.get(scope);
  if (!paths) {
    paths = createSectionPaths(scope);
    pathsByScope.set(scope, paths);
  }
  return paths;
}
