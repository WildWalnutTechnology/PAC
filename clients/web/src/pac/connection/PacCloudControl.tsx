import type { PacCloudControlActivity, PacDeviceNode } from "@t3tools/pac-bridge";
import { part, plural, T, useGT, useLocale } from "gt-react";
import { ShieldAlertIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { PacMorphIcon } from "~/pac/PacMorphIcon";

import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";

import { pacBridge } from "../account/pacAccountStore";
import {
  cloudControlCategory,
  DEFAULT_VISIBLE_ACTIVITY_ROWS,
  meaningfulCloudControlActivity,
  type CloudControlCategory,
} from "./cloudControl.logic";
import { mainProcessErrorText } from "./computerSync.logic";
import { screenInUseBy } from "./screenControl.logic";

const ACTIVITY_REFRESH_MS = 5_000;
const ACTIVITY_ROWS = 40;

/**
 * 「允许云电脑控制这台设备」 as both network settings pages show it: the switch, what it means
 * right now, and what cloud computers did here lately.
 */
export function useCloudControl(
  node: PacDeviceNode,
  compact = false,
): {
  readonly enabled: boolean;
  readonly busy: boolean;
  readonly available: boolean;
  /** An error from flipping the switch, else what the switch means right now. */
  readonly status: string;
  readonly set: (enabled: boolean) => void;
} {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const control = node.cloudControl;
  const set = (enabled: boolean) => {
    const bridge = pacBridge();
    if (bridge === null) return;
    setBusy(true);
    setError(null);
    bridge
      .setCloudControl(enabled)
      .catch((cause: unknown) => {
        setError(mainProcessErrorText(cause) ?? gt`Couldn't change this setting.`);
      })
      .finally(() => setBusy(false));
  };
  const computers = control.authorizedComputers.join(", ");
  const status =
    error ??
    (!control.enabled
      ? gt`Off. Your cloud computers cannot reach this device.`
      : !control.listening
        ? gt`On, but this device is not accepting SSH connections yet.`
        : computers === ""
          ? gt`On. Waiting for an authorized cloud computer.`
          : compact
            ? "SSH · " + computers
            : gt`This device is listening for SSH connections from ${{ computers }}.`);
  return { enabled: control.enabled, busy, available: node.state !== "off", status, set };
}

function useCloudControlActivity(): {
  readonly activity: ReadonlyArray<PacCloudControlActivity>;
  /** When the log was last read; 0 before the first answer. */
  readonly readAt: number;
} {
  const [state, setState] = useState<{
    readonly activity: ReadonlyArray<PacCloudControlActivity>;
    readonly readAt: number;
  }>({ activity: [], readAt: 0 });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the main process for the SSH activity log pac-node writes
  useEffect(() => {
    let live = true;
    const read = () =>
      void pacBridge()
        ?.getCloudControlActivity()
        .then(
          (next) => {
            if (live) setState({ activity: next, readAt: Date.now() });
          },
          () => undefined,
        );
    read();
    const timer = window.setInterval(read, ACTIVITY_REFRESH_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);
  return state;
}

const CATEGORY_STYLE: Record<CloudControlCategory, string> = {
  exec: "bg-foreground/6 text-foreground/80",
  shell: "bg-foreground/6 text-foreground/80",
  sftp: "bg-info/12 text-info",
  screen: "bg-warning/14 text-warning",
  refused: "bg-destructive/12 text-destructive",
};

/** Enables an explicitly authorized gateway connection to this device. */
export function GatewayControlRow({ node }: { readonly node: PacDeviceNode }) {
  const gt = useGT();
  const gatewayId = useId();
  const [gatewayBusy, setGatewayBusy] = useState(false);
  const [gatewayError, setGatewayError] = useState<string | null>(null);
  return (
    <>
      {node.cloudControl.gatewayEnabled !== undefined && (
        <div className="flex min-h-11 items-center justify-between gap-4 border-b border-foreground/8 py-2">
          <div className="min-w-0">
            <label htmlFor={gatewayId} className="text-sm font-semibold leading-5.5">
              <T>Allow control in PAC Channel mode</T>
            </label>
            <p id={gatewayId + "-hint"} className="mt-1 text-sm leading-5.5 text-muted-foreground">
              <T>An authorized Agent can run commands on this device and learn its public IP.</T>
            </p>
          </div>
          <Switch
            size="pac"
            id={gatewayId}
            aria-describedby={gatewayId + "-hint"}
            checked={node.cloudControl.gatewayEnabled}
            disabled={!node.cloudControl.enabled || gatewayBusy}
            onCheckedChange={(checked) => {
              const bridge = pacBridge();
              if (!bridge) return;
              setGatewayBusy(true);
              setGatewayError(null);
              void bridge
                .setGatewayControl(checked)
                .catch((error: unknown) =>
                  setGatewayError(mainProcessErrorText(error) ?? gt`Couldn't change this setting.`),
                )
                .finally(() => setGatewayBusy(false));
            }}
          />
        </div>
      )}
      {gatewayError && (
        <p role="alert" className="text-sm leading-5.5 text-destructive">
          {gatewayError}
        </p>
      )}
    </>
  );
}

/** What cloud computers did on this device over SSH/screen: who, when, category and detail. */
export function CloudControlActivityList({
  node,
  collapseHistory = false,
  showHistory = true,
}: {
  readonly node: PacDeviceNode;
  readonly collapseHistory?: boolean;
  readonly showHistory?: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { activity, readAt } = useCloudControlActivity();
  const [expanded, setExpanded] = useState(false);
  const [stopping, setStopping] = useState(false);
  const rows = meaningfulCloudControlActivity(activity, ACTIVITY_ROWS);
  const visibleRows = expanded ? rows : rows.slice(0, DEFAULT_VISIBLE_ACTIVITY_ROWS);
  const hiddenCount = rows.length - visibleRows.length;
  const open = node.cloudControl.sessions.length;
  const time = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const formatTime = (value: string) => {
    const at = new Date(value);
    return Number.isNaN(at.getTime()) ? value : time.format(at);
  };
  const categoryLabel: Record<CloudControlCategory, string> = {
    exec: gt({ context: "cloud control activity type" })`Command`,
    shell: gt({ context: "cloud control activity type" })`Terminal`,
    sftp: gt({ context: "cloud control activity type" })`Files`,
    screen: gt({ context: "cloud control activity type" })`Screen`,
    refused: gt({ context: "cloud control activity type" })`Refused`,
  };
  const what = (entry: PacCloudControlActivity) =>
    entry.event === "exec"
      ? (entry.command ?? "")
      : entry.event === "shell"
        ? gt`Opened a terminal`
        : entry.event === "sftp"
          ? gt`Transferred files`
          : entry.event === "screen"
            ? entry.reason === null
              ? (entry.command ?? gt`Screen interaction`)
              : gt`Refused (${{ reason: entry.reason }}): ${{ what: entry.command ?? "" }}`
            : gt`Refused: ${{ reason: entry.reason ?? gt`not allowed` }}`;
  const usingScreen = node.screenControl.enabled ? screenInUseBy(activity, readAt) : null;

  const stopScreenNow = () => {
    const bridge = pacBridge();
    if (bridge === null) return;
    setStopping(true);
    void bridge
      .setScreenControl(false)
      .catch(() => {
        // Screen control status refreshes from bridge snapshot on error.
      })
      .finally(() => setStopping(false));
  };

  const historyHeading = (
    <>
      <span className="text-sm font-semibold text-foreground">
        <T>Recent activity from cloud computers</T>
      </span>
      <span className="ml-auto text-xs font-normal tabular-nums text-muted-foreground">
        {gt`${plural({ count: open }, { one: part`${{ count: open }} open session`, other: part`${{ count: open }} open sessions` })}`}
      </span>
    </>
  );
  const history =
    rows.length === 0 ? (
      <p className="text-sm leading-5.5 text-muted-foreground">
        <T>
          Nothing yet. File transfers, commands and screen actions from cloud computers appear here.
        </T>
      </p>
    ) : (
      <>
        <ul className="flex flex-col divide-y divide-foreground/8">
          {visibleRows.map((entry) => {
            const category = cloudControlCategory(entry);
            return (
              <li
                key={`${entry.time}:${entry.session ?? ""}:${entry.event}:${entry.command ?? ""}`}
                className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 py-2 @min-[32rem]:grid-cols-[8rem_6rem_auto_minmax(0,1fr)]"
              >
                <span className="text-xs leading-4 text-muted-foreground tabular-nums">
                  {formatTime(entry.time)}
                </span>
                <span className="min-w-0 break-all font-mono text-xs text-muted-foreground">
                  {entry.peer ?? gt`Unknown`}
                </span>
                <span
                  className={cn(
                    "inline-flex min-h-6 w-fit items-center rounded-full px-2 text-pac-sm font-medium",
                    CATEGORY_STYLE[category],
                  )}
                >
                  {categoryLabel[category]}
                </span>
                <span
                  className={cn(
                    "min-w-0 break-words text-sm leading-5.5 [overflow-wrap:anywhere]",
                    entry.event === "exec"
                      ? "font-mono text-foreground"
                      : category === "refused"
                        ? "text-destructive"
                        : "text-foreground",
                  )}
                >
                  {what(entry)}
                </span>
              </li>
            );
          })}
        </ul>
        {rows.length > DEFAULT_VISIBLE_ACTIVITY_ROWS ? (
          <div className="flex justify-start">
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
              className="inline-flex min-h-9 items-center gap-2 rounded-full px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground"
            >
              <PacMorphIcon name={expanded ? "down" : "right"} size={14} />
              {expanded ? <T>Show less</T> : gt`Show ${{ count: hiddenCount }} more`}
            </button>
          </div>
        ) : null}
      </>
    );

  if (!showHistory && usingScreen === null) return null;
  return (
    <div data-pac-cloud-control-activity className="@container flex min-w-0 flex-col gap-3 py-3">
      {usingScreen === null ? null : (
        <div
          data-pac-screen-in-use
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-pac-card border border-warning/30 bg-warning/10 px-3 py-3 text-sm leading-5.5 text-foreground"
        >
          <span className="flex items-center gap-2">
            <ShieldAlertIcon className="size-4 shrink-0 text-warning" />
            {gt`${{ computer: usingScreen || gt`A cloud computer` }} is looking at this screen or using the mouse and keyboard now.`}
          </span>
          <button
            type="button"
            disabled={stopping}
            onClick={stopScreenNow}
            className="inline-flex min-h-9 shrink-0 items-center rounded-full border border-destructive/40 bg-background px-4 text-sm font-semibold text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-50"
          >
            <T>Stop now</T>
          </button>
        </div>
      )}
      {!showHistory ? null : collapseHistory ? (
        <details className="group/activity">
          <summary className="flex min-h-9 cursor-pointer list-none flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg px-2 font-semibold outline-none hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring">
            {historyHeading}
            <PacMorphIcon
              name="right"
              size={14}
              className="text-muted-foreground group-open/activity:rotate-90"
            />
          </summary>
          <div className="px-2 pt-2">{history}</div>
        </details>
      ) : (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            {historyHeading}
          </div>
          {history}
        </>
      )}
    </div>
  );
}
