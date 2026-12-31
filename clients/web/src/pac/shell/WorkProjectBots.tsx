import { BotAvatar } from "@pac/mascot";
import { SPACE, type SpaceTeam, type Bot } from "@t3tools/pac-contracts";
import { BotIcon, ChevronDownIcon, CrownIcon, RefreshCwIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { toastManager } from "~/components/ui/toast";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { usePacApiFor } from "../usePacApi";
import { currentPacApi, pacCache, pacCacheKey, pacReadName, usePacCached } from "../cache/pacCache";
import { confirmedTeam, projectTeamBots, workspaceLead } from "./workspaceTeam.logic";
import { workTeamReads } from "./workTeamReads";
import { useGT } from "gt-react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { initialLayout, TreeLayout } from "../space/spaceTreeEdits";
import { usePacWorkspaceSidebarStore } from "./workspaceSidebarStore";
import { projectTreeKey } from "./useWorkspaceTrees";
import { projectBotState, ProjectBotPills, useProjectBotList } from "../bots/ProjectBotRows";
import type { PacSidebarProject } from "./workspaceSidebar.logic";

/** Bots in the Work list: the same team and supervisor as Space. */
export interface WorkspaceBotActions<P> {
  readonly canManage?: (project: P) => boolean;
  readonly onLead?: (project: P) => void;
  readonly onCreate: (project: P) => void;
  readonly onOpen: (project: P, botId: string) => void;
  readonly selectedBotId?: string | undefined;
}

/** Both sidebars read the same project team. Never infer a lead from the folder order. */
export function useProjectTeam(
  project: PacSidebarProject | undefined,
  watch = false,
  cacheOnly = false,
) {
  const root = project?.workspaceRoot;
  const scope = project?.environmentId;
  const id = root ? project.id : undefined;
  const key = scope && id ? pacCacheKey(scope, pacReadName(SPACE.collaboration(id))) : null;
  const savedTeam = usePacCached<SpaceTeam>(key)?.data;
  const team = confirmedTeam(savedTeam);
  // Reuse known member rows above the restored viewport. A deferred card
  // must keep its height without starting reads or polling offscreen.
  const roster = root && (!cacheOnly || team?.members.length) ? project.environmentId : null;
  const { data, reload, failed: botListFailed } = useProjectBotList(roster, watch, cacheOnly);
  const api = usePacApiFor(cacheOnly ? null : roster);
  const pinned = project?.pinnedAt != null;
  const gt = useGT();
  const reportFailure = useEffectEvent(() => {
    toastManager.add({ type: "error", title: gt`Supervisor bot` + " · " + gt`Refresh failed.` });
  });
  const [unavailable, setUnavailable] = useState<string>();
  const loadNow = useRef<() => void>(undefined);
  const retry = () => {
    if (!loadNow.current) return;
    setUnavailable(undefined);
    if (team?.leadId) void reload();
    loadNow.current();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mounted cards join the connection queue and retry a missing read on focus.
  useEffect(() => {
    if (!api || !scope || !id || !key) return;
    const read = workTeamReads(api, scope);
    let timer: number | undefined;
    let release: (() => void) | undefined;
    const refresh = () => load(false);
    const load = (manual: boolean) => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      release?.();
      release = read(id, manual ? "current" : pinned ? "pinned" : "card", () => {
        if (currentPacApi(api) !== api) return;
        const saved = confirmedTeam(pacCache.read(key)?.data as SpaceTeam | undefined);
        setUnavailable(saved ? undefined : key);
        if (manual && !saved) reportFailure();
        if (!saved || watch) {
          timer = window.setTimeout(() => {
            if (!document.hidden) refresh();
          }, 30_000);
          window.addEventListener("focus", refresh, { once: true });
        }
      });
    };
    loadNow.current = () => load(true);
    const visible = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener("visibilitychange", visible);
    refresh();
    return () => {
      loadNow.current = undefined;
      release?.();
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", refresh);
      window.clearTimeout(timer);
    };
  }, [api, scope, id, key, pinned, watch]);
  const user = usePacWorkspaceSidebarStore((state) => state.userKey);
  const [layout] = useLocalStorage(
    project && (!cacheOnly || roster) ? projectTreeKey(user, project) : "pac:space-tree:inactive",
    initialLayout,
    TreeLayout,
  );
  const bots = projectTeamBots(data?.bots, team, layout.order);
  const role = workspaceLead(
    team,
    bots,
    unavailable === key || (!!team?.leadId && botListFailed),
    !!data?.bots,
  );
  return { bots, team, role, retry };
}

export function useWorkspaceBots(project: PacSidebarProject | undefined, cacheOnly = false) {
  const { bots, role, retry } = useProjectTeam(project, true, cacheOnly);
  const lead = role.state === "assigned" ? role.lead : undefined;
  return {
    lead,
    pending: role.state === "pending",
    retry: role.state === "unavailable" ? retry : undefined,
    members: lead ? bots.filter((bot) => bot !== lead) : bots,
  };
}

interface WorkBotProps {
  readonly lead: Bot;
  readonly selectedBotId: string | undefined;
  readonly onOpen: (id: string) => void;
  readonly offline: boolean;
}

export function EmptyWorkspaceLead({
  pending,
  onClick,
  compact = false,
  phone = false,
  retry,
}: {
  pending: boolean;
  onClick: (() => void) | undefined;
  compact?: boolean;
  phone?: boolean;
  retry?: (() => void) | undefined;
}) {
  const gt = useGT();
  if (retry) {
    const label = [gt`Supervisor bot`, gt`Unavailable`, gt`Retry`].join(" · ");
    return (
      <SharedTooltipTrigger
        side="right"
        label={label}
        render={
          <button
            type="button"
            data-pac-work-lead="unavailable"
            aria-label={label}
            onClick={retry}
            className={`grid shrink-0 place-items-center self-center rounded-full text-sidebar-muted-foreground active:bg-sidebar-row-hover ${compact ? "size-12" : "size-13"}`}
          >
            <RefreshCwIcon size={18} strokeWidth={1.6} aria-hidden />
          </button>
        }
      />
    );
  }
  if (pending)
    return (
      <span
        aria-hidden
        data-pac-work-lead="pending"
        className={`grid shrink-0 place-items-center self-center ${compact ? "size-12" : "size-13"}`}
      >
        {phone ? (
          <LoaderCircleIcon size={17} className="motion-safe:animate-spin" />
        ) : (
          <span className="size-7 rounded-full bg-sidebar-foreground/5" />
        )}
      </span>
    );
  const label = gt`Create a supervisor`;
  return (
    <SharedTooltipTrigger
      side="right"
      label={label}
      render={
        <button
          type="button"
          data-pac-work-lead="empty"
          aria-label={label}
          disabled={!onClick}
          onClick={onClick}
          className={`grid shrink-0 place-items-center rounded-full text-sidebar-muted-foreground enabled:hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus disabled:opacity-55 ${compact ? "size-12" : "size-13"}`}
        >
          <BotIcon size={compact ? 25 : 30} strokeWidth={1.6} aria-hidden />
        </button>
      }
    />
  );
}

export function WorkspaceLead({ lead, selectedBotId, onOpen, offline }: WorkBotProps) {
  const gt = useGT();
  const label = gt`Lead bot` + " · " + lead.name;
  return (
    <SharedTooltipTrigger
      side="right"
      label={label}
      render={
        <button
          type="button"
          data-pac-work-lead=""
          aria-label={label}
          aria-current={selectedBotId === lead.botId ? "true" : undefined}
          className="shrink-0 self-center rounded-full bg-transparent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
          onClick={() => onOpen(lead.botId)}
        >
          <BotAvatar
            bot={lead}
            size={52}
            follow
            interactive
            state={projectBotState(lead, offline)}
          />
        </button>
      }
    />
  );
}

// Leave vertical scrolling to the sidebar once the strip reaches either end.
function scrollMembers(list: HTMLUListElement | null) {
  if (!list) return;
  const wheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.shiftKey || event.deltaX !== 0 || !event.deltaY) return;
    const before = list.scrollLeft;
    list.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : 1);
    if (before !== list.scrollLeft) event.preventDefault();
  };
  list.addEventListener("wheel", wheel, { passive: false });
  return () => list.removeEventListener("wheel", wheel);
}

export function WorkProjectMembers(
  props: Omit<WorkBotProps, "lead"> & {
    readonly lead: Bot | undefined;
    readonly members: readonly Bot[];
  },
) {
  const roster = props.lead ? [props.lead, ...props.members] : props.members;
  const gt = useGT();
  const [open, setOpen] = useState(false);

  return (
    <div className="flex h-10.5 items-center gap-2 px-3 pb-1 text-xs text-sidebar-muted-foreground">
      <ul
        ref={scrollMembers}
        data-pac-work-members=""
        className="flex h-full min-w-0 items-center gap-1.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none]"
      >
        <ProjectBotPills
          bots={props.members}
          selectedBotId={props.selectedBotId}
          onOpen={props.onOpen}
          offline={props.offline}
        />
      </ul>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <button
              type="button"
              data-pac-work-member-menu={props.members.length}
              className="ml-auto flex h-7 shrink-0 items-center gap-0.5 rounded-full px-1.5 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            />
          }
          aria-label={gt`Members` + " · " + props.members.length}
        >
          {props.members.length}
          <ChevronDownIcon size={12} />
        </PopoverTrigger>
        <PopoverPopup align="end" width="sm" padding="compact">
          <div className="max-h-72 overflow-y-auto overscroll-contain">
            {roster.map((bot) => {
              const active = bot === props.lead;
              return (
                <button
                  key={bot.botId}
                  type="button"
                  className="flex h-10 w-full min-w-0 items-center gap-2 rounded-lg px-1 text-sm hover:bg-accent"
                  onClick={() => {
                    setOpen(false);
                    props.onOpen(bot.botId);
                  }}
                >
                  <BotAvatar
                    bot={bot}
                    size={30}
                    motion={false}
                    state={projectBotState(bot, props.offline)}
                  />
                  <span className="truncate">{bot.name}</span>
                  {active && (
                    <span className="ml-auto px-2 text-primary">
                      <span className="sr-only">{gt`Lead bot`}</span>
                      <CrownIcon size={16} fill="currentColor" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
