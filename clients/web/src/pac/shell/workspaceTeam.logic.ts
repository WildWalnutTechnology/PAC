import type { SpaceTeam } from "@t3tools/pac-contracts";

// The server resolves legacy project leads as well as saved Space teams.
// A folder, a Bot name or a missing response never establishes membership.
export function confirmedTeam(team: SpaceTeam | undefined): SpaceTeam | undefined {
  if (!Array.isArray(team?.members) || !team.members.every((id) => typeof id === "string" && id))
    return;
  if (team.leadId !== null && !team.members.includes(team.leadId)) return;
  return team;
}

export function projectTeamBots<T extends { botId: string }>(
  bots: readonly T[] | undefined,
  team: SpaceTeam | undefined,
  order: readonly string[] = [],
): T[] {
  const confirmed = confirmedTeam(team);
  if (!confirmed || !bots) return [];
  const members = new Set(confirmed.members);
  const rows = bots.filter((bot) => members.has(bot.botId));
  const rank = new Map(order.map((key, i) => [key, i]));
  return rows.sort(
    (a, b) => (rank.get("bot:" + a.botId) ?? rank.size) - (rank.get("bot:" + b.botId) ?? rank.size),
  );
}

export function workspaceLead<T extends { botId: string }>(
  team: SpaceTeam | undefined,
  bots: readonly T[],
  failed: boolean,
  rosterLoaded: boolean,
) {
  const confirmed = confirmedTeam(team);
  if (!confirmed) return { state: failed ? "unavailable" : "pending" } as const;
  if (confirmed.leadId === null) return { state: "empty" } as const;
  const lead = bots.find((bot) => bot.botId === confirmed.leadId);
  if (!lead) return { state: rosterLoaded || failed ? "unavailable" : "pending" } as const;
  return { state: "assigned", lead } as const;
}
