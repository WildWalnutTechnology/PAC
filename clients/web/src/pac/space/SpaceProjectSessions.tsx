import { PacMorphIcon } from "../PacMorphIcon";
import { useRouter } from "@tanstack/react-router";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { openWorkspaceSession } from "../workspace/openWorkspaceConversation";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { useGT, useLocale, useMessages } from "gt-react";
import { BotIcon, PinIcon } from "lucide-react";
import { useState } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { AgentStrip, WorkspaceThreadFamily } from "../shell/AgentStrip";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { SpaceModelIcon } from "./SpaceModelIcon";
import { pacRelativeTimeLabel } from "../shell/relativeTimeLabel";
import {
  type PacThreadBranchGroup,
  workspaceBranchRows,
  PAC_THREADS_INITIAL_COUNT,
  pacThreadKey,
  resolvePacThreadModelKind,
  type PacSidebarThread,
} from "../shell/workspaceSidebar.logic";

export function SpaceProjectSessions({
  groups,
}: {
  readonly groups: readonly PacThreadBranchGroup<PacSidebarThread>[];
}) {
  const gt = useGT();
  const resolve = useMessages();
  const locale = useLocale();
  const router = useRouter();
  const now = Date.parse(`${useNowMinute()}:00Z`) + 60_000;
  const [expanded, setExpanded] = useState(false);
  if (!groups.length) return null;
  const visible = expanded ? groups : groups.slice(0, PAC_THREADS_INITIAL_COUNT);

  const row = (thread: PacSidebarThread, branch: boolean) => {
    const model = thread.modelSelection?.model?.trim();
    const at = resolveThreadActivityTimestamp(thread) ?? thread.createdAt;
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              onClick={() => void openWorkspaceSession(router, thread.environmentId, thread.id)}
              className={cn(
                "flex min-h-(--pac-session-row-height) w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                branch ? "text-pac-sm text-pac-muted" : "text-sm",
              )}
            />
          }
        >
          <SpaceModelIcon kind={resolvePacThreadModelKind(thread)} size={18} />
          <span className="flex min-w-0 flex-1 items-center gap-x-2 @max-[500px]/space:flex-col @max-[500px]/space:items-stretch @max-[500px]/space:py-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate">{thread.title}</span>
              {thread.pinnedAt && (
                <PinIcon aria-label={gt`Pinned`} size={14} className="shrink-0 text-pac-muted" />
              )}
            </span>
            {model && (
              <span className="truncate text-xs text-pac-muted @min-[500px]/space:ml-auto @min-[500px]/space:max-w-[40%] @min-[500px]/space:shrink-0">
                {model}
              </span>
            )}
          </span>
          <time
            dateTime={at}
            className="shrink-0 pl-1 text-right text-xs text-pac-muted tabular-nums @min-[500px]/space:min-w-18"
          >
            {pacRelativeTimeLabel(at, toServerClock(thread.environmentId, now), resolve, locale)}
          </time>
        </TooltipTrigger>
        <TooltipPopup>{model ? thread.title + " · " + model : thread.title}</TooltipPopup>
      </Tooltip>
    );
  };

  return (
    <div
      data-space-sessions=""
      className="pointer-events-none relative mt-3.5 min-w-0 border-t border-border pt-2 [&_button]:pointer-events-auto"
    >
      <ul className="-mx-2 flex flex-col gap-(--pac-session-group-gap)">
        {visible.map((group) => (
          <li key={pacThreadKey(group.root)}>
            <WorkspaceThreadFamily root={group.root} />
            {row(group.root, false)}
            {group.branches.length > 0 && (
              <ul className="ml-4">
                {workspaceBranchRows(group).map(({ key, threads, agents, depth }) => (
                  <li
                    key={key}
                    style={
                      depth > 1 ? { marginInlineStart: Math.min(depth - 1, 4) * 12 } : undefined
                    }
                    className="relative pl-4 before:absolute before:top-0 before:left-0 before:h-full before:border-l before:border-border after:absolute after:top-0 after:left-0 after:h-1/2 after:w-3 after:rounded-bl-lg after:border-b after:border-l after:border-border last:before:hidden"
                  >
                    {agents ? (
                      <AgentStrip>
                        {threads.map((thread) => (
                          <SharedTooltipTrigger
                            key={pacThreadKey(thread)}
                            label={thread.title}
                            side="top"
                            render={
                              <button
                                type="button"
                                className="flex shrink-0 items-center gap-1 truncate"
                                onClick={() =>
                                  void openWorkspaceSession(router, thread.environmentId, thread.id)
                                }
                              >
                                <BotIcon size={12} className="shrink-0" aria-hidden />
                                <span className="truncate">{thread.title}</span>
                              </button>
                            }
                          />
                        ))}
                      </AgentStrip>
                    ) : (
                      row(threads[0]!, true)
                    )}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {groups.length > PAC_THREADS_INITIAL_COUNT && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex min-h-8 items-center gap-1 rounded-lg px-1 text-xs text-pac-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
        >
          <PacMorphIcon name={expanded ? "down" : "right"} size={14} />
          {expanded ? gt`Collapse` : gt`Show more`}
        </button>
      )}
    </div>
  );
}
