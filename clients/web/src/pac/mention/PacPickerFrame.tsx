import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { msg, useMessages, type Msg } from "gt-react";
import {
  BlocksIcon,
  BotIcon,
  BoxesIcon,
  Clock3Icon,
  EllipsisIcon,
  FolderIcon,
  LayoutGridIcon,
  MessagesSquareIcon,
  MonitorIcon,
  PlugIcon,
  QuoteIcon,
  ShapesIcon,
  TerminalIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import type { ComposerCommandItem } from "~/components/chat/ComposerCommandMenu";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";
import type { PickerCategory, PickerNavigation } from "./pickerCategories";

export const SECTION_LABELS: Record<PickerCategory, string | Msg> = {
  all: msg("All"),
  recent: msg({ context: "@ picker tab: recently used" })`Recent`,
  devices: msg({ context: "@ picker tab" })`Computers`,
  bots: msg({ context: "@ picker tab" })`Bots`,
  apps: msg({ context: "@ picker tab" })`Apps`,
  threads: msg({ context: "@ picker tab" })`Sessions`,
  files: msg({ context: "@ picker tab" })`Files`,
  outputs: msg({ context: "@ picker tab: earlier replies" })`Output`,
  session: msg({ context: "/ picker group" })`Commands`,
  agent: msg({ context: "/ picker group" })`Agent`,
  skill: msg({ context: "/ picker group" })`Skills`,
  mcp: "MCP",
  "pull-request": msg({ context: "# picker group" })`Pull requests`,
  model: msg({ context: "command picker group" })`Models`,
  other: msg({ context: "command picker group" })`More`,
};
const categoriesLabel = msg("Categories");
const icons: Record<PickerCategory, LucideIcon> = {
  all: LayoutGridIcon,
  recent: Clock3Icon,
  devices: MonitorIcon,
  bots: BotIcon,
  apps: BlocksIcon,
  threads: MessagesSquareIcon,
  files: FolderIcon,
  outputs: QuoteIcon,
  session: TerminalIcon,
  agent: BotIcon,
  skill: ShapesIcon,
  mcp: PlugIcon,
  "pull-request": PullRequestGlyph.pullRequest,
  model: BoxesIcon,
  other: EllipsisIcon,
};

export function PacPickerFrame(props: {
  readonly navigation: PickerNavigation;
  readonly item: ComposerCommandItem | undefined;
  readonly kind: PickerCategory | undefined;
  readonly icon: ReactNode;
  readonly source?: string | undefined;
  readonly children: ReactNode;
}) {
  const m = useMessages();
  const { navigation, item, kind } = props;
  const section = kind ? m(SECTION_LABELS[kind]) : "";
  const source =
    props.source ??
    (item?.type === "model"
      ? item.providerDisplayName
      : item?.type === "path"
        ? item.path
        : item?.type === "pac-device"
          ? item.slug
          : undefined);
  const description = item?.description.trim();
  return (
    <div data-pac-picker-frame="">
      <div data-pac-picker-rail="" role="group" aria-label={m(categoriesLabel)}>
        {navigation.categories.map((category) => {
          const Icon = icons[category];
          const label = m(SECTION_LABELS[category]);
          return (
            <Tooltip key={category}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={label}
                    aria-pressed={navigation.current === category}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => navigation.select(category)}
                  />
                }
              >
                <Icon aria-hidden size={18} />
              </TooltipTrigger>
              <TooltipPopup side="right">{label}</TooltipPopup>
            </Tooltip>
          );
        })}
      </div>
      <div data-pac-picker-list="">{props.children}</div>
      {item && (
        <aside data-pac-picker-detail="" key={item.id}>
          <div data-pac-picker-kind="">{section}</div>
          <div data-pac-picker-name="">
            {props.icon}
            <span>{item.label}</span>
          </div>
          {description && description !== section && description !== item.label && (
            <p>{description}</p>
          )}
          {source && source !== description && source !== item.label && source !== section && (
            <p data-pac-picker-source="">{source}</p>
          )}
        </aside>
      )}
    </div>
  );
}
