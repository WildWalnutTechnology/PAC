import {
  FILE_ROUTES,
  SYSTEM,
  type FileUsage,
  type PacMemoryReport,
  type PacResourceGuards,
  type PacStopProcessesResult,
  type PacSystemInfo,
} from "@t3tools/pac-contracts";
import { useGT, useLocale } from "gt-react";
import { EraserIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { formatBytes } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";

import { isPacApiError, type PacApi } from "../api";
import { PacLoaderBlock } from "../cache/PacLoading";
import {
  careSummary,
  defaultSelection,
  memoryAction,
  memoryRows,
  totalBytes,
  type KnownProcess,
  type MemoryRow,
} from "./care.logic";
import {
  appStatsUnavailable,
  cleanupError,
  runCleanup,
  updateForCleanup,
  useCleanupScan,
} from "./careCleanup";
import {
  CleanupConfirmation,
  CleanupSearch,
  CleanupItems,
  CleanupList,
  DeleteSelection,
} from "./CleanupConfirmation";
import { stopManagedApp } from "./stopManagedApp";
import { currentPacApi } from "../cache/pacCache";
import type { DesktopEntry } from "./desktop.logic";
import type { DesktopWidgetSnapshot } from "./desktopPreview";
import { useDesktopWidget } from "./useDesktopWidget";

const USAGE_REFRESH_MS = 60_000;
const MEMORY_REFRESH_MS = 15_000;

/** A runtime from before the memory report answers 404 there. */
const isTooOld = (error: unknown) => isPacApiError(error) && error.status === 404;

/**
 * 清理与优化: what can be cleaned on the cloud computer and how much memory is left. A click opens
 * the details in three pages: pick what to clean, see who holds the memory (stop an app, end a
 * program), and the guards pac-agent keeps (earlyoom, zram, journal cap, automatic cleanup).
 */
export function CareWidget(props: {
  readonly api: PacApi | null;
  readonly surface: string;
  readonly snapshot: boolean;
  readonly preview: DesktopWidgetSnapshot | undefined;
  readonly entries: ReadonlyArray<DesktopEntry>;
}) {
  const gt = useGT();
  const [open, setOpen] = useState<PacApi | null>(null);
  if (open && open !== props.api) setOpen(null);
  const usageInterval = props.snapshot ? null : USAGE_REFRESH_MS;
  const memoryInterval = props.snapshot ? null : MEMORY_REFRESH_MS;
  const usage = useDesktopWidget<FileUsage>(props.api, FILE_ROUTES.usage, usageInterval, "fresh");
  const memory = useDesktopWidget<PacMemoryReport>(
    props.api,
    SYSTEM.memory,
    memoryInterval,
    "refresh",
  );
  const oldRuntime = isTooOld(memory.error);
  const system = useDesktopWidget<PacSystemInfo>(
    props.api,
    oldRuntime ? SYSTEM.info : null,
    memoryInterval,
  );
  const summary = careSummary({
    usage: props.preview?.usage ?? usage.value,
    memory: props.preview?.memory ?? memory.value,
    system: props.preview?.system ?? system.value,
  });
  return (
    <>
      <button
        type="button"
        data-pac-widget="care"
        disabled={!props.api}
        onClick={() => setOpen(props.api)}
        className={cn(
          "flex flex-col justify-between border text-left transition-colors hover:border-foreground/25 focus-visible:outline-2 focus-visible:outline-ring",
          props.surface,
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <span aria-hidden data-pac-care-drive="" />
          <p
            data-pac-widget-inline-title=""
            className="truncate text-sm text-foreground"
          >{gt`Cleanup & memory`}</p>
          <span
            aria-hidden
            className={cn(
              "size-2 shrink-0 rounded-full",
              summary.tone === "warn"
                ? "bg-warning"
                : summary.tone === "ok"
                  ? "bg-success"
                  : "bg-muted-foreground",
            )}
          />
        </div>
        <div>
          <p
            data-pac-cleanable=""
            className="truncate text-2xl leading-tight font-medium tracking-tight tabular-nums text-foreground"
          >
            {summary.cleanableBytes === null ? "–" : formatBytes(summary.cleanableBytes)}
          </p>
          <p className="text-xs text-muted-foreground">{gt`can be cleaned`}</p>
        </div>
        <div className="flex flex-wrap justify-between gap-x-1 border-t border-foreground/10 pt-2 text-xs">
          <span className="text-muted-foreground">{gt`Free memory`}</span>
          <span className="font-mono text-foreground">
            {summary.availableMemoryBytes === null
              ? "–"
              : formatBytes(summary.availableMemoryBytes)}
          </span>
        </div>
      </button>
      {open && open === props.api ? (
        <CareDialog
          api={open}
          onClose={() => setOpen(null)}
          memoryError={memory.error}
          entries={props.entries}
          usage={usage.value}
          memory={memory.value}
          oldRuntime={oldRuntime}
          reloadUsage={usage.reload}
          reloadMemory={memory.reload}
        />
      ) : null}
    </>
  );
}

type CarePage = "disk" | "memory" | "guards";

function CareDialog(props: {
  readonly api: PacApi;
  readonly onClose: () => void;
  readonly memoryError: unknown;
  readonly entries: ReadonlyArray<DesktopEntry>;
  readonly usage: FileUsage | null;
  readonly memory: PacMemoryReport | null;
  readonly oldRuntime: boolean;
  readonly reloadUsage: (fresh?: boolean) => Promise<void>;
  readonly reloadMemory: (fresh?: boolean) => Promise<void>;
}) {
  const gt = useGT();
  const [page, setPage] = useState<CarePage>("disk");
  const [refreshing, setRefreshing] = useState(false);
  const disk = useDiskCleanup(props.api, () => void props.reloadUsage(true));
  const [query, setQuery] = useState("");
  const [deleting, setDeleting] = useState(false);
  const memoryCleanup = useMemoryCleanup(props.api, () => void props.reloadMemory(true));
  const rows = props.memory
    ? memoryRows(
        props.memory.containers
          ? {
              ...props.memory,
              top: [
                ...props.memory.top.filter((row) => row.kind === "process"),
                ...props.memory.containers,
              ],
            }
          : props.memory,
        props.entries
          .filter((entry) => entry.kind === "app")
          .map((entry) => ({ id: entry.id, title: entry.title, state: entry.state })),
      )
    : [];
  const showSearch =
    (page === "disk" && disk.items.length > 12) || (page === "memory" && rows.length > 12);
  const guards = props.oldRuntime ? null : (props.memory?.guards ?? null);
  const shown: CarePage = page === "guards" && guards === null ? "disk" : page;

  const refreshMemory = async () => {
    setRefreshing(true);
    await props.reloadMemory(true);
    setRefreshing(false);
  };

  if (deleting)
    return (
      <DeleteSelection
        items={disk.picked}
        busy={disk.busy}
        onCancel={() => setDeleting(false)}
        onConfirm={() => void disk.run().finally(() => setDeleting(false))}
      />
    );
  if (memoryCleanup.dialog) return memoryCleanup.dialog;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup data-pac-task-dialog="" variant="solid" className="max-w-[700px]">
        <DialogHeader>
          <DialogTitle>{gt`Cleanup & memory`}</DialogTitle>
          <DialogDescription>
            {gt`Disk and memory of the cloud computer, and what keeps them in shape on their own.`}
          </DialogDescription>
          <ToggleGroup
            className="mt-2"
            aria-label={gt`Cleanup & memory`}
            value={[shown]}
            onValueChange={(value) => {
              const next = value[0] as CarePage | undefined;
              if (next) {
                setPage(next);
                setQuery("");
              }
            }}
          >
            <ToggleGroupItem value="disk">{gt`Disk cleanup`}</ToggleGroupItem>
            <ToggleGroupItem value="memory">{gt`Memory optimization`}</ToggleGroupItem>
            {guards ? (
              <ToggleGroupItem value="guards">{gt`Automatic protection`}</ToggleGroupItem>
            ) : null}
          </ToggleGroup>
          {showSearch ? <CleanupSearch value={query} onChange={setQuery} /> : null}
        </DialogHeader>
        <DialogPanel className="min-h-88">
          {shown === "disk" ? (
            <DiskPage usage={props.usage} cleanup={disk} query={showSearch ? query : ""} />
          ) : shown === "memory" ? (
            <MemoryPage
              rows={rows}
              error={props.memoryError}
              query={showSearch ? query : ""}
              memory={props.memory}
              oldRuntime={props.oldRuntime}
              onSelect={memoryCleanup.select}
            />
          ) : guards ? (
            <GuardsPage guards={guards} />
          ) : null}
        </DialogPanel>
        {shown === "disk" ? (
          <DialogFooter variant="bare" className="sm:items-center sm:justify-between">
            <p className="text-xs text-muted-foreground">
              {disk.freed !== null ? (
                <span className="text-success">
                  {gt`Freed ${{ size: formatBytes(disk.freed) }}`}
                  {" · "}
                </span>
              ) : null}
              {gt`Project files and apps' data are never touched.`}
            </p>
            <Button
              size="sm"
              disabled={disk.busy || disk.picked.length === 0}
              onClick={() => setDeleting(true)}
            >
              {disk.busy ? <Spinner size="sm" /> : <EraserIcon className="size-3.5" />}
              {gt`Clean ${{ size: formatBytes(totalBytes(disk.picked)) }}`}
            </Button>
          </DialogFooter>
        ) : shown === "memory" && !props.oldRuntime ? (
          <DialogFooter variant="bare" className="sm:items-center sm:justify-between">
            <p className="text-xs text-muted-foreground">
              {gt`Stopped apps start again when you open them.`}
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={refreshing}
              onClick={() => void refreshMemory()}
            >
              {refreshing ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3.5" />}
              {gt`Refresh`}
            </Button>
          </DialogFooter>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function Meter(props: {
  readonly used: number;
  readonly total: number;
  readonly title: string;
  readonly label: string;
}) {
  const percent = props.total > 0 ? Math.min(100, (props.used / props.total) * 100) : 0;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-medium text-foreground">{props.title}</h3>
        <span className="font-mono text-xs text-muted-foreground">{Math.round(percent)}%</span>
      </div>
      <div className="h-1.5 rounded-full bg-secondary">
        <div
          className={cn(
            "h-1.5 rounded-full",
            percent >= 90 ? "bg-warning" : "bg-(--pac-accent,var(--foreground))",
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="text-xs text-muted-foreground">{props.label}</p>
    </div>
  );
}

/**
 * The disk page's state, kept by the dialog so a choice survives switching pages: the measured
 * caches and logs, what is chosen, and the cleanup run.
 */
function useDiskCleanup(api: PacApi, onChanged: () => void) {
  const gt = useGT();
  const scan = useCleanupScan(api);
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [freed, setFreed] = useState<number | null>(null);
  const [failures, setFailures] = useState<string[]>([]);
  const running = useRef(false);
  const chosen = selected ?? defaultSelection(scan.items);
  const picked = scan.items.filter((item) => chosen.has(item.id));
  const clean = async () => {
    const result = await runCleanup(api, picked, scan.preview);
    if (currentPacApi(api) !== api) return;
    setFreed(result.total);
    setFailures(
      result.failures.length ? [gt`Some items could not be cleaned`, ...result.failures] : [],
    );
    setSelected(null);
    scan.reload();
    onChanged();
  };
  const run = async () => {
    if (running.current || !picked.length || currentPacApi(api) !== api) return;
    running.current = true;
    setBusy(true);
    await clean().finally(() => {
      setBusy(false);
      running.current = false;
    });
  };
  return {
    items: scan.items,
    error: scan.error,
    retry: () => {
      setSelected(null);
      scan.reload();
    },
    failures,
    chosen,
    picked,
    measuring: scan.loading,
    busy,
    freed,
    run,
    setSelected,
  };
}

function DiskPage(props: {
  readonly usage: FileUsage | null;
  readonly cleanup: ReturnType<typeof useDiskCleanup>;
  readonly query: string;
}) {
  const gt = useGT();
  const { chosen, measuring, busy, setSelected, error, retry, failures } = props.cleanup;
  const items = props.cleanup.items.filter((item) =>
    [item.label, item.path ?? ""].some((value) =>
      value.toLowerCase().includes(props.query.trim().toLowerCase()),
    ),
  );
  const disk = props.usage?.disk;
  return (
    <div className="flex flex-col gap-5">
      {disk ? (
        <Meter
          title={gt({ context: "disk use" })`Disk`}
          used={disk.used}
          total={disk.total}
          label={gt`${{ used: formatBytes(disk.used) }} of ${{ total: formatBytes(disk.total) }} used, ${{ free: formatBytes(disk.free) }} free`}
        />
      ) : null}
      {failures.length ? (
        <p role="alert" className="text-sm whitespace-pre-line text-pac-warn-text">
          {failures.join("\n")}
        </p>
      ) : null}
      {error ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 text-sm text-pac-warn-text"
        >
          {error}
          <Button variant="outline" size="sm" onClick={retry}>{gt`Retry`}</Button>
        </div>
      ) : items.length === 0 && !measuring ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {props.query.trim() ? gt`No results found` : gt`Nothing to clean right now.`}
        </p>
      ) : null}
      <CleanupItems items={items} chosen={chosen} disabled={busy} onChange={setSelected} />
      {measuring ? (
        <div className="flex items-center gap-2 px-3 text-xs text-muted-foreground">
          <Spinner size="sm" />
          {gt`Measuring caches and logs…`}
        </div>
      ) : null}
    </div>
  );
}

function useProcessLabel() {
  const gt = useGT();
  return (row: MemoryRow): string => {
    if (row.appTitle) return row.appTitle;
    const known: Record<KnownProcess, string> = {
      runtime: gt`Pac runtime`,
      browser: gt`Agent computer browser`,
      desktop: gt`Agent computer desktop`,
      memory: gt`AI memory service`,
      docker: gt`Docker`,
      claude: "Claude Code",
      codex: "Codex",
      node: "Node.js",
      python: "Python",
    };
    return row.known ? known[row.known] : row.user.name;
  };
}

/** Keep the original identities for both attempts, even while the widget refreshes its list. */
function useMemoryCleanup(api: PacApi, onChanged: () => void) {
  const gt = useGT();
  const label = useProcessLabel();
  const [pending, setPending] = useState<{ row: MemoryRow; pids: number[]; force: boolean } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const select = (row: MemoryRow) => setPending({ row, pids: row.user.pids ?? [], force: false });
  if (!pending) return { select, dialog: null };
  const { row, pids, force } = pending;
  const name = label(row);
  const stop = async () => {
    if (row.appId) {
      await stopManagedApp(api, row.appId);
      toastManager.add({
        type: "success",
        title: gt`Stopped ${{ name }}`,
        description: gt`It starts again when you open it.`,
      });
    } else {
      const startIds = row.user.startIds;
      if (!startIds || !pids.length || !pids.every((pid) => startIds[pid]))
        throw new Error(updateForCleanup());
      const result = await api.post<PacStopProcessesResult>(
        SYSTEM.stopProcesses,
        {
          name: row.user.name,
          pids,
          startIds: Object.fromEntries(pids.map((pid) => [pid, startIds[pid]])),
          force,
        },
        { signal: AbortSignal.timeout(30_000) },
      );
      if (currentPacApi(api) !== api) return;
      const remaining = pids.filter((pid) => result.remaining.includes(pid));
      if (result.failed.length) {
        toastManager.add({
          type: "error",
          title: gt`Could not end ${{ name }}`,
          description: result.failed.map((item) => item.error).join("\n"),
        });
      }
      if (remaining.length && !force) {
        setPending({ row, pids: remaining, force: true });
        return;
      }
      if (!result.failed.length) {
        if (!pids.every((pid) => result.stopped.includes(pid)))
          throw new Error(gt`The process is still running.`);
        toastManager.add({ type: "success", title: gt`Ended ${{ name }}` });
      }
    }
    setPending(null);
  };
  const run = async () => {
    if (running.current) return;
    if (currentPacApi(api) !== api) {
      setPending(null);
      return;
    }
    running.current = true;
    setBusy(true);
    await stop()
      .catch((error: unknown) => {
        if (currentPacApi(api) === api)
          toastManager.add({
            type: "error",
            title: row.appId ? gt`Could not stop ${{ name }}` : gt`Could not end ${{ name }}`,
            description: cleanupError(error),
          });
        setPending(null);
      })
      .finally(() => {
        setBusy(false);
        running.current = false;
        if (currentPacApi(api) === api) onChanged();
        else setPending(null);
      });
  };
  const end = gt({ context: "end a running program" })`End`;
  const action = row.appId
    ? gt({ context: "stop a running app" })`Stop`
    : force
      ? gt`Force end`
      : end;
  const dialog = (
    <CleanupConfirmation
      key={force ? "force" : "confirm"}
      title={row.appId ? gt`Stop ${{ name }}?` : force ? gt`Force end` : name}
      action={action}
      description={
        row.appId ? (
          <>
            {gt`Running tasks will stop. Unsaved work may be lost.`}{" "}
            {gt`It starts again when you open it.`}
          </>
        ) : (
          <>
            {force ? (
              <>
                {gt`${{ count: pids.length }} processes did not quit when asked.`}{" "}
                {gt`Running tasks will stop. Unsaved work may be lost.`}
              </>
            ) : (
              gt`End ${{ count: pids.length }} processes of ${{ name: row.user.name }}? Running tasks stop and unsaved work is lost.`
            )}
            <span className="mt-2 block text-xs">PID {pids.join(", ")}</span>
          </>
        )
      }
      busy={busy}
      onCancel={() => setPending(null)}
      onConfirm={() => void run()}
    />
  );
  return { select, dialog };
}

function MemoryPage(props: {
  readonly memory: PacMemoryReport | null;
  readonly oldRuntime: boolean;
  readonly rows: readonly MemoryRow[];
  readonly onSelect: (row: MemoryRow) => void;
  readonly query: string;
  readonly error: unknown;
}) {
  const gt = useGT();
  const label = useProcessLabel();
  const { memory } = props;
  if (props.oldRuntime) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        {gt`Memory details appear after the cloud computer updates to the latest system version.`}
      </p>
    );
  }
  if (props.error)
    return (
      <p role="alert" className="py-8 text-center text-sm text-pac-warn-text">
        {cleanupError(props.error)}
      </p>
    );
  if (!memory) return <PacLoaderBlock size="sm" />;
  const rows = props.rows.filter((row) =>
    [label(row), row.user.name, ...(row.user.pids ?? []).map(String)].some((value) =>
      value.toLowerCase().includes(props.query.trim().toLowerCase()),
    ),
  );
  const biggest = Math.max(1, ...rows.map((row) => row.user.bytes));
  return (
    <div className="flex flex-col gap-5">
      <Meter
        title={gt({ context: "RAM use" })`Memory`}
        used={memory.usedBytes}
        total={memory.totalBytes}
        label={[
          gt`${{ used: formatBytes(memory.usedBytes) }} of ${{ total: formatBytes(memory.totalBytes) }} in use, ${{ free: formatBytes(memory.availableBytes) }} free · ${{ cache: formatBytes(memory.cacheBytes) }} lent to the file cache`,
          ...(memory.swap
            ? [
                gt`Swap: ${{ used: formatBytes(memory.swap.usedBytes) }} of ${{ total: formatBytes(memory.swap.totalBytes) }}`,
              ]
            : []),
        ].join(" · ")}
      />
      <section className="flex flex-col gap-2">
        <h3 className="px-3 text-xs font-medium text-muted-foreground">
          {gt`What uses the memory`}
        </h3>
        {props.rows.some((row) => row.user.pids?.length && !row.user.startIds) ? (
          <p className="text-sm text-pac-warn-text">{updateForCleanup()}</p>
        ) : null}
        {!memory.containers && props.rows.some((row) => row.appId && row.appRunning) ? (
          <p className="text-sm text-pac-warn-text">{appStatsUnavailable()}</p>
        ) : null}
        {!rows.length && props.query ? (
          <p className="text-sm text-muted-foreground">{gt`No results found`}</p>
        ) : null}
        <CleanupList>
          {rows.map((row) => {
            const action = row.appId && !memory.containers ? null : memoryAction(row);
            return (
              <div key={row.key} className="flex flex-col gap-2 px-3 py-2 text-sm">
                <div className="grid grid-cols-[minmax(0,1fr)_5rem_5rem] items-center gap-3">
                  <span className="min-w-0">
                    <span className="block truncate text-foreground">{label(row)}</span>
                    <span className="block truncate text-2xs text-muted-foreground">
                      {row.appId
                        ? gt({ context: "memory user kind" })`App`
                        : row.user.kind === "container"
                          ? gt`Container ${{ name: row.user.name }}`
                          : (row.user.count ?? 1) > 1
                            ? gt`${{ name: row.user.name }} · ${{ count: row.user.count ?? 1 }} processes`
                            : row.user.name}
                    </span>
                  </span>
                  <span className="flex flex-col items-end gap-1">
                    <span className="font-mono text-xs text-muted-foreground">
                      {formatBytes(row.user.bytes)}
                    </span>
                    <span aria-hidden className="h-0.5 w-full rounded-full bg-secondary">
                      <span
                        className="block h-0.5 rounded-full bg-foreground/40"
                        style={{ width: `${(row.user.bytes / biggest) * 100}%` }}
                      />
                    </span>
                  </span>
                  <span className="flex justify-end">
                    {action ? (
                      <Button size="compact" variant="outline" onClick={() => props.onSelect(row)}>
                        {action === "stop-app"
                          ? gt({ context: "stop a running app" })`Stop`
                          : gt({ context: "end a running program" })`End`}
                      </Button>
                    ) : (
                      <span className="text-2xs text-muted-foreground">
                        {row.user.kind === "process" ? gt`Protected` : "–"}
                      </span>
                    )}
                  </span>
                </div>
              </div>
            );
          })}
        </CleanupList>
      </section>
      <p className="text-xs text-muted-foreground">
        {gt`Free memory is lent to the file cache and given back on demand, so there is no cache to release. To get memory back, stop an app or end a program you are not using.`}
      </p>
    </div>
  );
}

function GuardsPage(props: { readonly guards: PacResourceGuards }) {
  const gt = useGT();
  const locale = useLocale();
  const { guards } = props;
  const on = (value: boolean, detail: string) => (
    <span className={value ? "text-foreground" : "text-muted-foreground"}>
      {value ? detail : gt`Not yet set up`}
    </span>
  );
  return (
    <div className="flex flex-col gap-3">
      <dl className="divide-y divide-foreground/8 rounded-xl border border-foreground/10 px-3 text-sm">
        <GuardRow
          label={gt`Freeze protection (earlyoom)`}
          value={on(
            guards.earlyoom === "active",
            gt`On: ends the biggest program before memory runs out`,
          )}
        />
        <GuardRow
          label={gt`Memory compression (zram)`}
          value={on(guards.zram, gt({ context: "a feature is enabled" })`On`)}
        />
        <GuardRow
          label={gt`System log limit`}
          value={on(
            guards.journalCapBytes !== null,
            gt`At most ${{ size: formatBytes(guards.journalCapBytes ?? 0) }}`,
          )}
        />
        <GuardRow
          label={gt`Full disk cleanup`}
          value={
            <span className="text-foreground">
              {guards.lastAutoClean
                ? gt`Last run ${{ time: new Date(guards.lastAutoClean.at).toLocaleString(locale) }}, freed ${{ size: formatBytes(guards.lastAutoClean.freedBytes) }}`
                : gt`Runs on its own from 90 % disk use`}
            </span>
          }
        />
      </dl>
      <p className="text-xs text-muted-foreground">
        {gt`Set up and kept current by the cloud computer itself, checked every 5 minutes.`}
      </p>
    </div>
  );
}

function GuardRow(props: { readonly label: string; readonly value: ReactNode }) {
  return (
    <div className="grid grid-cols-[11rem_minmax(0,1fr)] items-baseline gap-4 py-2.5">
      <dt className="text-muted-foreground">{props.label}</dt>
      <dd className="min-w-0 text-right">{props.value}</dd>
    </div>
  );
}
