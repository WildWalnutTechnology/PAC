import { BotAvatar } from "@pac/mascot";
import { useBotProfiles } from "../bots/useHomeLooks";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BotIcon, ChevronRightIcon, MessagesSquareIcon } from "lucide-react";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { cn } from "~/lib/utils";
import { useQuietThreadShells, useDelegatedUnderParent } from "~/state/entities";
import { useUiStateStore } from "~/uiStateStore";
import { buildThreadRouteParams } from "~/threadRoutes";
import type { PacApi } from "../api";
import { isBotThread } from "../bots/botProjects.logic";
import { usePacCachedRead } from "../cache/pacCache";
import { pacPagePath } from "../pages.logic";
import {
  resolveOptimisticThreadLastVisitedAt,
  useOptimisticThreadVisits,
} from "../shell/optimisticThreadVisits";
import { PacStatusDot } from "../shell/PacStatusDot";
import {
  pacThreadKey,
  resolvePacThreadStatus,
  sortPacThreadsByActivity,
} from "../shell/workspaceSidebar.logic";
import { selectPacComputer } from "../usePacApi";

type WidgetProps = { environmentId: EnvironmentId | null; surface: string };

export function useDesktopConversations(environmentId: EnvironmentId | null) {
  const threads = useQuietThreadShells();
  const delegated = useDelegatedUnderParent();
  const visits = useUiStateStore((store) => store.threadLastVisitedAtById);
  const optimisticVisits = useOptimisticThreadVisits();
  const visible = sortPacThreadsByActivity(
    filterVisibleThreadListThreads(
      threads.filter((thread) => thread.environmentId === environmentId && !isBotThread(thread)),
      { delegatedUnderParent: delegated },
    ),
  ).map((thread) => {
    const key = pacThreadKey(thread);
    const lastVisitedAt = resolveOptimisticThreadLastVisitedAt(
      key,
      thread.lastVisitedAt,
      visits[key],
      optimisticVisits,
    );
    return lastVisitedAt === thread.lastVisitedAt ? thread : { ...thread, lastVisitedAt };
  });
  const work = visible.flatMap((thread) => {
    const status = resolvePacThreadStatus(thread);
    return status === "running" ||
      status === "background" ||
      status === "decision" ||
      status === "plan"
      ? [{ thread, status }]
      : [];
  });
  return { work, latest: visible[0], visible };
}

export function ConversationWorkWidget({ environmentId, surface }: WidgetProps) {
  const gt = useGT();
  const router = useRouter();
  const { work } = useDesktopConversations(environmentId);
  return (
    <section
      data-pac-widget="work"
      className={cn("flex h-40 w-full flex-col rounded-2xl border p-4", surface)}
    >
      <span className="sr-only">{gt`Work in conversations`}</span>
      {work.length > 0 && <span className="text-sm font-medium tabular-nums">{work.length}</span>}
      {work.length === 0 ? (
        <div className="flex w-full items-center gap-2 text-xs text-muted-foreground">
          <MessagesSquareIcon aria-hidden size={19} className="shrink-0 text-pac-focus" />
          <p>{gt`No active conversations`}</p>
        </div>
      ) : (
        <div data-pac-widget-scroll="" className="mt-2 min-h-0 overflow-y-auto">
          {work.map(({ thread, status }) => (
            <button
              key={thread.id}
              type="button"
              className="flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() =>
                void router.navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
                })
              }
            >
              <PacStatusDot status={status} />
              <span className="min-w-0 flex-1 truncate text-sm">{thread.title}</span>
              <span className="max-w-1/2 truncate text-xs text-muted-foreground">
                {status === "running"
                  ? gt`Running`
                  : status === "plan"
                    ? gt`Review plan`
                    : gt({ context: "bot status" })`Needs you`}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/** The Bots of the computer's Bot app; a row opens that Bot's conversation. */
export function DesktopBotsWidget(props: WidgetProps & { api: PacApi | null; snapshot: boolean }) {
  const gt = useGT();
  const router = useRouter();
  const result = usePacCachedRead<{ bots: { botId: string; name: string }[] }>({
    api: props.snapshot ? null : props.api,
    scope: props.environmentId,
    path: props.environmentId ? "/pac/omb/bots" : null,
  });
  const bots = result.data?.bots;
  const profiles = useBotProfiles(props.snapshot ? null : props.api, props.environmentId);
  const open = (id?: string) => {
    if (!props.environmentId) return;
    selectPacComputer(props.environmentId);
    void router.navigate({ to: pacPagePath("bots", id) });
  };
  const emptyLabel =
    result.error || props.snapshot ? gt`Unavailable` : result.loading ? gt`Loading…` : gt`Offline`;
  return (
    <section
      data-pac-widget="bots"
      className={cn("flex h-40 w-40 flex-col rounded-2xl border p-4", props.surface)}
    >
      <header className="relative flex items-center gap-2 text-sm font-medium">
        {!!bots?.length && <BotIcon aria-hidden size={19} className="text-pac-focus" />}
        <span data-pac-widget-inline-title="">{gt`BOTS`}</span>
        <ChevronRightIcon aria-hidden size={14} className="ms-auto text-muted-foreground" />
        <button
          type="button"
          aria-label={gt`BOTS`}
          onClick={() => open()}
          className="absolute inset-0 cursor-pointer appearance-none rounded-sm border-0 bg-transparent backdrop-filter-none! hover:bg-transparent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      </header>
      {bots?.length ? (
        <div data-pac-widget-scroll="" className="mt-2 min-h-0 overflow-y-auto">
          {bots.map((bot) => (
            <button
              key={bot.botId}
              type="button"
              className="flex w-full items-center gap-2 rounded-md py-1 text-left hover:bg-muted"
              onClick={() => open(bot.botId)}
            >
              <span aria-hidden className="flex shrink-0">
                <BotAvatar
                  bot={profiles.get(bot.botId) ?? bot}
                  size={16}
                  motion={false}
                  interactive={false}
                />
              </span>
              <span className="min-w-0 flex-1 truncate text-sm">{bot.name}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="my-auto flex flex-col items-center gap-2 text-center text-xs text-muted-foreground">
          <BotIcon aria-hidden size={40} strokeWidth={1.4} className="text-pac-focus" />
          {bots ? gt`No bots yet` : emptyLabel}
        </p>
      )}
    </section>
  );
}
