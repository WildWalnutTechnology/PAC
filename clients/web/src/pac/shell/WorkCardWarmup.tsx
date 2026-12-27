import { BotAvatarSkinContext, homeAvatarSpec } from "@pac/mascot";
import { useLocation } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts";
import { BOTS, SPACE, type Bot, type SpaceTeam } from "@t3tools/pac-contracts";
import { use, useEffect } from "react";
import { preload } from "react-dom";
import { projectBotState, preloadProjectBots } from "../bots/ProjectBotRows";
import { currentPacApi, pacCache, pacCacheKey, pacReadName } from "../cache/pacCache";
import { pacPageOfPath } from "../pages.logic";
import { useSpaceProjects } from "../space/projectSpace";
import { usePacApiFor } from "../usePacApi";
import { useWorkCategories, workCategoryLayout } from "./WorkCategories";
import { useProjectOrganization } from "./useProjectOrganization";
import { usePacWorkspaceSidebarStore } from "./workspaceSidebarStore";
import {
  pacProjectKey,
  workProjectComparator,
  type PacSidebarProject,
} from "./workspaceSidebar.logic";
import { workTeamReads } from "./workTeamReads";
import type { TeamPriority } from "./workTeamQueue";

export function WorkCardWarmup({
  environmentId,
  project,
}: {
  environmentId: EnvironmentId;
  project: PacSidebarProject | null;
}) {
  const projects = useSpaceProjects();
  const key = useLocation({
    select: ({ pathname, search }) => {
      if (search.spaceProject) return search.spaceProject;
      const page = pacPageOfPath(pathname);
      if (page?.id !== "bots") return;
      const [, kind, scope, id] = page.subpath.split("/");
      if (kind === "workspace" && scope === environmentId && id) return scope + ":" + id;
    },
  });
  if (!projects.length) return null;
  return (
    <WorkCardPreload
      environmentId={environmentId}
      projects={projects}
      activeKey={key ?? (project && pacProjectKey(project))}
    />
  );
}

// Use the same order as the sidebar without subscribing to every conversation.
export function WorkCardPreload({
  environmentId,
  projects,
  activeKey,
}: {
  environmentId: EnvironmentId;
  projects: readonly PacSidebarProject[];
  activeKey: string | null;
}) {
  const api = usePacApiFor(environmentId);
  const resolve = use(BotAvatarSkinContext);
  const user = usePacWorkspaceSidebarStore((s) => s.userKey);
  const collapsed = usePacWorkspaceSidebarStore((s) => s.collapsedSections);
  const { workOrder } = useProjectOrganization(user);
  const groups = useWorkCategories(user);
  const nodes = projects
    .filter((p) => p.workspaceRoot && !p.archivedAt && p.environmentId === environmentId)
    .map((project) => ({ project, key: pacProjectKey(project) }))
    .sort(workProjectComparator(workOrder));
  const sections = workCategoryLayout(
    groups,
    nodes,
    (id) => !!collapsed[id],
    (node) => !!node.project.pinnedAt,
  );
  const requests: [string, TeamPriority][] = [];
  let visible = 0;
  for (const section of sections) {
    for (const { project } of section.items) {
      const first = !section.collapsed && visible < 6;
      if (!section.collapsed) visible++;
      requests.push([project.id, project.pinnedAt ? "pinned" : first ? "first" : "idle"]);
    }
  }
  const current = nodes.find(({ key }) => key === activeKey)?.project.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A new selection should only promote its own read, never restart the whole queue.
  useEffect(() => {
    if (api && current) return workTeamReads(api, environmentId)(current, "current");
  }, [api, environmentId, current]);
  const batch = JSON.stringify(requests);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Warm only the current connection, cancel queued work on switch.
  useEffect(() => {
    if (!api || batch === "[]") return;
    const read = workTeamReads(api, environmentId);
    const bots = preloadProjectBots(api, environmentId);
    const cached = (path: string) =>
      pacCache.read(pacCacheKey(environmentId, pacReadName(path)))?.data;
    let active = true;
    const images = new Set<string>();
    let byId: Map<string, Bot> | undefined;
    const warmImages = async (id: string) => {
      if (!resolve) return;
      await bots;
      if (!active || currentPacApi(api) !== api) return;
      const team = cached(SPACE.collaboration(id)) as SpaceTeam | undefined;
      if (!Array.isArray(team?.members)) return;
      if (!byId) {
        const roster = cached(BOTS.list) as { bots: Bot[] } | undefined;
        if (!Array.isArray(roster?.bots)) return;
        byId = new Map(roster.bots.map((bot) => [bot.botId, bot]));
      }
      for (const member of team.members) {
        const bot = byId.get(member);
        if (!bot) continue;
        const skin = resolve(
          bot.botId,
          bot.avatar || (bot.homeLook && homeAvatarSpec(bot.homeLook)),
          bot.homeLook?.id,
        );
        const src = skin?.states?.[projectBotState(bot)] ?? skin?.src;
        if (!src || images.has(src)) continue;
        images.add(src);
        preload(src, { as: "image", fetchPriority: "low" });
      }
    };
    const release = (JSON.parse(batch) as typeof requests).map(([id, priority]) =>
      read(id, priority, () => void warmImages(id)),
    );
    return () => {
      active = false;
      for (const stop of release) stop();
    };
  }, [api, environmentId, batch, resolve]);
  return null;
}
