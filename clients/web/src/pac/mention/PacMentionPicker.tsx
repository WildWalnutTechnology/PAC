import { TouchLoading } from "../cache/PhoneLoading";
import { PAC_LOCAL_MENTION_ID } from "@t3tools/pac-contracts";
import { type Msg, msg, useGT, useMessages } from "gt-react";
import { BotIcon, PaletteIcon, MessagesSquareIcon, QuoteIcon } from "lucide-react";
import { memo, useLayoutEffect, useRef } from "react";

import {
  composerSuggestionOptionId,
  type ComposerCommandItem,
} from "~/components/chat/ComposerCommandMenu";
import { PierreEntryIcon } from "~/components/chat/PierreEntryIcon";
import {
  Command,
  CommandGroup,
  CommandGroupLabel,
  CommandItem,
  CommandList,
} from "~/components/ui/command";

import { DesktopGlyph } from "../desktop/glyphs";
import { pacAppGlyphKind } from "./PacDeviceMentionChip";
import { PacOsIcon, PacPlaceIcon } from "../workspace/PlaceIcon";
import type { PacDeviceBlocker } from "../workspace/computerLink.logic";
import type { PacUnavailableDevice } from "./mentionPicker.logic";
import type { PacMentionSection } from "./usePacMentionPicker";

import { PacPickerFrame, SECTION_LABELS } from "./PacPickerFrame";
import type { PickerNavigation } from "./pickerCategories";

const BLOCKER_LABELS: Record<PacDeviceBlocker, string | Msg> = {
  offline: msg({ context: "computer status" })`Offline`,
  "control-off": msg("“Let cloud computers control this device” is off there"),
  "not-set-up": msg("Open PAC on that device once to set it up"),
};

export const PacMentionPicker = memo(function PacMentionPicker(props: {
  listId: string;
  navigation: PickerNavigation;
  sections: ReadonlyArray<PacMentionSection>;
  unavailableDevices: ReadonlyArray<PacUnavailableDevice>;
  isLoading: boolean;
  /** For the Files tab: the upstream empty-state line. */
  filesEmptyText: string;
  query: string;
  resolvedTheme: "light" | "dark";
  activeItemId: string | null;
  onHighlightedItemChange: (itemId: string | null) => void;
  onSelect: (item: ComposerCommandItem) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const listRef = useRef<HTMLDivElement>(null);
  const pointerHighlight = useRef<string | null>(null);
  const highlight = (id: string | null) => {
    if (!id || id === props.activeItemId) return;
    pointerHighlight.current = id;
    props.onHighlightedItemChange(id);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the highlighted row's DOM node into view
  useLayoutEffect(() => {
    const pointerId = pointerHighlight.current;
    pointerHighlight.current = null;
    if (!props.activeItemId || !listRef.current || pointerId === props.activeItemId) return;
    listRef.current
      .querySelector<HTMLElement>(`[data-composer-item-id="${CSS.escape(props.activeItemId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [props.activeItemId]);

  const section = props.sections.find((group) =>
    group.items.some((item) => item.id === props.activeItemId),
  );
  const current = section?.items.find((item) => item.id === props.activeItemId);
  const hasRows =
    props.sections.some((section) => section.items.length > 0) ||
    props.unavailableDevices.length > 0;
  const typed = props.query.trim().length > 0;
  const hasDevicesSection = props.sections.some((section) => section.tab === "devices");
  const emptyText = props.isLoading ? (
    <TouchLoading />
  ) : typed ? (
    gt`Nothing matches ${{ query: props.query.trim() }}.`
  ) : (
    props.filesEmptyText || gt`No mentionable items yet.`
  );

  const renderUnavailableDevices = () =>
    props.unavailableDevices.map((device) => (
      <div
        key={device.id}
        aria-disabled="true"
        data-pac-mention-unavailable={device.id}
        className="flex min-h-9 cursor-default items-center gap-2 rounded-lg px-3 opacity-45"
      >
        <PacOsIcon os={device.os} className="size-4 shrink-0 text-pac-dim" />
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="min-w-0 shrink-0 truncate text-pac-sm font-medium text-pac-fg">
            {device.name}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs text-pac-dim">
            {m(BLOCKER_LABELS[device.blocker])}
          </span>
        </span>
      </div>
    ));

  return (
    <Command
      autoHighlight={false}
      mode="none"
      onItemHighlighted={(value) => {
        highlight(typeof value === "string" ? value : null);
      }}
    >
      <div
        ref={listRef}
        className="flex min-h-0 w-full flex-col overflow-hidden"
        data-composer-command-drawer="true"
        data-pac-mention-picker="true"
        data-pac-mention-filtered={typed || undefined}
      >
        <PacPickerFrame
          navigation={props.navigation}
          item={current}
          kind={section?.tab}
          icon={current && <PacMentionIcon item={current} resolvedTheme={props.resolvedTheme} />}
        >
          {hasRows ? (
            <CommandList
              id={props.listId}
              aria-label={gt`Mention`}
              className="max-h-80 min-h-0 scroll-pb-2"
            >
              {props.sections.map((section) => {
                if (section.items.length === 0) return null;
                const sectionLabel = m(SECTION_LABELS[section.tab]);
                return (
                  <CommandGroup key={section.tab}>
                    <CommandGroupLabel>{sectionLabel}</CommandGroupLabel>
                    {section.items.map((item) => {
                      const redundantCategory =
                        section.tab !== "recent" &&
                        item.description.trim().toLowerCase() === sectionLabel.trim().toLowerCase();
                      return (
                        <PacMentionRow
                          key={item.id}
                          optionId={composerSuggestionOptionId(props.listId, item.id)}
                          item={item}
                          hideDescription={redundantCategory}
                          resolvedTheme={props.resolvedTheme}
                          isActive={props.activeItemId === item.id}
                          onHighlight={highlight}
                          onSelect={props.onSelect}
                        />
                      );
                    })}
                    {section.tab === "devices" && props.unavailableDevices.length > 0
                      ? renderUnavailableDevices()
                      : null}
                  </CommandGroup>
                );
              })}
              {!hasDevicesSection && props.unavailableDevices.length > 0 ? (
                <CommandGroup key="devices-unavailable">
                  <CommandGroupLabel>{m(SECTION_LABELS.devices)}</CommandGroupLabel>
                  {renderUnavailableDevices()}
                </CommandGroup>
              ) : null}
            </CommandList>
          ) : (
            <div className="px-4 py-4">
              <p className="text-xs text-pac-muted">{emptyText}</p>
            </div>
          )}
        </PacPickerFrame>
      </div>
    </Command>
  );
});

const PacMentionRow = memo(function PacMentionRow(props: {
  optionId: string;
  item: ComposerCommandItem;
  hideDescription?: boolean;
  resolvedTheme: "light" | "dark";
  isActive: boolean;
  onHighlight: (itemId: string | null) => void;
  onSelect: (item: ComposerCommandItem) => void;
}) {
  const { item } = props;
  const description = props.hideDescription ? "" : item.description;
  return (
    <CommandItem
      render={<div id={props.optionId} />}
      aria-selected={props.isActive}
      value={item.id}
      data-composer-item-id={item.id}
      data-pac-computer={item.type === "pac-here" || item.type === "pac-device" ? "" : undefined}
      active={props.isActive}
      onMouseMove={() => {
        if (!props.isActive) props.onHighlight(item.id);
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => props.onSelect(item)}
    >
      <PacMentionIcon item={item} resolvedTheme={props.resolvedTheme} />
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="min-w-0 max-w-[55%] shrink-0 truncate font-sans text-pac-sm font-medium text-pac-fg">
          {item.label}
        </span>
        {description ? (
          <span
            data-pac-picker-summary=""
            className="min-w-0 flex-1 truncate text-left text-xs text-pac-dim"
          >
            {description}
          </span>
        ) : null}
      </span>
    </CommandItem>
  );
});

function PacMentionIcon(props: { item: ComposerCommandItem; resolvedTheme: "light" | "dark" }) {
  const { item } = props;
  const className = "size-4 shrink-0 text-pac-muted";
  switch (item.type) {
    case "path":
      return (
        <PierreEntryIcon pathValue={item.path} kind={item.pathKind} theme={props.resolvedTheme} />
      );
    case "thread":
      return <MessagesSquareIcon aria-hidden="true" className={className} />;
    case "environment":
    case "pac-here":
      return (
        <PacPlaceIcon
          kind={item.id === PAC_LOCAL_MENTION_ID ? "device" : "cloud"}
          os={null}
          className={className}
        />
      );
    case "pac-bot":
      return <BotIcon aria-hidden className={className} />;
    case "pac-device":
      return <PacOsIcon os={item.os} className={className} />;
    case "pac-theme":
      return <PaletteIcon aria-hidden className={className} />;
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
    case "pac-output":
      return <QuoteIcon aria-hidden="true" className={className} />;
    default:
      return null;
  }
}
