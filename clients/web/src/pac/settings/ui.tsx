/** Shared settings layout for PAC pages and panels embedded from the workspace. */

import { T, useGT } from "gt-react";
import { ChevronDownIcon, InfoIcon } from "lucide-react";
import {
  type ButtonHTMLAttributes,
  createContext,
  type KeyboardEvent,
  type ReactNode,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { createPortal } from "react-dom";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";

import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import {
  useSettingsSearchTarget,
  useSettingsSearchTargetId,
} from "~/components/settings/settingsLayout";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import { usePageIntent } from "../usePageIntent";

import { PacMorphIcon } from "../PacMorphIcon";
import type { PacComputer } from "../workspace/computers.logic";
import type { PacSettingsScope } from "./nav.logic";

import { PacSettingsControls, SETTINGS_PAGE_TARGET } from "./controlsContext";
import "./embeddedSettings.css";
import "./settingsCards.css";
import type { PacTone } from "./ui.logic";

export type { PacTone };

const DOT: Record<PacTone, string> = {
  ok: "bg-pac-ok",
  warn: "bg-pac-warn",
  off: "bg-pac-dim",
  error: "bg-pac-bad",
};

export function StatusDot(props: { readonly tone: PacTone; readonly className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("size-2 shrink-0 rounded-full", DOT[props.tone], props.className)}
    />
  );
}

export const computerTone = (computer: Pick<PacComputer, "status"> | null): PacTone =>
  computer?.status === "online" ? "ok" : computer?.status === "connecting" ? "warn" : "off";

/** "云电脑 · <电脑>", "仅本机客户端" or "账户全局 · 所有电脑共用" next to the title. */
export function ScopeTag(props: {
  readonly scope: PacSettingsScope;
  readonly computer: PacComputer | null;
}) {
  return (
    <span className="inline-flex min-h-6 min-w-0 max-w-full items-center gap-1.5 rounded-full bg-foreground/5 px-2.5 text-xs font-medium leading-4 text-muted-foreground">
      {props.scope === "computer" ? (
        <>
          <StatusDot tone={computerTone(props.computer)} />
          <span className="min-w-0 max-w-full truncate text-foreground">
            {props.computer?.label ?? <T>No computer selected</T>}
          </span>
        </>
      ) : props.scope === "account" ? (
        <T>Account · shared by every computer</T>
      ) : (
        <T>This device only</T>
      )}
    </span>
  );
}

export function MiniBadge(props: {
  readonly children: ReactNode;
  readonly tone?: "default" | "ok" | "warn" | "error";
  readonly className?: string;
}) {
  const tone = props.tone ?? "default";
  return (
    <span
      className={cn(
        "inline-flex min-h-[22px] shrink-0 items-center gap-1 rounded-full px-2 text-pac-sm font-medium leading-4.5",
        tone === "ok"
          ? "bg-success/12 text-success"
          : tone === "warn"
            ? "bg-warning/14 text-warning"
            : tone === "error"
              ? "bg-destructive/12 text-destructive"
              : "border border-foreground/10 bg-foreground/[0.03] text-muted-foreground",
        props.className,
      )}
    >
      {props.children}
    </span>
  );
}

const PageChromeContext = createContext<{
  readonly tag: HTMLDivElement | null;
  readonly actions: HTMLDivElement | null;
} | null>(null);

/**
 * Keep the tab buttons and their focus in place while a child panel loads or changes.
 * The panel supplies the scope and actions for its own content, even on a deep link.
 */
export function SettingsPageChrome(props: {
  readonly title: ReactNode;
  readonly tabs: ReactNode;
  readonly children: ReactNode;
}) {
  const [tag, setTag] = useState<HTMLDivElement | null>(null);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  return (
    <SettingsPageLayout title={props.title} tagRef={setTag} actionsRef={setActions}>
      {props.tabs}
      <PageChromeContext value={{ tag, actions }}>{props.children}</PageChromeContext>
    </SettingsPageLayout>
  );
}

interface SettingsPageBodyProps {
  readonly title: ReactNode;
  readonly hideHeading?: boolean;
  readonly tag?: ReactNode;
  readonly description?: ReactNode;
  readonly actions?: ReactNode;
  readonly wide?: boolean;
  readonly children: ReactNode;
}

export function SettingsPageBody(props: SettingsPageBodyProps) {
  const chrome = use(PageChromeContext);
  if (!chrome) return <SettingsPageLayout {...props} />;
  return (
    <>
      {chrome.tag && props.tag ? createPortal(props.tag, chrome.tag) : null}
      {chrome.actions && props.actions ? createPortal(props.actions, chrome.actions) : null}
      {props.description ? (
        <p className="text-pac-sm leading-5 text-muted-foreground">{props.description}</p>
      ) : null}
      {props.children}
    </>
  );
}

function SettingsPageLayout({
  tagRef,
  actionsRef,
  ...props
}: SettingsPageBodyProps & {
  readonly tagRef?: (node: HTMLDivElement | null) => void;
  readonly actionsRef?: (node: HTMLDivElement | null) => void;
}) {
  const focusPage = useSettingsSearchTarget<HTMLElement>(SETTINGS_PAGE_TARGET);
  const pageRequested = useSettingsSearchTargetId() === SETTINGS_PAGE_TARGET;
  return (
    <PacSettingsControls value={true}>
      <div
        data-pac-settings-body=""
        ref={
          pageRequested
            ? (body) => {
                if (body) {
                  focusPage(
                    body.querySelector<HTMLElement>(
                      '[data-pac-settings-tabs] > [aria-selected="true"]',
                    ) ?? body.querySelector("h1"),
                  );
                }
              }
            : undefined
        }
        className="flex min-h-0 flex-1 flex-col scroll-py-5 overflow-y-auto scrollbar-gutter-both @container px-4 py-6 md:px-8 lg:px-10 lg:py-8"
      >
        <div
          className={cn(
            "mx-auto flex w-full min-w-0 flex-col",
            props.wide ? "max-w-[1160px] flex-1" : "max-w-[800px]",
          )}
        >
          <div
            data-pac-settings-header=""
            className={cn(
              "flex flex-wrap items-center justify-between gap-x-4 gap-y-2",
              actionsRef !== undefined && "min-h-9 pointer-coarse:min-h-11",
              props.hideHeading && "sr-only",
            )}
          >
            <div className="flex min-w-[min(100%,14rem)] flex-1 flex-col gap-1">
              <div data-pac-settings-heading="" className="flex flex-wrap items-center gap-2.5">
                <h1
                  tabIndex={-1}
                  className="-mx-1.5 max-w-[calc(100%+0.75rem)] wrap-anywhere rounded-md px-1.5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus text-2xl font-semibold leading-8 pointer-coarse:text-pac-mobile-heading pointer-coarse:leading-9 tracking-pac-heading text-foreground"
                >
                  {props.title}
                </h1>
                {tagRef ? <div ref={tagRef} className="contents" /> : props.tag}
              </div>
              {props.description ? (
                <p className="text-pac-sm leading-5 text-muted-foreground">{props.description}</p>
              ) : null}
            </div>
            {props.actions || actionsRef ? (
              <div
                ref={actionsRef}
                className="flex max-w-full flex-wrap items-center gap-2 empty:hidden"
              >
                {props.actions}
              </div>
            ) : null}
          </div>
          <div
            data-pac-settings-contents=""
            className={cn(
              "flex min-w-0 flex-col gap-6",
              !props.hideHeading && "mt-5",
              props.wide && "min-h-0 flex-1",
            )}
          >
            {props.children}
          </div>
        </div>
      </div>
    </PacSettingsControls>
  );
}

export function SettingsBlock(props: {
  readonly id?: string;
  readonly title?: ReactNode;
  readonly action?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  const target = useSettingsSearchTarget<HTMLElement>(props.id);
  return (
    <section
      id={props.id}
      data-pac-settings-block=""
      ref={target}
      tabIndex={props.id ? -1 : undefined}
      className={cn("flex min-w-0 flex-col", props.className)}
    >
      {props.title || props.action ? (
        <div
          data-pac-settings-title=""
          className="flex min-h-6 items-center justify-between flex-wrap gap-x-3 gap-y-1 pb-2"
        >
          <h2 className="flex items-center gap-2 text-lg font-semibold leading-6.5 pointer-coarse:text-xl pointer-coarse:leading-7 text-foreground">
            {props.title}
          </h2>
          {props.action ? (
            <div className="flex max-w-full flex-wrap items-center gap-2">{props.action}</div>
          ) : null}
        </div>
      ) : null}
      {props.children}
    </section>
  );
}

export function SettingsLine(props: {
  readonly id?: string | undefined;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly leading?: ReactNode;
  readonly control?: ReactNode;
  readonly className?: string;
}) {
  const target = useSettingsSearchTarget<HTMLDivElement>(props.id);
  return (
    <div
      id={props.id}
      ref={target}
      tabIndex={props.id ? -1 : undefined}
      data-pac-settings-line=""
      data-pac-settings-row=""
      className={cn(
        "flex min-h-13 flex-wrap items-center gap-x-4 gap-y-2 border-b border-foreground/6 py-2 last:border-b-0",
        props.className,
      )}
    >
      {props.leading}
      <div
        data-pac-settings-copy=""
        className="flex min-w-[min(100%,12rem)] flex-1 flex-col gap-0.5 wrap-anywhere"
      >
        <div className="text-sm font-medium leading-5.5 text-foreground">{props.title}</div>
        {props.description ? (
          <div className="text-pac-sm leading-5.5 text-muted-foreground pointer-coarse:text-sm">
            {props.description}
          </div>
        ) : null}
      </div>
      {props.control ? (
        <div className="flex max-w-full flex-wrap items-center gap-2">{props.control}</div>
      ) : null}
    </div>
  );
}

/** The design's outlined pill button ("重启", "清理", "连接"). */
export function PillButton(
  props: ButtonHTMLAttributes<HTMLButtonElement> & {
    readonly tone?: "default" | "primary" | "danger" | "ghost";
  },
) {
  const { tone = "default", className, ...rest } = props;
  return (
    <button
      type="button"
      {...(rest)}
      className={cn(
        "inline-flex min-h-9 items-center justify-center pointer-coarse:min-h-11 gap-2 rounded-full px-4 text-sm font-semibold leading-5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-3.5",
        tone === "primary"
          ? "bg-pac-action text-pac-ink hover:opacity-85"
          : tone === "ghost"
            ? "text-foreground hover:bg-foreground/6"
            : tone === "danger"
              ? "border border-destructive/40 text-destructive hover:bg-destructive/10"
              : "border border-black/20 text-foreground dark:border-white/32 hover:bg-foreground/6",
        className,
      )}
    />
  );
}

/** One-click copy button with transient check feedback (for IPs, diagnostics, IDs). */
export function CopyPillButton(props: {
  readonly text: string;
  readonly label?: string;
  readonly copiedLabel?: string;
  readonly ariaLabel?: string;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const [copied, setCopied] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the copied indicator once the transient clipboard timer expires
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1_600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = () => {
    // The shared writer falls back to a selection copy where the clipboard API is refused.
    void writeTextToClipboard(props.text).then(
      (done) => setCopied(done !== false),
      () => undefined,
    );
  };
  if (props.compact) {
    return (
      <button
        type="button"
        onClick={copy}
        aria-label={props.ariaLabel ?? gt`Copy`}
        className="inline-flex min-h-8 min-w-8 justify-center items-center gap-1 rounded-full px-2 text-xs text-muted-foreground outline-none transition-colors hover:bg-foreground/6 hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <PacMorphIcon name={copied ? "check" : "copy"} size={14} />
        {props.label ? (
          <span>{copied ? (props.copiedLabel ?? gt`Copied`) : props.label}</span>
        ) : null}
      </button>
    );
  }
  return (
    <PillButton tone="ghost" onClick={copy} aria-label={props.ariaLabel ?? props.label ?? gt`Copy`}>
      <PacMorphIcon name={copied ? "check" : "copy"} />
      <span>{copied ? (props.copiedLabel ?? gt`Copied`) : (props.label ?? gt`Copy`)}</span>
    </PillButton>
  );
}

/** A subtle boxed banner for scope guidance or cross-page navigation hints. */
export function InfoCallout(props: {
  readonly children: ReactNode;
  readonly action?: ReactNode;
  readonly className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-pac-card border border-foreground/8 bg-foreground/[0.02] px-4 py-3 text-sm leading-5.5 text-muted-foreground",
        props.className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/80" />
        <div className="min-w-0 flex-1">{props.children}</div>
      </div>
      {props.action ? (
        <div className="flex max-w-full flex-wrap items-center gap-2">{props.action}</div>
      ) : null}
    </div>
  );
}

export function moveGroupFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!(event.target instanceof HTMLButtonElement)) return;
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"),
  );
  const index = buttons.indexOf(event.target);
  if (index < 0) return;
  // Up and Down scroll the page from a row of tabs; in a radio group they move the choice.
  const vertical = event.currentTarget.getAttribute("role") === "radiogroup";
  let next: number;
  switch (vertical ? event.key.replace("Down", "Right").replace("Up", "Left") : event.key) {
    case "ArrowRight":
      next = (index + 1) % buttons.length;
      break;
    case "ArrowLeft":
      next = (index - 1 + buttons.length) % buttons.length;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = buttons.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  buttons[next]?.focus();
  buttons[next]?.click();
}

/** The design's pill segmented control (跟随系统 / 浅色 / 深色). */
export function Segmented<V extends string>(props: {
  readonly value: V;
  readonly options: ReadonlyArray<{ readonly value: V; readonly label: ReactNode }>;
  readonly onChange: (value: V) => void;
  readonly label: string;
  readonly disabled?: boolean;
  /** Equal segments across the available width. */
  readonly fill?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      data-pac-segmented=""
      onKeyDown={moveGroupFocus}
      aria-label={props.label}
      className={cn(
        "max-w-full gap-0.5 rounded-full border border-foreground/12 bg-card p-0.75",
        props.fill ? "grid w-full auto-cols-fr grid-flow-col" : "inline-flex flex-wrap",
      )}
    >
      {props.options.map((option) => {
        const active = option.value === props.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            tabIndex={active ? 0 : -1}
            aria-checked={active}
            disabled={props.disabled}
            onClick={() => props.onChange(option.value)}
            className={cn(
              "flex min-h-8 items-center pointer-coarse:min-h-11 rounded-full px-3 text-pac-sm leading-4.5 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50",
              props.fill && "min-w-0 justify-center px-1 text-center",
              active
                ? "bg-pac-action font-medium text-pac-ink"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** A round letter tile ("A" for Anthropic, "C" for Claude Code). */
export function LetterTile(props: { readonly text: string; readonly className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-medium text-foreground/85",
        props.className,
      )}
    >
      {Array.from(props.text)[0]?.toLocaleUpperCase() ?? "?"}
    </span>
  );
}

export function StatusText(props: { readonly tone: PacTone; readonly children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-xs leading-4 text-muted-foreground">
      <StatusDot tone={props.tone} />
      {props.children}
    </span>
  );
}

export function InlineError(props: { readonly error: unknown }) {
  const gt = useGT();
  if (!props.error) return null;
  const message =
    props.error instanceof Error
      ? props.error.message
      : typeof props.error === "string"
        ? props.error
        : gt`Something went wrong.`;
  return (
    <p role="alert" className="py-2 text-sm leading-5.5 text-destructive">
      {message}
    </p>
  );
}

/** A note row at the end of a page ("还有 5 个技能", footnotes). */
export function SettingsNote(props: { readonly children: ReactNode; readonly boxed?: boolean }) {
  return (
    <p
      className={cn(
        "pt-2.5 text-pac-sm leading-5 text-muted-foreground",
        props.boxed && "rounded-pac-card border border-foreground/8 px-4 py-3",
      )}
    >
      {props.children}
    </p>
  );
}

/** The design's pill select (180px by default) on top of upstream's Select. */
export function PacSelect<V extends string>(props: {
  readonly value: V;
  readonly options: ReadonlyArray<{ readonly value: V; readonly label: ReactNode }>;
  readonly onChange: (value: V) => void;
  readonly label: string;
  readonly width?: number;
  readonly disabled?: boolean;
}) {
  const current = props.options.find((option) => option.value === props.value);
  return (
    <Select
      value={props.value}
      disabled={props.disabled}
      onValueChange={(value) => {
        const next = props.options.find((option) => option.value === value);
        if (next) props.onChange(next.value);
      }}
    >
      <SelectTrigger
        size="pac-settings"
        aria-label={props.label}
        style={{ width: props.width ?? 180 }}
      >
        <SelectValue>{current?.label}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {props.options.map((option) => (
          <SelectItem className="min-h-9 sm:min-h-9" key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** Hosts upstream settings rows inside a PAC block, flush with the PAC rows around them. */
export function UpstreamRows(props: { readonly children: ReactNode }) {
  return (
    <div data-pac-settings-row="" className="border-b border-foreground/6 [&>*]:!px-0 [&>*]:!py-3">
      {props.children}
    </div>
  );
}

interface SettingsTab<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly preload?: () => void;
}

function SettingsTabButton({
  tab,
  active,
  onSelect,
}: {
  readonly tab: SettingsTab<string>;
  readonly active: boolean;
  readonly onSelect: () => void;
}) {
  const intent = usePageIntent(active ? undefined : tab.preload);
  const ref = useRef<HTMLButtonElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the tab strip's scroll position aligned with the active tab on deep links and rotation.
  useLayoutEffect(() => {
    const button = ref.current;
    const row = button?.parentElement;
    if (!active || !button || !row) return;
    const reveal = () => {
      if (row.scrollWidth <= row.clientWidth) return;
      const bounds = row.getBoundingClientRect();
      const tabRect = button.getBoundingClientRect();
      // Scroll only the horizontal strip. A deep link may also target a setting farther down.
      if (tabRect.left < bounds.left || tabRect.right > bounds.right) {
        row.scrollLeft += tabRect.left - bounds.left + (tabRect.width - bounds.width) / 2;
      }
    };
    reveal();
    return observeResize([row, button], reveal);
  }, [active]);
  return (
    <button
      {...intent}
      ref={ref}
      type="button"
      role="tab"
      tabIndex={active ? 0 : -1}
      aria-selected={active}
      onClick={onSelect}
      className={cn(
        "min-h-10 shrink-0 whitespace-nowrap border-b-2 px-0.5 text-sm font-medium pointer-coarse:min-h-11 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
        active
          ? "border-foreground text-foreground"
          : "border-transparent text-muted-foreground hover:border-foreground/25 hover:text-foreground",
      )}
    >
      {tab.label}
    </button>
  );
}

/** Sub-navigation for multi-view PAC settings pages. */
export function SettingsTabs<T extends string>(props: {
  readonly label: string;
  readonly value: T;
  readonly tabs: ReadonlyArray<SettingsTab<T>>;
  readonly onChange: (id: T) => void;
}) {
  const gt = useGT();

  const list = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const canFold = (props.tabs.length > 4);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the content column changes width independently of the window.
  useLayoutEffect(() => {
    const element = list.current;
    if (!element || !canFold) return;
    const measure = () => setCompact(element.clientWidth < 544);
    measure();
    return observeResize(element, measure);
  }, [canFold]);
  const fold = compact && canFold;
  const tabs = fold
    ? props.tabs.filter((tab, index) => index < 3 || tab.id === props.value)
    : props.tabs;
  const strip = (
    <div
      role="tablist"
      data-pac-settings-tabs=""
      onKeyDown={moveGroupFocus}
      aria-label={props.label}
      className={cn(
        "flex w-full min-w-0 items-center gap-4 overflow-x-auto overscroll-x-contain [scrollbar-width:none] @min-[34rem]:gap-5",
        canFold ? "flex-1" : "border-b border-foreground/10",
      )}
    >
      {tabs.map((tab) => (
        <SettingsTabButton
          key={tab.id}
          tab={tab}
          active={props.value === tab.id}
          onSelect={() => props.onChange(tab.id)}
        />
      ))}
    </div>
  );
  if (!canFold) return strip;
  return (
    <div ref={list} className="flex min-w-0 items-center gap-2 border-b border-foreground/10">
      {strip}
      {fold && (
        <Menu>
          <MenuTrigger render={<Button variant="ghost" size="sm" />}>
            {gt`More`}
            <ChevronDownIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="end">
            {props.tabs.slice(3).map((tab) => (
              <MenuItem
                key={tab.id}
                aria-current={tab.id === props.value ? "page" : undefined}
                onClick={() => props.onChange(tab.id)}
              >
                {tab.label}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}

/**
 * Disclosure block for secondary / advanced workspace settings folded under a PAC page.
 * Automatically opens when `forceOpen` is true (e.g. deep-linked via search or redirect).
 */
export function CollapsibleSettingsBlock(props: {
  readonly id?: string;
  readonly title: string;
  readonly description?: string;
  readonly defaultOpen?: boolean;
  readonly forceOpen?: boolean;
  /** Reveal a nested setting and keep it visible when navigation consumes the target hash. */
  readonly revealTarget?: string;
  readonly children: ReactNode;
}) {
  const forceOpen = props.forceOpen === true;
  const [toggleState, setToggleState] = useState<{
    readonly forceOpen: boolean;
    readonly open: boolean;
  } | null>(null);
  const expanded =
    toggleState && toggleState.forceOpen === forceOpen
      ? toggleState.open
      : props.defaultOpen === true || forceOpen;
  const target = useSettingsSearchTarget<HTMLElement>(props.id);
  const targetId = useSettingsSearchTargetId();
  const lastTarget = useRef<string | null>(null);
  const requested =
    targetId !== null &&
    (targetId === props.id ||
      targetId === props.revealTarget ||
      (forceOpen && targetId !== SETTINGS_PAGE_TARGET));
  return (
    <section
      id={props.id}
      ref={(section) => {
        if (!section) return;
        // A route can target a child inside a manually closed panel. Reveal it once per search.
        if (requested && targetId !== lastTarget.current && !expanded) {
          setToggleState({ forceOpen, open: true });
        }
        lastTarget.current = targetId;
        target(section);
      }}
      tabIndex={props.id ? -1 : undefined}
      className="flex min-w-0 flex-col"
    >
      <button
        type="button"
        data-pac-settings-fold=""
        aria-expanded={expanded}
        onClick={() => setToggleState({ forceOpen, open: !expanded })}
        className="flex w-full items-center justify-between gap-3 border-b border-foreground/6 py-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex min-w-[min(100%,12rem)] flex-1 flex-col gap-0.5 wrap-anywhere">
          <span className="text-sm font-medium leading-5.5 text-foreground">{props.title}</span>
          {props.description ? (
            <span className="text-pac-sm leading-5 text-muted-foreground">{props.description}</span>
          ) : null}
        </span>
        <PacMorphIcon
          name={expanded ? "down" : "right"}
          className="shrink-0 text-muted-foreground"
        />
      </button>
      {expanded ? <div className="pt-4">{props.children}</div> : null}
    </section>
  );
}
