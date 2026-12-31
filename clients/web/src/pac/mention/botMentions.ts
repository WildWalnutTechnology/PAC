import { PAC_BOT_MENTION_KIND, parseBotMention, SPACE } from "@t3tools/pac-contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import type { PacApi } from "../api";

export interface BotInvite {
  projectId: string;
  botId: string;
  label: string;
}

export function botInvites(prompt: string) {
  const bots = new Map<string, BotInvite>();
  const text = replaceComposerContextReferences(prompt, (ref) => {
    if (ref.kind !== PAC_BOT_MENTION_KIND) return ref.label;
    const target = parseBotMention(ref.contextId);
    if (target) bots.set(ref.contextId, { ...target, label: ref.label });
    return "@" + ref.label;
  });
  return { bots: [...bots.values()], text };
}

// A slow worktree bootstrap can outlive the optimistic row's initial polling window.
const registered = new Set<(message: string, bot: string) => void>();
export function onInvitationRegistered(listener: (message: string, bot: string) => void) {
  registered.add(listener);
  return () => registered.delete(listener);
}

export async function inviteBot(
  api: PacApi | null,
  projectId: string,
  bot: BotInvite,
  messageId: string,
  threadId: string,
) {
  if (!api || bot.projectId !== projectId) throw new Error("Project unavailable");
  await api.post(SPACE.collaboration(projectId), {
    kind: "invite",
    botId: bot.botId,
    messageId,
    threadId,
  });
  for (const listener of registered) listener(messageId, bot.botId);
}
