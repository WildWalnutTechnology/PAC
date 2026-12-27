import { BotAvatar } from "@pac/mascot";
import type { Bot } from "@t3tools/pac-contracts";
import { useGT, useMessages } from "gt-react";
import {
  BotIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  FilesIcon,
  FolderIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  WorkflowIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
  PlusIcon,
  RefreshCwIcon,
  UsersIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { formatSpaceTime } from "../space/formatSpaceTime";
import type { SpaceEvent, SpaceNode, SpaceOverview } from "../space/spaceOverview.types";
import { PhoneProjectExplorer, type ProjectExplorer } from "./PhoneProjectExplorer";
import { TouchIcon } from "./TouchIcon";
import { taskGroup, TASK_GROUPS } from "./taskGroups";

export interface TouchProjectProps {
  readonly explorer?: ProjectExplorer | undefined;
  readonly overview: SpaceOverview;
  readonly records: readonly SpaceEvent[];
  readonly lead: Bot | undefined;
  readonly loading: boolean;
  readonly warning: string;
  readonly showChat: () => void;
  readonly onAdd: (() => void) | undefined;
  readonly onOpen: (node: SpaceNode) => void;
  readonly onBrowse: () => void;
  readonly onResult: (id: string) => void;
  readonly members: number;
  readonly onResources: (kind: "session" | "bot" | "all") => void;
  readonly onMembers: () => void;
  readonly onRefresh: () => void;
}

function ResourceRow(props: {
  icon: ReactNode;
  label: string;
  count: number;
  more?: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className="flex min-h-12 w-full items-center gap-3 py-2 text-start"
      onClick={props.onOpen}
    >
      {props.icon}
      <span className="flex-1">{props.label}</span>
      <span className="text-xs tabular-nums text-muted-foreground">
        {props.count}
        {props.more ? "+" : ""}
      </span>
      <ChevronRightIcon size={14} className="text-muted-foreground" />
    </button>
  );
}

/** Uses the same nodes, revision history and local supervisor as the desktop work tree. */
export function TouchProjectOverview(props: TouchProjectProps) {
  const gt = useGT();
  const resolve = useMessages();
  const { overview, lead, records, explorer } = props;
  const [limit, setLimit] = useState(6);
  if (explorer?.view) return <PhoneProjectExplorer {...props} explorer={explorer} />;
  const nodes = overview.nodes;
  const sessions = nodes.filter(
    (n) => n.kind === "session" && n.sessionRootId === n.id && !n.archivedSession,
  );
  const kindCount = (kind: SpaceNode["kind"]) => nodes.filter((n) => n.kind === kind).length;
  const conversations = sessions
    .map((node) => {
      const group = taskGroup(node.threadStatus ?? "idle");
      return { node, group, rank: group ? TASK_GROUPS.indexOf(group) : TASK_GROUPS.length };
    })
    .sort((a, b) => a.rank - b.rank);
  const states = {
    attention: gt({ context: "bot status" })`Needs you`,
    running: gt`Running`,
    review: gt`Ready to review`,
  };
  const visibleSessions = explorer ? 2 : 5;
  return (
    <div
      data-pac-project-summary=""
      data-phone-summary={explorer ? "" : undefined}
      className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both px-4 pt-3 pb-8"
    >
      <div className="mx-auto max-w-4xl space-y-3">
        <section>
          <div className="flex min-h-14 items-center gap-3">
            {lead ? (
              <BotAvatar bot={lead} size={45} motion={false} interactive={false} />
            ) : (
              <span className="grid size-11 shrink-0 place-items-center rounded-full bg-pac-running-pink/10 text-pac-running-pink">
                <BotIcon size={24} />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-base font-semibold">
                {lead?.name ?? gt`Supervisor bot`}
              </h2>
              <p className="text-xs text-pac-muted">
                {lead ? gt`Supervisor bot` + " · " : ""}
                {gt`Read only`}
              </p>
            </div>
            <button type="button" data-pac-project-chat="" onClick={props.showChat}>
              {explorer ? gt`Ask` : gt`Chat`}
            </button>
          </div>
          {explorer ? (
            <button
              type="button"
              className="mt-2 flex min-h-11 w-full items-center gap-2 text-start text-sm"
              onClick={() => explorer.select("files")}
            >
              {explorer.branch && <GitBranchIcon size={17} />}
              <span className="min-w-0 flex-1 truncate">
                {explorer.branch ?? gt`Project content`}
              </span>
              <span className="max-w-[55%] truncate text-muted-foreground">
                {explorer.computer}
              </span>
            </button>
          ) : (
            <button
              type="button"
              data-pac-touch-surface-card=""
              className="mt-2 flex min-h-11 w-full items-center gap-3 text-start text-sm text-muted-foreground"
              onClick={props.showChat}
            >
              <MessageCircleIcon size={17} />
              {gt`Ask about this project…`}
            </button>
          )}
        </section>
        {props.warning && (
          <p role="alert" className="text-sm wrap-anywhere text-pac-muted">
            {props.warning}
          </p>
        )}
        <div className="grid grid-cols-1 gap-x-5 gap-y-3 @min-[720px]/space:grid-cols-2">
          <section className="min-w-0">
            <header>
              <h2>{explorer ? gt`Project to-dos` : gt`Threads`}</h2>
              {props.onAdd && (
                <button type="button" onClick={props.onAdd}>
                  {!explorer && <PlusIcon size={15} />}
                  {gt`New thread`}
                </button>
              )}
            </header>
            <div data-pac-touch-surface-card="" className="divide-y divide-border">
              {conversations.slice(0, visibleSessions).map(({ node, group }) => (
                <button
                  key={node.id}
                  type="button"
                  className="flex min-h-15 w-full items-center gap-3 py-2 text-left"
                  onClick={() => props.onOpen(node)}
                >
                  {group === "review" ? (
                    <CircleCheckIcon className="text-pac-ok-text" size={18} />
                  ) : (
                    <CircleDashedIcon data-task-state={group} size={18} />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{node.label}</span>
                    <span className="mt-0.5 block truncate text-xs text-pac-muted">
                      {[
                        node.model,
                        group
                          ? states[group]
                          : node.date
                            ? formatSpaceTime(node.date, resolve)
                            : gt`Session`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <ChevronRightIcon className="text-muted-foreground" size={15} />
                </button>
              ))}
              {conversations.length === 0 && (
                <p className="py-4 text-sm text-muted-foreground">
                  {props.loading ? gt`Loading…` : gt`No threads yet`}
                </p>
              )}
              {!explorer && conversations.length > 5 && (
                <button
                  type="button"
                  className="min-h-11 w-full text-sm text-pac-focus"
                  onClick={() => props.onResources("session")}
                >{gt`View all`}</button>
              )}
            </div>
          </section>
          <section className="min-w-0">
            <header>
              <h2>{explorer ? gt`Resources` : gt`Project resources`}</h2>
              <button type="button" onClick={() => props.onResources("all")}>{gt`View all`}</button>
            </header>
            <div data-pac-touch-surface-card="" className="divide-y divide-border">
              <ResourceRow
                label={gt`Project files`}
                icon={explorer ? <TouchIcon name="files" size={30} /> : <FolderIcon size={18} />}
                count={kindCount("file")}
                more={Boolean(overview.moreFiles)}
                onOpen={props.onBrowse}
              />
              <ResourceRow
                label={gt`Threads`}
                icon={explorer ? <MessageCircleIcon size={21} /> : <MessagesSquareIcon size={18} />}
                count={sessions.length}
                onOpen={
                  explorer ? () => explorer.select("sessions") : () => props.onResources("session")
                }
              />
              {props.members > 0 && (
                <ResourceRow
                  label={gt`Members`}
                  icon={<UsersIcon size={18} />}
                  count={props.members}
                  onOpen={props.onMembers}
                />
              )}
              <ResourceRow
                label={explorer ? gt`Assistants` : gt`Bot`}
                icon={explorer ? <TouchIcon name="assistants" size={30} /> : <BotIcon size={18} />}
                count={kindCount("bot")}
                onOpen={() => props.onResources("bot")}
              />
            </div>
          </section>
        </div>
        {explorer && (
          <button
            type="button"
            data-work-primary=""
            className="mx-auto w-2/3"
            onClick={() => explorer.select("tree")}
          >
            <WorkflowIcon size={19} />
            {gt`Open work tree`}
          </button>
        )}
        <section>
          <header>
            <h2>{gt`Work timeline`}</h2>
            <button type="button" aria-label={gt`Refresh`} onClick={props.onRefresh}>
              <RefreshCwIcon size={16} />
            </button>
          </header>
          <div className="divide-y divide-border">
            {records.slice(0, limit).map((event) => (
              <button
                type="button"
                key={event.id}
                className="flex min-h-14 w-full items-center gap-3 py-2 text-start"
                onClick={() => props.onResult(event.id)}
              >
                {event.output ? <FilesIcon size={17} /> : <GitCommitHorizontalIcon size={17} />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{event.title}</span>
                  {event.actor && (
                    <span className="block truncate text-xs text-muted-foreground">
                      {event.actor}
                    </span>
                  )}
                </span>
                <time className="text-xs text-muted-foreground" dateTime={event.date}>
                  {formatSpaceTime(event.date, resolve)}
                </time>
              </button>
            ))}
            {records.length > limit && (
              <button
                type="button"
                className="min-h-11 w-full text-sm text-pac-focus"
                onClick={() => setLimit((value) => value + 20)}
              >{gt`Show more`}</button>
            )}
            {!records.length && (
              <p className="py-2 text-sm text-muted-foreground">
                {props.loading ? gt`Loading…` : gt`No dated work records yet.`}
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
