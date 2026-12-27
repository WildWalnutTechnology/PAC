import {
  CONNECTION,
  CONNECTION_LOGINS,
  SYSTEM,
  type PacSystemInfo,
  type PacLoginAddress,
  type PacLoginSource,
  type PacTodayLogins,
} from "@t3tools/pac-contracts";
import { part, plural, T, useGT, useLocale } from "gt-react";
import {
  ActivityIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  NetworkIcon,
  RefreshCwIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useDocumentVisible } from "../useDocumentVisible";

import { isPacApiError, type PacApi } from "../api";
import { ConnectionModeRow } from "../connection/PacNetworkSettings";
import { PAC_NAVIGATION_REUSE_MS, usePacCachedRead } from "../cache/pacCache";
import { recentDeviceRead } from "./recentDeviceRead";
import type { ConnectionReadout } from "../desktop/desktop.logic";
import { useApiGet } from "../desktop/useApiGet";
import { formatPeerTraffic } from "../shell/accountMenu.logic";
import { isPacPhoneDevice } from "../shell/pacPhone";
import { PhoneLoginLine, usePhoneNetworkRefresh } from "./PhoneNetwork";
import { useBridgeComputer } from "./useBridgeComputer";
import {
  CopyPillButton,
  InlineError,
  MiniBadge,
  PillButton,
  SettingsBlock,
  SettingsNote,
  StatusText,
  UpstreamRows,
  type PacTone,
} from "./ui";

const PING_EVERY_MS = 15_000;
const runtimePing = recentDeviceRead(async (api: PacApi) => {
  const started = performance.now();
  await api.get(CONNECTION.ping, { signal: AbortSignal.timeout(PING_EVERY_MS) });
  const at = performance.now();
  return { at, ms: Math.round(at - started) };
}, PAC_NAVIGATION_REUSE_MS);

/** Undefined while measuring the first round trip, null when the ping failed. */
function useRuntimeLatency(api: PacApi | null): number | null | undefined {
  const visible = useDocumentVisible();
  const [sample, setSample] = useState<{ api: PacApi; ms: number | null }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the live round trip to the computer on a timer
  useEffect(() => {
    if (api === null || !visible) return;
    let live = true;
    let timer: number | undefined;
    const ping = async () => {
      const result = await runtimePing.read(api).catch(() => null);
      if (!live) return;
      setSample({ api, ms: result?.ms ?? null });
      const age = result ? performance.now() - result.at : 0;
      timer = window.setTimeout(() => void ping(), Math.max(0, PING_EVERY_MS - age));
    };
    void ping();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [api, visible]);
  return sample?.api === api ? sample.ms : undefined;
}

const latencyTone = (ms: number): PacTone => (ms < 150 ? "ok" : ms < 400 ? "warn" : "error");

function startOfToday(): string {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  return midnight.toISOString();
}

export function NetworkValue(props: {
  readonly label: ReactNode;
  readonly children: ReactNode;
  readonly copy?: string;
}) {
  const gt = useGT();
  return (
    <div
      data-pac-network-value=""
      className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-foreground/6 py-1 text-sm"
    >
      <dt className="flex min-w-0 flex-wrap items-center gap-2 wrap-anywhere text-muted-foreground">
        {props.label}
      </dt>
      <dd className="ml-auto flex min-w-0 max-w-full items-center gap-1 text-right wrap-anywhere text-foreground">
        {props.copy ? (
          <>
            <span className="min-w-0 select-text font-mono">{props.children}</span>
            <CopyPillButton
              compact
              text={props.copy}
              ariaLabel={gt`Copy IP for ${{ device: props.copy }}`}
            />
          </>
        ) : (
          <div className="min-w-0">{props.children}</div>
        )}
      </dd>
    </div>
  );
}

export function NetworkConnectionBlock({
  api,
  readout,
  overview,
}: {
  readonly api: PacApi | null;
  readonly readout: ConnectionReadout;
  readonly overview?: { label: string | undefined; openInterfaces: () => void };
}) {
  const gt = useGT();
  const bridgeComputer = useBridgeComputer();
  const system = useApiGet<PacSystemInfo>(
    api,
    readout.tailnetHost || overview?.label ? null : SYSTEM.info,
    undefined,
    {
      reuseMs: PAC_NAVIGATION_REUSE_MS,
    },
  );
  const latency = useRuntimeLatency(api);
  const status =
    readout.tone === "online"
      ? gt`Connected`
      : readout.tone === "connecting"
        ? gt`Connecting…`
        : gt`Offline`;
  const path =
    readout.path === "direct"
      ? gt`Direct · peer to peer`
      : readout.path === "relay"
        ? readout.relayRegion
          ? gt`Through relay ${{ region: readout.relayRegion }}`
          : gt`Through a relay`
        : gt`Not reported in this window`;
  if (overview) {
    const appLatency =
      latency === undefined
        ? gt`Measuring…`
        : latency === null
          ? gt`Unknown`
          : gt`${{ latency }} ms`;
    return (
      <section data-phone-link-summary="">
        <h2>
          {overview.label ?? readout.tailnetHost ?? system.data?.hostname ?? gt`Connection details`}
        </h2>
        <div data-network-rows="connection">
          <div>
            <span>{gt`Network status`}</span>
            <span>{status}</span>
          </div>
          <div>
            <span>{gt`Connection path`}</span>
            <span>{api ? path : gt`Unavailable`}</span>
          </div>
          <div>
            <span>{gt`Round-trip latency`}</span>
            <span>
              {api && readout.latencyMs !== null
                ? gt`${{ latency: readout.latencyMs }} ms`
                : gt`Unavailable`}
            </span>
          </div>
          <div>
            <span>{gt`App latency`}</span>
            <span>{api ? appLatency : gt`Unavailable`}</span>
          </div>
          <div>
            <span>{gt`Transfer rate`}</span>
            <span>
              {api && readout.traffic ? formatPeerTraffic(readout.traffic) : gt`Unavailable`}
            </span>
          </div>
        </div>
        {bridgeComputer && (
          <ConnectionModeRow
            key={bridgeComputer.id}
            computer={bridgeComputer}
            phoneList
            title={gt`Connection mode`}
          />
        )}
        <div data-network-rows="public-link">
          <button type="button" onClick={overview.openInterfaces} disabled={!api}>
            <span>
              <NetworkIcon size={20} aria-hidden />
              {gt`Public IP and network interfaces`}
            </span>
            <span>
              {gt`View`}
              <ChevronRightIcon size={18} aria-hidden />
            </span>
          </button>
        </div>
      </section>
    );
  }
  return (
    <SettingsBlock
      title={
        <>
          <ActivityIcon className="size-4.5" />
          {gt({
            context: "PAC settings block: connection method and latency to the cloud computer",
          })`Connection`}
        </>
      }
      action={
        <div className="flex min-h-9 items-center pointer-coarse:min-h-11">
          <StatusText
            tone={readout.tone === "online" ? "ok" : readout.tone === "connecting" ? "warn" : "off"}
          >
            {status}
          </StatusText>
        </div>
      }
    >
      <dl>
        <NetworkValue label={gt`Name on the network`}>
          <span className="select-text font-mono">
            {readout.tailnetHost ?? system.data?.hostname ?? gt`Unknown`}
          </span>
        </NetworkValue>
        {api ? (
          <>
            <NetworkValue label={gt`Connection path`}>{path}</NetworkValue>
            {readout.latencyMs !== null ? (
              <NetworkValue
                label={gt`Latency`}
              >{gt`${{ latency: readout.latencyMs }} ms`}</NetworkValue>
            ) : null}
            <NetworkValue
              label={
                <Tooltip>
                  <TooltipTrigger render={<span tabIndex={0} />}>{gt`App latency`}</TooltipTrigger>
                  <TooltipPopup>{gt`Round trip from this App to the cloud computer, measured every 15 seconds.`}</TooltipPopup>
                </Tooltip>
              }
            >
              {latency === undefined ? (
                gt`Measuring…`
              ) : latency === null ? (
                gt`Unknown`
              ) : (
                <StatusText tone={latencyTone(latency)}>{gt`${{ latency }} ms`}</StatusText>
              )}
            </NetworkValue>
            {readout.traffic ? (
              <NetworkValue label={gt`Transfer rate`}>
                {formatPeerTraffic(readout.traffic)}
              </NetworkValue>
            ) : null}
          </>
        ) : null}
      </dl>
      {bridgeComputer ? (
        <UpstreamRows>
          <ConnectionModeRow
            key={bridgeComputer.id}
            computer={bridgeComputer}
            title={gt`Connection mode`}
            showRoute={false}
          />
        </UpstreamRows>
      ) : null}
    </SettingsBlock>
  );
}

export function TodayLoginsBlock({ api }: { readonly api: PacApi }) {
  const gt = useGT();
  const locale = useLocale();
  const [since] = useState(startOfToday);
  const logins = usePacCachedRead<PacTodayLogins>({
    api,
    scope: null,
    path: CONNECTION_LOGINS.today,
    query: { since, lang: locale },
    persist: false,
  });
  const data = logins.data;
  usePhoneNetworkRefresh(logins.reload);
  if (isPacPhoneDevice() && data?.available) {
    return (
      <>
        <div data-network-heading="">
          <h2>{gt`Signed in today`}</h2>
          <button
            type="button"
            onClick={logins.reload}
            disabled={logins.refreshing}
          >{gt`Refresh`}</button>
        </div>
        <div data-network-login-group="">
          {data.logins.length ? (
            data.logins.map((entry) => <LoginLine key={entry.ip} entry={entry} />)
          ) : (
            <p className="p-5 text-base text-pac-muted">{gt`No sign-ins today.`}</p>
          )}
        </div>
        {data.failedTotal > 0 && (
          <>
            <div data-network-heading="">
              <h2>{gt`Rejected attempts`}</h2>
            </div>
            <details data-network-login-group="" open>
              <summary>
                {gt`${plural({ count: data.failedTotal }, { one: part`${{ count: data.failedTotal }} rejected attempt`, other: part`${{ count: data.failedTotal }} rejected attempts` })} today from ${plural({ addresses: data.failed.length }, { one: part`${{ addresses: data.failed.length }} address`, other: part`${{ addresses: data.failed.length }} addresses` })}`}
                <ChevronDownIcon size={18} aria-hidden />
              </summary>
              {data.failed.map((entry) => (
                <LoginLine key={entry.ip} entry={entry} failed />
              ))}
            </details>
          </>
        )}
        <InlineError error={logins.error} />
        <p data-network-label="">{gt`Times are shown in this device’s time zone.`}</p>
      </>
    );
  }

  return (
    <SettingsBlock
      title={
        data?.available
          ? gt`Signed in today · ${{ count: data.logins.length }}`
          : gt`Signed in today`
      }
      action={
        <PillButton
          tone="ghost"
          onClick={logins.reload}
          disabled={logins.loading || logins.refreshing}
          aria-label={gt`Refresh today's sign-ins`}
        >
          <RefreshCwIcon className={logins.refreshing ? "animate-spin" : undefined} />
          <T>Refresh</T>
        </PillButton>
      }
    >
      {data && !data.available ? (
        <SettingsNote boxed>
          {data.reason === "no-permission" ? (
            <T>
              This cloud computer does not let Pac read its sign-in log yet. It gets the permission
              with the next runtime update.
            </T>
          ) : (
            <T>This cloud computer keeps no sign-in log Pac can read.</T>
          )}
        </SettingsNote>
      ) : null}

      {data?.available ? (
        data.logins.length === 0 ? (
          <div className="mt-3 rounded-pac-card border border-dashed border-foreground/12 px-5 py-5 text-center text-sm text-muted-foreground">
            <T>No sign-ins today.</T>
          </div>
        ) : (
          <div data-pac-login-list="" className="flex flex-col">
            {data.logins.map((entry) => (
              <LoginLine key={entry.ip} entry={entry} />
            ))}
          </div>
        )
      ) : null}

      {data?.available && data.failedTotal > 0 ? (
        <details className="group mt-3 rounded-pac-card border border-foreground/8 px-4 py-3">
          <summary className="min-h-8 cursor-pointer content-center rounded-lg text-sm font-medium focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring text-muted-foreground">
            {gt`${plural({ count: data.failedTotal }, { one: part`${{ count: data.failedTotal }} rejected attempt`, other: part`${{ count: data.failedTotal }} rejected attempts` })} today from ${plural({ addresses: data.failed.length }, { one: part`${{ addresses: data.failed.length }} address`, other: part`${{ addresses: data.failed.length }} addresses` })}`}
          </summary>
          <div className="mt-2 flex flex-col">
            {data.failed.map((entry) => (
              <LoginLine key={entry.ip} entry={entry} failed />
            ))}
          </div>
        </details>
      ) : null}

      {isPacApiError(logins.error) && logins.error.status === 404 ? (
        <SettingsNote boxed>
          <T>This cloud computer's runtime is too old to list sign-ins. Update it to see them.</T>
        </SettingsNote>
      ) : (
        <InlineError error={logins.error} />
      )}
      <SettingsNote>
        <T>
          Both direct and relayed connections can appear as 127.0.0.1. Check the current path in
          Overview. The cloud computer looks up each region.
        </T>
      </SettingsNote>
    </SettingsBlock>
  );
}

function useSourceLabels(): Record<PacLoginSource, string> {
  const gt = useGT();
  return {
    gateway: gt({ context: "connection path through a relay server" })`Relay`,
    "private-network": gt`Local forwarding`,
    private: gt`Private address`,
    public: gt`Public internet`,
  };
}

function timeOf(iso: string, locale: string): string {
  return new Date(iso).toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
    ...(isPacPhoneDevice() ? { hourCycle: "h23" as const } : {}),
  });
}

function LoginLine(props: { readonly entry: PacLoginAddress; readonly failed?: boolean }) {
  const gt = useGT();
  const labels = useSourceLabels();
  const { entry } = props;
  const locale = useLocale();
  const first = timeOf(entry.firstAt, locale);
  const last = timeOf(entry.lastAt, locale);
  const span = first === last ? last : `${first} – ${last}`;
  const who = props.failed
    ? entry.users.join(", ")
    : entry.methods.length > 0
      ? `${entry.users.join(", ")} · ${entry.methods.join(", ")}`
      : entry.users.join(", ");
  if (isPacPhoneDevice()) {
    return (
      <PhoneLoginLine
        entry={entry}
        source={labels[entry.source]}
        time={span}
        who={who}
        count={gt`${plural({ count: entry.count }, { one: part`${{ count: entry.count }} time`, other: part`${{ count: entry.count }} times` })}`}
        failed={!!props.failed}
      />
    );
  }
  return (
    <div className="flex items-center gap-3 border-b border-foreground/6 py-2.5 last:border-b-0">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 break-all font-mono text-sm text-foreground">{entry.ip}</span>
          <MiniBadge tone={entry.source === "public" && !props.failed ? "warn" : "default"}>
            {labels[entry.source]}
          </MiniBadge>
        </div>
        <span className="truncate text-xs text-muted-foreground">
          {[
            entry.region ??
              (entry.source === "public" || entry.source === "gateway" ? gt`Region unknown` : null),
            who,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-0.5 text-xs text-muted-foreground">
        <span>
          {gt`${plural({ count: entry.count }, { one: part`${{ count: entry.count }} time`, other: part`${{ count: entry.count }} times` })}`}
        </span>
        <span className="font-mono">{span}</span>
      </div>
    </div>
  );
}
