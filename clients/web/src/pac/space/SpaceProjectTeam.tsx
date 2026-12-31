import { BotAvatar } from "@pac/mascot";
import { projectBotState } from "../bots/ProjectBotRows";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";
import { useProjectTeam } from "../shell/WorkProjectBots";
import { PacModelIcon } from "../shell/PacSidebarVisuals";
import { pauseOffscreenLoop } from "../shell/windowRest";
import {
  resolvePacModelKindFromText,
  type PacProjectNode,
  type PacSidebarProject,
  type PacSidebarThread,
  type PacThreadStatus,
} from "../shell/workspaceSidebar.logic";

interface CardActions {
  readonly selected: boolean;
  readonly menu: ReactNode;
  readonly members: ReactNode;
  readonly onOpen: () => void;
}
export function SpaceCard(
  props: CardActions & {
    readonly name: string;
    readonly running?: boolean;
    readonly source?: string | undefined;
    readonly projectKey?: string | undefined;
    readonly children?: ReactNode;
  },
) {
  const gt = useGT();
  const status = props.running ? gt({ context: "PAC thread status" })`Running` : undefined;
  return (
    <div
      data-pac-folder-card=""
      data-pac-space-card="true"
      data-pac-project-key={props.projectKey}
      data-pac-space-selected={props.selected ? "true" : undefined}
      className="isolate flex min-w-0 flex-col gap-1 px-3 py-2"
    >
      {props.running && <span ref={pauseOffscreenLoop} aria-hidden data-pac-space-running="" />}
      <div className="flex min-w-0 items-center gap-1">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-description={status}
                aria-current={props.selected ? "page" : undefined}
                onClick={props.onOpen}
                className="line-clamp-2 min-h-7 min-w-0 flex-1 rounded-md text-left text-sm leading-5 font-medium wrap-anywhere outline-none after:absolute after:inset-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
              />
            }
          >
            {props.name}
          </TooltipTrigger>
          <TooltipPopup>
            {[props.name, status, props.source].filter(Boolean).join(" · ")}
          </TooltipPopup>
        </Tooltip>
        {props.menu}
        {props.members}
      </div>
      {props.children}
    </div>
  );
}

export function useSpaceTeam<P extends PacSidebarProject, T extends PacSidebarThread>(props: {
  readonly resolveStatus: (thread: T) => PacThreadStatus;
  readonly node: PacProjectNode<P, T>;
}) {
  const { project, allThreads } = props.node;
  const { bots, retry, role, team } = useProjectTeam(project);
  const running =
    props.node.computer?.phase === "connected" &&
    (bots.some((bot) => !bot.paused && bot.activity?.status === "running") ||
      allThreads.some((thread) => {
        const status = props.resolveStatus(thread);
        return status === "running" || status === "background";
      }));
  const models = new Map<string, string>();
  for (const value of [
    ...bots.map((bot) => bot.model),
    ...allThreads.map((thread) => thread.modelSelection?.model),
  ]) {
    const name = value?.trim();
    if (name && !models.has(name.toLowerCase())) models.set(name.toLowerCase(), name);
  }
  return { bots, models, retry, role, running, leadId: team?.leadId ?? undefined };
}

export function SpaceProjectTeam<P extends PacSidebarProject, T extends PacSidebarThread>(
  props: CardActions & {
    readonly phoneDrawer?: boolean;
    readonly resolveStatus: (thread: T) => PacThreadStatus;
    readonly node: PacProjectNode<P, T>;
    readonly onOpenBot: (id: string) => void;
  },
) {
  const gt = useGT();
  const { project } = props.node;
  const { bots, models, running } = useSpaceTeam(props);
  const names = Array.from(models.values());
  const first = names[0];
  const botLimit = 4;
  return (
    <SpaceCard
      name={project.title}
      projectKey={props.node.key}
      selected={props.selected}
      menu={props.menu}
      members={props.members}
      onOpen={props.onOpen}
      running={running}
    >
      {(bots.length > 0 || first) && (
        <div
          data-phone-space-team={props.phoneDrawer ? "" : undefined}
          className="flex min-w-0 items-center gap-2 text-xs text-sidebar-muted-foreground"
        >
          {bots.length > 0 && (
            <div className="flex shrink-0 items-center">
              {bots.slice(0, botLimit).map((bot) => (
                <Tooltip key={bot.botId}>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        onClick={() => props.onOpenBot(bot.botId)}
                        aria-label={gt`Bot` + " · " + bot.name}
                        className="relative grid size-6 place-items-center rounded-full hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                      />
                    }
                  >
                    <BotAvatar
                      bot={bot}
                      state={projectBotState(bot)}
                      size={props.phoneDrawer ? 32 : 20}
                      motion={false}
                    />
                  </TooltipTrigger>
                  <TooltipPopup>{bot.name}</TooltipPopup>
                </Tooltip>
              ))}
              {bots.length > botLimit && (
                <Popover>
                  <PopoverTrigger
                    aria-label={gt`BOTS` + " · " + bots.length}
                    render={
                      <button
                        type="button"
                        className="relative h-6 rounded-full px-1 tabular-nums hover:bg-sidebar-row-hover"
                      />
                    }
                  >
                    +{bots.length - botLimit}
                  </PopoverTrigger>
                  <PopoverPopup
                    padding="compact"
                    align={props.phoneDrawer ? "end" : "start"}
                    width="sm"
                    touchBackdrop={!!props.phoneDrawer}
                  >
                    <div className="max-h-64 overflow-y-auto">
                      {bots.slice(botLimit).map((bot) => (
                        <button
                          key={bot.botId}
                          type="button"
                          onClick={() => props.onOpenBot(bot.botId)}
                          className="flex h-9 w-full items-center gap-2 rounded-md px-1 text-sm hover:bg-accent"
                        >
                          <BotAvatar bot={bot} size={22} motion={false} />
                          <span className="truncate">{bot.name}</span>
                        </button>
                      ))}
                    </div>
                  </PopoverPopup>
                </Popover>
              )}
            </div>
          )}
          {first && (
            <Popover>
              <PopoverTrigger
                aria-label={gt`Models` + " · " + names.length}
                render={
                  <button
                    type="button"
                    className="relative flex h-6 min-w-0 items-center gap-1.5 rounded-md px-1 hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                  />
                }
              >
                <PacModelIcon
                  kind={resolvePacModelKindFromText([first])}
                  size={props.phoneDrawer ? 15 : 13}
                />
                <span className="truncate">{first}</span>
                {names.length > 1 && (
                  <span className="shrink-0 tabular-nums">+{names.length - 1}</span>
                )}
              </PopoverTrigger>
              <PopoverPopup
                padding="compact"
                align={props.phoneDrawer ? "end" : "start"}
                width="sm"
                touchBackdrop={!!props.phoneDrawer}
              >
                <ul className="max-h-64 overflow-y-auto overscroll-contain">
                  {names.map((name) => (
                    <li key={name} className="flex min-h-8 items-center gap-2 py-1 text-sm">
                      <PacModelIcon kind={resolvePacModelKindFromText([name])} size={14} />
                      <span className="min-w-0 wrap-anywhere">{name}</span>
                    </li>
                  ))}
                </ul>
              </PopoverPopup>
            </Popover>
          )}
        </div>
      )}
    </SpaceCard>
  );
}
