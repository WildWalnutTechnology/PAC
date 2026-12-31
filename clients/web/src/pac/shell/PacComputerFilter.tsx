import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Popover } from "@base-ui/react/popover";
import type { ContextMenuSource } from "@t3tools/contracts";
import { type Msg, part, plural, msg, T, useGT, useMessages } from "gt-react";
import {
  EyeIcon,
  FolderSyncIcon,
  MonitorIcon,
  MonitorUpIcon,
  RefreshCwIcon,
  SettingsIcon,
  TerminalIcon,
} from "lucide-react";
import { Fragment, useState } from "react";

import { Popover as DetailsPopover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { CheckIcon, ChevronIcon, ComputerIcon, FilterIcon } from "./icons";
import {
  buildWorkComputerActionItems,
  type WorkComputerActionId,
  type WorkComputerCapabilities,
} from "./workComputerActions.logic";
import type { PacComputer, PacGrouping } from "./workspaceSidebar.logic";
import { compareDisplayNames } from "../messages";

const OS_LABELS: Readonly<Record<string, string>> = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
};

type ConnectionTone =
  | "connected"
  | "connecting"
  | "offline"
  | "unverified"
  | "checking"
  | "check-failed";

export function pacConnectionTone(phase: PacComputer["phase"]): ConnectionTone {
  if (
    phase === "connected" ||
    phase === "unverified" ||
    phase === "checking" ||
    phase === "check-failed"
  )
    return phase;
  return phase === "connecting" || phase === "reconnecting" ? "connecting" : "offline";
}

const CONNECTION_LABELS: Record<ConnectionTone, string | Msg> = {
  unverified: msg("Waiting for cloud connection"),
  checking: msg("Checking…"),
  "check-failed": msg("Connection check failed"),
  connected: msg({ context: "PAC computer connection" })`Connected`,
  connecting: msg({ context: "PAC computer connection" })`Connecting`,
  offline: msg({ context: "PAC computer connection" })`Not connected`,
};

const CONNECTION_DOT_CLASS: Record<ConnectionTone, string> = {
  unverified: "bg-muted-foreground",
  checking: "bg-warning",
  "check-failed": "bg-warning",
  connected: "bg-success",
  connecting: "bg-warning",
  offline: "bg-muted-foreground",
};

export function PacConnectionDot(props: {
  readonly phase: PacComputer["phase"];
  readonly size?: "sm" | "md";
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "shrink-0 rounded-full",
        props.size === "sm" ? "size-1.5" : "size-2",
        CONNECTION_DOT_CLASS[pacConnectionTone(props.phase)],
      )}
    />
  );
}

export function usePacConnectionLabel(): (phase: PacComputer["phase"]) => string {
  const m = useMessages();
  return (phase) => m(CONNECTION_LABELS[pacConnectionTone(phase)]);
}

export function PacLocalTag() {
  return (
    <span className="flex h-4 shrink-0 items-center rounded-sm border border-sidebar-foreground/12 px-1.25 text-xs leading-4 font-normal text-sidebar-foreground">
      <T context="PAC tag on the computer this App runs on">This computer</T>
    </span>
  );
}

function ComputerOption(props: {
  readonly computer: PacComputer;
  readonly checked: boolean;
  readonly projectCount: number;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const connectionLabel = usePacConnectionLabel();
  const { computer } = props;
  const offline = pacConnectionTone(computer.phase) === "offline";
  const os = computer.os === null ? null : (OS_LABELS[computer.os] ?? null);
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={props.checked}
      aria-label={computer.label}
      className="flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-2 py-1 text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
      onClick={props.onToggle}
    >
      <span
        className={cn(
          "grid size-4 shrink-0 place-items-center rounded-sm",
          props.checked ? "bg-primary text-primary-foreground" : "border border-pac-action/32",
        )}
      >
        {props.checked ? <CheckIcon size={12} /> : null}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-1.5">
          <span
            className={cn(
              "min-w-0 truncate text-sm leading-5 font-medium",
              offline ? "text-popover-foreground/60" : "text-popover-foreground",
            )}
          >
            {computer.label}
          </span>
          {computer.isLocal ? <PacLocalTag /> : null}
        </span>
        <span className="flex items-center gap-1.5 text-xs leading-4 text-pac-muted">
          <PacConnectionDot phase={computer.phase} size="sm" />
          <span className="truncate">
            {connectionLabel(computer.phase)}
            {os === null ? null : ` · ${os}`}
            {" · "}
            {gt`${plural({ count: props.projectCount }, { one: part`${{ count: props.projectCount }} project`, other: part`${{ count: props.projectCount }} projects` })}`}
          </span>
        </span>
      </span>
    </button>
  );
}

export function PacComputerFilter(props: {
  readonly computers: readonly PacComputer[];
  /** `null` when every computer is shown. */
  readonly selectedComputerIds: readonly string[] | null;
  readonly projectCountByComputer: ReadonlyMap<string, number>;
  readonly grouping: PacGrouping;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onToggleComputer: (id: string) => void;
  readonly onReset: () => void;
  readonly onGroupingChange?: ((grouping: PacGrouping) => void) | undefined;
}) {
  const gt = useGT();
  const { selectedComputerIds } = props;
  const filtered = selectedComputerIds !== null;
  const filterLabel = gt`Filter computers`;
  const selectionLabel =
    selectedComputerIds === null
      ? gt`All computers`
      : gt`${plural({ count: selectedComputerIds.length }, { one: part`${{ count: selectedComputerIds.length }} computer`, other: part`${{ count: selectedComputerIds.length }} computers` })}`;
  const groupingOptions: ReadonlyArray<readonly [PacGrouping, string]> = [
    ["project", gt({ context: "PAC sidebar grouping" })`By project`],
    ["computer", gt({ context: "PAC sidebar grouping" })`By computer`],
  ];
  return (
    <Popover.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Popover.Trigger
              aria-label={filterLabel}
              aria-description={selectionLabel}
              className={cn(
                "grid size-8 place-items-center rounded-full text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                (filtered || props.open) && "bg-sidebar-row-active text-sidebar-foreground",
              )}
            />
          }
        >
          <FilterIcon />
        </TooltipTrigger>
        <TooltipPopup side="bottom">{filterLabel}</TooltipPopup>
      </Tooltip>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="start"
          sideOffset={8}
          collisionPadding={8}
          collisionAvoidance={{ align: "shift" }}
          className="z-[130]"
        >
          <Popover.Popup
            data-slot="popover-popup"
            aria-label={filterLabel}
            className="flex w-[336px] max-w-[calc(100vw-16px)] max-h-(--available-height) flex-col overflow-y-auto rounded-pac-card border border-black/16 bg-popover p-2 text-popover-foreground shadow-md shadow-black/8 outline-none dark:border-white/12 dark:shadow-none motion-safe:origin-(--transform-origin) motion-safe:transition-[opacity,scale] motion-safe:duration-200 motion-safe:ease-out motion-safe:data-starting-style:scale-98 motion-safe:data-starting-style:opacity-0 motion-safe:data-ending-style:duration-150 motion-safe:data-ending-style:opacity-0"
          >
            <div className="flex min-h-9 shrink-0 items-center justify-between gap-2 pl-2">
              <span className="text-sm leading-5 font-semibold text-popover-foreground">
                <T>Filter computers</T>
              </span>
              <button
                type="button"
                className="min-h-8 rounded-lg px-2 text-xs text-pac-muted outline-none enabled:hover:bg-sidebar-row-hover enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus disabled:opacity-50 pointer-coarse:min-h-11"
                disabled={!filtered}
                onClick={props.onReset}
              >
                <T context="PAC computer filter: show every computer again">Reset</T>
              </button>
            </div>
            <div className="flex max-h-[50vh] flex-col overflow-y-auto">
              {props.computers.map((computer) => (
                <ComputerOption
                  key={computer.id}
                  computer={computer}
                  checked={
                    selectedComputerIds === null || selectedComputerIds.includes(computer.id)
                  }
                  projectCount={props.projectCountByComputer.get(computer.id) ?? 0}
                  onToggle={() => props.onToggleComputer(computer.id)}
                />
              ))}
            </div>
            {props.onGroupingChange && (
              <div className="mt-2 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border px-2 pt-2">
                <span className="text-xs leading-4 text-muted-foreground">
                  <T context="PAC sidebar: label of the grouping switch">Group by</T>
                </span>
                <RadioGroup
                  value={props.grouping}
                  onValueChange={(value: PacGrouping) => props.onGroupingChange?.(value)}
                  aria-label={gt({
                    context: "PAC sidebar: label of the grouping switch",
                  })`Group by`}
                  className="inline-grid max-w-full grid-cols-2 rounded-full bg-sidebar-control-surface p-0.75 ring-1 ring-inset ring-pac-action/16 dark:ring-pac-action/12"
                >
                  {groupingOptions.map(([value, label]) => (
                    <Radio.Root
                      key={value}
                      value={value}
                      className={cn(
                        "inline-flex min-h-[30px] items-center justify-center rounded-full px-3.5 text-pac-sm leading-4.5 font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus pointer-coarse:min-h-11",
                        props.grouping === value
                          ? "bg-primary text-primary-foreground"
                          : "text-pac-muted hover:text-popover-foreground",
                      )}
                    >
                      {label}
                    </Radio.Root>
                  ))}
                </RadioGroup>
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function localFirst(computers: readonly PacComputer[]) {
  return computers.toSorted(
    (left, right) =>
      Number(right.isLocal) - Number(left.isLocal) || compareDisplayNames(left.label, right.label),
  );
}

export interface WorkComputerActions {
  readonly getCapabilities: (computer: PacComputer) => WorkComputerCapabilities;
  readonly onAction: (
    computer: PacComputer,
    action: WorkComputerActionId,
    event?: { readonly timeStamp: number },
  ) => void;
  readonly onContextMenu?: (
    computer: PacComputer,
    position: { readonly x: number; readonly y: number },
    source: ContextMenuSource,
  ) => void;
}

interface WorkComputerListProps {
  readonly computers: readonly PacComputer[];
  readonly projectCountByComputer: ReadonlyMap<string, number>;
  readonly actions?: WorkComputerActions | undefined;
}

export function WorkComputerList({
  computers,
  projectCountByComputer,
  actions,
}: WorkComputerListProps) {
  const main = computers.filter((computer) => computer.phase !== "check-failed");
  const failed = computers.filter((computer) => computer.phase === "check-failed");
  return (
    <>
      {main.length > 0 && (
        <WorkComputerRows
          computers={main}
          projectCountByComputer={projectCountByComputer}
          actions={actions}
        />
      )}
      {failed.length > 0 && (
        <FailedComputers
          computers={failed}
          projectCountByComputer={projectCountByComputer}
          actions={actions}
        />
      )}
    </>
  );
}

function FailedComputers(props: WorkComputerListProps) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        className="flex min-h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus pointer-coarse:min-h-11"
      >
        <ChevronIcon direction={expanded ? "down" : "right"} size={16} />
        <span className="truncate">{gt`Connection failed`}</span>
        <span className="tabular-nums">{props.computers.length}</span>
      </button>
      {expanded && <WorkComputerRows {...props} />}
    </>
  );
}

function WorkComputerActionIcon({ action }: { readonly action: WorkComputerActionId }) {
  const className = "shrink-0 text-pac-muted";
  switch (action) {
    case "remote-control":
      return <MonitorIcon size={14} className={className} />;
    case "view-only":
      return <EyeIcon size={14} className={className} />;
    case "transfer-files":
      return <FolderSyncIcon size={14} className={className} />;
    case "remote-terminal":
      return <TerminalIcon size={14} className={className} />;
    case "open-desktop":
      return <MonitorUpIcon size={14} className={className} />;
    case "check-again":
      return <RefreshCwIcon size={14} className={className} />;
    case "manage-devices":
      return <SettingsIcon size={14} className={className} />;
  }
}

function WorkComputerRow(props: {
  readonly computer: PacComputer;
  readonly projectCount: number;
  readonly actions?: WorkComputerActions | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const connectionLabel = usePacConnectionLabel();
  const [open, setOpen] = useState(false);
  const { computer, actions } = props;
  const tone = pacConnectionTone(computer.phase);
  const status =
    tone === "connected"
      ? gt`Online`
      : tone === "offline"
        ? gt`Offline`
        : connectionLabel(computer.phase);
  const os = computer.os && OS_LABELS[computer.os];
  const count = props.projectCount;
  const items = actions ? buildWorkComputerActionItems(actions.getCapabilities(computer), m) : [];
  return (
    <li>
      <DetailsPopover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <button
              type="button"
              className="flex min-h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-pac-sm text-sidebar-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus data-popup-open:bg-sidebar-row-active pointer-coarse:min-h-11"
              onContextMenu={(event) => {
                if (!actions?.onContextMenu || items.length === 0) return;
                event.preventDefault();
                event.stopPropagation();
                setOpen(false);
                const source = contextMenuSourceOf(event);
                const position =
                  source === "keyboard" || (event.clientX === 0 && event.clientY === 0)
                    ? (() => {
                        const rect = event.currentTarget.getBoundingClientRect();
                        return { x: rect.left + 8, y: rect.bottom + 4 };
                      })()
                    : { x: event.clientX, y: event.clientY };
                actions.onContextMenu(computer, position, source);
              }}
            />
          }
        >
          <span className="shrink-0 text-sidebar-muted-foreground">
            <ComputerIcon machine={computer.machine} size={16} />
          </span>
          <span className="min-w-0 flex-1 truncate">{computer.label}</span>
          <span className="flex max-w-[48%] items-center gap-1.5 text-xs text-sidebar-muted-foreground">
            <PacConnectionDot phase={computer.phase} size="sm" />
            <span className="truncate">{status}</span>
          </span>
        </PopoverTrigger>
        <PopoverPopup side="right" sideOffset={8} padding="compact" aria-label={computer.label}>
          <div className="flex max-w-60 items-center gap-2 text-sm font-medium">
            <span className="min-w-0 wrap-anywhere">{computer.label}</span>
            {computer.isLocal && <PacLocalTag />}
          </div>
          <div className="mt-1 text-xs text-pac-muted">
            {[os, status, gt`Workspaces · ${{ count }}`].filter(Boolean).join(" · ")}
          </div>
          {items.length > 0 && (
            <div className="mt-2 flex flex-col gap-0.5 border-t border-border/60 pt-1.5">
              {items.map((item) => (
                <Fragment key={item.id}>
                  {item.separatorBefore && <div className="my-1 border-t border-border/60" />}
                  <button
                    type="button"
                    disabled={item.disabled}
                    className="flex min-h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-sm text-popover-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus disabled:opacity-50 pointer-coarse:min-h-11"
                    onClick={(event) => {
                      setOpen(false);
                      actions?.onAction(computer, item.id, event);
                    }}
                  >
                    <WorkComputerActionIcon action={item.id} />
                    <span className="truncate">{item.label}</span>
                  </button>
                </Fragment>
              ))}
            </div>
          )}
        </PopoverPopup>
      </DetailsPopover>
    </li>
  );
}

function WorkComputerRows(props: WorkComputerListProps) {
  return (
    <ul className="flex min-w-0 flex-col">
      {localFirst(props.computers).map((computer) => (
        <WorkComputerRow
          key={computer.id}
          computer={computer}
          projectCount={props.projectCountByComputer.get(computer.id) ?? 0}
          actions={props.actions}
        />
      ))}
    </ul>
  );
}

export function PacComputerCircleDock(props: {
  readonly computers: readonly PacComputer[];
  readonly selectedComputerIds: readonly string[] | null;
  readonly projectCountByComputer: ReadonlyMap<string, number>;
  readonly onSelectSingle: (id: string) => void;
  readonly onReset: () => void;
}) {
  const gt = useGT();
  const connectionLabel = usePacConnectionLabel();
  if (props.computers.length === 0) return null;
  const allSelected = props.selectedComputerIds === null;
  const ordered = localFirst(props.computers);
  return (
    <div role="group" aria-label={gt`Filter computers`} data-pac-computer-dock="">
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-pac-dock-pill=""
              aria-pressed={allSelected}
              className="outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
              onClick={props.onReset}
            />
          }
        >
          <svg
            aria-hidden
            width="13"
            height="13"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            className="shrink-0"
          >
            <rect x="2.25" y="2.25" width="4.5" height="4.5" rx="1.2" />
            <rect x="9.25" y="2.25" width="4.5" height="4.5" rx="1.2" />
            <rect x="2.25" y="9.25" width="4.5" height="4.5" rx="1.2" />
            <rect x="9.25" y="9.25" width="4.5" height="4.5" rx="1.2" />
          </svg>
          <span data-pac-dock-pill-label="">{gt`All computers`}</span>
        </TooltipTrigger>
        <TooltipPopup side="bottom">{gt`All computers`}</TooltipPopup>
      </Tooltip>
      {ordered.map((computer) => {
        const active =
          props.selectedComputerIds !== null &&
          props.selectedComputerIds.length === 1 &&
          props.selectedComputerIds[0] === computer.id;
        const included =
          props.selectedComputerIds !== null && props.selectedComputerIds.includes(computer.id);
        const tone = pacConnectionTone(computer.phase);
        const os = computer.os === null ? null : (OS_LABELS[computer.os] ?? null);
        const count = props.projectCountByComputer.get(computer.id) ?? 0;
        const shortName = computer.isLocal
          ? gt({ context: "PAC tag on the computer this App runs on" })`This computer`
          : computer.label;
        return (
          <Tooltip key={computer.id}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-pac-dock-pill=""
                  aria-pressed={active || included}
                  className="outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                  onClick={() => {
                    if (active || ordered.length <= 1) props.onReset();
                    else props.onSelectSingle(computer.id);
                  }}
                />
              }
            >
              <span className="relative flex shrink-0 items-center justify-center">
                <ComputerIcon machine={computer.machine} size={13} />
                <span
                  aria-hidden
                  className={cn(
                    "absolute -right-1 -bottom-0.5 size-1.5 rounded-full",
                    CONNECTION_DOT_CLASS[tone],
                  )}
                />
              </span>
              <span data-pac-dock-pill-label="">{shortName}</span>
            </TooltipTrigger>
            <TooltipPopup side="bottom">
              <div className="flex flex-col gap-0.5">
                <span className="text-xs font-medium">{shortName}</span>
                <span className="text-2xs text-pac-muted">
                  {connectionLabel(computer.phase)}
                  {os ? ` · ${os}` : ""}
                  {" · "}
                  {gt`${plural({ count }, { one: part`${{ count }} project`, other: part`${{ count }} projects` })}`}
                </span>
              </div>
            </TooltipPopup>
          </Tooltip>
        );
      })}
    </div>
  );
}
