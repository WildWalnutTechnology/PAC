import { SPACE, type SpaceTeam } from "@t3tools/pac-contracts";
import { useEffect, useSyncExternalStore } from "react";
import {
  pacCache,
  pacCacheKey,
  pacReadName,
  PAC_NAVIGATION_REUSE_MS,
  usePacCachedRead,
} from "../cache/pacCache";
import { useSpaceProjects } from "../space/projectSpace";
import { workTeamReads } from "../shell/workTeamReads";
import { usePacApiFor, usePacComputer } from "../usePacApi";
import { useProjectOrganization } from "../shell/useProjectOrganization";
import { pacProjectKey, workProjectComparator } from "../shell/workspaceSidebar.logic";
import { confirmedTeam, projectTeamBots } from "../shell/workspaceTeam.logic";
import { useProjectBotList } from "./ProjectBotRows";
import { useGroupLabel } from "./botsCopy";
import { OTHER_GROUP } from "./botsPage.logic";
import type { BotProjectSection } from "./botSections.logic";

// Subscribe to the same collaboration entries as Work. Unchanged cache values
// keep their identity across renders, even as a conversation streams.
function teamStore(batch: string) {
  const keys = JSON.parse(batch) as string[];
  let snapshot: readonly (SpaceTeam | undefined)[] = [];
  return {
    subscribe(listener: () => void) {
      const stop = keys.map((key) => pacCache.subscribe(key, listener));
      return () => stop.forEach((release) => release());
    },
    read() {
      const next = keys.map((key) => pacCache.read(key)?.data as SpaceTeam | undefined);
      if (next.length !== snapshot.length || next.some((entry, i) => entry !== snapshot[i]))
        snapshot = next;
      return snapshot;
    },
  };
}

export function useBotProjects(user: string) {
  const { computer } = usePacComputer();
  const scope = computer?.environmentId ?? null;
  const api = usePacApiFor(scope);
  const { workOrder } = useProjectOrganization(user);
  const nodes = useSpaceProjects()
    .filter((p) => p.workspaceRoot)
    .map((project) => ({ project, key: pacProjectKey(project) }))
    .sort(workProjectComparator(workOrder));
  const keys = JSON.stringify(
    nodes.map(({ project }) =>
      pacCacheKey(project.environmentId, pacReadName(SPACE.collaboration(project.id))),
    ),
  );
  const store = teamStore(keys);
  const teams = useSyncExternalStore(store.subscribe, store.read);
  const ids = JSON.stringify(nodes.map(({ project }) => project.id));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Join Work's bounded queue and refresh remote membership while BOTS is visible.
  useEffect(() => {
    if (!api || !scope || ids === "[]") return;
    const read = workTeamReads(api, scope);
    const projects = JSON.parse(ids) as string[];
    let release: (() => void)[] = [];
    const refresh = () => {
      if (document.hidden) return;
      release.forEach((stop) => stop());
      release = projects.map((id) => read(id, "card"));
    };
    refresh();
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      release.forEach((stop) => stop());
    };
  }, [api, scope, ids]);
  const { data } = useProjectBotList(scope, true);
  const bots = data?.bots ?? [];
  const legacy = usePacCachedRead<{ bots: { botId: string; homeId?: string }[] }>({
    api,
    scope,
    path: bots.some((bot) => !bot.homeLook?.id) ? "/pac/omb/bots" : null,
    reuseMs: PAC_NAVIGATION_REUSE_MS,
    persist: false,
  });
  const homes = new Map(legacy.data?.bots.map((b) => [b.botId, b.homeId]));
  const labels = new Map<string, string>();
  const groupName = useGroupLabel();
  for (const bot of bots) {
    const id = bot.homeLook?.id || homes.get(bot.botId) || bot.botId;
    homes.set(bot.botId, id);
    const group = bot.group?.trim();
    if (group && group !== OTHER_GROUP) labels.set(id, groupName(group));
  }
  const projects: BotProjectSection[] = nodes.map(({ project }, i) => {
    const team = confirmedTeam(teams[i]);
    const members = projectTeamBots(bots, team);
    return {
      id: "project:" + project.id,
      name: project.title,
      members: members.map((bot) => homes.get(bot.botId) ?? bot.botId),
      lead:
        team?.leadId && members.some((bot) => bot.botId === team.leadId)
          ? (homes.get(team.leadId) ?? team.leadId)
          : undefined,
    };
  });
  return { projects, labels };
}
