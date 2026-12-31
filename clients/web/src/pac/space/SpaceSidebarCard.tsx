import { useGT } from "gt-react";
import { BotIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import { pacConnectionTone, usePacConnectionLabel } from "../shell/PacComputerFilter";
import { EmptyWorkspaceLead, WorkProjectMembers, WorkspaceLead } from "../shell/WorkProjectBots";
import { pauseOffscreenLoop } from "../shell/windowRest";
import type {
  PacProjectNode,
  PacSidebarProject,
  PacSidebarThread,
  PacThreadStatus,
} from "../shell/workspaceSidebar.logic";
import { useSpaceTeam } from "./SpaceProjectTeam";

interface CardProps {
  readonly selected: boolean;
  /** Sits where a Work card has its add button. */
  readonly actions: ReactNode;
  readonly onOpen: () => void;
}

/** The Work list's project card. It opens the project instead of listing its sessions. */
export function SpaceSidebarCard(
  props: CardProps & {
    readonly title: string;
    readonly projectKey?: string;
    /** Follows the title in its tooltip. */
    readonly detail?: string | undefined;
    readonly running?: boolean;
    readonly offline?: boolean;
    readonly warning?: string | undefined;
    readonly lead?: ReactNode;
    readonly children?: ReactNode;
  },
) {
  const gt = useGT();
  const status = props.running ? gt({ context: "PAC thread status" })`Running` : props.warning;
  const detail = [status, props.detail].filter(Boolean).join(" · ");
  return (
    <div
      data-pac-folder-card=""
      data-pac-work-card=""
      data-pac-space-current={props.selected ? "" : undefined}
      data-pac-project-key={props.projectKey}
    >
      {props.running && <span ref={pauseOffscreenLoop} aria-hidden data-pac-space-running="" />}
      <div data-pac-folder-top="">
        {props.lead ?? (
          <span
            aria-hidden
            data-pac-work-lead="empty"
            onClick={props.onOpen}
            className="grid size-13 shrink-0 cursor-pointer place-items-center text-sidebar-muted-foreground"
          >
            <BotIcon size={30} strokeWidth={1.6} />
          </span>
        )}
        <SharedTooltipTrigger
          side="right"
          label={
            <>
              {props.title}
              {detail && <div className="text-xs text-pac-muted">{detail}</div>}
            </>
          }
          render={
            <button
              type="button"
              data-pac-folder-tab=""
              aria-current={props.selected ? "page" : undefined}
              aria-description={status}
              onClick={props.onOpen}
              className="cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
            >
              <span
                className={cn(
                  "min-w-0 truncate text-sm leading-5 font-semibold",
                  props.offline ? "text-sidebar-muted-foreground" : "text-sidebar-foreground",
                )}
              >
                {props.title}
              </span>
              {props.warning && (
                <TriangleAlertIcon aria-hidden size={14} className="shrink-0 text-warning" />
              )}
            </button>
          }
        />
        <div data-pac-folder-pocket="">{props.actions}</div>
      </div>
      {props.children}
    </div>
  );
}

export function SpaceSidebarProject<P extends PacSidebarProject, T extends PacSidebarThread>(
  props: CardProps & {
    readonly node: PacProjectNode<P, T>;
    readonly resolveStatus: (thread: T) => PacThreadStatus;
    readonly onOpenBot: (id: string) => void;
  },
) {
  const { computer, key, project } = props.node;
  const { bots, models, retry, role, running } = useSpaceTeam(props);
  const connectionLabel = usePacConnectionLabel();
  const tone = computer && pacConnectionTone(computer.phase);
  const offline = tone === "offline";
  const lead = role.state === "assigned" ? role.lead : undefined;
  const members = bots.filter((bot) => bot !== lead);
  const team = { selectedBotId: undefined, onOpen: props.onOpenBot, offline };
  return (
    <SpaceSidebarCard
      title={project.title}
      projectKey={key}
      detail={Array.from(models.values()).join(" · ")}
      running={running}
      offline={offline}
      warning={
        computer && (offline || tone === "check-failed")
          ? computer.label + " · " + connectionLabel(computer.phase)
          : undefined
      }
      selected={props.selected}
      lead={
        lead ? (
          <WorkspaceLead lead={lead} {...team} />
        ) : project.workspaceRoot && role.state !== "empty" ? (
          <EmptyWorkspaceLead
            pending={role.state === "pending"}
            onClick={undefined}
            retry={role.state === "unavailable" ? retry : undefined}
          />
        ) : undefined
      }
      actions={props.actions}
      onOpen={props.onOpen}
    >
      {members.length > 0 && <WorkProjectMembers lead={lead} members={members} {...team} />}
    </SpaceSidebarCard>
  );
}
