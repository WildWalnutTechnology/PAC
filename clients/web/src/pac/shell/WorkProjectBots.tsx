import { BotAvatar } from "@pac/mascot";
import { SPACE, type SpaceTeam, type Bot } from "@t3tools/pac-contracts";
import { BotIcon, ChevronDownIcon, CrownIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { usePacApiFor } from "../usePacApi";
import { currentPacApi, pacCache, pacCacheKey, pacReadName, usePacCached } from "../cache/pacCache";
import { workTeamReads } from "./workTeamReads";
import { useGT } from "gt-react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { initialLayout, TreeLayout } from "../space/spaceTreeEdits";
import { usePacWorkspaceSidebarStore } from "./workspaceSidebarStore";
import { projectTreeKey } from "./useWorkspaceTrees";
import {
  projectBotState,
  projectTeamBots,
  ProjectBotPills,
  useProjectBotList,
} from "../bots/ProjectBotRows";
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
export function useProjectTeam(project: PacSidebarProject | undefined, watch = false) {
  const root = project?.workspaceRoot;
  const { data } = useProjectBotList(root ? project.environmentId : null, watch);
  const api = usePacApiFor(root ? project.environmentId : null);
  const scope = project?.environmentId;
  const id = root ? project.id : undefined;
  const key = scope && id ? pacCacheKey(scope, pacReadName(SPACE.collaboration(id))) : null;
  const savedTeam = usePacCached<SpaceTeam>(key)?.data;
  const team = Array.isArray(savedTeam?.members) ? savedTeam : undefined;
  const pinned = project?.pinnedAt != null;
  const [unavailable, setUnavailable] = useState<string>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mounted cards join the connection queue and retry a missing read on focus.
  useEffect(() => {
    if (!api || !scope || !id || !key) return;
    const read = workTeamReads(api, scope);
    let timer: number | undefined;
    let release: (() => void) | undefined;
    const load = () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", load);
      release?.();
      release = read(id, pinned ? "pinned" : "card", () => {
        if (currentPacApi(api) !== api) return;
        const saved = pacCache.read(key)?.data as SpaceTeam | undefined;
        if (!Array.isArray(saved?.members)) {
          setUnavailable(key);
          timer = window.setTimeout(load, 30_000);
          window.addEventListener("focus", load, { once: true });
        } else {
          setUnavailable(undefined);
        }
      });
    };
    load();
    return () => {
      release?.();
      window.removeEventListener("focus", load);
      window.clearTimeout(timer);
    };
  }, [api, scope, id, key, pinned]);
  const user = usePacWorkspaceSidebarStore((state) => state.userKey);
  const [layout] = useLocalStorage(
    project ? projectTreeKey(user, project) : "pac:space-tree:inactive",
    initialLayout,
    TreeLayout,
  );
  // An unresolved team is not an empty team. In particular, do not show the
  // supervisor among folder members while the collaboration read is in flight.
  const pending = !!key && (!team || (!!team.leadId && !data?.bots));
  // Older hosts may not serve a team. Keep their folder bots accessible after
  // a failed read without claiming that a supervisor has been assigned.
  const bots =
    root && (!pending || unavailable === key)
      ? projectTeamBots(data?.bots, root, team, layout.order)
      : [];
  return { bots, team, pending };
}

export function useWorkspaceBots(project: PacSidebarProject | undefined) {
  const { bots, team, pending } = useProjectTeam(project, true);
  const lead = team?.leadId ? bots.find((bot) => bot.botId === team.leadId) : undefined;
  return {
    lead,
    pending: pending || (!!team?.leadId && !lead),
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
}: {
  pending: boolean;
  onClick: (() => void) | undefined;
  compact?: boolean;
}) {
  const gt = useGT();
  if (pending)
    return (
      <span
        aria-hidden
        data-pac-work-lead="pending"
        className={`grid shrink-0 place-items-center self-center ${compact ? "size-12" : "size-13"}`}
      >
        <span className="size-7 rounded-full bg-sidebar-foreground/5" />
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
