import type { ServerProvider } from "@t3tools/contracts";

import { PacSearchInput } from "../PacSearchInput";
import { Popover } from "@base-ui/react/popover";
import { resolveEventKeys } from "@t3tools/shared/keybindings";
import {
  ActivityIcon,
  ArrowUpCircleIcon,
  BellIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronsUpDownIcon,
  CpuIcon,
  GitBranchIcon,
  ImagePlayIcon,
  InfoIcon,
  KeyRoundIcon,
  LaptopIcon,
  MenuIcon,
  MonitorSmartphoneIcon,
  NetworkIcon,
  PaletteIcon,
  PanelTopIcon,
  PlusIcon,
  ServerIcon,
  SettingsIcon,
  ShieldIcon,
  SlidersHorizontalIcon,
  UserIcon,
  WaypointsIcon,
  type LucideIcon,
} from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from "react";

import {
  scrollToSettingsTarget,
  useSettingsSearchTarget,
} from "~/components/settings/settingsLayout";
import { useAvailableSettingsSearchItems } from "~/components/settings/useAvailableSettingsSearchItems";
import { ensureLocalApi } from "~/localApi";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";


import { PAC_WEBSITE_URL } from "../website";
import { switchPacComputer } from "../connection/computerActions";
import type { PacComputer } from "../workspace/computers.logic";
import {
  PAC_SETTINGS_DOMAIN_LABELS,
  PAC_SETTINGS_DOMAINS,
  pacSettingsDomainSections,
  type PacSettingsSection,
  type PacSettingsSectionId,
} from "./nav.logic";
import { phoneComputerSearchHits } from "./phoneSettingsStack";
import { searchPacSettings, suggestedSettings, type NavSearchMatch } from "./settingsSearch.logic";
import { computerTone, StatusDot } from "./ui";
import { useCloudComputerChoices } from "./useBridgeComputer";
import { usePageIntent } from "../usePageIntent";
import { SETTINGS_PANELS } from "./panels";

const ICONS: Record<PacSettingsSectionId, LucideIcon> = {
  general: SettingsIcon,
  appearance: PaletteIcon,
  notch: PanelTopIcon,
  workspace: SlidersHorizontalIcon,
  notifications: BellIcon,
  device: LaptopIcon,
  account: UserIcon,
  updates: ArrowUpCircleIcon,
  about: InfoIcon,
  "my-pac": ServerIcon,
  performance: ActivityIcon,
  hardware: MonitorSmartphoneIcon,
  network: NetworkIcon,
  proxy: WaypointsIcon,
  agents: CpuIcon,
  "media-generation": ImagePlayIcon,
  code: GitBranchIcon,
  "scheduled-tasks": CalendarClockIcon,
  secrets: KeyRoundIcon,
  privacy: ShieldIcon,
};

function NavItem(props: {
  readonly section: PacSettingsSection;
  readonly active: boolean;
  /** A number beside the label, e.g. how many updates wait. */
  readonly count?: number | undefined;
  readonly onSelect: (id: PacSettingsSectionId) => void;
}) {
  const m = useMessages();
  const Icon = ICONS[props.section.id];
  const id = props.section.id;
  const intent = usePageIntent(() => void SETTINGS_PANELS[props.section.id].preload());
  return (
    <button
      type="button"
      data-settings-section={props.section.id}
      {...intent}
      aria-current={props.active ? "page" : undefined}
      onClick={() => props.onSelect(props.section.id)}
      className={cn(
        "pac-sidebar-row flex w-full shrink-0 items-center gap-2.5 text-left text-sm leading-5.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus md:pointer-fine:min-h-min md:pointer-fine:basis-9 md:pointer-fine:shrink",
        (id === "general" || id === "updates" || id === "agents" || id === "code") && "mt-1",
        props.active
          ? "bg-sidebar-row-active font-medium text-sidebar-foreground"
          : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
      )}
    >
      <Icon className="size-4 shrink-0" />
      <span className="flex min-h-8 min-w-0 flex-1 items-center wrap-anywhere">
        {m(props.section.label)}
      </span>
      {props.count ? (
        <span className="shrink-0 text-sm font-semibold leading-5 text-pac-running-blue tabular-nums">
          {props.count}
        </span>
      ) : null}
    </button>
  );
}

export function ComputerPicker(props: {
  readonly computer: PacComputer | null;
  readonly computers: ReadonlyArray<PacComputer>;
  readonly phoneRow?: ReactNode;
}) {
  const gt = useGT();

  const switchLabel = gt`Switch cloud computer`;
  const pickerTarget = useSettingsSearchTarget<HTMLButtonElement>("switch-computer");
  const [open, setOpen] = useState(false);
  const choices =
    useCloudComputerChoices(props.computers) ??
    props.computers.map((computer) => ({
      ...computer,
      id: computer.environmentId,
      enabled: true,
      choose: () => switchPacComputer(computer),
    }));
  const statusLabel = (computer: Pick<PacComputer, "status">) =>
    computer.status === "online"
      ? gt({ context: "PAC computer state" })`Running`
      : computer.status === "connecting"
        ? gt({ context: "PAC computer connection" })`Connecting`
        : gt({ context: "PAC computer connection" })`Not connected`;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {props.phoneRow ? (
        <Popover.Trigger
          ref={pickerTarget}
          data-phone-setting-row=""
          data-icon=""
          aria-label={switchLabel}
        >
          {props.phoneRow}
        </Popover.Trigger>
      ) : (
        <Popover.Trigger
          id="switch-computer"
          aria-label={switchLabel}
          aria-description={props.computer?.label}
          className="flex h-9 w-full min-w-0 items-center gap-1.5 rounded-lg border border-sidebar-foreground/12 bg-card px-1.5 text-left outline-none transition-colors hover:border-sidebar-foreground/20 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-foreground/40"
        >
          <StatusDot tone={computerTone(props.computer)} />
          <span className="min-w-0 flex-1 truncate text-pac-sm font-medium leading-4.5 text-sidebar-foreground">
            {props.computer?.label ?? gt`No computer yet`}
          </span>
          <ChevronsUpDownIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
        </Popover.Trigger>
      )}
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={6} className="z-[130]">
          <Popover.Popup
            data-phone-computer-picker={(undefined)}
            className="flex w-[272px] flex-col overflow-clip rounded-pac-card border border-popover-foreground/16 bg-popover p-1.5 text-xs shadow-xl shadow-black/15 outline-none dark:shadow-black/60"
          >
            <div className="px-2.5 pt-1.5 pb-2 text-xs leading-4 text-muted-foreground">
              {switchLabel}
            </div>
            {choices.map((computer) => {
              const selected =
                props.computer !== null && computer.environmentId === props.computer.environmentId;
              return (
                <button
                  key={computer.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  disabled={!computer.enabled}
                  onClick={() => {
                    if (!selected || computer.status !== "online") computer.choose();
                    setOpen(false);
                  }}
                  className={cn(
                    "flex h-[50px] items-center gap-2.5 rounded-lg px-2.5 text-left outline-none hover:bg-popover-foreground/5 focus-visible:bg-popover-foreground/5",
                    (selected) && "bg-popover-foreground/6",
                  )}
                >
                  <StatusDot tone={computerTone(computer)} />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-sm font-medium leading-4.5 text-popover-foreground">
                      {computer.label}
                    </span>
                    <span className="truncate text-xs leading-4 text-muted-foreground">
                      {statusLabel(computer)}
                      {computer.platform ? ` · ${computer.platform}` : ""}
                    </span>
                  </span>
                  {selected ? (
                    <CheckIcon className="size-3.5 shrink-0 text-popover-foreground" />
                  ) : null}
                </button>
              );
            })}
            <div className="my-1 h-px bg-popover-foreground/8" />
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                void ensureLocalApi().shell.openExternal(`${PAC_WEBSITE_URL}/billing`);
              }}
              className="flex h-9 items-center gap-2 rounded-lg px-2.5 text-sm text-muted-foreground outline-none hover:bg-popover-foreground/5 hover:text-popover-foreground"
            >
              <PlusIcon className="size-3.5" />
              <T>Buy a new computer</T>
            </button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function SettingsNavSearch(props: {
  readonly query: string;
  readonly providers?: readonly ServerProvider[] | undefined;
  readonly onReveal?: () => void;
  readonly phone?: boolean;
  readonly computerOnly?: boolean;
  readonly onQueryChange: (next: string) => void;
  readonly onOpenSubpath: (subpath: string, hash?: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const inputRef = useRef<HTMLInputElement>(null);
  const reveal = useEffectEvent(() => props.onReveal?.());
  const upstreamItems = useAvailableSettingsSearchItems();
  const listId = useId();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener for Cmd+F and slash settings search shortcuts
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const keys = resolveEventKeys(event);
      const isFind =
        keys.has("f") && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      const isSlash =
        keys.has("/") &&
        (event.key === "/" || !event.shiftKey) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey;
      if (
        (!isFind && !isSlash) ||
        document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')
      )
        return;
      const target = event.target;
      if (
        isSlash &&
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      if (!inputRef.current?.getClientRects().length) reveal();
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const trimmed = props.query.trim();
  const available = (hits: NavSearchMatch[]) =>
    props.computerOnly
      ? phoneComputerSearchHits(hits, m(PAC_SETTINGS_DOMAIN_LABELS.computer), gt`Session data`)
      : hits;
  const found = available(searchPacSettings(trimmed, upstreamItems, m, props.providers));
  const suggesting = !!trimmed && !found.length;
  const matches: NavSearchMatch[] = suggesting ? available(suggestedSettings(m)) : found;
  const selected = matches.findIndex((hit) => hit.key === selectedKey);
  const active = selected >= 0 ? selected : suggesting ? -1 : 0;
  const clear = () => {
    props.onQueryChange("");
    setSelectedKey(null);
    inputRef.current?.focus();
  };
  const open = (hit: NavSearchMatch) => {
    props.onOpenSubpath(hit.subpath, hit.targetId);
    props.onQueryChange("");
    setSelectedKey(null);
  };

  const change = (value: string) => {
    props.onQueryChange(value);
    setSelectedKey(null);
  };
  const input = {
    role: "combobox",
    "aria-expanded": !!trimmed,
    "aria-controls": trimmed ? listId : undefined,
    "aria-autocomplete": "list",
    "aria-activedescendant": matches[active] ? `${listId}-${active}` : undefined,
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" && props.query) {
        event.preventDefault();
        event.stopPropagation();
        clear();
      } else if (event.key === "Enter" && trimmed) {
        event.preventDefault();
        if (matches[active]) open(matches[active]);
      } else if (matches.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        const next =
          event.key === "ArrowDown"
            ? (active + 1) % matches.length
            : active <= 0
              ? matches.length - 1
              : active - 1;
        setSelectedKey(matches[next]!.key);
        document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: "nearest" });
      }
    },
  } as const;
  return (
    <div data-pac-settings-search="" className="flex min-h-0 flex-col gap-1.5 px-2.5 pb-2">
      {((
        <div className="relative shrink-0">
          <PacSearchInput
            {...input}
            className="shrink-0"
            onClear={clear}
            ref={inputRef}
            type="search"
            value={props.query}
            onChange={(event) => change(event.target.value)}
            aria-label={gt`Search settings`}
          />
        </div>
      ))}
      {trimmed.length > 0 ? (
        <div
          id={listId}
          role="listbox"
          aria-label={gt`Search results`}
          className="flex min-h-0 flex-col gap-0.5 overflow-y-auto pt-1"
        >
          {suggesting && (
            <div role="presentation" className="px-2 py-2 text-xs text-sidebar-muted-foreground">
              <p role="status">
                <T>No matching settings</T>
              </p>
              <p className="mt-1">
                <T>Try a shorter keyword or one of these actions.</T>
              </p>
            </div>
          )}
          {matches.map((hit, index) => (
            <button
              key={hit.key}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={active === index}
              id={`${listId}-${index}`}
              onClick={() => open(hit)}
              className={cn(
                "flex shrink-0 flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-foreground/40",
                active === index && "bg-sidebar-row-active",
              )}
            >
              <span className="text-sm font-medium leading-5 wrap-anywhere text-sidebar-foreground">
                {hit.title}
              </span>
              <span className="truncate text-xs text-sidebar-muted-foreground">
                {hit.sectionLabel}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function SettingsNav(props: {
  readonly active: PacSettingsSectionId;
  readonly revealComputer?: boolean;
  readonly providers?: readonly ServerProvider[] | undefined;
  readonly computer: PacComputer | null;
  readonly computers: ReadonlyArray<PacComputer>;
  /** Pending PAC App, ACO, app and Agent tool updates. */
  readonly updateCount?: number | undefined;
  readonly onSelect: (id: PacSettingsSectionId) => void;
  readonly onOpenSubpath?: (subpath: string, hash?: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const [compactOpen, setCompactOpen] = useState(props.revealComputer === true);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeMenu = () => {
    setCompactOpen(false);
    if (compactOpen) trigger.current?.focus();
  };
  const searching = props.onOpenSubpath !== undefined && query.trim().length > 0;
  const list = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal the active row on navigation and when the window shrinks.
  useEffect(() => {
    const viewport = list.current;
    if (!viewport || searching) return;
    const reveal = () => {
      if (viewport.scrollHeight <= viewport.clientHeight) return;
      viewport
        .querySelector(`[data-settings-section="${props.active}"]`)
        ?.scrollIntoView({ block: "nearest" });
    };
    reveal();
    return observeResize(viewport, reveal);
  }, [props.active, searching]);

  return (
    <aside
      aria-label={gt`Settings`}
      data-pac-settings-nav=""
      onKeyDown={(event) => {
        if (event.key === "Escape" && compactOpen && !query) closeMenu();
      }}
      className="relative z-20 flex w-full shrink-0 flex-col border-b border-sidebar-foreground/6 bg-sidebar text-sidebar-foreground md:h-dvh md:w-[236px] md:border-r md:border-b-0"
    >
      <div aria-hidden className="pac-native-caption-space pac-native-caption-compact" />
      <div className="flex items-center md:hidden">
        <button
          type="button"
          ref={trigger}
          aria-expanded={compactOpen}
          onClick={() => setCompactOpen(!compactOpen)}
          className="pac-sidebar-titlebar flex min-w-0 flex-1 items-center gap-2 px-4 text-base font-semibold focus-visible:ring-2 focus-visible:ring-inset"
        >
          <MenuIcon aria-hidden className="size-4" />
          <T>Settings</T>
        </button>
      </div>
      <div
        className={cn(
          "absolute inset-x-0 top-full max-h-[calc(100dvh_-_var(--pac-tabbar-space,0px)_-_var(--pac-sidebar-titlebar-height,60px)_-_2px)] flex-col border-b bg-sidebar py-2 shadow-lg md:static md:flex md:min-h-0 md:max-h-none md:flex-1 md:border-0 md:py-0 md:shadow-none",
          compactOpen ? "flex" : "hidden",
        )}
      >
        <header className="pac-sidebar-titlebar hidden md:flex shrink-0 items-center px-4.5">
          <span className="text-base font-semibold leading-6">
            <T>Settings</T>
          </span>
        </header>
        {props.onOpenSubpath ? (
          <SettingsNavSearch
            query={query}
            providers={props.providers}
            onQueryChange={setQuery}
            onOpenSubpath={(path, hash) => {
              if (hash === "switch-computer") {
                // The picker remounts once the search results have been cleared.
                requestAnimationFrame(() => scrollToSettingsTarget(hash));
                return;
              }
              closeMenu();
              props.onOpenSubpath?.(path, hash);
            }}
            onReveal={() => setCompactOpen(true)}
          />
        ) : null}
        {!searching && (
          <div
            ref={list}
            data-pac-settings-list=""
            className="pac-sidebar-gutter flex min-h-0 flex-1 flex-col scroll-py-4 overflow-y-auto overscroll-contain pb-2"
          >
            {PAC_SETTINGS_DOMAINS.map((domain) => {
              const group = m(PAC_SETTINGS_DOMAIN_LABELS[domain]);
              return (
                <nav key={domain} aria-label={group} className="contents">
                  <div
                    className={cn(
                      "flex shrink-0 flex-col gap-1.5 py-1",
                      domain === "computer" && "mt-2 border-t border-sidebar-foreground/10 pt-2",
                    )}
                  >
                    <h2 className="shrink-0 px-3 text-xs font-semibold leading-4.5 text-sidebar-muted-foreground">
                      {group}
                    </h2>
                    {domain === "computer" && (
                      <ComputerPicker computer={props.computer} computers={props.computers} />
                    )}
                  </div>
                  {pacSettingsDomainSections(domain)
                    .filter((section) => section.id !== "notch" || window.desktopBridge?.pac?.notch)
                    .map((section) => (
                      <NavItem
                        key={section.id}
                        section={section}
                        active={props.active === section.id}
                        count={section.id === "updates" ? props.updateCount : undefined}
                        onSelect={(id) => {
                          closeMenu();
                          props.onSelect(id);
                        }}
                      />
                    ))}
                </nav>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
