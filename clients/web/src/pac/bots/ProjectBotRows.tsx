import { BotAvatar, buddyStateOf } from "@pac/mascot";
import type { EnvironmentId } from "@t3tools/contracts";
import { BOTS, type Bot, type SpaceTeam } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { useEffect } from "react";

import { useLiveBotRoster } from "./botRoster";
import { buddyStatusOf } from "./botsPage.logic";
import { cn } from "~/lib/utils";
import {
  currentPacApi,
  invalidatePacRead,
  pacCache,
  pacCacheKey,
  pacReadName,
  prefetchPacRead,
  usePacCached,
} from "../cache/pacCache";
import type { PacApi } from "../api";
import { usePacApiFor } from "../usePacApi";

const BOTS_STALE_MS = 10_000;

export function preloadProjectBots(api: PacApi, environmentId: EnvironmentId) {
  return prefetchPacRead(api, environmentId, BOTS.list, {}, { reuseMs: BOTS_STALE_MS });
}

// A computer can appear in many cards and in Space at the same time.
const watchers = new WeakMap<PacApi, { count: number; stop: () => void }>();
function watchProjectBots(api: PacApi, environmentId: EnvironmentId) {
  let entry = watchers.get(api);
  if (!entry) {
    const refresh = () => {
      if (!document.hidden && currentPacApi(api) === api)
        void preloadProjectBots(api, environmentId);
    };
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    entry = {
      count: 0,
      stop: () => {
        window.clearInterval(timer);
        window.removeEventListener("focus", refresh);
        document.removeEventListener("visibilitychange", refresh);
      },
    };
    watchers.set(api, entry);
  }
  const subscription = entry;
  subscription.count++;
  return () => {
    if (--subscription.count === 0) {
      subscription.stop();
      watchers.delete(api);
    }
  };
}

export function useProjectBotList(environmentId: EnvironmentId | null, watch = false) {
  const api = usePacApiFor(environmentId);
  const key =
    environmentId === null ? null : pacCacheKey(environmentId, pacReadName(BOTS.list, undefined));
  const cached = usePacCached<{ bots: Bot[] }>(key);
  const roster = useLiveBotRoster(api?.connection?.baseUrl ?? null);
  const live = new Map(roster.filter((row) => row.kind === "bot").map((row) => [row.id, row]));
  const bots = cached?.data?.bots?.map((bot) => {
    const item = bot.homeLook && live.get(bot.homeLook.id);
    if (
      !item ||
      bot.paused ||
      bot.activity?.status === "waiting" ||
      bot.activity?.status === "error"
    )
      return bot;
    const status =
      item.pose === "needYou"
        ? "waiting"
        : item.busy
          ? "running"
          : item.busy === false
            ? "idle"
            : undefined;
    if (!status || status === (bot.activity?.status ?? "idle")) return bot;
    return { ...bot, activity: { queued: 0, ...bot.activity, status } } satisfies Bot;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- deduplicates GET /pac/bots across all project cards on the same computer.
  useEffect(() => {
    if (!api || !environmentId) return;
    void preloadProjectBots(api, environmentId);
    if (watch) return watchProjectBots(api, environmentId);
  }, [api, environmentId, watch]);

  const reload = () => {
    if (!api || !environmentId || !key) return;
    invalidatePacRead(api, BOTS.list);
    return prefetchPacRead(api, environmentId, BOTS.list, {}, { reuseMs: 0 });
  };

  return {
    data: bots ? { bots } : cached?.data,
    fresh: cached !== undefined && cached.at >= performance.timeOrigin,
    reload,
    addCreated(bot: Bot) {
      if (!api || !key || currentPacApi(api) !== api) return;
      const data = pacCache.read(key)?.data as { bots: Bot[] } | undefined;
      const bots = data?.bots?.filter((item) => item.botId !== bot.botId) ?? [];
      pacCache.write(key, { bots: [...bots, bot] });
      void reload();
    },
  };
}

function projectPathKey(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/+$/u, "");
}

export function botsForProject(bots: readonly Bot[] | undefined, workspaceRoot: string): Bot[] {
  if (!bots?.length) return [];
  const root = projectPathKey(workspaceRoot);
  return bots.filter(
    (bot) => bot.defaultProjectPath && projectPathKey(bot.defaultProjectPath) === root,
  );
}

// A saved team, including an empty one, supersedes legacy folder membership.
export function projectTeamBots(
  bots: readonly Bot[] | undefined,
  root: string,
  team: SpaceTeam | undefined,
  order: readonly string[] = [],
) {
  const members = Array.isArray(team?.members) ? new Set(team.members) : null;
  const rows = members
    ? (bots ?? []).filter((bot) => members.has(bot.botId))
    : botsForProject(bots, root);
  const rank = new Map(order.map((key, i) => [key, i]));
  return rows.sort(
    (a, b) => (rank.get("bot:" + a.botId) ?? rank.size) - (rank.get("bot:" + b.botId) ?? rank.size),
  );
}

export function projectBotState(bot: Bot, offline = false) {
  return offline ? "offline" : buddyStateOf(buddyStatusOf(bot));
}

function botStatusDotClass(bot: Bot): string {
  if (bot.paused) return "bg-pac-dim";
  const status = bot.activity?.status;
  if (status === "running") return "bg-pac-running-blue";
  if (status === "waiting") return "bg-pac-warn";
  if (status === "error") return "bg-pac-bad";
  return "bg-pac-ok";
}

export function ProjectBotPills(props: {
  readonly bots: readonly Bot[];
  readonly selectedBotId?: string | undefined;
  readonly onOpen: (botId: string) => void;
  readonly offline?: boolean;
}) {
  const gt = useGT();
  const projectBots = props.bots;
  if (projectBots.length === 0) return null;

  return (
    <>
      {projectBots.map((bot) => {
        const active = bot.botId === props.selectedBotId;
        return (
          <li key={bot.botId} className="min-w-0 max-w-full">
            <button
              type="button"
              data-pac-bot-pill=""
              aria-current={active ? "true" : undefined}
              aria-label={gt`Bot` + " · " + bot.name}
              className="outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
              onClick={() => props.onOpen(bot.botId)}
            >
              <span
                className="relative flex shrink-0"
                data-pac-bot-activity={
                  props.offline || bot.paused ? undefined : bot.activity?.status
                }
              >
                <BotAvatar
                  bot={bot}
                  size={28}
                  state={projectBotState(bot, props.offline)}
                  motion={false}
                />
                <span
                  aria-hidden
                  data-pac-bot-status-dot=""
                  className={cn(
                    "absolute rounded-full border border-sidebar",
                    "right-0 bottom-0 size-2",
                    props.offline ? "bg-pac-dim" : botStatusDotClass(bot),
                  )}
                />
              </span>
              <span className="max-w-[116px] truncate">{bot.name}</span>
            </button>
          </li>
        );
      })}
    </>
  );
}

/** Stacked bot avatars shown inside a collapsed Plan 1 project folder footer. */
export function ProjectBotCollapsedAvatars({
  bots: projectBots,
  offline,
}: {
  readonly bots: readonly Bot[];
  readonly offline?: boolean;
}) {
  if (projectBots.length === 0) return null;
  const shown = projectBots.slice(0, 3);
  const overflow = projectBots.length - shown.length;
  return (
    <span className="inline-flex items-center" data-pac-collapsed-bots={projectBots.length}>
      {shown.map((bot, index) => (
        <span
          key={bot.botId}
          data-pac-avatar-ring=""
          className={cn("inline-flex rounded-full", index > 0 && "-ml-1.5")}
        >
          <BotAvatar bot={bot} size={16} motion={false} state={projectBotState(bot, offline)} />
        </span>
      ))}
      {overflow > 0 ? (
        <span
          data-pac-avatar-ring=""
          className="-ml-1.5 inline-flex size-4 items-center justify-center rounded-full bg-sidebar-control-surface text-3xs font-medium text-sidebar-muted-foreground tabular-nums"
        >
          +{overflow}
        </span>
      ) : null}
    </span>
  );
}
