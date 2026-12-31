import { AuthOrchestrationOperateScope, AuthTerminalOperateScope } from "@t3tools/contracts";
import type { PacActivityItem } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { ActivityIcon, ChevronRightIcon, XIcon, ZapIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { formatBytes, formatFixed } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";
import { useEnvironmentScopeDenied } from "~/state/session";

import { clientId } from "../cache/pacCache";
import { PAC_APP_IDS } from "../desktop/desktop.logic";
import { useDesktopCache } from "../desktop/desktopStore";
import { useEntryTitle } from "../desktop/glyphs";
import { launchDesktopApp } from "../desktop/openDesktopApp";
import { usageLevel } from "../desktop/systemInfo.logic";
import { useAppComputerDesktop } from "../shell/useAppComputerDesktop";
import { usePacApiFor } from "../usePacApi";
import { activityGroups, allItems, totalOf, windowOf } from "./activity.logic";
import { EnergyControls, PERFORMANCE_MARK } from "./EnergyControls";
import { useActivity } from "./activityFeed";
import {
  BusyMark,
  ItemIcon,
  useGroupTitle,
  useHeldRows,
  useItemDetail,
  useItemName,
} from "./activityItem";
import { endItem } from "./quit";

/** 正在运行, in the rail: every Agent 电脑 and app that is on, also when no window shows it. */
export function RunningApps() {
  const gt = useGT();
  const entryTitle = useEntryTitle();
  const nameOf = useItemName();
  const detailOf = useItemDetail();
  const titleOf = useGroupTitle();
  const desktop = useAppComputerDesktop();
  const key = desktop.computer?.environmentId ?? null;
  const connection = usePacApiFor(key);
  const api = desktop.computer?.status === "online" ? connection : null;
  const { apps } = useDesktopCache(key);
  const readOnly = useEnvironmentScopeDenied(key, AuthOrchestrationOperateScope);
  const terminalDenied = useEnvironmentScopeDenied(key, AuthTerminalOperateScope);
  const [open, setOpen] = useState(false);
  const [held, hold] = useHeldRows();
  const activity = useActivity(api, open ? "windows" : "items");
  const { ending, report } = activity;
  // An older ACO never reports.
  if (!api || !key || !report || activity.missing) return null;

  const { totalBytes, usedBytes } = report.memory;
  const memoryPercent = totalBytes ? (usedBytes / totalBytes) * 100 : undefined;
  const load = Math.max(report.cpuPercent ?? 0, memoryPercent ?? 0);
  const memory = gt({ context: "RAM use" })`Memory`;
  const cpu = report.cpuPercent === undefined ? "–" : Math.round(report.cpuPercent) + "%";
  const usage = activity.failed
    ? gt`Could not refresh. Check your connection and try again.`
    : `CPU ${cpu} · ${memory} ${formatBytes(usedBytes)} / ${formatBytes(totalBytes)}`;

  const groups = activityGroups(allItems(activity, apps), { nameOf, held });
  const listed = groups.filter(({ kind }) => kind === "desktop" || kind === "app");
  const background = groups.filter(({ kind }) => kind === "agent" || kind === "terminal");
  const count = listed.flatMap(({ items }) => items).filter(({ id }) => !ending.has(id)).length;
  const backgroundBytes = totalOf(
    background.flatMap(({ items }) => items),
    "memory",
  );
  const title = gt`Running now`;
  const manager = entryTitle("activity", null);

  const launch = (appId: string, name: string, target?: string) => {
    setOpen(false);
    void launchDesktopApp(
      {
        api,
        key,
        onCreateApp: async () => {},
        onOpenMemory: () => {},
        onOpenPerformance: () => void desktop.openPerformance(key),
        onShowDesktop: () => void desktop.openPage(key),
      },
      appId,
      name,
      apps,
      target,
    ).catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: gt`Could not open ${{ name }}`,
        description: String(error),
      }),
    );
  };

  const row = (item: PacActivityItem) => {
    const name = nameOf(item);
    const detail = detailOf(item);
    const window = windowOf(item);
    const isEnding = ending.has(item.id);
    return (
      <li
        key={item.id}
        data-pac-running={item.id}
        className={cn(
          "group/row flex items-center rounded-lg pr-1 hover:bg-foreground/5",
          isEnding && "opacity-60",
        )}
      >
        <button
          type="button"
          disabled={isEnding || !window}
          onClick={() => window && launch(window.appId, name, window.target)}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
        >
          <ItemIcon item={item} apps={apps} size={26} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate text-sm">{name}</span>
              <BusyMark item={item} />
            </span>
            {detail && (
              <span className="block truncate text-xs text-muted-foreground">{detail}</span>
            )}
          </span>
          {(item.memoryBytes !== undefined || item.cpuPercent !== undefined) && (
            <span className="flex shrink-0 text-right text-xs text-muted-foreground tabular-nums">
              <span className={CPU_COLUMN}>
                {item.cpuPercent !== undefined && (
                  <>
                    <span className="sr-only">CPU </span>
                    {formatFixed(item.cpuPercent, 1)}%
                  </>
                )}
              </span>
              <span className={cn(MEMORY_COLUMN, "text-foreground")}>
                {item.memoryBytes !== undefined && formatBytes(item.memoryBytes)}
              </span>
            </span>
          )}
        </button>
        {isEnding ? (
          <span className="grid size-7 shrink-0 place-items-center">
            <Spinner size="sm" />
          </span>
        ) : (
          !readOnly && (
            <span className="shrink-0 group-hover/row:opacity-100 focus-within:opacity-100 pointer-fine:opacity-40">
              <Button
                variant="ghost-destructive"
                size="icon-xs"
                aria-label={gt`Close ${{ name }}`}
                onClick={() => void endItem({ api, environmentId: key }, item, name)}
              >
                <XIcon />
              </Button>
            </span>
          )
        )}
      </li>
    );
  };

  return (
    <Tooltip>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={title}
                  aria-description={usage}
                  data-pac-running-apps=""
                  className="relative mt-1 grid size-10 shrink-0 place-items-center self-center rounded-lg text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-pac-focus data-popup-open:bg-sidebar-row-active"
                />
              }
            />
          }
        >
          {activity.failed ? (
            <ActivityIcon size={19} />
          ) : (
            <span className="relative grid size-7 place-items-center text-sidebar-foreground">
              <UsageRing value={load} />
              {count > 0 ? (
                <span className="text-xs leading-none font-semibold tabular-nums">{count}</span>
              ) : (
                <ActivityIcon aria-hidden size={13} />
              )}
              {report.energyMode === "performance" && (
                <span
                  aria-hidden
                  className="absolute -right-1 -bottom-1 grid size-3.5 place-items-center rounded-full bg-sidebar"
                >
                  <ZapIcon size={11} className={PERFORMANCE_MARK} />
                </span>
              )}
            </span>
          )}
        </PopoverTrigger>
        <PopoverPopup
          aria-label={title}
          side="right"
          align="end"
          sideOffset={8}
          collisionAvoidance={{ side: "shift", align: "shift", fallbackAxisSide: "none" }}
          width="lg"
          padding="none"
        >
          <div className="flex max-h-(--available-height) flex-col">
            <div className="px-4 pt-3.5 pb-1">
              <h2 className="text-sm font-semibold">{title}</h2>
              {activity.failed ? (
                <p role="alert" className="mt-1 pb-2 text-xs text-pac-warn-text">
                  {usage}
                </p>
              ) : (
                <div className="mt-3 grid grid-cols-2 gap-5">
                  <UsageMeter label="CPU" value={report.cpuPercent} text={cpu} />
                  <UsageMeter
                    label={memory}
                    value={memoryPercent}
                    text={formatBytes(usedBytes)}
                    total={formatBytes(totalBytes)}
                  />
                </div>
              )}
            </div>
            {open && !activity.failed && !terminalDenied && report.energyMode && (
              <EnergyControls
                key={clientId(api)}
                api={api}
                mode={report.energyMode}
                idleSleepMs={report.idleSleepMs}
                saving={activity.savingMode === true}
              />
            )}
            {!activity.failed && (
              <div
                className="max-h-[min(60vh,32rem)] min-h-20 overflow-y-auto border-t border-border px-2 pt-1 pb-2"
                {...hold(groups)}
              >
                {listed.map(({ items, kind }, index) => (
                  <section key={kind}>
                    <div
                      className={cn(
                        "flex pt-2 pb-1 pl-2 text-xs text-muted-foreground",
                        readOnly ? "pr-3" : "pr-9",
                      )}
                    >
                      <h3 className="flex-1 tabular-nums">
                        {titleOf(kind)} · {items.length}
                      </h3>
                      {index === 0 && (
                        <span aria-hidden className="flex text-right">
                          <span className={CPU_COLUMN}>CPU</span>
                          <span className={MEMORY_COLUMN}>{memory}</span>
                        </span>
                      )}
                    </div>
                    <ul>{items.map(row)}</ul>
                  </section>
                ))}
                {!listed.length && (
                  <p className="px-2 py-6 text-center text-sm text-muted-foreground">
                    {gt`No apps are running.`}
                  </p>
                )}
              </div>
            )}
            <div className="flex items-center justify-between gap-3 border-t border-border py-2 pr-2 pl-4">
              <span className="min-w-0 truncate text-xs text-muted-foreground tabular-nums">
                {!activity.failed &&
                  [
                    ...background.map(({ items, kind }) => `${titleOf(kind)} ${items.length}`),
                    ...(backgroundBytes === undefined ? [] : [formatBytes(backgroundBytes)]),
                  ].join(" · ")}
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => launch(PAC_APP_IDS.activity, manager)}
              >
                {manager}
                <ChevronRightIcon aria-hidden className="size-3.5" />
              </Button>
            </div>
          </div>
        </PopoverPopup>
      </Popover>
      <TooltipPopup side="right" variant="rail">
        {title} · {usage}
      </TooltipPopup>
    </Tooltip>
  );
}

const CPU_COLUMN = "w-11";
const MEMORY_COLUMN = "w-15";

const clampPercent = (value: number) => Math.min(100, Math.max(0, value));

/** How full the computer is: CPU or memory, whichever is closer to its limit. */
function UsageRing({ value }: { readonly value: number }) {
  const percent = clampPercent(value);
  return (
    <svg
      aria-hidden
      viewBox="0 0 28 28"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      className="absolute inset-0 size-full -rotate-90"
    >
      <circle cx={14} cy={14} r={13} className="opacity-15" />
      {percent > 0 && (
        <circle
          cx={14}
          cy={14}
          r={13}
          pathLength={100}
          strokeDasharray={`${percent} 100`}
          strokeLinecap="round"
          className={cn(
            "transition-[stroke-dasharray] duration-500 motion-reduce:transition-none",
            usageLevel(value) === "warn" && "text-pac-warn",
          )}
        />
      )}
    </svg>
  );
}

function UsageMeter({
  label,
  value,
  text,
  total,
}: {
  readonly label: string;
  readonly value: number | undefined;
  readonly text: string;
  readonly total?: string;
}) {
  return (
    <div className="min-w-0 tabular-nums">
      <div className="flex items-baseline justify-between gap-2 text-xs whitespace-nowrap text-muted-foreground">
        <span className="truncate">{label}</span>{" "}
        <span>
          <span className="font-medium text-foreground">{text}</span>
          {total && ` / ${total}`}
        </span>
      </div>
      <div aria-hidden className="mt-1.5 h-1 overflow-hidden rounded-full bg-foreground/10">
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none",
            value !== undefined && usageLevel(value) === "warn" ? "bg-pac-warn" : "bg-foreground",
          )}
          style={{ width: `${clampPercent(value ?? 0)}%` }}
        />
      </div>
    </div>
  );
}
