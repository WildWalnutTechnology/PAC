/**
 * What belongs to the Bots and stays out of the workspace: the folders bots work in
 * (`~/Documents/PAC/Bots/<name>`, see apps/server/src/pac/bots) and the threads the Bot
 * service tags `pac-bot:<botId>`. Their runs show on the Bot page instead.
 */
export const BOT_THREAD_TAG_PREFIX = "pac-bot:";

/** True for a bot's own working folder (or anything inside it), on any computer. */
export function isBotProjectRoot(workspaceRoot: string | null | undefined): boolean {
  if (!workspaceRoot) return false;
  const path = workspaceRoot.replace(/\\/g, "/");
  return /\/Documents\/PAC\/Bots(\/|$)/.test(path);
}

export function isBotProject(project: { readonly workspaceRoot?: string | null }): boolean {
  return isBotProjectRoot(project.workspaceRoot);
}

/** A thread a bot started (the Bot service tags it), wherever its project is. */
export function isBotThread(thread: {
  readonly source?: { readonly tags?: ReadonlyArray<string> | undefined } | undefined;
}): boolean {
  return thread.source?.tags?.some((tag) => tag.startsWith(BOT_THREAD_TAG_PREFIX)) === true;
}
