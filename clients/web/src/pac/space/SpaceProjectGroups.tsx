import { BotAvatar } from "@pac/mascot";
import { projectBotState } from "../bots/ProjectBotRows";
import { useRouter } from "@tanstack/react-router";
import type { SpaceSummary } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon, FolderIcon, FolderSyncIcon, PinIcon } from "lucide-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { projectIconColorClassName } from "~/projectIconColors";
import { deriveProjectIdentity } from "~/projectIdentity";
import { PAC_SPACE_COLLABORATION_ENABLED } from "../spaceFeature";
import { pacPagePath } from "../pages.logic";
import {
  resolvePacThreadStatus,
  type PacSidebarThread,
  type PacThreadBranchGroup,
} from "../shell/workspaceSidebar.logic";
import { openWorkspaceBot } from "../workspace/openWorkspaceConversation";
import type { PacComputer } from "../workspace/computers.logic";
import type { useSpaceProjects } from "./projectSpace";
import { isReceivedSpace } from "./spaceLibrary.logic";
import { SpaceAvatarStack } from "./SpaceAvatarStack";
import { SpaceProjectSessions } from "./SpaceProjectSessions";
import { useSpaceTeam } from "./SpaceProjectTeam";
import { useSpaceProjectGroups } from "./useSpaceProjectGroups";

type Project = ReturnType<typeof useSpaceProjects>[number];
type Item = ReturnType<typeof useSpaceProjectGroups>["sections"][number]["items"][number];

interface CardProps {
  readonly title: string;
  readonly pinned: boolean;
  readonly space: SpaceSummary | undefined;
  readonly onOpen: () => void;
  readonly team?: ReturnType<typeof useSpaceTeam> & {
    readonly project: Project;
    readonly leadId: string | undefined;
    readonly openBot: (botId: string) => void;
    readonly groups: readonly PacThreadBranchGroup<PacSidebarThread>[];
  };
}

function ProjectCard({ title, pinned, space, onOpen, team }: CardProps) {
  const gt = useGT();
  const shared = space && isReceivedSpace(space);
  const Icon = shared ? FolderSyncIcon : FolderIcon;
  const icon = team?.project.projectIcon;
  const color =
    icon && "color" in icon
      ? icon.color
      : deriveProjectIdentity(team?.project.id ?? space?.id ?? title).color;
  const tone = projectIconColorClassName(color);
  const lead = team?.bots.find((bot) => bot.botId === team.leadId);
  const members = team?.bots.filter((bot) => bot !== lead) ?? [];
  const hasBots = members.length > 0;
  return (
    <article
      className={cn(
        "relative isolate min-w-0 rounded-pac-card border bg-pac-card p-4 transition-colors hover:border-foreground/20 has-[button:focus-visible]:border-pac-focus [&_button]:cursor-pointer",
        pinned ? "border-pac-action/20" : "border-border",
      )}
    >
      <header
        className={cn(
          "-m-4 grid items-center gap-3 rounded-[inherit] p-4",
          PAC_SPACE_COLLABORATION_ENABLED || hasBots
            ? "grid-cols-[minmax(0,1fr)_auto]"
            : "grid-cols-1",
          PAC_SPACE_COLLABORATION_ENABLED &&
            hasBots &&
            "@min-[620px]/space:grid-cols-[minmax(0,1fr)_auto_auto]",
          pinned && [tone, "bg-linear-to-b from-current/10 to-transparent"],
        )}
      >
        <div className="flex min-w-0 items-center gap-3">
          {lead && team ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`Lead bot` + " · " + lead.name}
                    onClick={() => team.openBot(lead.botId)}
                    className="relative z-10 grid size-11 shrink-0 place-items-center rounded-xl hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                  />
                }
              >
                <BotAvatar
                  bot={lead}
                  state={projectBotState(lead)}
                  size={44}
                  crop="tight"
                  motion={false}
                  interactive={false}
                />
              </TooltipTrigger>
              <TooltipPopup>{gt`Lead bot` + " · " + lead.name}</TooltipPopup>
            </Tooltip>
          ) : (
            <span
              className={cn(
                "grid size-11 shrink-0 place-items-center rounded-xl bg-current/12 ring-1 ring-current/15 ring-inset",
                tone,
              )}
            >
              <Icon size={22} strokeWidth={1.75} className="fill-current/10" />
            </span>
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={onOpen}
                aria-description={
                  team?.running ? gt({ context: "PAC thread status" })`Running` : undefined
                }
                className={cn(
                  // The global button blur would make the title the containing block for the card hit area.
                  "min-w-0 text-left wrap-anywhere font-semibold text-foreground backdrop-filter-none! after:absolute after:inset-0 after:rounded-pac-card focus-visible:outline-none",
                  pinned ? "text-lg" : "text-base",
                )}
              >
                {title}
              </button>
              {team?.running && (
                <span className="size-2 shrink-0 rounded-full bg-pac-running-blue" />
              )}
            </div>
            {space?.sharedFrom && (
              <span className="block truncate text-xs text-pac-muted">
                {[space.sharedFrom.computer, space.sharedFrom.owner].filter(Boolean).join(" · ")}
              </span>
            )}
          </div>
        </div>
        {team && hasBots && (
          <div className="flex min-w-0 flex-wrap gap-1.5 text-foreground @max-[620px]/space:col-span-full @max-[620px]/space:row-start-2 @min-[620px]/space:max-w-[40cqi] @min-[620px]/space:justify-end">
            {members.map((bot) => (
              <button
                key={bot.botId}
                type="button"
                onClick={() => team.openBot(bot.botId)}
                aria-label={gt`Bot` + " · " + bot.name}
                className="relative flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-full bg-foreground/5 pr-2.5 pl-1 text-xs font-medium hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
              >
                <BotAvatar bot={bot} state={projectBotState(bot)} size={21} motion={false} />
                <span className="truncate">{bot.name}</span>
              </button>
            ))}
          </div>
        )}
        <SpaceAvatarStack
          members={space?.members}
          isShared={Boolean(shared)}
          maxVisible={4}
          className={cn(
            "text-foreground",
            hasBots &&
              "@min-[620px]/space:border-l @min-[620px]/space:border-border @min-[620px]/space:pl-3",
          )}
        />
      </header>
      {team && team.groups.length > 0 && <SpaceProjectSessions groups={team.groups} />}
    </article>
  );
}

function TeamCard({
  node,
  ...props
}: Omit<CardProps, "team"> & {
  readonly node: Extract<Item, { node: unknown }>["node"];
}) {
  const router = useRouter();
  const team = useSpaceTeam({ node, resolveStatus: resolvePacThreadStatus });
  const openBot = (botId: string) => {
    const { environmentId, id: projectId } = node.project;
    void openWorkspaceBot(router, environmentId, projectId, botId);
  };
  return (
    <ProjectCard
      {...props}
      team={{
        ...team,
        project: node.project,
        openBot,
        groups: node.allGroups ?? node.visibleGroups,
      }}
    />
  );
}

export function SpaceProjectGroups(props: {
  readonly computer: PacComputer;
  readonly projects: Project[];
  readonly spaces: readonly SpaceSummary[];
  readonly onOpenProject: (project: Project) => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const { sections, byProject, toggle } = useSpaceProjectGroups(
    props.computer,
    props.projects,
    props.spaces,
  );
  return (
    <div className="space-y-6">
      {sections.map((section) => {
        const pinned = section.kind === "pinned";
        if (!section.items.length && section.kind !== "custom") return null;
        const label =
          section.kind === "custom"
            ? section.name
            : pinned
              ? gt({ context: "Work sidebar: pinned workspaces" })`Pinned`
              : gt`Projects`;
        return (
          <section key={section.id} data-space-group={section.kind}>
            <h2>
              <button
                type="button"
                onClick={() => toggle(section)}
                aria-expanded={!section.collapsed}
                className="flex min-h-8 w-full min-w-0 items-center gap-2 rounded-lg text-left text-base font-semibold hover:text-pac-action focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
              >
                {pinned && <PinIcon size={15} className="shrink-0 text-pac-action" />}
                <span className="truncate">{label}</span>
                <span className="text-xs font-normal text-pac-muted tabular-nums">
                  {section.items.length}
                </span>
                <ChevronDownIcon
                  size={14}
                  className={cn("shrink-0 text-pac-muted", section.collapsed && "-rotate-90")}
                />
              </button>
            </h2>
            {!section.collapsed && section.items.length > 0 && (
              <div className="mt-2 grid grid-cols-1 gap-3">
                {section.items.map((item) =>
                  "node" in item ? (
                    <TeamCard
                      key={item.key}
                      node={item.node}
                      pinned={pinned}
                      title={item.title}
                      space={byProject.get(item.node.project.id)}
                      onOpen={() => props.onOpenProject(item.node.project)}
                    />
                  ) : (
                    <ProjectCard
                      key={item.key}
                      pinned={pinned}
                      title={item.title}
                      space={item.space}
                      onOpen={() =>
                        void router.navigate({
                          to: pacPagePath("space", item.space.id),
                          search: {},
                        })
                      }
                    />
                  ),
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
