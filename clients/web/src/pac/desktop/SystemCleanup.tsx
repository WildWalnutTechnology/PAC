import {
  SYSTEM,
  type InstalledApp,
  type PacMemoryReport,
  type PacStopProcessesResult,
  type PacSystemDetails,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  EraserIcon,
  GaugeIcon,
  LockKeyholeIcon,
  PackageIcon,
  RefreshCwIcon,
  SquareTerminalIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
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
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { formatBytes, formatFixed } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";

import type { PacApi } from "../api";
import { currentPacApi, usePacCachedRead } from "../cache/pacCache";
import { defaultSelection, totalBytes } from "./care.logic";
import {
  appStatsUnavailable,
  cleanupError,
  runCleanup,
  updateForCleanup,
  useCleanupScan,
} from "./careCleanup";
import {
  CleanupConfirmation,
  CleanupItems,
  CleanupSearch,
  DeleteSelection,
} from "./CleanupConfirmation";
import { usePacCompact } from "../shell/pacPhone";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import {
  SystemPhoneHeader,
  SystemPhoneSearch,
  SystemProcessFilter,
  SystemTaskList,
  matchesProcess,
} from "./SystemPhoneParts";
import { stopManagedApp } from "./stopManagedApp";
import { cleanupTasks, type CleanupTask, type ProcessSort } from "./systemInfo.logic";

export type CleanupMode = "performance" | "junk";

const modeIcons = {
  performance: { Icon: GaugeIcon, color: "bg-pac-chart-cyan/10 text-pac-chart-cyan" },
  junk: { Icon: EraserIcon, color: "bg-pac-chart-blue/10 text-pac-chart-blue" },
};

export function useCleanupTitles(): Record<CleanupMode, string> {
  const gt = useGT();
  return {
    performance: gt`Performance optimization`,
    junk: gt`Junk cleanup`,
  };
}

interface CleanupProps {
  readonly api: PacApi;
  readonly apps: readonly InstalledApp[];
  readonly computer: string;
  readonly mode: CleanupMode;
  readonly onClose: () => void;
  readonly onChanged: () => void;
}

type Result = { readonly summary: string; readonly failures: string[] };

export function SystemCleanup(props: CleanupProps) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const phone = usePacCompact();
  usePhonePageBack(phone && !busy ? props.onClose : null);
  const running = useRef(false);
  const [result, setResult] = useState<Result | null>(null);
  const [scan, setScan] = useState(0);
  const rescan = () => {
    setResult(null);
    setScan((value) => value + 1);
  };
  const run = async (work: () => Promise<Result>) => {
    if (running.current) return;
    if (currentPacApi(props.api) !== props.api) {
      props.onClose();
      return;
    }
    running.current = true;
    setBusy(true);
    const next = await work().catch((error: unknown) => ({
      summary: gt`Cleanup failed`,
      failures: [cleanupError(error)],
    }));
    running.current = false;
    setBusy(false);
    setResult(next);
    if (currentPacApi(props.api) === props.api) props.onChanged();
  };
  const actions = { ...props, busy, run, rescan };
  if (result)
    return (
      <CleanupPanel
        {...props}
        footer={
          <>
            <Button variant="outline" onClick={rescan}>
              <RefreshCwIcon />
              {gt`Scan again`}
            </Button>
            <Button onClick={props.onClose}>{gt`Done`}</Button>
          </>
        }
      >
        <div role="status" className="flex flex-col items-center gap-3 py-6 text-center">
          {result.failures.length ? (
            <AlertCircleIcon className="size-9 text-pac-warn" />
          ) : (
            <CheckCircle2Icon className="size-9 text-pac-ok" />
          )}
          <strong className="text-base font-semibold">{result.summary}</strong>
          {result.failures.length > 0 ? (
            <p className="text-sm wrap-anywhere whitespace-pre-line text-muted-foreground">
              {result.failures.join("\n")}
            </p>
          ) : null}
        </div>
      </CleanupPanel>
    );
  return props.mode === "junk" ? (
    <StoragePicker key={scan} {...actions} />
  ) : (
    <ProcessPicker key={scan} {...actions} />
  );
}

interface PickerProps extends CleanupProps {
  readonly busy: boolean;
  readonly run: (work: () => Promise<Result>) => Promise<void>;
  readonly rescan: () => void;
}

function CleanupPanel(
  props: Pick<CleanupProps, "computer" | "mode" | "onClose"> & {
    readonly search?: ReactNode;
    readonly footer: ReactNode;
    readonly children: ReactNode;
  },
) {
  const titles = useCleanupTitles();
  const { Icon, color } = modeIcons[props.mode];
  const phone = usePacCompact();
  if (phone)
    return (
      <>
        <SystemPhoneHeader title={titles[props.mode]} back={props.onClose} />
        <div data-phone-system-scroll="result">{props.children}</div>
        <footer data-phone-cleanup-footer="">{props.footer}</footer>
      </>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup data-pac-task-dialog="" variant="solid" className="max-w-[700px]">
        <DialogHeader>
          <div className="flex min-w-0 items-center gap-3 pr-6">
            <div className={cn("grid size-10 shrink-0 place-items-center rounded-xl", color)}>
              <Icon aria-hidden className="size-5" />
            </div>
            <div className="min-w-0">
              <DialogTitle>{titles[props.mode]}</DialogTitle>
              <DialogDescription>
                <span className="block truncate">{props.computer}</span>
              </DialogDescription>
            </div>
          </div>
          {props.search}
        </DialogHeader>
        <DialogPanel>{props.children}</DialogPanel>
        <DialogFooter variant="bare">{props.footer}</DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ScanStatus(props: {
  readonly loading: boolean;
  readonly errors: string[];
  readonly empty: boolean;
  readonly rescan: () => void;
}) {
  const gt = useGT();
  if (props.loading) {
    return (
      <div
        role="status"
        className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground"
      >
        <Spinner size="sm" />
        {gt`Scanning…`}
      </div>
    );
  }
  if (props.errors.length) {
    return (
      <div role="alert" className="flex items-center gap-3 rounded-lg bg-pac-warn/8 p-3 text-xs">
        <div className="min-w-0 flex-1 wrap-anywhere">
          <p className="mb-1 font-medium text-pac-warn-text">{gt`Scan incomplete`}</p>
          {props.errors.join(" · ")}
        </div>
        <Button size="sm" variant="outline" onClick={props.rescan}>{gt`Retry`}</Button>
      </div>
    );
  }
  return props.empty ? (
    <p
      role="status"
      className="py-10 text-center text-sm text-muted-foreground"
    >{gt`Nothing to clean right now.`}</p>
  ) : null;
}

function SelectionFooter(props: {
  readonly summary: string | null;
  readonly onClose: () => void;
  readonly onReview: () => void;
  readonly hasItems: boolean;
}) {
  const gt = useGT();
  return (
    <>
      {props.summary ? (
        <span className="mr-auto self-center text-sm font-medium tabular-nums max-sm:order-last">
          {props.summary}
        </span>
      ) : null}
      <Button variant="outline" onClick={props.onClose}>{gt`Cancel`}</Button>
      {props.hasItems ? (
        <Button disabled={!props.summary} onClick={props.onReview}>
          <T>Next</T>
        </Button>
      ) : null}
    </>
  );
}

const taskKey = (task: CleanupTask) =>
  task.kind === "app" ? `app:${task.id}` : `pid:${task.pid}:${task.startId}`;

const taskName = (task: CleanupTask) =>
  task.kind === "app" ? task.name : `${task.name} (PID ${task.pid})`;

function ProcessPicker(props: PickerProps) {
  const gt = useGT();
  const details = usePacCachedRead<PacSystemDetails>({
    api: props.api,
    scope: null,
    path: SYSTEM.details,
    query: { refresh: 1, controls: 1 },
    timeoutMs: 15000,
  });
  const memory = usePacCachedRead<PacMemoryReport>({
    api: props.api,
    scope: null,
    path: SYSTEM.memory,
    query: { refresh: 1 },
    timeoutMs: 15000,
  });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [review, setReview] = useState<CleanupTask[] | null>(null);
  const [progress, setProgress] = useState(0);
  const phone = usePacCompact();
  const titles = useCleanupTitles();
  const [sort, setSort] = useState<ProcessSort>(phone ? "memory" : "cpu");
  const [query, setQuery] = useState("");
  const tasks = cleanupTasks(sort, details.data?.topProcesses ?? [], memory.data, props.apps);
  const picked = tasks.filter((task) => selected.has(taskKey(task)));
  const filtered = tasks.filter((task) => matchesProcess(task, query));
  const loading = details.loading || memory.loading;
  const errors = [details.error, memory.error].flatMap((error) =>
    error ? [cleanupError(error)] : [],
  );
  if (details.data?.processCount === null) errors.push(gt`Could not read the process list.`);
  else if (
    details.data?.topProcesses.some((p) => p.canStop === undefined || (p.canStop && !p.startId))
  )
    errors.push(updateForCleanup());
  else if (
    memory.data &&
    !memory.data.containers &&
    props.apps.some((app) => app.kind === "docker" && app.state === "running")
  )
    errors.push(appStatsUnavailable());

  const end = async (task: CleanupTask): Promise<Result> => {
    const name = task.name;
    if (task.kind === "app") {
      await stopManagedApp(props.api, task.id);
      return { summary: gt`Stopped ${{ name }}`, failures: [] };
    }
    if (!task.startId)
      return { summary: gt`Could not end ${{ name }}`, failures: [updateForCleanup()] };
    const result = await props.api.post<PacStopProcessesResult>(
      SYSTEM.stopProcesses,
      { name, pids: [task.pid], startIds: { [task.pid]: task.startId }, force: false },
      { signal: AbortSignal.timeout(30_000) },
    );
    if (result.failed.length > 0 || !result.stopped.includes(task.pid)) {
      return {
        summary: gt`Could not end ${{ name }}`,
        failures:
          result.failed.length > 0
            ? result.failed.map((failure) => failure.error)
            : [gt`The process is still running.`],
      };
    }
    return { summary: gt`Ended ${{ name }}`, failures: [] };
  };

  const stop = async (selection: readonly CleanupTask[]): Promise<Result> => {
    if (selection.length === 1) return end(selection[0]!);
    const failures: string[] = [];
    let stopped = 0;
    for (const [index, task] of selection.entries()) {
      if (currentPacApi(props.api) !== props.api) {
        failures.push(gt`Could not confirm the result. Scan again to check.`);
        break;
      }
      setProgress(index + 1);
      const result = await end(task).catch((error: unknown) => ({
        failures: [cleanupError(error)],
      }));
      if (!result.failures.length) stopped++;
      else failures.push([taskName(task), ...result.failures].join(" · "));
    }
    return {
      summary: gt`Stopped ${{ stopped }} of ${{ total: selection.length }} tasks`,
      failures,
    };
  };

  const confirmation = review
    ? (() => {
        const single = review.length === 1 ? review[0] : undefined;
        const action =
          single?.kind === "process"
            ? gt({ context: "end a running program" })`End`
            : gt({ context: "stop a running app" })`Stop`;
        return (
          <CleanupConfirmation
            title={
              !single
                ? gt`Stop selected tasks?`
                : single.kind === "app"
                  ? gt`Stop ${{ name: single.name }}?`
                  : gt`End ${{ name: single.name }} (PID ${{ pid: single.pid }})?`
            }
            description={
              <>
                <span className="mb-2 block font-medium text-foreground">{props.computer}</span>
                {gt`Running tasks will stop. Unsaved work may be lost.`}
                {single?.kind === "app" ? " " + gt`It starts again when you open it.` : null}
                {!single ? (
                  <span className="mt-3 block divide-y divide-foreground/8 text-foreground">
                    {review.map((task) => (
                      <span key={taskKey(task)} className="block py-2">
                        {taskName(task)}
                      </span>
                    ))}
                  </span>
                ) : null}
              </>
            }
            action={progress ? `${action} · ${progress} / ${review.length}` : action}
            busy={props.busy}
            onCancel={() => setReview(null)}
            onConfirm={() => void props.run(() => stop(review))}
          />
        );
      })()
    : null;
  if (phone)
    return (
      <>
        <SystemPhoneHeader
          title={titles.performance}
          back={props.onClose}
          refresh={props.rescan}
          refreshing={loading || props.busy}
        />
        <div data-phone-system-scroll="performance">
          <SystemProcessFilter sort={sort} onSort={setSort} query={query} onChange={setQuery} />
          <ScanStatus
            loading={loading}
            errors={errors}
            empty={!tasks.length}
            rescan={props.rescan}
          />
          {!loading && tasks.length > 0 && (
            <>
              <div data-phone-system-title="">
                <h3>{gt`Select tasks to stop`}</h3>
                <span>{gt`${{ count: picked.length }} selected`}</span>
              </div>
              <SystemTaskList
                tasks={filtered}
                sort={sort}
                selection={{
                  isSelected: (task) => selected.has(taskKey(task)),
                  toggle: (task, checked) => {
                    const next = new Set(selected);
                    if (checked) next.add(taskKey(task));
                    else next.delete(taskKey(task));
                    setSelected(next);
                  },
                }}
              />
              <p className="mt-3 px-3 text-sm text-muted-foreground">{gt`Locked system processes are protected.`}</p>
            </>
          )}
        </div>
        <footer data-phone-cleanup-footer="">
          <button
            type="button"
            disabled={!picked.length || props.busy || loading}
            onClick={() => setReview(picked)}
          >
            <T>Next</T>
          </button>
        </footer>
        {confirmation}
      </>
    );
  if (confirmation) return confirmation;

  return (
    <CleanupPanel
      {...props}
      search={tasks.length > 12 ? <CleanupSearch value={query} onChange={setQuery} /> : null}
      footer={
        <SelectionFooter
          onClose={props.onClose}
          onReview={() => setReview(picked)}
          hasItems={!loading && tasks.length > 0}
          summary={picked.length ? gt`${{ count: picked.length }} selected` : null}
        />
      }
    >
      <ScanStatus loading={loading} errors={errors} empty={!tasks.length} rescan={props.rescan} />
      {!loading && tasks.length > 0 ? (
        <div>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              {!filtered.length ? gt`No results found` : gt`Select processes or apps to stop.`}
            </p>
            <ToggleGroup
              aria-label={gt`Sort by`}
              value={[sort]}
              onValueChange={([next]) => {
                if (next === "cpu" || next === "memory") setSort(next);
              }}
            >
              <ToggleGroupItem value="cpu">CPU</ToggleGroupItem>
              <ToggleGroupItem value="memory">{gt({ context: "RAM use" })`Memory`}</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <ul className="divide-y divide-foreground/8">
            {filtered.map((task) => {
              const allowed = task.kind === "app" || !!task.startId;
              const Icon = task.kind === "app" ? PackageIcon : SquareTerminalIcon;
              const key = taskKey(task);
              return (
                <li key={key}>
                  <label
                    className={cn(
                      "flex min-h-12 items-center gap-3 rounded-lg px-2 py-2 text-pac-sm",
                      allowed ? "cursor-pointer hover:bg-foreground/5" : "text-muted-foreground",
                    )}
                  >
                    <Checkbox
                      checked={selected.has(key)}
                      disabled={!allowed}
                      onCheckedChange={(checked) => {
                        const next = new Set(selected);
                        if (checked) next.add(key);
                        else next.delete(key);
                        setSelected(next);
                      }}
                    />
                    {allowed ? (
                      <Icon
                        aria-hidden
                        className="hidden size-4 shrink-0 text-muted-foreground sm:block"
                      />
                    ) : (
                      <LockKeyholeIcon aria-label={gt`Protected`} className="size-4 shrink-0" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{task.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {task.kind === "app"
                          ? gt({ context: "memory user kind" })`App`
                          : `PID ${task.pid}`}
                      </span>
                    </span>
                    <span className="grid shrink-0 gap-0.5 text-right tabular-nums sm:w-44 sm:grid-cols-2 sm:gap-5">
                      <span className={sort === "cpu" ? "font-medium" : "text-muted-foreground"}>
                        <span className="sr-only">CPU </span>
                        {task.cpu === null ? "–" : `${formatFixed(task.cpu, 1)}%`}
                      </span>
                      <span className={sort === "memory" ? "font-medium" : "text-muted-foreground"}>
                        <span className="sr-only">{gt({ context: "RAM use" })`Memory`} </span>
                        {formatBytes(task.bytes)}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </CleanupPanel>
  );
}

function StoragePicker(props: PickerProps) {
  const gt = useGT();
  const scan = useCleanupScan(props.api);
  const phone = usePacCompact();
  const titles = useCleanupTitles();
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const [review, setReview] = useState(false);
  const [query, setQuery] = useState("");
  const items = scan.items;
  const chosen = selected ?? defaultSelection(items);
  const picked = items.filter((item) => chosen.has(item.id));
  const filtered = items.filter((item) =>
    [item.label, item.path ?? ""].some((value) =>
      value.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  );
  const clean = async () => {
    const { total, failures } = await runCleanup(props.api, picked, scan.preview);
    return {
      summary: total === null ? gt`Cleanup failed` : gt`Freed ${{ size: formatBytes(total) }}`,
      failures,
    };
  };
  const confirmation = review ? (
    <DeleteSelection
      items={picked}
      computer={props.computer}
      busy={props.busy}
      onCancel={() => setReview(false)}
      onConfirm={() => void props.run(clean)}
    />
  ) : null;
  if (phone)
    return (
      <>
        <SystemPhoneHeader
          title={titles.junk}
          back={props.onClose}
          refresh={props.rescan}
          refreshing={scan.loading || props.busy}
        />
        <div data-phone-system-scroll="junk">
          <ScanStatus
            loading={scan.loading}
            errors={scan.error ? [scan.error] : []}
            empty={!items.length}
            rescan={props.rescan}
          />
          {items.length > 0 && (
            <>
              <section data-phone-cleanup-total="">
                <div>
                  <span>{gt`Up to`}</span>
                  <strong>{formatBytes(totalBytes(items))}</strong>
                </div>
                <CheckCircle2Icon size={84} strokeWidth={1.8} className="shrink-0 text-pac-ok" />
              </section>
              <SystemPhoneSearch
                value={query}
                onChange={setQuery}
                placeholder={gt`Search items to clean`}
              />
              {!filtered.length && <p role="status">{gt`No results found`}</p>}
              <div data-phone-cleanup-items="">
                <CleanupItems
                  items={filtered}
                  chosen={chosen}
                  disabled={props.busy}
                  onChange={setSelected}
                />
              </div>
              <p className="mt-5 px-3 text-sm text-muted-foreground">{gt`You can review your selection before deleting anything.`}</p>
            </>
          )}
        </div>
        <footer data-phone-cleanup-footer="">
          <button
            type="button"
            disabled={!picked.length || props.busy || scan.loading}
            onClick={() => setReview(true)}
          >
            <T>Next</T>
            {picked.length > 0 && " · " + formatBytes(totalBytes(picked))}
          </button>
        </footer>
        {confirmation}
      </>
    );
  if (confirmation) return confirmation;
  return (
    <CleanupPanel
      {...props}
      search={items.length > 12 ? <CleanupSearch value={query} onChange={setQuery} /> : null}
      footer={
        <SelectionFooter
          onClose={props.onClose}
          onReview={() => setReview(true)}
          hasItems={items.length > 0}
          summary={picked.length ? gt`Clean ${{ size: formatBytes(totalBytes(picked)) }}` : null}
        />
      }
    >
      <ScanStatus
        loading={scan.loading}
        errors={scan.error ? [scan.error] : []}
        empty={!items.length}
        rescan={props.rescan}
      />
      {items.length ? (
        <div className="space-y-5">
          <p className="text-sm text-muted-foreground">
            {!filtered.length
              ? gt`No results found`
              : gt`Up to ${{ size: formatBytes(totalBytes(items)) }} can be freed. Select what to clean.`}
          </p>
          <CleanupItems
            items={filtered}
            chosen={chosen}
            disabled={props.busy}
            onChange={setSelected}
          />
        </div>
      ) : null}
    </CleanupPanel>
  );
}
