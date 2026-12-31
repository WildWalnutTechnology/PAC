import {
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import type { InstalledApp, PacActivityItem, PacActivityProgram } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import {
  ArrowDownIcon,
  AppWindowIcon,
  ChevronRightIcon,
  EllipsisIcon,
  LockKeyholeIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { useForceStopThread } from "~/components/chat/useForceStopThread";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { Spinner } from "~/components/ui/spinner";
import { formatBytes, formatFixed } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";
import { useEnvironmentScopeDenied } from "~/state/session";

import type { PacApi } from "../api";
import { clientId } from "../cache/pacCache";
import { PacLoaderBlock } from "../cache/PacLoading";
import { useEntryTitle } from "../desktop/glyphs";
import { EnergyControls } from "./EnergyControls";
import { ResourceMonitor } from "./ResourceMonitor";
import { PacSearchInput } from "../PacSearchInput";
import {
  activityGroups,
  allItems,
  programKey,
  type ActivitySort,
  type Use,
} from "./activity.logic";
import { useActivity } from "./activityFeed";
import { BusyMark, ItemIcon, useHeldRows, useItemDetail, useItemName } from "./activityItem";
import { canEnd, endItem, endProgram, type ActivityComputer } from "./quit";

interface ActivityWindowProps {
  readonly api: PacApi | null;
  readonly environmentId: EnvironmentId | null;
  readonly apps: readonly InstalledApp[] | undefined;
  readonly visible: boolean;
}

/** Previously opened desktop windows and the settings route use the same view. */
export function ActivityWindow(props: ActivityWindowProps) {
  return (
    <div
      className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain bg-background p-4"
      hidden={!props.visible}
      data-pac-native-window="activity"
    >
      <PerformanceView {...props} />
    </div>
  );
}

export function PerformanceView({ api, environmentId, ...props }: ActivityWindowProps) {
  const gt = useGT();
  return (
    <div className="@container/window min-w-0">
      {api && environmentId ? (
        <ActivityList key={clientId(api)} {...props} api={api} environmentId={environmentId} />
      ) : (
        <Notice>{gt`This computer is offline.`}</Notice>
      )}
    </div>
  );
}

function Notice(props: { readonly children: ReactNode }) {
  return (
    <p role="status" className="m-auto p-8 text-center text-sm text-muted-foreground">
      {props.children}
    </p>
  );
}

function ActivityList({
  api,
  apps,
  environmentId,
  visible,
}: ActivityWindowProps & { readonly api: PacApi; readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const nameOf = useItemName();
  const detailOf = useItemDetail();
  const entryTitle = useEntryTitle();
  const readOnly = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const terminalDenied = useEnvironmentScopeDenied(environmentId, AuthTerminalOperateScope);
  const { canForceStop, forceStopThread } = useForceStopThread(environmentId);
  const activity = useActivity(api, "programs", visible);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ActivitySort>("cpu");
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [held, hold] = useHeldRows();
  const { ending, failed, missing, report } = activity;
  const unreachable = gt`Could not refresh. Check your connection and try again.`;
  const monitor = (
    <ResourceMonitor
      api={visible ? api : null}
      sort={sort}
      onSort={setSort}
      cpu={failed ? undefined : report?.cpuPercent}
      memory={failed ? undefined : report?.memory}
    />
  );
  if (!report) {
    return (
      <>
        {monitor}
        {missing ? (
          <Notice>{gt`Update ACO to see what is running.`}</Notice>
        ) : failed ? (
          <Notice>{unreachable}</Notice>
        ) : (
          <PacLoaderBlock page size="sm" />
        )}
      </>
    );
  }

  // The short list of the rail is there first. Reading every process can take seconds on a Mac.
  const partial = !report.items.some(({ kind }) => kind === "system");
  const computer: ActivityComputer = {
    api,
    environmentId,
    ...(canForceStop && { stopAgent: forceStopThread }),
  };
  const searching = query.trim() !== "";
  const groups = activityGroups(allItems(activity, apps), {
    nameOf,
    query,
    sort,
    held,
    flat: true,
  });
  // Keep one scale across rows, even while filtering or sorting by memory.
  let peak = 1;
  for (const samples of activity.cpuSamples?.values() ?? []) peak = Math.max(peak, ...samples);
  const end = gt({ context: "end a running program" })`End`;

  const action = (key: string, name: string, run: (() => Promise<void>) | false) => {
    if (ending.has(key)) return <Spinner size="sm" />;
    return (
      run && (
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={`${gt`More actions`} · ${name}`}
              />
            }
          >
            <EllipsisIcon aria-hidden className="size-4" />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem
              variant="destructive"
              aria-label={`${end} · ${name}`}
              onClick={() => void run()}
            >
              {end}
            </MenuItem>
          </MenuPopup>
        </Menu>
      )
    );
  };
  const locked = (
    <LockKeyholeIcon aria-label={gt`Protected`} className="mx-2 size-3.5 text-muted-foreground" />
  );

  const program = (item: PacActivityItem, entry: PacActivityProgram) => {
    const key = programKey(item, entry);
    const mayEnd = !readOnly && !terminalDenied && entry.stop !== undefined;
    return (
      // A Mac can list hundreds. Those out of sight cost nothing; the margin is for the focus ring.
      <li
        key={key}
        data-pac-activity-program={entry.name}
        className="[contain-intrinsic-block-size:auto_36px] [content-visibility:auto] [overflow-clip-margin:4px]"
      >
        <Line
          use={entry}
          sort={sort}
          action={
            action(key, entry.name, mayEnd && (() => endProgram(computer, item, entry))) ||
            (item.kind === "other" && locked)
          }
        >
          <span className="min-w-0 flex-1 truncate py-2 text-pac-sm">
            {entry.name}
            {entry.count > 1 && (
              <span className="ml-1.5 text-xs text-muted-foreground tabular-nums">
                ×{entry.count}
              </span>
            )}
          </span>
        </Line>
      </li>
    );
  };

  const row = (item: PacActivityItem) => {
    const { programs = [], windows = [] } = item;
    const name = nameOf(item);
    const detail = detailOf(item);
    const status = item.busy ? (
      <BusyMark item={item} inline />
    ) : (
      detail || (item.kind === "system" ? gt`Protected` : item.kind === "other" ? "" : gt`Running`)
    );
    const more = programs.length + windows.length > 0;
    const open = more && (searching || opened.has(item.id));
    const mayEnd =
      !readOnly && canEnd(item, computer) && !(item.kind === "container" && terminalDenied);
    return (
      <li
        key={item.id}
        data-pac-activity={item.id}
        className="px-1 hover:bg-foreground/[0.025] @md/window:px-3"
      >
        <Line
          use={item}
          sort={sort}
          trend={
            <CpuTrend
              samples={activity.cpuSamples?.get(item.id)}
              peak={peak}
              busy={item.busy === true}
            />
          }
          action={
            item.kind === "system"
              ? locked
              : item.kind === "other"
                ? null
                : action(item.id, name, mayEnd && (() => endItem(computer, item, name)))
          }
        >
          <button
            type="button"
            aria-expanded={more ? open : undefined}
            disabled={!more || searching}
            onClick={() =>
              setOpened((before) => {
                const next = new Set(before);
                if (!next.delete(item.id)) next.add(item.id);
                return next;
              })
            }
            className="flex min-h-15 min-w-0 flex-1 items-center gap-2 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus @md/window:gap-3"
          >
            <span className="grid size-7 shrink-0 place-items-center">
              <ItemIcon item={item} apps={apps} size={28} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5 @xl/window:flex-row @xl/window:items-center @xl/window:gap-2">
              <span className="flex min-w-0 items-center gap-1 @xl/window:flex-1">
                <Tooltip>
                  <TooltipTrigger render={<span className="truncate text-sm font-medium" />}>
                    {name}
                  </TooltipTrigger>
                  <TooltipPopup>{detail ? `${name} · ${detail}` : name}</TooltipPopup>
                </Tooltip>
                {more && (
                  <ChevronRightIcon
                    aria-hidden
                    className={cn(
                      "size-3.5 shrink-0 text-muted-foreground/70 motion-safe:transition-transform",
                      open && "rotate-90",
                    )}
                  />
                )}
              </span>
              <span className="truncate text-xs text-muted-foreground empty:hidden @xl/window:w-32 @xl/window:shrink-0 @xl/window:empty:block @3xl/window:w-40">
                {status}
              </span>
            </span>
          </button>
        </Line>
        {open && (
          <ul className="pb-2 pl-9 @md/window:pl-10">
            {windows.map((window, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- two windows can have the same title
              <li key={index} className="flex items-center gap-1.5 py-1 text-xs">
                <AppWindowIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{window.title || window.app}</span>
              </li>
            ))}
            {programs.map((entry) => program(item, entry))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-8">
      {monitor}
      {visible && !failed && !terminalDenied && report.energyMode && (
        <EnergyControls
          expanded
          api={api}
          mode={report.energyMode}
          idleSleepMs={report.idleSleepMs}
          saving={activity.savingMode === true}
        />
      )}
      <section aria-label={entryTitle("activity", null)} className="min-w-0">
        <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <h2 className="text-base font-semibold">{entryTitle("activity", null)}</h2>
            {!partial && (
              <span className="text-sm text-muted-foreground tabular-nums">{groups.length}</span>
            )}
          </div>
          <div className="w-full @xs/window:w-36 @md/window:w-46">
            <PacSearchInput
              aria-label={gt`Search processes or apps`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onClear={() => setQuery("")}
            />
          </div>
        </header>
        {failed && (
          <p role="alert" className="mb-2 text-xs text-pac-warn-text">
            {unreachable}
          </p>
        )}
        <div className="-mx-1 @md/window:-mx-3">
          <div className="flex items-center gap-2 border-b border-foreground/8 px-1 text-xs text-muted-foreground @md/window:px-3">
            <span className="flex-1">{gt`Name`}</span>
            <span className="hidden w-32 @xl/window:block @3xl/window:w-40">{gt`Status`}</span>
            <span className="hidden w-22 @2xl/window:block" />
            {(["cpu", "memory"] as const).map((metric) => (
              <button
                type="button"
                key={metric}
                aria-pressed={sort === metric}
                onClick={() => setSort(metric)}
                className={cn(
                  "flex min-h-10 items-center justify-end gap-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                  metric === "cpu" ? cpuWidth : memoryWidth,
                  sort === metric ? "font-medium text-foreground" : "hidden @xs/window:flex",
                )}
              >
                {sort === metric && <ArrowDownIcon aria-hidden className="size-3 shrink-0" />}
                {metric === "cpu" ? gt`CPU` : gt({ context: "RAM use" })`Memory`}
              </button>
            ))}
            <span className={actionWidth} />
          </div>
          <ul
            className="divide-y divide-foreground/8 border-b border-foreground/8"
            {...hold(groups)}
          >
            {groups.flatMap(({ items }) => items.map(row))}
          </ul>
          {partial
            ? !failed && <PacLoaderBlock size="sm" />
            : !groups.length && <Notice>{gt`No results`}</Notice>}
        </div>
      </section>
    </div>
  );
}

const cpuWidth = "w-14 @md/window:w-16";
const memoryWidth = "w-16 @md/window:w-24";
const actionWidth = "w-8 shrink-0 @md/window:w-11";

function CpuTrend({
  samples,
  peak,
  busy,
}: {
  readonly samples: readonly number[] | undefined;
  readonly peak: number;
  readonly busy: boolean;
}) {
  if (!samples || samples.length < 2) return null;
  return (
    <svg
      aria-hidden
      viewBox="0 0 88 24"
      className={cn("size-full", busy ? "text-pac-chart-blue" : "text-muted-foreground/55")}
    >
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={samples
          .map((value, i) => `${1 + (86 * i) / (samples.length - 1)},${22 - (20 * value) / peak}`)
          .join(" ")}
      />
    </svg>
  );
}

/** One line: what it is, its share of the computer, and how to end it. */
function Line(props: {
  readonly use: Use;
  readonly trend?: ReactNode;
  readonly sort: ActivitySort;
  readonly action: ReactNode;
  readonly children: ReactNode;
}) {
  const { cpuPercent, memoryBytes } = props.use;
  const cells = [
    {
      sort: "cpu",
      width: cpuWidth,
      text: cpuPercent === undefined ? "–" : formatFixed(cpuPercent, 1) + "%",
    },
    {
      sort: "memory",
      width: memoryWidth,
      text: memoryBytes === undefined ? "–" : formatBytes(memoryBytes),
    },
  ] as const;
  return (
    <div className="flex items-center gap-2">
      {props.children}
      {props.trend && (
        <span className="hidden h-6 w-22 shrink-0 @2xl/window:block">{props.trend}</span>
      )}
      {cells.map((cell) => (
        <span
          key={cell.sort}
          className={cn(
            "shrink-0 text-right text-xs tabular-nums @md/window:text-pac-sm",
            cell.width,
            cell.sort === props.sort
              ? "font-medium"
              : "hidden text-muted-foreground @xs/window:block",
          )}
        >
          {cell.text}
        </span>
      ))}
      <span className={cn("flex items-center justify-end", actionWidth)}>{props.action}</span>
    </div>
  );
}
