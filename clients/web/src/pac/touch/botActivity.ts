import { avatarOf, type Activity, type HomeActivity } from "../bots/homeActivity";

export interface TouchBot {
  readonly botId: string;
  readonly homeId?: string;
  readonly name: string;
  readonly avatar?: string;
  readonly unread?: boolean;
  readonly needsYou?: boolean;
  readonly running?: boolean;
  readonly path?: string | undefined;
}

function stage(task: Activity) {
  if (task.activity === "waiting-on-you") return "attention";
  if (task.activity === "working" || (!task.activity && task.busy)) return "running";
  if (task.unread) return "review";
  return null;
}
const priority = { attention: 4, running: 3, review: 2 };
function rank(task: Activity) {
  const group = stage(task);
  return group ? priority[group] : Number(Boolean(task.pinned));
}
function botRows<T>(
  records: readonly HomeActivity[],
  project: (
    summary: TouchBot,
    bot: HomeActivity,
    visible: readonly (Activity & { threadId: string })[],
  ) => T,
) {
  const bots: T[] = [];
  for (const bot of records) {
    if (bot.hidden || bot.archived || !bot.id) continue;
    const visible = (bot.tasks?.length ? bot.tasks : [bot])
      .filter(
        (task): task is Activity & { threadId: string } =>
          Boolean(task.threadId) &&
          !task.archivedAt &&
          !task.private &&
          !task.outside &&
          !task.quiet &&
          !task.hidden &&
          !task.botApi &&
          !task.openedBy?.helper &&
          !task.routineRunId,
      )
      .toSorted((a, b) => rank(b) - rank(a) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const thread = visible[0]?.threadId;
    const destination = "active/" + encodeURIComponent(bot.id);
    bots.push(
      project(
        {
          botId: bot.id,
          name: bot.name,
          avatar: avatarOf(bot),
          needsYou: visible.some((task) => stage(task) === "attention"),
          running: visible.some((task) => stage(task) === "running"),
          unread: visible.some((task) => task.unread),
          path: thread ? destination + "/" + encodeURIComponent(thread) : destination,
        },
        bot,
        visible,
      ),
    );
  }
  return bots;
}

/** The home screen never keeps titles, even for the visible conversations. */
export function touchBotActivity(records: readonly HomeActivity[]) {
  return { bots: botRows(records, (summary) => summary) };
}

/** Only the open phone library gets these rows. Never put them in the PAC read cache. */
export function phoneBotActivity(records: readonly HomeActivity[]) {
  return botRows(records, (summary, bot, visible) => {
    const threads = visible.map((task) => {
      // OpenMaus reserves "Main" for an unnamed main chat. Older snapshots omit its id.
      const title = task === bot ? "" : (task.title?.trim() ?? "");
      const unnamed = title === "Main" && (!bot.mainThreadId || bot.mainThreadId === task.threadId);
      const pending = stage(task);
      const state: "attention" | "running" | "completed" | null =
        pending === "attention" || pending === "running"
          ? pending
          : task.closedBy
            ? "completed"
            : null;
      return {
        id: task.threadId,
        path: "active/" + encodeURIComponent(bot.id) + "/" + encodeURIComponent(task.threadId),
        pinned: Boolean(task.pinned),
        project: task.projectId
          ? bot.projects?.find((project) => project.id === task.projectId)?.name
          : undefined,
        title: unnamed ? "" : title,
        at: task.updatedAt ?? task.createdAt ?? 0,
        // The task overview needs the unread result itself. Idle alone is not a completion.
        ...(pending === "review" ? { review: true, reviewAt: task.updatedAt } : {}),
        ...(task.closedBy ? { closedAt: task.closedBy.at } : {}),
        shared: Boolean(task.shared || task.sharedChat),
        state,
      };
    });
    return {
      ...summary,
      project: threads[0]?.project ?? "",
      role: bot.title?.trim() === "Main" ? "" : (bot.title?.trim() ?? ""),
      pinned: Boolean(bot.pinned),
      threads,
    };
  });
}

export type PhoneBot = ReturnType<typeof phoneBotActivity>[number];
