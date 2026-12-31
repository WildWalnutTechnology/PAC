import {
  resolveProviderSkillSourceKind,
  type ProviderSkillSourceKind,
} from "@t3tools/client-runtime/providerSkills";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import {
  ActivityIcon,
  BlocksIcon,
  BookOpenIcon,
  CircleHelpIcon,
  ClockIcon,
  FolderIcon,
  GlobeIcon,
  HammerIcon,
  LightbulbIcon,
  ListChecksIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
  Minimize2Icon,
  PackageIcon,
  PanelRightIcon,
  PlugIcon,
  PuzzleIcon,
  RotateCcwIcon,
  SettingsIcon,
  Share2Icon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  TargetIcon,
  TerminalIcon,
  UserRoundIcon,
  UsersIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";
import { memo, useLayoutEffect, useRef, useState } from "react";

import {
  composerSuggestionOptionId,
  type ComposerCommandItem,
} from "~/components/chat/ComposerCommandMenu";
import { PierreEntryIcon } from "~/components/chat/PierreEntryIcon";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { resolvePullRequestState } from "~/components/pullRequest/pullRequestPresentation";
import {
  Command,
  CommandGroup,
  CommandGroupLabel,
  CommandItem,
  CommandList,
} from "~/components/ui/command";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import type { ComposerTriggerKind } from "~/composer-logic";
import { cn } from "~/lib/utils";

import { DesktopGlyph } from "../desktop/glyphs";
import { pacAppGlyphKind } from "./PacDeviceMentionChip";
import { PacPickerFrame, SECTION_LABELS } from "./PacPickerFrame";
import {
  commandSectionOf,
  type CommandSectionKind,
  type PickerNavigation,
} from "./pickerCategories";

const LISTBOX_LABEL_BY_TRIGGER: Record<ComposerTriggerKind, string | Msg> = {
  path: msg("Files and folders"),
  "pull-request": msg("Pull requests"),
  "slash-command": msg("Commands"),
  skill: msg("Skills"),
};

const SKILL_SOURCE_LABELS: Record<ProviderSkillSourceKind, string | Msg> = {
  app: msg({ context: "skill source badge" })`App`,
  repo: msg({ context: "skill source badge" })`Repo`,
  project: msg({ context: "skill source badge" })`Project`,
  personal: msg({ context: "skill source badge" })`Personal`,
  system: msg({ context: "skill source badge" })`System`,
  other: msg({ context: "skill source badge" })`Provider`,
};

const SKILL_SOURCE_ICONS: Record<ProviderSkillSourceKind, LucideIcon> = {
  app: BlocksIcon,
  repo: FolderIcon,
  project: FolderIcon,
  personal: UserRoundIcon,
  system: SettingsIcon,
  other: PackageIcon,
};

/** Groups contiguous runs by section without altering keyboard traversal order. */
function groupCommandItems(items: ReadonlyArray<ComposerCommandItem>): Array<{
  readonly kind: CommandSectionKind;
  readonly items: ComposerCommandItem[];
}> {
  const groups: Array<{ kind: CommandSectionKind; items: ComposerCommandItem[] }> = [];
  for (const item of items) {
    const kind = commandSectionOf(item);
    const current = groups.at(-1);
    if (current && current.kind === kind) {
      current.items.push(item);
    } else {
      groups.push({ kind, items: [item] });
    }
  }
  return groups;
}

function renderSlashCommandIcon(rawName: string, className: string) {
  const name = rawName.replace(/^\//, "").toLowerCase();
  if (name === "create-app" || name === "app")
    return <HammerIcon aria-hidden="true" className={className} />;
  if (name === "model") return <SlidersHorizontalIcon aria-hidden="true" className={className} />;
  if (name === "side" || name === "btw")
    return <PanelRightIcon aria-hidden="true" className={className} />;
  if (name === "clear" || name === "reset" || name === "new")
    return <RotateCcwIcon aria-hidden="true" className={className} />;
  if (name === "plan") return <LightbulbIcon aria-hidden="true" className={className} />;
  if (name === "default") return <MessageSquareIcon aria-hidden="true" className={className} />;
  if (name === "goal") return <TargetIcon aria-hidden="true" className={className} />;
  if (name === "compact") return <Minimize2Icon aria-hidden="true" className={className} />;
  if (name === "schedule" || name === "loop" || name === "automation")
    return <ClockIcon aria-hidden="true" className={className} />;
  if (name === "browser") return <GlobeIcon aria-hidden="true" className={className} />;
  if (name === "grill-me" || name === "grill")
    return <ListChecksIcon aria-hidden="true" className={className} />;
  if (name === "teamwork" || name === "swarm")
    return <UsersIcon aria-hidden="true" className={className} />;
  if (name === "learn") return <BookOpenIcon aria-hidden="true" className={className} />;
  if (name === "boost") return <ZapIcon aria-hidden="true" className={className} />;
  if (name.startsWith("review") || name.includes("security"))
    return <ShieldCheckIcon aria-hidden="true" className={className} />;
  if (name === "status" || name === "cost" || name === "usage")
    return <ActivityIcon aria-hidden="true" className={className} />;
  if (name === "help") return <CircleHelpIcon aria-hidden="true" className={className} />;
  if (name === "mcp" || name.startsWith("plugin"))
    return <PuzzleIcon aria-hidden="true" className={className} />;
  if (name === "share" || name === "export")
    return <Share2Icon aria-hidden="true" className={className} />;
  return <TerminalIcon aria-hidden="true" className={className} />;
}

/**
 * Slash commands use the categorized picker. Skill and pull request triggers keep the compact list.
 */
export const PacCommandMenu = memo(function PacCommandMenu(props: {
  listId: string;
  items: ComposerCommandItem[];
  navigation: PickerNavigation;
  resolvedTheme: "light" | "dark";
  isLoading: boolean;
  triggerKind: ComposerTriggerKind | null;
  emptyStateText?: string;
  activeItemId: string | null;
  onHighlightedItemChange: (itemId: string | null) => void;
  onSelect: (item: ComposerCommandItem) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const listRef = useRef<HTMLDivElement>(null);
  const pointerHighlightedItemIdRef = useRef<string | null>(null);

  const onPointerHighlight = (itemId: string) => {
    pointerHighlightedItemIdRef.current = itemId;
    props.onHighlightedItemChange(itemId);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the highlighted row into view
  useLayoutEffect(() => {
    const pointerId = pointerHighlightedItemIdRef.current;
    pointerHighlightedItemIdRef.current = null;
    if (!props.activeItemId || !listRef.current) return;
    if (pointerId === props.activeItemId) return;
    listRef.current
      .querySelector<HTMLElement>(`[data-composer-item-id="${CSS.escape(props.activeItemId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [props.activeItemId]);

  const groups = groupCommandItems(props.items);
  const current = props.items.find((item) => item.id === props.activeItemId);
  const rail = props.triggerKind === "slash-command";

  const emptyText = props.isLoading
    ? props.triggerKind === "skill" || props.triggerKind === "slash-command"
      ? gt`Searching commands and skills…`
      : props.triggerKind === "pull-request"
        ? gt`Finding pull request…`
        : gt`Searching…`
    : (props.emptyStateText ??
      (props.triggerKind === "skill"
        ? gt`No skills found. Try / to browse commands.`
        : gt`No matching command.`));

  const list =
    groups.length > 0 ? (
      <CommandList
        id={props.listId}
        aria-label={
          props.triggerKind ? m(LISTBOX_LABEL_BY_TRIGGER[props.triggerKind]) : gt`Commands`
        }
        className="max-h-80 min-h-0 scroll-pb-2"
      >
        {groups.map((group) => (
          <CommandGroup key={`${group.kind}:${group.items[0]?.id ?? ""}`}>
            <CommandGroupLabel>{m(SECTION_LABELS[group.kind])}</CommandGroupLabel>
            {group.items.map((item) => (
              <PacCommandRow
                key={item.id}
                optionId={composerSuggestionOptionId(props.listId, item.id)}
                item={item}
                triggerKind={props.triggerKind}
                resolvedTheme={props.resolvedTheme}
                isActive={props.activeItemId === item.id}
                onPointerHighlight={onPointerHighlight}
                onSelect={props.onSelect}
              />
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    ) : (
      <div className="px-4 py-4">
        <p className="text-xs text-pac-muted">{emptyText}</p>
      </div>
    );
  return (
    <Command
      autoHighlight={false}
      mode="none"
      onItemHighlighted={(highlightedValue, { reason }) => {
        const itemId = typeof highlightedValue === "string" ? highlightedValue : null;
        if (reason === "pointer" && itemId !== null && itemId !== props.activeItemId) {
          onPointerHighlight(itemId);
          return;
        }
        if (reason === "pointer" && itemId === null && rail) return;
        pointerHighlightedItemIdRef.current = null;
        props.onHighlightedItemChange(itemId);
      }}
    >
      <div
        ref={listRef}
        className="flex min-h-0 w-full flex-col overflow-hidden"
        data-composer-command-drawer="true"
        data-pac-composer-menu="true"
      >
        {rail ? (
          <PacPickerFrame
            navigation={props.navigation}
            item={current}
            kind={current ? commandSectionOf(current) : undefined}
            icon={current && <PacCommandIcon item={current} resolvedTheme={props.resolvedTheme} />}
            source={
              current?.type === "skill"
                ? m(SKILL_SOURCE_LABELS[resolveProviderSkillSourceKind(current.skill)])
                : current?.type === "pac-capability"
                  ? current.source
                  : undefined
            }
          >
            {list}
          </PacPickerFrame>
        ) : (
          list
        )}
      </div>
    </Command>
  );
});

const PacCommandRow = memo(function PacCommandRow(props: {
  optionId: string;
  item: ComposerCommandItem;
  triggerKind: ComposerTriggerKind | null;
  resolvedTheme: "light" | "dark";
  isActive: boolean;
  onPointerHighlight: (itemId: string) => void;
  onSelect: (item: ComposerCommandItem) => void;
}) {
  const m = useMessages();
  const { item } = props;
  const [truncated, setTruncated] = useState(false);
  const skillSourceKind = item.type === "skill" ? resolveProviderSkillSourceKind(item.skill) : null;
  const isSlashSkill =
    props.triggerKind === "slash-command" && item.type === "skill" ? item.skill : null;
  const source = skillSourceKind
    ? m(SKILL_SOURCE_LABELS[skillSourceKind])
    : item.type === "pac-capability"
      ? item.source
      : null;

  return (
    <CommandItem
      render={<div id={props.optionId} />}
      aria-selected={props.isActive}
      value={item.id}
      data-composer-item-id={item.id}
      active={props.isActive}
      onMouseMove={() => {
        if (!props.isActive) props.onPointerHighlight(item.id);
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => props.onSelect(item)}
    >
      <PacCommandIcon item={item} resolvedTheme={props.resolvedTheme} />
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span
          className={cn(
            "min-w-0 shrink-0 truncate font-sans text-pac-sm font-medium text-pac-fg",
            item.type === "pac-capability" || isSlashSkill
              ? "max-w-[70%] only:max-w-full"
              : "max-w-[45%]",
          )}
        >
          {isSlashSkill ? (
            <>
              <span className="text-pac-dim">/skill:</span>
              {formatProviderSkillDisplayName(isSlashSkill)}
            </>
          ) : (
            item.label
          )}
        </span>
        {item.description ? (
          <Tooltip open={truncated ? undefined : false}>
            <TooltipTrigger
              tabIndex={-1}
              render={
                <span
                  data-pac-picker-summary=""
                  onMouseEnter={(event) => {
                    const el = event.currentTarget;
                    setTruncated(el.scrollWidth > el.clientWidth);
                  }}
                  onMouseLeave={() => setTruncated(false)}
                  className="min-w-0 flex-1 truncate text-left text-xs text-pac-dim"
                />
              }
            >
              {item.description}
            </TooltipTrigger>
            <TooltipPopup>{item.description}</TooltipPopup>
          </Tooltip>
        ) : null}
      </span>
      {source ? (
        <span className="ms-auto max-w-[35%] shrink-0 truncate rounded-full border border-pac-action/14 px-2 py-0.5 text-2xs leading-none text-pac-dim">
          {source}
        </span>
      ) : null}
    </CommandItem>
  );
});

function PacCommandIcon(props: { item: ComposerCommandItem; resolvedTheme: "light" | "dark" }) {
  const m = useMessages();
  const { item } = props;
  const className = "size-4 shrink-0 text-pac-muted";
  switch (item.type) {
    case "slash-command":
    case "provider-slash-command":
      return renderSlashCommandIcon(item.label, className);
    case "pac-app":
      return (
        <DesktopGlyph
          kind={pacAppGlyphKind(item.appId)}
          appId={item.appId}
          icon={item.icon}
          size={18}
          className="shrink-0"
        />
      );
    case "pac-capability":
      return item.kind === "mcp" ? (
        <PlugIcon aria-hidden="true" className={className} />
      ) : (
        <BookOpenIcon aria-hidden="true" className={className} />
      );
    case "skill": {
      const sourceKind = resolveProviderSkillSourceKind(item.skill);
      const Icon = SKILL_SOURCE_ICONS[sourceKind];
      return <Icon aria-hidden="true" className={className} />;
    }
    case "path":
      return (
        <PierreEntryIcon pathValue={item.path} kind={item.pathKind} theme={props.resolvedTheme} />
      );
    case "thread":
      return <MessagesSquareIcon aria-hidden="true" className={className} />;
    case "environment":
      return (
        <EnvironmentMachineIcon kind={item.machine} aria-hidden="true" className={className} />
      );
    case "model":
      return (
        <ProviderInstanceIcon
          driverKind={item.driverKind}
          displayName={item.providerDisplayName}
          acpRegistryAgentId={item.acpRegistryAgentId}
          acpRegistryIconUrl={item.acpRegistryIconUrl}
          className="size-4 shrink-0"
          iconClassName="size-4"
        />
      );
    case "pull-request": {
      const presentation = resolvePullRequestState(item.pullRequest, m);
      return (
        <presentation.Icon
          role="img"
          aria-label={presentation.label}
          className={cn("size-4 shrink-0", presentation.toneClassName)}
        />
      );
    }
    default:
      return <TerminalIcon aria-hidden="true" className={className} />;
  }
}
