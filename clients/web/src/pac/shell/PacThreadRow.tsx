
import type { useItemMenuGesture } from "../touch/useItemMenuGesture";
import { BotIcon, GitBranchIcon, LoaderCircleIcon, RefreshCwIcon } from "lucide-react";
import "../pacMotion.css";
import { usePhoneSwipeRow } from "./PhoneSwipeActions";
import { type Msg, msg, useGT, useMessages } from "gt-react";
import { memo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";

import type { SidebarProviderEntry } from "~/components/sidebar/SidebarThreadRow";
import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

import { MoreIcon, PinIcon, PlusIcon } from "./icons";
import {
  PacModelIconStack,
  PacRowAction,
  pacBranchIndent,
  runRowAction,
} from "./PacSidebarVisuals";
import { PacStatusDot } from "./PacStatusDot";
import type { PacModelKind, PacThreadStatus } from "./workspaceSidebar.logic";

export const PAC_THREAD_STATUS_LABELS: Record<PacThreadStatus, string | Msg> = {
  idle: msg({ context: "agent status" })`Idle`,
  running: msg({ context: "PAC thread status" })`Running`,
  background: msg({ context: "PAC thread status" })`Running in background`,
  decision: msg({ context: "PAC thread status" })`Needs decision`,
  plan: msg({ context: "PAC thread status" })`Plan ready`,
  done: msg({ context: "PAC thread status" })`Done`,
  failed: msg({ context: "PAC thread status" })`Failed`,
  limited: msg({ context: "PAC thread status" })`Limit reached`,
};

/** Solid blue dot for a thread the user marked as to-do. */
export function PacThreadTodoIcon() {
  const gt = useGT();
  return (
    <span className="flex h-3 w-3 shrink-0 items-center justify-center" data-pac-todo>
      <span aria-hidden className="size-2 rounded-full bg-pac-running-blue" />
      <span className="sr-only">{gt({ context: "PAC thread marked as to-do" })`To-do`}</span>
    </span>
  );
}

/**
 * The to-do dot takes the status slot while nothing needs attention (idle, or a finished turn);
 * running, decisions and failures show through and the dot comes back once they clear.
 */
function PacThreadLeadingIcon(props: { readonly status: PacThreadStatus; readonly todo: boolean }) {
  if (props.todo && (props.status === "idle" || props.status === "done")) {
    return <PacThreadTodoIcon />;
  }
  return <PacStatusDot status={props.status} />;
}

export interface PacThreadRowProps {
  readonly touchGesture?: ReturnType<ReturnType<typeof useItemMenuGesture>["bind"]>;
  readonly inlineAction?: ReactNode;
  readonly touchStatus?: string | undefined;
  readonly draggable?: boolean | undefined;
  readonly group?: string;
  readonly threadKey: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly status: PacThreadStatus;
  /** Marked as to-do from the thread menu. */
  readonly todo: boolean;
  /** Shown when the row has no status to report. */
  readonly timeLabel: string;
  readonly active: boolean;
  /** True when the row is part of a multi-thread selection. */
  readonly selected?: boolean | undefined;
  /** Rows under a project sit one step in. */
  readonly nested: boolean;
  readonly renaming: boolean;
  /** Enables Plan 1 Work folder session styling (monochrome model icon, dot-only status, hover fade `+`). */
  readonly folderStyle?: boolean | undefined;
  readonly pinned?: boolean;
  /** Monochrome model mark rendered on the left in folderStyle mode. */
  readonly modelKind?: PacModelKind | undefined;
  /** Stacked monochrome model marks when a session involved multiple models. */
  readonly modelKinds?: readonly PacModelKind[] | undefined;
  /** Resolved provider entries for stacked provider logos (up to 3). */
  readonly providerEntries?: readonly SidebarProviderEntry[] | undefined;
  readonly subagent?: boolean | undefined;
  /** True when rendered as a curved branch under a parent session. */
  readonly isBranch?: boolean | undefined;
  readonly branchDepth?: number | undefined;
  /** True when this session (or one of its branches) owns the sliding outer vertical rail indicator. */
  readonly railActive?: boolean | undefined;
  readonly onOpen: (environmentId: string, threadId: string) => void;
  readonly onSelect?:
    | ((event: MouseEvent<HTMLButtonElement>, environmentId: string, threadId: string) => void)
    | undefined;
  readonly onRegenerateTitle?: (() => Promise<void>) | undefined;
  readonly regeneratingTitle?: boolean;
  readonly onFork?: ((environmentId: string, threadId: string) => void) | undefined;
  readonly onHoverChange?: ((hovered: boolean) => void) | undefined;
  readonly onMenu: (
    environmentId: string,
    threadId: string,
    position: { readonly x: number; readonly y: number },
  ) => void;
  readonly onRenameCommit: (environmentId: string, threadId: string, title: string) => void;
  readonly onRenameCancel: () => void;
}

export function PacThreadRenameInput(props: {
  readonly initialTitle: string;
  readonly onCommit: (title: string) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const [title, setTitle] = useState(props.initialTitle);
  // Escape also blurs the field; only the first way out counts.
  const [settled, setSettled] = useState(false);
  const finish = (commit: boolean) => {
    if (settled) return;
    setSettled(true);
    if (commit) props.onCommit(title);
    else props.onCancel();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
  };
  return (
    <input
      autoFocus
      aria-label={gt`Thread title`}
      className="h-7 min-w-0 flex-1 rounded-lg border border-sidebar-foreground/30 bg-sidebar px-1.5 text-sm text-sidebar-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      value={title}
      onChange={(event) => setTitle(event.target.value)}
      onFocus={(event) => event.target.select()}
      onBlur={() => finish(true)}
      onKeyDown={onKeyDown}
    />
  );
}

export const PacThreadRow = memo(function PacThreadRow(props: PacThreadRowProps) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, threadId, status } = props;
  const [refreshing, setRefreshing] = useState(false);
  const busy = refreshing || props.regeneratingTitle === true;
  const statusLabel =
    props.touchStatus ?? (status === "idle" ? null : m(PAC_THREAD_STATUS_LABELS[status]));
  const touchLabel = props.touchStatus ? props.touchStatus + " · " + props.title : undefined;
  const title = props.touchGesture ? props.title : props.title;
  const openMenu = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    props.onMenu(environmentId, threadId, { x: event.clientX, y: event.clientY });
  };
  const openMenuFromButton = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    props.onMenu(environmentId, threadId, { x: rect.left, y: rect.bottom + 4 });
  };
  // Work keeps its action in the row. Other phone lists retain their swipe actions.
  const onFork = props.onFork;
  const swipe = usePhoneSwipeRow(
    props.inlineAction
      ? []
      : [
          ...(onFork
            ? [
                {
                  label: gt({ context: "PAC phone: swipe action that forks a session" })`Fork`,
                  icon: <GitBranchIcon aria-hidden />,
                  tone: "accent" as const,
                  run: () => onFork(environmentId, threadId),
                },
              ]
            : []),
          {
            label: gt({ context: "PAC phone: swipe action that opens a session's menu" })`More`,
            icon: <MoreIcon aria-hidden />,
            run: (anchor: { readonly x: number; readonly y: number }) =>
              props.onMenu(environmentId, threadId, anchor),
          },
        ],
  );

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (props.onSelect) {
      props.onSelect(event, environmentId, threadId);
      return;
    }
    props.onOpen(environmentId, threadId);
  };

  if (props.subagent) {
    if (props.renaming) {
      return (
        <div
          className="flex w-40 max-w-full shrink-0 items-center"
          data-pac-thread-key={props.threadKey}
        >
          <PacThreadRenameInput
            initialTitle={props.title}
            onCommit={(title) => props.onRenameCommit(environmentId, threadId, title)}
            onCancel={() => props.onRenameCancel()}
          />
        </div>
      );
    }
    return (
      <SharedTooltipTrigger
        label={props.title}
        side="top"
        render={
          <button
            type="button"
            {...props.touchGesture}
            aria-label={touchLabel}
            className="flex shrink-0 items-center gap-1 truncate"
            data-pac-thread-key={props.threadKey}
            data-pac-thread-group={props.group}
            data-pac-environment-id={environmentId}
            data-pac-thread-id={threadId}
            data-pac-branch="true"
            data-pac-row-selected={props.selected || undefined}
            aria-current={props.active ? "page" : undefined}
            onClick={handleClick}
            onContextMenu={props.touchGesture?.onContextMenu ?? openMenu}
          >
            <BotIcon size={12} className="shrink-0" aria-hidden />
            <span className="truncate">{props.title}</span>
            {statusLabel && <span className="sr-only">{statusLabel}</span>}
            {status !== "idle" && <PacStatusDot status={status} />}
          </button>
        }
      />
    );
  }

  if (props.folderStyle) {
    const modelKinds =
      props.modelKinds && props.modelKinds.length > 0
        ? props.modelKinds
        : ([props.modelKind ?? "generic"] as const);
    const forkLabel = gt({ context: "PAC sidebar: fork a session" })`Fork session`;
    return (
      <li
        draggable={props.draggable}
        className="group/pac-thread"
        data-pac-folder-row=""
        data-pac-thread-group={props.group}
        data-pac-thread-key={props.threadKey}
        data-pac-environment-id={environmentId}
        data-pac-thread-id={threadId}
        data-pac-branch={props.isBranch ? "true" : undefined}
        data-pac-row-active={props.active ? "true" : undefined}
        data-pac-row-selected={props.selected ? "true" : undefined}
        data-pac-rail-active={props.railActive ? "true" : undefined}
        {...swipe.rowProps}
        style={
          props.branchDepth && props.branchDepth > 1
            ? {
                ...swipe.rowProps.style,
                marginInlineStart: pacBranchIndent(props.branchDepth),
              }
            : swipe.rowProps.style
        }
        onContextMenu={openMenu}
        // Only a real pointer hovers: on a touch screen a hover change would make iOS spend the
        // first tap on it instead of opening the session.
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") props.onHoverChange?.(true);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") props.onHoverChange?.(false);
        }}
      >
        {props.renaming ? (
          <div data-pac-folder-row-btn="" data-pac-active={props.active ? "true" : undefined}>
            <PacModelIconStack
              kinds={modelKinds}
              providerEntries={props.providerEntries}
              size={14}
              className="text-sidebar-muted-foreground"
            />
            <PacThreadRenameInput
              initialTitle={props.title}
              onCommit={(title) => props.onRenameCommit(environmentId, threadId, title)}
              onCancel={props.onRenameCancel}
            />
          </div>
        ) : (
          <>
            <button
              type="button"
              {...props.touchGesture}
              aria-label={touchLabel}
              data-pac-folder-row-btn=""
              className={cn(
                "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                props.draggable && "cursor-grab active:cursor-grabbing",
              )}
              data-pac-active={props.active ? "true" : undefined}
              data-pac-selected={props.selected ? "true" : undefined}
              aria-current={props.active ? "page" : undefined}
              aria-selected={props.selected || undefined}
              onClick={handleClick}
            >
              {props.todo && (status === "idle" || status === "done") ? (
                <PacThreadTodoIcon />
              ) : (
                <PacModelIconStack
                  kinds={modelKinds}
                  providerEntries={props.providerEntries}
                  size={props.isBranch ? 13 : 14}
                  className={cn(
                    props.active || props.selected
                      ? "text-sidebar-foreground"
                      : "text-sidebar-muted-foreground group-hover/pac-thread:text-sidebar-foreground",
                  )}
                />
              )}
              <span
                data-pac-touch-session={props.touchGesture ? "" : undefined}
                data-pac-shimmer={busy || undefined}
                className={cn(
                  "min-w-0 flex-1 truncate text-sidebar-foreground",
                  props.isBranch ? "text-pac-sm leading-5" : "text-sm leading-5.5",
                  props.active && "font-medium",
                )}
              >
                {title}
              </span>
              {props.pinned && (
                <PinIcon size={11} className="shrink-0 text-sidebar-muted-foreground" />
              )}
              {statusLabel ? <span className="sr-only">{statusLabel}</span> : null}
              {status !== "idle" ? (
                <span className="ml-1 flex shrink-0 items-center justify-end">
                  <PacStatusDot status={status} />
                </span>
              ) : props.timeLabel ? (
                <span className="ml-1 shrink-0 text-right text-xs leading-4 text-sidebar-muted-foreground tabular-nums">
                  {props.timeLabel}
                </span>
              ) : null}
            </button>
            {props.inlineAction ?? (
              <div data-pac-row-hover-fade="">
                {props.onRegenerateTitle && (
                  <PacRowAction
                    label={busy ? m(msg("Regenerating…")) : m(msg("Regenerate title"))}
                    aria-busy={busy}
                    aria-disabled={busy}
                    onClick={async (event) => {
                      event.stopPropagation();
                      if (busy || !props.onRegenerateTitle) return;
                      await runRowAction(props.onRegenerateTitle, setRefreshing);
                    }}
                  >
                    {busy ? (
                      <LoaderCircleIcon
                        aria-hidden
                        size={14}
                        className="motion-safe:animate-spin"
                      />
                    ) : (
                      <RefreshCwIcon aria-hidden size={13} strokeWidth={1.75} />
                    )}
                  </PacRowAction>
                )}
                {!props.isBranch && props.onFork ? (
                  <PacRowAction
                    label={forkLabel}
                    onClick={(event) => {
                      event.stopPropagation();
                      props.onFork?.(environmentId, threadId);
                    }}
                  >
                    <PlusIcon size={13} />
                  </PacRowAction>
                ) : null}
                <PacRowAction
                  label={gt`Thread actions`}
                  data-pac-thread-actions=""
                  onClick={openMenuFromButton}
                >
                  <MoreIcon size={13} />
                </PacRowAction>
              </div>
            )}
          </>
        )}
        {swipe.tray}
      </li>
    );
  }

  const rowClassName = cn(
    "pac-sidebar-row flex min-w-0 flex-1 items-center text-left outline-none",
    "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
    props.selected
      ? "bg-pac-focus/14 ring-1 ring-inset ring-pac-focus/45"
      : props.active
        ? "bg-sidebar-row-active"
        : "group-hover/pac-thread:bg-sidebar-row-hover",
  );
  return (
    <li
      draggable={props.draggable}
      className={cn("group/pac-thread relative flex", props.nested && "ml-4")}
      data-pac-thread-group={props.group}
      data-pac-thread-key={props.threadKey}
      data-pac-environment-id={environmentId}
      data-pac-thread-id={threadId}
      {...swipe.rowProps}
      data-pac-row-selected={props.selected ? "true" : undefined}
      onContextMenu={openMenu}
    >
      {props.renaming ? (
        <div className={rowClassName}>
          <PacThreadLeadingIcon status={status} todo={props.todo} />
          <PacThreadRenameInput
            initialTitle={props.title}
            onCommit={(title) => props.onRenameCommit(environmentId, threadId, title)}
            onCancel={props.onRenameCancel}
          />
        </div>
      ) : (
        <>
          <button
            type="button"
            {...props.touchGesture}
            aria-label={touchLabel}
            className={cn(rowClassName, props.draggable && "cursor-grab active:cursor-grabbing")}
            data-pac-selected={props.selected ? "true" : undefined}
            aria-current={props.active ? "page" : undefined}
            aria-selected={props.selected || undefined}
            onClick={handleClick}
          >
            <PacThreadLeadingIcon status={status} todo={props.todo} />
            <span
              data-pac-touch-session={props.touchGesture ? "" : undefined}
              className={cn(
                "min-w-0 flex-1 truncate text-sm leading-5.5 text-sidebar-foreground",
                props.active && "font-medium",
              )}
            >
              {title}
            </span>
            {statusLabel ? <span className="sr-only">{statusLabel}</span> : null}
            <span
              aria-hidden={statusLabel !== null || undefined}
              className={cn(
                "ml-1 min-w-6 max-w-[40%] shrink-0 truncate text-right text-xs leading-4 text-sidebar-muted-foreground tabular-nums",
                !props.inlineAction &&
                  "group-focus-within/pac-thread:invisible group-hover/pac-thread:invisible",
              )}
            >
              {statusLabel ?? props.timeLabel}
            </span>
          </button>
          {props.inlineAction ?? (
            <button
              type="button"
              aria-label={gt`Thread actions`}
              data-pac-thread-actions=""
              className="pointer-events-none absolute top-1/2 right-0.5 grid size-8 -translate-y-1/2 place-items-center rounded-lg text-sidebar-muted-foreground opacity-0 outline-none hover:text-sidebar-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus group-focus-within/pac-thread:pointer-events-auto group-focus-within/pac-thread:opacity-100 group-hover/pac-thread:pointer-events-auto group-hover/pac-thread:opacity-100"
              onClick={openMenuFromButton}
            >
              <MoreIcon size={14} />
            </button>
          )}
        </>
      )}
      {swipe.tray}
    </li>
  );
});
