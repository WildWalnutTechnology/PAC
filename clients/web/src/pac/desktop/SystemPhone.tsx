import type {
  InstalledApp,
  PacMemoryReport,
  PacStorageReport,
  PacSystemDetails,
  PacSystemInfo,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import {
  ActivityIcon,
  ChartNoAxesColumnIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  CpuIcon,
  EraserIcon,
  GaugeIcon,
  HardDriveIcon,
  PanelsTopLeftIcon,
  ScanSearchIcon,
  type LucideIcon,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { formatBytes } from "~/lib/formatBytes";
import type { PacApi } from "../api";
import { PacLoaderBlock } from "../cache/PacLoading";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { usePhoneWindowNavigation } from "../touch/PhoneWindowNavigation";
import { useCleanupScan } from "./careCleanup";
import { PAC_APP_IDS, type ConnectionReadout } from "./desktop.logic";
import { DesktopGlyph } from "./glyphs";
import {
  cleanupTasks,
  formatClockSpeed,
  type MemorySegments,
  type ProcessSort,
} from "./systemInfo.logic";
import { SystemPhoneHardware } from "./SystemPhoneHardware";
import type { CleanupMode } from "./SystemCleanup";
import {
  SystemPhoneHeader,
  SystemProcessFilter,
  SystemTaskList,
  matchesProcess,
} from "./SystemPhoneParts";

const tabs = ["overview", "processes", "storage", "software"] as const;
type Tab = (typeof tabs)[number];
const icons: Record<Tab, LucideIcon> = {
  overview: ActivityIcon,
  processes: ChartNoAxesColumnIcon,
  storage: HardDriveIcon,
  software: PanelsTopLeftIcon,
};

interface PhoneSystemProps {
  readonly api: PacApi | null;
  readonly visible: boolean;
  readonly title: string;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly readOnly: boolean;
  readonly info: PacSystemInfo | null;
  readonly details: PacSystemDetails | null;
  readonly memory: PacMemoryReport | null;
  readonly mem: MemorySegments | null;
  readonly apps: readonly InstalledApp[];
  readonly storage: PacStorageReport | null;
  readonly storageFailed: boolean;
  readonly readout: ConnectionReadout;
  readonly copied: boolean;
  readonly refreshing: boolean;
  readonly refresh: () => void;
  readonly copy: () => void;
  readonly openNetwork: () => void;
  readonly onCleanup: (mode: CleanupMode) => void;
  readonly cleanup: ReactNode;
  readonly software: ReactNode;
  readonly hardware: ReactNode;
}

export function SystemPhone(props: PhoneSystemProps) {
  const gt = useGT();
  const { back } = usePhoneWindowNavigation();
  const [tab, setTab] = useState<Tab>("overview");
  const [hardware, setHardware] = useState<"summary" | "advanced" | null>(null);
  const [sort, setSort] = useState<ProcessSort>("memory");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(6);
  const storageVisible =
    props.visible && !props.cleanup && !props.readOnly && !hardware && tab === "storage";
  const scan = useCleanupScan(storageVisible ? props.api : null);
  const refresh = () => {
    props.refresh();
    if (storageVisible) scan.reload();
  };
  const [samples, setSamples] = useState<{ last: PacSystemInfo | null; values: number[] }>({
    last: null,
    values: [],
  });
  // Record only distinct live readings. A fresh window starts with one real observation.
  if (props.info && props.info !== samples.last) {
    setSamples({
      last: props.info,
      values: [...samples.values.slice(-35), props.info.cpu.percent],
    });
  }
  const previous = () => {
    if (hardware === "advanced") setHardware("summary");
    else if (hardware) setHardware(null);
    else if (tab !== "overview") setTab("overview");
    else back();
  };
  usePhonePageBack(props.visible && !props.cleanup ? previous : null);
  const titles = {
    overview: gt`Overview`,
    processes: gt`Processes`,
    storage: gt`Storage`,
    software: gt`App management`,
  };
  const overview = tab === "overview" && !hardware;
  const tasks =
    tab === "processes"
      ? cleanupTasks(
          sort,
          props.details?.topProcesses ?? [],
          props.memory ?? undefined,
          props.apps,
        ).filter((task) => matchesProcess(task, query))
      : [];
  const changeQuery = (next: string) => {
    setLimit(6);
    setQuery(next);
  };
  const openHardware = () => setHardware("summary");
  return (
    <div hidden={!props.visible} data-phone-system="">
      {props.cleanup ?? (
        <>
          <SystemPhoneHeader
            title={
              hardware === "advanced"
                ? gt`Advanced options`
                : hardware
                  ? gt`System & hardware`
                  : overview
                    ? gt`Work computer`
                    : titles[tab]
            }
            subtitle={overview ? props.title : undefined}
            refresh={props.api && hardware !== "summary" ? refresh : undefined}
            refreshing={props.refreshing || (storageVisible && scan.loading)}
            back={previous}
            actions={
              (overview || hardware === "summary") && (
                <button
                  type="button"
                  data-pac-phone-circle=""
                  disabled={!props.info}
                  onClick={props.copy}
                  aria-label={props.copied ? gt`Copied` : gt`Copy summary`}
                >
                  {props.copied ? (
                    <CheckIcon size={20} />
                  ) : (
                    <CopyIcon size={20} strokeWidth={1.7} />
                  )}
                </button>
              )
            }
          />
          {!props.api ? (
            <div role="status" className="m-auto p-5 text-center">
              <strong>{gt`Offline`}</strong>
              <p className="mt-2 text-muted-foreground">{gt`This window updates when you reconnect.`}</p>
            </div>
          ) : hardware === "advanced" ? (
            <div data-phone-system-advanced="">{props.hardware}</div>
          ) : hardware === "summary" ? (
            <SystemPhoneHardware
              title={props.title}
              info={props.info}
              details={props.details}
              failed={props.failed}
              loading={props.loading}
              copied={props.copied}
              copy={props.copy}
              refresh={refresh}
              advanced={() => setHardware("advanced")}
            />
          ) : (
            <>
              <div key={tab} data-phone-system-scroll={tab} hidden={tab === "software"}>
                {props.failed && (
                  <p role="alert">{gt`Could not refresh. Check your connection and try again.`}</p>
                )}
                {overview &&
                  (props.loading ? (
                    <PacLoaderBlock size="sm" />
                  ) : (
                    <Overview
                      {...props}
                      values={samples.values}
                      openHardware={openHardware}
                      openSoftware={() => setTab("software")}
                    />
                  ))}
                {tab === "processes" && (
                  <>
                    <SystemProcessFilter
                      sort={sort}
                      onSort={setSort}
                      query={query}
                      onChange={changeQuery}
                    />
                    <div data-phone-system-title="">
                      <h3>
                        {sort === "cpu" ? gt`CPU usage` : gt({ context: "RAM use" })`Memory usage`}
                      </h3>
                      <button
                        type="button"
                        aria-label={gt`Review tasks`}
                        disabled={props.readOnly || !tasks.length}
                        onClick={() => props.onCleanup("performance")}
                      >
                        <span>{gt`${{ count: tasks.length }} items`}</span>
                      </button>
                    </div>
                    {!props.details && !tasks.length ? (
                      <p role="status">{gt`Could not read the process list.`}</p>
                    ) : (
                      <SystemTaskList tasks={tasks.slice(0, limit)} sort={sort} />
                    )}
                    {tasks.length > limit && (
                      <button
                        type="button"
                        data-phone-system-more=""
                        onClick={() => setLimit(limit + 12)}
                      >{gt`Show more`}</button>
                    )}
                  </>
                )}
                {tab === "storage" && (
                  <Storage
                    scan={scan}
                    report={props.storage}
                    failed={props.storageFailed}
                    openHardware={openHardware}
                    openScan={props.readOnly ? undefined : () => props.onCleanup("junk")}
                  />
                )}
              </div>
              <nav
                aria-label={gt`System information`}
                data-pac-phone-capsule=""
                data-phone-system-tabs=""
              >
                {tabs.map((id) => {
                  const Icon = icons[id];
                  return (
                    <button
                      type="button"
                      key={id}
                      aria-current={id === tab ? "page" : undefined}
                      onClick={() => setTab(id)}
                    >
                      <Icon size={23} aria-hidden strokeWidth={1.7} />
                      {id === "software" ? gt`Software` : titles[id]}
                    </button>
                  );
                })}
              </nav>
            </>
          )}
        </>
      )}
      {/* A tab switch must not drop a software transaction or its live status watcher. */}
      <div
        data-phone-system-scroll="software"
        hidden={tab !== "software" || !!props.cleanup || hardware !== null}
      >
        {props.software}
      </div>
    </div>
  );
}

function Overview(
  props: PhoneSystemProps & {
    readonly values: readonly number[];
    readonly openHardware: () => void;
    readonly openSoftware: () => void;
  },
) {
  const gt = useGT();
  const speed = formatClockSpeed(props.details?.hardware.cpuSpeedMHz);
  const cpu = props.info?.cpu;
  const disk = props.info?.disk;
  const mem = props.mem;
  return (
    <>
      <section data-phone-system-cpu="">
        <div className="flex items-center justify-between gap-3">
          <h3>CPU</h3>
          <span data-phone-system-value="">
            {cpu && [gt`${{ cores: cpu.cores }} cores`, speed].filter(Boolean).join(" · ")}
          </span>
        </div>
        <strong>{cpu ? Math.round(cpu.percent) + "%" : "–"}</strong>
        <CpuTrace values={props.values} />
      </section>
      <div data-phone-system-meters="">
        <Meter
          title={gt({ context: "RAM use" })`Memory`}
          percent={mem?.usedPercent}
          used={mem?.usedBytes}
          total={mem?.totalBytes}
        />
        <Meter
          title={gt`Disk`}
          percent={disk?.percent}
          used={disk?.usedBytes}
          total={disk?.totalBytes}
        />
      </div>
      <section data-phone-system-list="">
        <SystemLink
          label={gt`Performance optimization`}
          value={gt`Review tasks`}
          disabled={props.readOnly}
          icon={
            <span data-phone-system-tile="performance">
              <GaugeIcon size={20} />
            </span>
          }
          open={() => props.onCleanup("performance")}
        />
        <SystemLink
          label={gt`Junk cleanup`}
          value={gt`Scan`}
          disabled={props.readOnly}
          icon={
            <span data-phone-system-tile="junk">
              <EraserIcon size={20} />
            </span>
          }
          open={() => props.onCleanup("junk")}
        />
      </section>
      <section data-phone-system-list="">
        <SystemLink
          label={gt`System & hardware`}
          icon={
            <span data-phone-system-tile="">
              <CpuIcon size={20} />
            </span>
          }
          open={props.openHardware}
        />
        <SystemLink
          label={gt`Network & connections`}
          value={
            props.readout.tone === "online"
              ? gt`Connected`
              : props.readout.tone === "connecting"
                ? gt`Connecting`
                : gt`Offline`
          }
          icon={<DesktopGlyph appId={PAC_APP_IDS.network} kind="network" size={30} />}
          open={props.openNetwork}
        />
        <SystemLink
          label={gt`App management`}
          icon={<DesktopGlyph appId="pac.app-center" kind="app-center" size={30} />}
          open={props.openSoftware}
        />
      </section>
    </>
  );
}

function CpuTrace({ values }: { readonly values: readonly number[] }) {
  const id = useId();
  const elevation = (value: number) => 77 - 73 * Math.min(1, Math.max(0, value / 100));
  const points = values.map((value, index) =>
    [values.length === 1 ? 350 : (354 * index) / (values.length - 1), elevation(value)].join(","),
  );
  return (
    <svg data-phone-cpu-trace="" viewBox="0 0 354 81" aria-hidden preserveAspectRatio="none">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity={0.23} />
          <stop offset="1" stopColor="currentColor" stopOpacity={0.075} />
        </linearGradient>
      </defs>
      {points.length === 1 ? (
        <circle cx="350" cy={elevation(values[0]!)} r="4" fill="currentColor" />
      ) : (
        points.length > 1 && (
          <>
            <polygon points={["0,81", ...points, "354,81"].join(" ")} fill={"url(#" + id + ")"} />
            <polyline
              points={points.join(" ")}
              fill="none"
              stroke="currentColor"
              strokeWidth={2.5}
              strokeLinejoin="round"
            />
          </>
        )
      )}
    </svg>
  );
}

function Meter(props: {
  readonly title: string;
  readonly percent: number | undefined;
  readonly used: number | undefined;
  readonly total: number | undefined;
}) {
  const percent = props.percent == null ? null : Math.round(props.percent);
  return (
    <section>
      <h3>{props.title}</h3>
      <div>
        <div data-phone-system-ring="">
          <svg viewBox="0 0 72 72" aria-hidden>
            <circle
              cx="36"
              cy="36"
              r="32"
              fill="none"
              stroke="var(--pac-touch-hairline)"
              opacity=".58"
              strokeWidth="7"
            />
            {percent !== null && (
              <circle
                cx="36"
                cy="36"
                r="32"
                fill="none"
                stroke="currentColor"
                strokeWidth="7"
                strokeLinecap="round"
                pathLength="100"
                strokeDasharray={Math.min(100, Math.max(0, percent)) + " 100"}
                transform="rotate(-90 36 36)"
              />
            )}
          </svg>
          <strong>{percent === null ? "–" : percent + "%"}</strong>
        </div>
        {props.used !== undefined && props.total !== undefined && (
          <span data-phone-system-value="">
            {formatBytes(props.used)}
            <br />/ {formatBytes(props.total)}
          </span>
        )}
      </div>
    </section>
  );
}

function SystemLink(props: {
  readonly label: string;
  readonly value?: string;
  readonly disabled?: boolean;
  readonly icon: ReactNode;
  readonly open: () => void;
}) {
  return (
    <button type="button" data-phone-system-line="" disabled={props.disabled} onClick={props.open}>
      {props.icon}
      <span className="min-w-0 flex-1 text-start wrap-anywhere">{props.label}</span>
      {props.value && <span data-phone-system-value="">{props.value}</span>}
      <ChevronRightIcon size={15} className="shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );
}

function Storage(props: {
  readonly report: PacStorageReport | null;
  readonly scan: ReturnType<typeof useCleanupScan>;
  readonly failed: boolean;
  readonly openScan: (() => void) | undefined;
  readonly openHardware: () => void;
}) {
  const gt = useGT();
  const { scan } = props;
  const report = props.report;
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
  // Old runtimes report only the directories they can inspect. Keep unknown usage visible.
  const groups = (report?.groups ?? [])
    .filter((group) => group.bytes > 0)
    .toSorted((a, b) => b.bytes - a.bytes)
    .map((group) => ({
      id: group.category + ":" + (group.folders[0]?.path ?? ""),
      label:
        group.category === "paths"
          ? (group.folders[0]?.path ?? labels.paths)
          : labels[group.category],
      bytes: group.bytes,
    }));
  const measured = groups.reduce((sum, group) => sum + group.bytes, 0);
  if (report && report.usedBytes > measured)
    groups.push({ id: "rest", label: gt`Other`, bytes: report.usedBytes - measured });
  return (
    <>
      <section data-phone-system-storage="">
        {!report || report.totalBytes <= 0 ? (
          <p role="status">
            {props.failed || report ? gt`Disk breakdown unavailable` : gt`Measuring disk usage…`}
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3>{gt`Disk`}</h3>
              <span data-phone-system-value="">{gt`${{ used: formatBytes(report.usedBytes) }} used of ${{ total: formatBytes(report.totalBytes) }}`}</span>
            </div>
            <div data-phone-drive-bar="" aria-hidden>
              {groups.map((group) => (
                <span
                  key={group.id}
                  style={{
                    width: (100 * group.bytes) / Math.max(report.totalBytes, measured) + "%",
                  }}
                />
              ))}
            </div>
            <ul>
              {groups.map((group) => (
                <li key={group.id}>
                  <span className="truncate">{group.label}</span>
                  <span>{formatBytes(group.bytes)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      {props.openScan && (
        <section>
          <h3 className="mb-3 ms-4 text-sm text-muted-foreground">{gt`Items to clean`}</h3>
          <div data-phone-system-list="">
            {scan.loading || scan.error || !scan.items.length ? (
              <p className="p-4 text-muted-foreground" role="status">
                {scan.loading ? gt`Scanning…` : scan.error || gt`No items to clean.`}
              </p>
            ) : (
              scan.items.map((item) => (
                <div key={item.id} data-phone-system-line="">
                  <EraserIcon size={21} className="shrink-0 text-pac-running-blue" />
                  <span className="min-w-0 flex-1 wrap-anywhere">{item.label}</span>
                  <span data-phone-system-value="">{formatBytes(item.bytes)}</span>
                </div>
              ))
            )}
          </div>
        </section>
      )}
      {report && (
        <section data-phone-system-list="">
          <SystemLink
            label={gt`System volume`}
            value={gt`${{ size: formatBytes(report.availableBytes) }} available`}
            icon={<HardDriveIcon size={21} />}
            open={props.openHardware}
          />
        </section>
      )}
      {props.openScan && (
        <button type="button" data-phone-system-link="" onClick={props.openScan}>
          <ScanSearchIcon size={19} />
          {gt`Scan for junk`}
        </button>
      )}
    </>
  );
}
