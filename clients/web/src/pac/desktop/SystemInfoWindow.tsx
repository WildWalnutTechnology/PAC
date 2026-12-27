import {
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import {
  DESKTOP,
  FILE_ROUTES,
  MAINTENANCE,
  SYSTEM,
  type DesktopEgress,
  type EnvironmentCapabilities,
  type FileUsage,
  type InstalledApp,
  type PacDoctorReport,
  type PacMemoryReport,
  type PacResourceGuards,
  type PacStorageReport,
  type PacSoftwareReport,
  type PacSystemDetails,
  type PacSystemInfo,
  type PacVersions,
} from "@t3tools/pac-contracts";
import { part, plural, T, useGT, useLocale } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  ActivityIcon,
  BoxesIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleMinusIcon,
  CircleXIcon,
  NetworkIcon,
  HardDriveIcon,
  MemoryStickIcon,
  MonitorIcon,
  ServerIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { Button } from "~/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { toastManager } from "~/components/ui/toast";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { formatBytes, formatFixed } from "~/lib/formatBytes";
import { useEnvironmentScopeDenied } from "~/state/session";
import { cn } from "~/lib/utils";

import { isPacApiError, type PacApi } from "../api";
import {
  clientId,
  PAC_NAVIGATION_REUSE_MS,
  pacApiScope,
  usePacCachedRead,
} from "../cache/pacCache";
import { PacLoaderBlock } from "../cache/PacLoading";
import { SystemHistory } from "./SystemHistory";
import { useDocumentVisible } from "../useDocumentVisible";
import { useDesktopReading } from "./useDesktopWidget";
import { WindowCover } from "./AppWindow";
import { memoryRows } from "./care.logic";
import { PAC_APP_IDS, type ConnectionReadout, type DesktopEntry } from "./desktop.logic";
import { DesktopGlyph, useEntryTitle } from "./glyphs";
import {
  formatLoadAverage,
  formatSystemSummary,
  memorySegments,
  sortProcesses,
  sortToolchains,
  uptimeParts,
  usageLevel,
  type ProcessSort,
} from "./systemInfo.logic";
import { type CleanupMode, SystemCleanup } from "./SystemCleanup";
import { SystemSoftware } from "./SystemSoftware";
import { ProcessorDetails, SystemControls, systemPanel } from "./SystemControls";
import { SystemPhone } from "./SystemPhone";
import { usePacCompact, usePaperTouch } from "../shell/pacPhone";
import { useApiGet } from "./useApiGet";
import { egressPlace } from "./widgets.logic";

const INFO_REFRESH_MS = 3_000;
const DETAILS_REFRESH_MS = 5_000;
const PROCESS_PREVIEW_COUNT = 7;

const isMissingRoute = (error: unknown) => isPacApiError(error) && error.status === 404;

/**
 * 工作电脑 (native desktop app): full live overview of this computer — CPU & per-core load,
 * memory & swap, disk & mounted volumes, GPU, processes & app containers, hardware/OS details,
 * a connectivity summary, installed toolchains, and PAC runtime status.
 */
export function SystemInfoWindow(props: {
  readonly api: PacApi | null;
  readonly environmentId: EnvironmentId | null;
  readonly computerLabel: string | null;
  readonly readout: ConnectionReadout;
  readonly apps: ReadonlyArray<InstalledApp>;
  readonly entries: ReadonlyArray<DesktopEntry>;
  readonly visible: boolean;
  readonly onOpenApp: (appId: string, title: string) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const entryTitle = useEntryTitle();
  const touch = usePaperTouch();
  const phone = usePacCompact();
  const [freshFiles, setFreshFiles] = useState(false);
  const [copied, setCopied] = useState(false);
  const [picker, setPicker] = useState<{ api: PacApi; mode: CleanupMode } | null>(null);
  if (picker && (picker.api !== props.api || !props.visible)) setPicker(null);
  const [processSort, setProcessSort] = useState<ProcessSort>("cpu");
  const [moreProcesses, setMoreProcesses] = useState(false);

  const readOnly = useEnvironmentScopeDenied(props.environmentId, AuthOrchestrationOperateScope);
  const terminalDenied = useEnvironmentScopeDenied(props.environmentId, AuthTerminalOperateScope);
  const documentVisible = useDocumentVisible();
  const sampling = { active: props.visible && documentVisible, refreshParam: "refresh" } as const;
  const liveInfo = useDesktopReading<PacSystemInfo>(
    props.api,
    SYSTEM.info,
    INFO_REFRESH_MS,
    sampling,
  );
  const liveDetails = useDesktopReading<PacSystemDetails>(
    props.api,
    SYSTEM.details,
    DETAILS_REFRESH_MS,
    sampling,
  );
  const liveMemory = useDesktopReading<PacMemoryReport>(
    props.api,
    SYSTEM.memory,
    DETAILS_REFRESH_MS,
    sampling,
  );

  const storage = usePacCachedRead<PacStorageReport>({
    api: props.visible ? props.api : null,
    scope: pacApiScope(props.api),
    path: SYSTEM.storage,
    query: { refresh: "1" },
    persist: false,
    reuseMs: PAC_NAVIGATION_REUSE_MS,
    timeoutMs: 60_000,
  });

  const software = usePacCachedRead<PacSoftwareReport>({
    api: sampling.active ? props.api : null,
    scope: pacApiScope(props.api),
    path: SYSTEM.software,
    persist: false,
    reuseMs: PAC_NAVIGATION_REUSE_MS,
    timeoutMs: 40_000,
    reportRefreshErrors: true,
  });
  const capabilities = useApiGet<EnvironmentCapabilities>(props.api, SYSTEM.capabilities);
  const versions = useApiGet<PacVersions>(props.api, MAINTENANCE.versions);
  const fileUsage = useApiGet<FileUsage>(
    props.visible ? props.api : null,
    FILE_ROUTES.usage,
    freshFiles ? { fresh: 1 } : undefined,
    { timeoutMs: 60_000, reuseMs: PAC_NAVIGATION_REUSE_MS },
  );
  const egress = useApiGet<DesktopEgress>(props.api, DESKTOP.egress);

  const info = liveInfo.value;
  const details = isMissingRoute(liveDetails.error) ? null : liveDetails.value;
  const memory = isMissingRoute(liveMemory.error) ? null : liveMemory.value;
  const caps = capabilities.data ?? null;
  const vers = versions.data ?? null;
  const usage = fileUsage.data ?? null;
  const egressData = egress.data ?? null;

  const loading = info === null && liveInfo.error === null && props.api !== null;
  const title = props.computerLabel?.trim() || info?.hostname || gt`Work computer`;
  const online = props.api !== null;
  const refreshing = storage.refreshing || fileUsage.refreshing;

  const refreshLive = () => {
    void liveInfo.reload(true);
    void liveDetails.reload(true);
    void liveMemory.reload(true);
  };
  const refreshResources = () => {
    refreshLive();
    setFreshFiles(true);
    storage.reload();
    fileUsage.reload();
  };
  const refreshAll = () => {
    refreshResources();
    software.reload();
    capabilities.reload();
    versions.reload();
    egress.reload();
  };

  const copySummary = () => {
    const text = formatSystemSummary({
      label: title,
      info,
      details,
      memory,
      capabilities: caps,
      versions: vers,
      egress: egressData,
      readout: props.readout,
    });
    void writeTextToClipboard(text).then(
      (written) => {
        if (written === false) {
          toastManager.add({ type: "error", title: gt`Could not copy system summary` });
          return;
        }
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
        toastManager.add({
          type: "success",
          title: gt`System summary copied`,
        });
      },
      () => {
        toastManager.add({
          type: "error",
          title: gt`Could not copy system summary`,
        });
      },
    );
  };

  const uptime = info ? uptimeParts(info.uptimeSeconds) : null;
  const uptimeText = uptime
    ? uptime.days > 0
      ? gt`Up ${{ days: uptime.days }}d ${{ hours: uptime.hours }}h ${{ minutes: uptime.minutes }}m`
      : uptime.hours > 0
        ? gt`Up ${{ hours: uptime.hours }}h ${{ minutes: uptime.minutes }}m`
        : gt`Up ${{ minutes: uptime.minutes }}m`
    : null;

  const mem = memorySegments(info, memory);
  const gpus = caps?.gpus ?? [];
  const toolchains = sortToolchains(caps?.toolchains);
  const processes = details?.topProcesses ?? [];
  const sortedProcesses = sortProcesses(
    processes,
    processSort,
    moreProcesses ? processes.length : PROCESS_PREVIEW_COUNT,
  );
  const memConsumers = memory
    ? memoryRows(memory, props.apps.length ? props.apps : props.entries)
    : [];
  const runningContainerApps = props.apps.filter(
    (app) => app.kind === "docker" && app.state === "running",
  );
  const installedContainerApps = props.apps.filter(
    (app) => app.kind === "docker" && app.state !== "not-installed",
  );

  const softwarePanel = props.api && (
    <SystemSoftware
      key={clientId(props.api)}
      api={props.api}
      computer={title}
      software={software}
      readOnly={readOnly || terminalDenied}
      visible={props.visible}
      active={sampling.active}
      onChanged={() => {
        refreshResources();
        capabilities.reload();
      }}
      onOpenComputer={() => props.onOpenApp(PAC_APP_IDS.computer, entryTitle("computer", null))}
    />
  );
  const cleanupPanel =
    picker && !readOnly ? (
      <SystemCleanup
        api={picker.api}
        apps={props.apps}
        computer={title}
        mode={picker.mode}
        onClose={() => setPicker(null)}
        onChanged={picker.mode === "junk" ? refreshResources : refreshLive}
      />
    ) : null;
  const diagnostics = (
    <div
      className="@container/window relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-background scrollbar-gutter-both"
      hidden={!props.visible}
      data-pac-native-window="system"
    >
      <div className="@container mx-auto w-full max-w-5xl px-4 pt-6 pb-12 @2xl/window:px-8">
        <div className="flex flex-col gap-4">
          {!phone && (
            <header className="mb-2 flex flex-wrap items-center justify-between gap-1.5 @md:gap-4">
              <div className="flex min-w-0 flex-1 items-center gap-3.5">
                <div className="hidden shrink-0 @sm:block">
                  <DesktopGlyph kind="system" appId={PAC_APP_IDS.system} size={52} />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 @md:gap-3">
                    <h2 className="truncate text-xl font-semibold tracking-tight @sm:text-2xl">
                      {touch ? gt`System information` : title}
                    </h2>
                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 text-xs font-medium",
                        online ? "text-pac-ok-text" : "text-muted-foreground",
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "size-1.5 rounded-full",
                          online ? "bg-pac-ok" : "bg-muted-foreground",
                        )}
                      />
                      {online ? gt`Online` : gt`Offline`}
                    </span>
                  </div>
                  {info ? (
                    <p className="mt-1 text-xs text-muted-foreground @md:text-pac-sm">
                      {touch && <span className="block truncate">{title}</span>}
                      <span className="inline-block">
                        {[info.os.name, info.os.arch].filter(Boolean).join(" · ")}
                      </span>
                      <span className="hidden @md:inline"> · </span>
                      <span className="block @md:inline-block">{uptimeText}</span>
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!info}
                  onClick={copySummary}
                  aria-label={copied ? gt`Copied` : gt`Copy summary`}
                >
                  {copied ? <CheckIcon /> : <CopyIcon />}
                  <span className="hidden @2xl:inline">
                    {copied ? gt`Copied` : gt`Copy summary`}
                  </span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!online || refreshing}
                  aria-busy={refreshing}
                  onClick={refreshAll}
                  aria-label={gt`Refresh`}
                >
                  <RefreshCwIcon className={cn(refreshing && "motion-safe:animate-spin")} />
                  <span className="hidden @2xl:inline">
                    <T>Refresh</T>
                  </span>
                </Button>
              </div>
            </header>
          )}

          {liveInfo.error ? (
            <p role="alert" className="rounded-lg bg-pac-warn/8 p-3 text-pac-sm text-pac-warn-text">
              {gt`Could not refresh. Check your connection and try again.`}
            </p>
          ) : null}
          {loading ? (
            <PacLoaderBlock size="sm" />
          ) : (
            <>
              <SystemControls
                key={props.api && `optimization-${clientId(props.api)}`}
                api={props.api}
                active={sampling.active}
                terminalDenied={terminalDenied}
                onChanged={(mode) => {
                  if (mode === "junk") return refreshResources();
                  void liveInfo.reload(true);
                  void liveMemory.reload(true);
                }}
                info={info}
                mem={mem}
                details={details}
                disabled={!props.api || readOnly}
                onCleanup={(mode) => {
                  if (props.api) setPicker({ api: props.api, mode });
                }}
              />
              {props.api && !readOnly ? (
                <section
                  key={`diagnostics-${clientId(props.api)}`}
                  data-pac-system-section=""
                  className={cn(
                    systemPanel,
                    "flex flex-wrap items-center gap-x-4 gap-y-3 p-4 @lg:px-5",
                  )}
                >
                  <SystemDoctor api={props.api} />
                  <SystemHistory api={props.api} canSend={!terminalDenied} />
                </section>
              ) : null}
              {!phone && softwarePanel}
              <div
                className={cn(
                  "grid items-start gap-4",
                  sortedProcesses.length > 0 && info?.disk && "@3xl:grid-cols-2",
                )}
              >
                {sortedProcesses.length > 0 ? (
                  <SectionCard
                    title={gt`Processes`}
                    icon={<ActivityIcon className="size-4 text-muted-foreground" />}
                    subtitle={
                      details?.processCount
                        ? gt`${{ count: details.processCount }} total`
                        : undefined
                    }
                    action={
                      <ToggleGroup
                        aria-label={gt`Processes`}
                        value={[processSort]}
                        onValueChange={([next]) => {
                          if (next === "cpu" || next === "memory") setProcessSort(next);
                        }}
                      >
                        <ToggleGroupItem value="cpu">CPU</ToggleGroupItem>
                        <ToggleGroupItem value="memory">{gt({
                          context: "RAM use",
                        })`Memory`}</ToggleGroupItem>
                      </ToggleGroup>
                    }
                  >
                    <div className="divide-y divide-foreground/6">
                      {sortedProcesses.map((proc) => (
                        <div
                          key={proc.pid}
                          className="flex min-h-9.5 items-center justify-between gap-2 text-pac-sm"
                        >
                          <div className="flex min-w-0 items-baseline gap-2">
                            <span className="truncate font-medium">{proc.name}</span>
                            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                              {proc.pid}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 text-right text-xs tabular-nums">
                            <span
                              className={cn(
                                "w-14",
                                processSort === "cpu" ? "font-medium" : "text-muted-foreground",
                              )}
                            >
                              {formatFixed(proc.cpuPercent, 1)}%
                            </span>
                            <span
                              className={cn(
                                "w-18",
                                processSort === "memory" ? "font-medium" : "text-muted-foreground",
                              )}
                            >
                              {formatBytes(proc.rssBytes)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2">
                      {info && info.cpu.scope !== "container" ? (
                        <p className="text-xs text-muted-foreground tabular-nums">{gt`Load ${{ load: formatLoadAverage(info.cpu.loadAverage) }}`}</p>
                      ) : null}
                      {processes.length > PROCESS_PREVIEW_COUNT ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-expanded={moreProcesses}
                          onClick={() => setMoreProcesses(!moreProcesses)}
                        >
                          {moreProcesses ? gt`Show less` : gt`Show more`}
                          <ChevronRightIcon
                            className={cn("size-3.5", moreProcesses ? "-rotate-90" : "rotate-90")}
                          />
                        </Button>
                      ) : null}
                    </div>
                  </SectionCard>
                ) : null}
                {info?.disk ? (
                  <StorageBreakdown report={storage.data ?? null} failed={storage.error !== null} />
                ) : null}
              </div>
              <div className={cn("grid items-start gap-4", memory && "@3xl:grid-cols-2")}>
                {memory ? (
                  <SectionCard
                    title={gt`Memory usage breakdown`}
                    icon={<MemoryStickIcon className="size-4 text-muted-foreground" />}
                    subtitle={
                      installedContainerApps.length > 0
                        ? gt`${{ running: runningContainerApps.length }} of ${{ total: installedContainerApps.length }} apps running`
                        : undefined
                    }
                  >
                    <div className="mb-4 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
                      {mem && mem.cacheBytes > 0 ? (
                        <span>{gt`Page cache ${{ size: formatBytes(mem.cacheBytes) }}`}</span>
                      ) : null}
                      {mem?.swap ? (
                        <span>{gt`Swap ${{ used: formatBytes(mem.swap.usedBytes) }} / ${{ total: formatBytes(mem.swap.totalBytes) }}`}</span>
                      ) : null}
                    </div>
                    <div className="flex flex-col gap-2.5">
                      {memConsumers.map((row) => {
                        const share =
                          mem && mem.totalBytes > 0
                            ? Math.min(
                                100,
                                Math.max(2, Math.round((row.user.bytes / mem.totalBytes) * 100)),
                              )
                            : 0;
                        return (
                          <div key={row.key} className="flex flex-col gap-1">
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="truncate font-medium text-foreground">
                                  {row.appTitle ?? row.user.name}
                                </span>
                                {row.user.kind === "container" ? (
                                  <Badge>{gt({ context: "container app badge" })`App`}</Badge>
                                ) : row.user.count && row.user.count > 1 ? (
                                  <span className="tabular-nums text-muted-foreground">
                                    ×{row.user.count}
                                  </span>
                                ) : null}
                              </div>
                              <span className="shrink-0 tabular-nums text-foreground">
                                {formatBytes(row.user.bytes)}
                              </span>
                            </div>
                            <div className="h-1 rounded-full bg-secondary">
                              <div
                                className="h-1 rounded-full bg-pac-chart-cyan"
                                style={{ width: `${share}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </SectionCard>
                ) : null}
                <div className="flex min-w-0 flex-col gap-4">
                  {details && details.mounts.length > 0 ? (
                    <SectionCard
                      title={gt`Storage volumes`}
                      icon={<HardDriveIcon className="size-4 text-muted-foreground" />}
                      subtitle={gt`${plural({ count: details.mounts.length }, { one: part`${{ count: details.mounts.length }} volume`, other: part`${{ count: details.mounts.length }} volumes` })}`}
                    >
                      <div className="mb-2 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                        {info?.disk ? (
                          <span className="mr-1 wrap-anywhere">{info.disk.path}</span>
                        ) : null}
                        {usage?.pac && usage.pac.cache > 0 ? (
                          <Badge>{gt`Cache ${{ size: formatBytes(usage.pac.cache) }}`}</Badge>
                        ) : null}
                        {usage?.pac && usage.pac.trash > 0 ? (
                          <Badge>{gt`Trash ${{ size: formatBytes(usage.pac.trash) }}`}</Badge>
                        ) : null}
                        {usage?.pac && usage.pac.versions > 0 ? (
                          <Badge>{gt`Versions ${{ size: formatBytes(usage.pac.versions) }}`}</Badge>
                        ) : null}
                        {usage?.docker?.unusedImages !== undefined &&
                        usage.docker.unusedImages > 0 ? (
                          <Badge>{gt`Images ${{ size: formatBytes(usage.docker.unusedImages) }}`}</Badge>
                        ) : null}
                      </div>
                      <div className="divide-y divide-foreground/6">
                        {details.mounts.map((mount) => {
                          const level = usageLevel(mount.percent);
                          return (
                            <div
                              key={mount.mount}
                              className="flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0"
                            >
                              <div className="flex items-center justify-between gap-4 text-xs">
                                <div className="flex min-w-0 items-center gap-2">
                                  <span className="truncate tabular-nums font-medium text-foreground">
                                    {mount.mount}
                                  </span>
                                  <span className="truncate tabular-nums text-muted-foreground">
                                    {mount.filesystem}
                                  </span>
                                </div>
                                <span className="shrink-0 tabular-nums text-foreground">
                                  {formatBytes(mount.usedBytes)} / {formatBytes(mount.totalBytes)} (
                                  {Math.round(mount.percent)}%)
                                </span>
                              </div>
                              <div className="h-1 rounded-full bg-secondary">
                                <div
                                  className={cn(
                                    "h-1 rounded-full",
                                    level === "warn"
                                      ? "bg-warning"
                                      : "bg-(--pac-accent,var(--foreground))",
                                  )}
                                  style={{
                                    width: `${Math.min(100, Math.max(1, Math.round(mount.percent)))}%`,
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </SectionCard>
                  ) : null}

                  <GpuCard
                    gpus={gpus}
                    toolchains={caps?.toolchains}
                    loading={caps === null && !capabilities.error}
                  />
                </div>
              </div>

              <div className="grid gap-4 @3xl:grid-cols-2">
                <SectionCard
                  title={gt`System & hardware`}
                  className={caps && details ? "@3xl:row-span-2" : undefined}
                  icon={<ServerIcon className="size-4 text-muted-foreground" />}
                >
                  <KeyValues>
                    {info && (
                      <KV label="CPU" value={<ProcessorDetails info={info} details={details} />} />
                    )}
                    {info ? <KV label={gt`Hostname`} value={info.hostname} mono /> : null}
                    {info ? <KV label={gt`Operating system`} value={info.os.name} /> : null}
                    {info ? (
                      <KV
                        label={gt`Kernel & architecture`}
                        value={`${info.os.platform} ${info.os.release} · ${info.os.arch}`}
                        mono
                      />
                    ) : null}
                    {details?.hardware.model ? (
                      <KV label={gt`Hardware model`} value={details.hardware.model} />
                    ) : null}
                    {details?.hardware.virtualization ? (
                      <KV label={gt`Virtualization`} value={details.hardware.virtualization} mono />
                    ) : null}
                    {details?.bootTime ? (
                      <KV
                        label={gt`Boot time`}
                        value={new Date(details.bootTime).toLocaleString(locale)}
                      />
                    ) : null}
                    {details?.user.username ? (
                      <KV
                        label={gt`User`}
                        value={
                          details.user.uid >= 0
                            ? `${details.user.username} (${details.user.uid}:${details.user.gid})`
                            : details.user.username
                        }
                        mono
                      />
                    ) : null}
                    {details?.user.homeDir ? (
                      <KV label={gt`Home directory`} value={details.user.homeDir} mono />
                    ) : null}
                    {details?.user.shell ? (
                      <KV label={gt`Default shell`} value={details.user.shell} mono />
                    ) : null}
                    {details?.timezone ? (
                      <KV label={gt`Time zone`} value={details.timezone} mono />
                    ) : null}
                    {details?.nodeVersion ? (
                      <KV
                        // oxlint-disable-next-line t3code/no-untranslated-copy -- Node.js is a product name
                        label="Node.js"
                        value={details.nodeVersion}
                        mono
                      />
                    ) : null}
                  </KeyValues>
                </SectionCard>

                <SectionCard
                  title={gt`Network & connectivity`}
                  icon={<NetworkIcon className="size-4 text-muted-foreground" />}
                  action={
                    <button
                      type="button"
                      onClick={() =>
                        props.onOpenApp(PAC_APP_IDS.network, entryTitle("network", null))
                      }
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground"
                    >
                      {entryTitle("network", null)}
                      <ChevronRightIcon aria-hidden className="size-3" />
                    </button>
                  }
                >
                  <KeyValues>
                    <KV
                      label={gt`Connection path`}
                      value={
                        props.readout.path === "direct"
                          ? gt`Direct · peer to peer`
                          : props.readout.path === "relay"
                            ? props.readout.relayRegion
                              ? gt`Through relay ${{ region: props.readout.relayRegion }}`
                              : gt`Through a relay`
                            : gt`Not reported in this window`
                      }
                    />
                    {props.readout.latencyMs !== null ? (
                      <KV label={gt`Latency`} value={`${props.readout.latencyMs} ms`} mono />
                    ) : null}
                    {props.readout.tailnetHost ? (
                      <KV label={gt`Name on the network`} value={props.readout.tailnetHost} mono />
                    ) : null}
                    {egressData?.ok ? (
                      <>
                        <KV label={gt`Public IP`} value={egressData.ip} mono />
                        <KV
                          label={gt`Location`}
                          value={egressPlace(egressData, locale) ?? gt`Unknown`}
                        />
                      </>
                    ) : null}
                  </KeyValues>
                </SectionCard>
                {caps ? (
                  <SectionCard
                    title={gt`Toolchains & capabilities`}
                    className={details ? undefined : "@3xl:col-span-2"}
                    icon={<WrenchIcon className="size-4 text-muted-foreground" />}
                    subtitle={
                      toolchains.length > 0
                        ? gt`${{ count: toolchains.length }} installed`
                        : undefined
                    }
                  >
                    {toolchains.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {toolchains.map(([name, version]) => (
                          <span
                            key={name}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/10 bg-background px-2.5 py-1 text-xs"
                          >
                            <span className="font-medium text-foreground">{name}</span>
                            <span className="tabular-nums text-muted-foreground">{version}</span>
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        {gt`No common developer toolchains detected.`}
                      </p>
                    )}
                    {caps.labels.length > 0 ? (
                      <div className="mt-3 flex flex-wrap gap-1.5 border-t border-foreground/8 pt-3">
                        {caps.labels.map((label) => (
                          <span
                            key={label}
                            className="rounded-md bg-secondary px-2 py-0.5 tabular-nums text-2xs text-muted-foreground"
                          >
                            {label}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </SectionCard>
                ) : null}
              </div>
              <div className="grid gap-4 @3xl:grid-cols-2">
                <SectionCard
                  title={gt`PAC runtime`}
                  icon={<ActivityIcon className="size-4 text-muted-foreground" />}
                  action={
                    <button
                      type="button"
                      onClick={() =>
                        props.onOpenApp(PAC_APP_IDS.terminal, entryTitle("terminal", null))
                      }
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground"
                    >
                      <TerminalIcon className="size-3" />
                      {entryTitle("terminal", null)}
                    </button>
                  }
                >
                  <KeyValues>
                    {vers?.runtime ? (
                      <KV label={gt`Runtime release`} value={vers.runtime} mono />
                    ) : null}
                    {vers?.t3 ? <KV label={gt`Server version`} value={vers.t3} mono /> : null}
                    {vers?.pacNode ? (
                      <KV label={gt`Device service`} value={vers.pacNode} mono />
                    ) : null}
                    {info ? (
                      <KV
                        label={gt`Protocol version`}
                        value={`v${info.runtime.protocolVersion}`}
                        mono
                      />
                    ) : null}
                  </KeyValues>
                </SectionCard>

                <GuardsCard guards={memory?.guards ?? null} locale={locale} />
              </div>
              {info && info.runtime.modules.length > 0 ? (
                <details
                  key={props.api && `modules-${clientId(props.api)}`}
                  data-pac-system-section=""
                  className={cn(systemPanel, "px-4 @lg:px-5")}
                >
                  <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 rounded-sm text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring">
                    <BoxesIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    {gt`Active modules (${{ count: info.runtime.modules.length }})`}
                    <ChevronRightIcon
                      aria-hidden
                      className="ml-auto size-4 shrink-0 text-muted-foreground in-open:rotate-90"
                    />
                  </summary>
                  <ul className="flex flex-wrap gap-1.5 border-t border-foreground/8 pt-3 pb-4">
                    {info.runtime.modules.map((mod) => (
                      <li
                        key={mod}
                        className="rounded-md bg-secondary px-2 py-1 text-xs wrap-anywhere text-muted-foreground"
                      >
                        {mod}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          )}
        </div>
      </div>
      {!phone && cleanupPanel}
      {online ? null : (
        <WindowCover title={gt`Offline`} detail={gt`This window updates when you reconnect.`} />
      )}
    </div>
  );
  if (!phone) return diagnostics;
  return (
    <SystemPhone
      key={props.api ? clientId(props.api) : "offline"}
      api={props.api}
      visible={props.visible}
      title={title}
      loading={loading}
      failed={!!liveInfo.error}
      readOnly={readOnly}
      info={info}
      details={details}
      memory={memory}
      mem={mem}
      apps={props.apps}
      storage={storage.data ?? null}
      storageFailed={!!storage.error}
      readout={props.readout}
      copied={copied}
      refreshing={refreshing}
      refresh={refreshAll}
      copy={copySummary}
      openNetwork={() => props.onOpenApp(PAC_APP_IDS.network, entryTitle("network", null))}
      onCleanup={(mode) => {
        if (props.api && !readOnly) setPicker({ api: props.api, mode });
      }}
      cleanup={cleanupPanel}
      software={softwarePanel}
      hardware={diagnostics}
    />
  );
}

function SystemDoctor({ api }: { readonly api: PacApi }) {
  const gt = useGT();
  const locale = useLocale();
  const detailsId = useId();
  const [expanded, setExpanded] = useState(true);
  const [result, setResult] = useState<
    PacDoctorReport | "running" | "unsupported" | "failed" | null
  >(null);
  const running = result === "running";
  const report = result && typeof result === "object" ? result : null;
  const run = async () => {
    if (running) return;
    setResult("running");
    try {
      const report = await api.post<PacDoctorReport>(
        SYSTEM.doctor,
        { desktop: true },
        { signal: AbortSignal.timeout(65_000) },
      );
      setExpanded(true);
      setResult(report);
    } catch (error) {
      setResult(isMissingRoute(error) ? "unsupported" : "failed");
    }
  };

  const names = {
    runtime: gt`ACO services`,
    storage: gt`Data folder read and write`,
    docker: gt`Docker engine`,
    components: gt`Desktop components`,
    desktop: gt`Browser, display and input`,
    isolation: gt`Desktop limits`,
  };
  const outcomes = {
    pass: { icon: CircleCheckIcon, text: gt`Passed`, color: "text-pac-ok-text" },
    warn: { icon: CircleAlertIcon, text: gt`Needs attention`, color: "text-pac-warn-text" },
    fail: { icon: CircleXIcon, text: gt`Failed`, color: "text-pac-bad-text" },
    skipped: { icon: CircleMinusIcon, text: gt`Skipped`, color: "text-muted-foreground" },
  };
  const counts = { pass: 0, warn: 0, fail: 0, skipped: 0 };
  for (const check of report?.checks ?? []) counts[check.status]++;
  const hints = {
    missing: gt`Check for missing components.`,
    unreachable: gt`Check the Docker service and access permissions.`,
    unavailable: gt`Unavailable`,
    failed: gt`Check failed`,
    not_requested: gt`Skipped`,
    busy: gt`All desktops are in use. Try again later.`,
    unsupported: gt`Not supported on this computer`,
  };
  return (
    <div
      className={cn("min-w-0 grow basis-80", report && expanded && "basis-full")}
      data-aco-doctor=""
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={running}
          aria-busy={running}
          onClick={() => void run()}
        >
          {running ? <RefreshCwIcon className="motion-safe:animate-spin" /> : <ActivityIcon />}
          {running ? gt`Checking…` : gt`Run ACO diagnostics`}
        </Button>
        <span className="text-xs text-muted-foreground">{gt`Uses a temporary desktop.`}</span>
        {report ? (
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2 text-xs">
            <time className="tabular-nums text-muted-foreground" dateTime={report.checkedAt}>
              {new Date(report.checkedAt).toLocaleTimeString(locale)}
            </time>
            <div
              role="status"
              className="flex flex-wrap items-center gap-2 font-medium tabular-nums"
            >
              {(["fail", "warn", "pass", "skipped"] as const).map((status) =>
                counts[status] ? (
                  <span key={status} className={outcomes[status].color}>
                    {outcomes[status].text} {counts[status]}
                  </span>
                ) : null,
              )}
            </div>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={expanded ? gt`Hide details` : gt`Show details`}
              aria-controls={detailsId}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <ChevronRightIcon aria-hidden className={cn(expanded && "rotate-90")} />
            </Button>
          </div>
        ) : null}
      </div>
      <div aria-live="polite" className="text-xs">
        {result === "unsupported" ? (
          <p className="mt-2 text-muted-foreground">{gt`Update ACO to run diagnostics.`}</p>
        ) : null}
        {result === "failed" ? (
          <p className="mt-2 text-pac-warn-text">{gt`Could not refresh. Check your connection and try again.`}</p>
        ) : null}
        {report ? (
          <dl id={detailsId} hidden={!expanded} className="mt-3 grid gap-x-6 @2xl:grid-cols-2">
            {report.checks.map((check) => {
              const { icon: Icon, text, color } = outcomes[check.status];
              return (
                <div
                  key={check.id}
                  className="flex min-w-0 flex-wrap content-start items-center gap-x-2 gap-y-1 border-t border-foreground/8 py-2.5"
                >
                  <dt className="min-w-0 text-pac-sm wrap-anywhere">{names[check.id]}</dt>
                  <dd
                    className={cn("ml-auto flex flex-wrap items-center justify-end gap-1.5", color)}
                  >
                    {check.memoryMiB ? (
                      <span className="tabular-nums text-muted-foreground">{gt`${{ memory: check.memoryMiB }} MiB`}</span>
                    ) : null}
                    <Icon aria-hidden className="size-3.5 shrink-0" />
                    {text}
                  </dd>
                  {check.reason && check.status !== "skipped" ? (
                    <dd className="w-full leading-5 text-muted-foreground">
                      {hints[check.reason]}
                    </dd>
                  ) : null}
                </div>
              );
            })}
          </dl>
        ) : null}
      </div>
    </div>
  );
}

function StorageBreakdown(props: {
  readonly report: PacStorageReport | null;
  readonly failed: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const report = props.report;
  const title = gt`Disk usage breakdown`;
  if (!report || report.totalBytes <= 0) {
    return (
      <SectionCard title={title}>
        <p className="text-xs text-muted-foreground">
          {props.failed || report ? gt`Disk breakdown unavailable` : gt`Measuring disk usage…`}
        </p>
      </SectionCard>
    );
  }

  const labels = {
    files: gt`Home files`,
    apps: gt`Apps`,
    paths: gt`Files and folders`,
    deleted: gt`Deleted files held by processes`,
    aco: gt`ACO runtime & data`,
    development: gt`Agent & developer tools`,
    containers: gt`Container storage`,
    cache: gt`Disk caches`,
    system: gt`System & logs`,
  };
  const colors = ["bg-pac-chart-blue", "bg-pac-chart-cyan", "bg-pac-chart-neutral"];
  const measured = report.groups.reduce((sum, group) => sum + group.bytes, 0);
  const rows = report.groups
    .filter((group) => group.bytes > 0)
    .toSorted((a, b) => b.bytes - a.bytes)
    .map((group, index) => ({
      ...group,
      id: group.category === "paths" ? `path:${group.folders[0]?.path}` : group.category,
      label:
        group.category === "paths"
          ? (group.folders[0]?.path ?? labels.paths)
          : labels[group.category],
      folders: group.category === "paths" ? [] : group.folders,
      color: colors[index] ?? "bg-foreground/35",
    }));
  const reserve = report.totalBytes - report.usedBytes - report.availableBytes;
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });

  return (
    <SectionCard
      title={title}
      icon={<HardDriveIcon className="size-4 text-muted-foreground" />}
      subtitle={gt`File inventory · ${{ size: formatBytes(measured) }}`}
    >
      <div aria-hidden="true" className="mt-1 flex h-3 overflow-hidden rounded-full bg-secondary">
        {rows.map((row) => (
          <span
            key={row.id}
            className={cn("h-full border-r border-card last:border-r-0", row.color)}
            style={{ width: `${(row.bytes / measured) * 100}%` }}
          />
        ))}
      </div>
      <ul className="mt-3 divide-y divide-foreground/6">
        {rows.map((row) => {
          const label = (
            <>
              <span
                className={cn("size-2 shrink-0 rounded-full ring-1 ring-foreground/15", row.color)}
              />
              <span className="min-w-0 flex-1 wrap-anywhere">{row.label}</span>
              <span className="shrink-0 tabular-nums">{formatBytes(row.bytes)}</span>
              <span className="w-14 shrink-0 text-right tabular-nums text-muted-foreground">
                {percent.format(row.bytes / measured)}
              </span>
            </>
          );
          return (
            <li key={row.id} className="py-2.5 text-xs">
              {row.folders.length > 0 ? (
                <details>
                  <summary className="flex cursor-pointer list-none items-center gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
                    <ChevronRightIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground in-open:rotate-90"
                    />
                    <span className="flex min-w-0 flex-1 items-center gap-2">{label}</span>
                  </summary>
                  <ul className="mt-2 space-y-1.5 pl-6 text-muted-foreground">
                    {row.folders.map((folder) => (
                      <li key={folder.path} className="flex justify-between gap-3 tabular-nums">
                        <span className="min-w-0 wrap-anywhere">{folder.path}</span>
                        <span className="shrink-0">{formatBytes(folder.bytes)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : (
                <div className="flex items-center gap-2 pl-4">{label}</div>
              )}
            </li>
          );
        })}
      </ul>
      {reserve > 0 ? (
        <p className="mt-3 text-xs text-muted-foreground">
          {gt`Filesystem reserve`} · {formatBytes(reserve)} ·{" "}
          {new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(
            reserve / report.totalBytes,
          )}
        </p>
      ) : null}
      <p className="mt-2 text-xs text-muted-foreground">
        {report.inventory?.wholeVolume
          ? gt`Volume scan · ${{ time: new Date(report.inventory.sampledAt).toLocaleString(locale) }}`
          : gt`Showing accessible folders. A full volume inventory is unavailable.`}
        {report.inventory && report.inventory.skipped > 0
          ? " · " + gt`Unreadable entries: ${{ count: report.inventory.skipped }}`
          : null}
      </p>
      {Math.abs(measured - report.usedBytes) >= 1 ? (
        <p className="mt-1 text-xs text-muted-foreground">
          {measured < report.usedBytes
            ? gt`Disk usage exceeds inventoried files by ${{ size: formatBytes(report.usedBytes - measured) }}.`
            : gt`Inventoried file blocks exceed disk usage by ${{ size: formatBytes(measured - report.usedBytes) }}.`}
        </p>
      ) : null}
    </SectionCard>
  );
}

function GpuCard(props: {
  readonly gpus: EnvironmentCapabilities["gpus"];
  readonly toolchains: Record<string, string> | undefined;
  readonly loading: boolean;
}) {
  const gt = useGT();
  const cuda = props.toolchains?.cuda;

  return (
    <div className={cn(systemPanel, "flex flex-col gap-3 p-4 @lg:p-5")}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
          <MonitorIcon className="size-4 text-muted-foreground" />
          <span>GPU</span>
        </div>
        <span className="tabular-nums text-xs text-muted-foreground">
          {props.gpus.length > 0
            ? gt`${plural({ count: props.gpus.length }, { one: part`${{ count: props.gpus.length }} device`, other: part`${{ count: props.gpus.length }} devices` })}`
            : props.loading
              ? "…"
              : gt`None`}
        </span>
      </div>
      {props.gpus.length > 0 ? (
        <div className="flex flex-col gap-2">
          {props.gpus
            .map((gpu, slot) => ({ gpu, id: `${gpu.vendor}:${gpu.name}:${slot}` }))
            .map(({ gpu, id }) => (
              <div key={id} className="flex items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  <Badge>{gpu.vendor.toUpperCase()}</Badge>
                  <span className="truncate font-medium text-foreground">{gpu.name}</span>
                </div>
                {gpu.memoryMb ? (
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {formatBytes(gpu.memoryMb * 1024 * 1024)}
                  </span>
                ) : null}
              </div>
            ))}
          {cuda ? (
            <p className="tabular-nums text-xs text-muted-foreground">
              {gt`CUDA ${{ version: cuda }}`}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-xs leading-5 text-muted-foreground">
          {props.loading
            ? gt`Detecting graphics hardware…`
            : gt`No dedicated GPU detected on this computer.`}
        </p>
      )}
    </div>
  );
}

function GuardsCard(props: { readonly guards: PacResourceGuards | null; readonly locale: string }) {
  const gt = useGT();
  const guards = props.guards;

  return (
    <SectionCard
      title={gt`Resource guards`}
      icon={<ShieldCheckIcon className="size-4 text-muted-foreground" />}
    >
      {guards ? (
        <KeyValues>
          <KV
            label="earlyoom"
            value={
              guards.earlyoom === "active"
                ? gt`Active`
                : guards.earlyoom === "inactive"
                  ? gt`Inactive`
                  : gt`Not installed`
            }
          />
          <KV label="zram" value={guards.zram ? gt`Enabled` : gt`Off`} />
          <KV
            label={gt`System log cap`}
            value={
              guards.journalCapBytes !== null ? formatBytes(guards.journalCapBytes) : gt`Not set`
            }
            mono={guards.journalCapBytes !== null}
          />
          {guards.lastAutoClean ? (
            <KV
              label={gt`Last auto-clean`}
              value={gt`${{ time: new Date(guards.lastAutoClean.at).toLocaleString(props.locale) }} · freed ${{ size: formatBytes(guards.lastAutoClean.freedBytes) }}`}
            />
          ) : null}
        </KeyValues>
      ) : (
        <p className="text-xs leading-5 text-muted-foreground">
          {gt`Automatic resource guards (earlyoom, zram, log caps) run on managed Linux cloud computers.`}
        </p>
      )}
    </SectionCard>
  );
}

function SectionCard(props: {
  readonly title: string;
  readonly className?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly icon?: ReactNode;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section
      data-pac-system-section=""
      className={cn(systemPanel, "flex flex-col gap-3 p-4 @lg:p-5", props.className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {props.icon}
          <h3 className="text-sm font-semibold text-foreground">{props.title}</h3>
          {props.subtitle ? (
            <span className="text-xs text-muted-foreground">{props.subtitle}</span>
          ) : null}
        </div>
        {props.action}
      </div>
      <div>{props.children}</div>
    </section>
  );
}

function KeyValues(props: { readonly children: ReactNode }) {
  return <dl className="divide-y divide-foreground/6">{props.children}</dl>;
}

function KV(props: { readonly label: string; readonly value: ReactNode; readonly mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 text-xs first:pt-0 last:pb-0">
      <dt className="shrink-0 text-muted-foreground">{props.label}</dt>
      <dd
        className={cn("min-w-0 truncate text-right text-foreground", props.mono && "tabular-nums")}
      >
        {props.value}
      </dd>
    </div>
  );
}

function Badge(props: { readonly children: ReactNode }) {
  return (
    <span className="shrink-0 rounded-md bg-secondary px-1.5 py-0.5 text-2xs text-muted-foreground">
      {props.children}
    </span>
  );
}
