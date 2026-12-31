import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { buildThreadRouteParams } from "~/threadRoutes";
import { SPACE, type SpaceTeam } from "@t3tools/pac-contracts";
import { pacCache, pacCacheKey, pacReadName } from "../cache/pacCache";
import { pacPagePath, workBotSubpath } from "../pages.logic";
import { confirmedTeam } from "../shell/workspaceTeam.logic";
import { pacProjectKey } from "../shell/workspaceSidebar.logic";
import { selectPacComputer } from "../usePacApi";

export function openWorkspaceSpace(
  router: AnyRouter,
  environmentId: EnvironmentId,
  projectId: string,
) {
  selectPacComputer(environmentId);
  return router.navigate({
    to: pacPagePath("space"),
    // Show the project's team, not its Factory board.
    search: {
      spaceProject: pacProjectKey({ environmentId, id: projectId }),
      spaceView: "overview",
    },
  });
}

export function openWorkspaceBot(
  router: AnyRouter,
  environmentId: EnvironmentId,
  projectId: string,
  botId: string,
  supervisor?: boolean,
) {
  const team = pacCache.read(
    pacCacheKey(environmentId, pacReadName(SPACE.collaboration(projectId))),
  )?.data as SpaceTeam | undefined;
  const lead = supervisor ?? confirmedTeam(team)?.leadId === botId;
  selectPacComputer(environmentId);
  const path = lead ? workBotSubpath({ environmentId, projectId, botId }) : botId;
  return router.navigate({
    to: "/pac/$",
    params: { _splat: "bots/" + path },
  });
}

export function openWorkspaceSession(router: AnyRouter, environmentId: EnvironmentId, id: string) {
  const ref = scopeThreadRef(environmentId, ThreadId.make(id));
  selectPacComputer(environmentId);
  return router.navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
}
