import type { SpaceTeam } from "@t3tools/pac-contracts";
import type { SpaceNode } from "./spaceOverview.types";

export function spaceOwners(team: SpaceTeam | undefined, sessions: readonly SpaceNode[]) {
  const owners: Record<string, string> = {};
  if (!team) return owners;
  const members = new Set(team.members);
  for (const session of sessions) {
    const bot = session.threadId && team.assignments[session.threadId];
    if (bot && members.has(bot)) owners[session.id] = "bot:" + bot;
  }
  return owners;
}

export function joinSpace(team: SpaceTeam, botId: string) {
  return {
    kind: "team",
    revision: team.revision,
    leadId: team.leadId,
    members: [...new Set([...team.members, botId])],
  };
}

export function assignmentPreview(instruction: string, context: string, omitted: string) {
  const prefix = instruction + "\n\n";
  const limit = 16000 - prefix.length;
  if (context.length <= limit) return prefix + context;
  const tail = context.slice(-(limit - omitted.length - 1)).replace(/^[\uDC00-\uDFFF]/u, "");
  return prefix + omitted + "\n" + tail;
}
