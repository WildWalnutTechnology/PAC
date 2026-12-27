import type { EnvironmentId } from "@t3tools/contracts";
import { type PacLinkedDevice, type PacSystemInfo } from "@t3tools/pac-contracts";
import { useState } from "react";
import { PhoneDeviceDetail, usePhoneDeviceControlStatus } from "./PhoneDeviceDetail";
import { useRouter } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import {
  ArrowLeftRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ArrowUpRightIcon,
  MonitorPlayIcon,
  LaptopIcon,
  MonitorIcon,
  NetworkIcon,
  RefreshCwIcon,
} from "lucide-react";

import { usePhonePageBack } from "../shell/PhoneNavigation";
import { confirmedConnectionMode } from "../connection/computerSync.logic";
import { useComputerStatus } from "../connection/useComputerStatus";
import { remoteScreenBlocker } from "../connection/remoteScreenAccess";
import { prepareRemoteScreen } from "../connection/remoteScreenDirect";
import { useAccountComputer } from "../desktop/ConnectionReadout";
import { DesktopGlyph } from "../desktop/glyphs";
import { PhoneAccount, PhoneComputerSwitch } from "./PhoneAccount";
import { PhoneRings } from "./PhoneWidgets";
import { type ConnectionReadout, systemMeters } from "../desktop/desktop.logic";
import { preloadPacPage } from "../pages";
import { pacPagePath } from "../pages.logic";
import { useOpenRemoteScreen } from "../remote/openRemoteScreen";
import type { PacApi } from "../api";
import { pacPlatformLabel } from "../workspace/computers.logic";
import { useCloudDesktop, useRemoteDevices } from "./useRemoteDevices";

const meterOrder = ["cpu", "memory", "disk"] as const;

function HomeMeters(props: {
  readonly info: PacSystemInfo | null | undefined;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const meters = props.info ? systemMeters(props.info) : [];
  const labels = { cpu: "CPU", memory: gt`Memory`, disk: gt`Storage` };
  return (
    <button
      type="button"
      aria-label={
        gt`System information` +
        " · " +
        meterOrder
          .map((key) => {
            const value = meters.find((meter) => meter.key === key)?.percent;
            return labels[key] + " " + (value === undefined ? "–" : value + "%");
          })
          .join(", ")
      }
      data-pac-touch-meters=""
      onClick={props.onOpen}
    >
      {meterOrder.map((kind) => {
        const value = meters.find((meter) => meter.key === kind)?.percent;
        return (
          <span
            key={kind}
            data-meter={kind}
            className="flex w-full items-center gap-2 text-xs tabular-nums"
          >
            <span className="max-w-[42%] truncate">{labels[kind]}</span>
            <span className="h-1 min-w-3 flex-1 overflow-hidden rounded-full bg-current/10">
              <span
                className="block h-full rounded-full bg-(--meter-ink)"
                style={{ width: (value ?? 0) + "%" }}
              />
            </span>
            <span className="ml-auto font-medium">{value === undefined ? "–" : value + "%"}</span>
          </span>
        );
      })}
    </button>
  );
}

function RemoteArtwork() {
  return (
    <span aria-hidden data-pac-remote-art="">
      <span>
        <MonitorPlayIcon size={27} strokeWidth={1.75} />
      </span>
    </span>
  );
}

export function DeviceStatus(props: {
  readonly id: EnvironmentId;
  readonly api: PacApi | null;
  readonly active: boolean;
  readonly label: string;
  readonly readout: ConnectionReadout;
  readonly info: PacSystemInfo | null | undefined;
  readonly onSystem: () => void;
  readonly onCloud: () => void;
  readonly onNetwork: () => void;
  readonly onBack?: () => void;
  readonly tab?: boolean;
}) {
  const gt = useGT();
  const router = useRouter();
  const [selectedDevice, setSelectedDevice] = useState<string | null>(null);
  const { api } = props;
  const account = useAccountComputer(props.id);
  const mode = account ? confirmedConnectionMode(account) : null;
  const locale = useLocale();
  const phone = props.tab || props.onBack;
  const monitor = useComputerStatus(
    phone && props.active && account ? account.id : null,
    mode,
    undefined,
  );
  const lastSeen = monitor.status?.monitor?.lastSeen;
  const open = useOpenRemoteScreen(api);
  const { path, tone } = props.readout;
  const hardware = () => void router.navigate({ to: pacPagePath("computers") });
  const online = tone === "online";
  const visibleApi = props.active && online ? api : null;
  const { devices, loading, error, live, retry } = useRemoteDevices(visibleApi);
  const { desktop, cloudReady } = useCloudDesktop(visibleApi);
  const reload = () => {
    if (phone && account) monitor.refresh();
    retry();
    void desktop.reload();
  };
  const ready = live ? devices.filter((device) => remoteScreenBlocker(device, null) === null) : [];
  const primary = ready[0];
  const pathText =
    path === "direct"
      ? gt({ context: "connection path, peer to peer" })`Direct`
      : path === "relay"
        ? gt({ context: "connection path through a relay server" })`Relay`
        : "–";
  const status = online ? gt`Connected` : tone === "connecting" ? gt`Connecting…` : gt`Offline`;
  const prepare = (device: PacLinkedDevice) => {
    void preloadPacPage("remote").catch(() => undefined);
    if (mode === "direct" && account && device.screen?.direct !== false) {
      prepareRemoteScreen(account.id, device.id);
    }
  };
  const control = (device: PacLinkedDevice, clickedAt: number) =>
    open({
      environmentId: props.id,
      deviceId: device.id,
      slug: device.slug,
      name: device.name,
      clickedAt,
    });
  const controlStatus = usePhoneDeviceControlStatus();
  const deviceStatus = (device: PacLinkedDevice) => {
    if (!online || !device.online) return gt`Offline`;
    if (error) return gt`Unavailable`;
    if (loading) return gt`Checking…`;
    return controlStatus(device);
  };
  const selected = devices.find((device) => device.id === selectedDevice);
  usePhonePageBack(props.tab && selected ? () => setSelectedDevice(null) : null);
  if (phone) {
    if (selected) {
      return (
        <PhoneDeviceDetail
          key={selected.id}
          device={selected}
          ready={ready.includes(selected)}
          status={deviceStatus(selected)}
          onReload={reload}
          onBack={() => setSelectedDevice(null)}
          onManage={() => {
            props.onBack?.();
            void router.navigate({
              to: pacPagePath(
                "settings",
                "hardware/device/" + encodeURIComponent("link:" + selected.id) + "/advanced",
              ),
            });
          }}
          onPrepare={() => prepare(selected)}
          onOpen={(clickedAt) => {
            props.onBack?.();
            control(selected, clickedAt);
          }}
        />
      );
    }
    const latency = props.readout.latencyMs;
    const manage = () => {
      props.onBack?.();
      hardware();
    };
    return (
      <div data-phone-devices="">
        <header className="flex items-center justify-between">
          {props.onBack ? (
            <button
              type="button"
              data-pac-phone-circle=""
              onClick={props.onBack}
              aria-label={gt`Back`}
            >
              <ChevronLeftIcon size={22} />
            </button>
          ) : (
            <h1 className="text-pac-mobile-heading font-bold tracking-tight">{gt`Remote control`}</h1>
          )}
          <PhoneAccount />
        </header>
        {!props.tab && (
          <h1 className="px-1 text-pac-mobile-heading font-bold tracking-tight">{gt`Device status`}</h1>
        )}
        <section>
          <div className="flex items-center gap-3.5 px-4 py-4.5">
            <DesktopGlyph kind="computer" appId="pac.computer" size={54} />
            <span className="min-w-0 flex-1">
              <strong className="block truncate text-xl font-semibold">{props.label}</strong>
              <span className="block truncate text-sm text-(--pac-touch-quiet)">
                {gt`Cloud computer`} · {status}
              </span>
            </span>
            <button
              type="button"
              className="min-h-11 rounded-full bg-(--pac-touch-sheet) px-4 text-base font-semibold text-(--pac-touch-blue) disabled:opacity-50"
              disabled={!cloudReady}
              onClick={props.onCloud}
            >{gt`Remote control`}</button>
          </div>
          <button
            type="button"
            onClick={props.onNetwork}
            className="mx-4 flex min-h-11 items-center justify-between border-t border-(--pac-touch-hairline) text-sm text-(--pac-touch-quiet)"
          >
            <span>{path ? pathText : gt`Network`}</span>
            <span>{latency !== null && online ? latency + " ms" : status}</span>
          </button>
        </section>
        <section>
          <button
            type="button"
            onClick={props.onSystem}
            className="p-4.5"
            aria-label={gt`System information`}
          >
            <span className="mb-6 flex items-center justify-between text-lg font-semibold">
              {gt`Device status`}
              <span
                className="rounded-full bg-(--pac-touch-sheet) px-3 py-1 text-sm font-medium data-[online]:bg-pac-ok/10 data-[online]:text-pac-ok-text"
                data-online={online || undefined}
              >
                {status}
              </span>
            </span>
            <PhoneRings info={props.info} />
          </button>
          <div className="mx-4 flex min-h-11 items-center justify-between gap-2 border-t border-(--pac-touch-hairline) text-sm text-(--pac-touch-quiet)">
            <span className="truncate">
              {lastSeen != null && !monitor.error
                ? gt`Last heartbeat` +
                  " " +
                  new Date(lastSeen).toLocaleTimeString(locale, { hour12: false })
                : (props.info?.os.name ?? status)}
            </span>
            <button
              type="button"
              className="flex h-11 items-center gap-2"
              disabled={!visibleApi || loading}
              onClick={reload}
            >
              <RefreshCwIcon size={15} />
              {gt`Refresh`}
            </button>
          </div>
        </section>
        <div className="flex min-h-11 items-center justify-between px-1">
          <h2 data-phone-local-title="" className="font-semibold">{gt`Local devices`}</h2>
          <button
            type="button"
            className="h-11 min-w-11 text-base font-medium text-(--pac-touch-blue)"
            onClick={manage}
          >{gt`Manage`}</button>
        </div>
        <section data-phone-linked="">
          {devices.map((device) => {
            const enabled = ready.includes(device);
            const Icon = device.os === "darwin" ? LaptopIcon : MonitorIcon;
            return (
              <div data-phone-link-row="" key={device.id}>
                <button type="button" onClick={() => setSelectedDevice(device.id)}>
                  <span data-phone-link-icon={enabled ? "ready" : "unavailable"}>
                    <Icon size={20} aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <strong className="block truncate font-medium">{device.name}</strong>
                    <span className="block truncate text-sm text-(--pac-touch-quiet)">
                      {pacPlatformLabel(device.os) ?? device.os} · {deviceStatus(device)}
                    </span>
                  </span>
                  {!enabled && <ChevronRightIcon size={16} aria-hidden />}
                </button>
                {enabled && (
                  <button
                    type="button"
                    aria-label={gt`Remote control of ${{ device: device.name }}`}
                    onPointerDown={() => prepare(device)}
                    onClick={(event) => {
                      props.onBack?.();
                      control(device, event.timeStamp);
                    }}
                  >
                    {gt`Remote control`}
                    <ChevronRightIcon size={16} aria-hidden />
                  </button>
                )}
              </div>
            );
          })}
          {!devices.length && (
            <button
              type="button"
              className="min-h-16 text-base text-(--pac-touch-quiet)"
              onClick={error ? reload : manage}
              disabled={loading}
            >
              {loading
                ? gt`Checking…`
                : error
                  ? gt`Try again`
                  : online
                    ? gt`No linked devices`
                    : status}
            </button>
          )}
        </section>
        <PhoneComputerSwitch>
          <ArrowLeftRightIcon size={18} />
          {gt`Switch cloud computer`}
        </PhoneComputerSwitch>
      </div>
    );
  }
  return (
    <div data-pac-touch-devices="">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-pac-mobile-heading leading-9 font-bold tracking-tight">{gt`Control computer`}</h1>
        <button
          type="button"
          className="grid size-11 place-items-center rounded-full bg-(--glass)"
          onClick={reload}
          aria-label={gt`Refresh`}
          disabled={!visibleApi || loading}
        >
          <RefreshCwIcon size={17} />
        </button>
      </div>
      <section data-pac-touch-glass="" data-pac-remote-card="">
        <div className="flex min-w-0 flex-1 flex-col items-start gap-3.5">
          <span className="flex w-full min-w-0 items-center gap-1.5 text-xs font-medium">
            <i data-connection={tone} />
            <span className="truncate">
              {primary ? (pacPlatformLabel(primary.os) ?? primary.os) : gt`Cloud computer`} ·{" "}
              {primary ? gt`Online` : status}
            </span>
          </span>
          <strong className="line-clamp-2 max-w-full text-xl leading-tight font-semibold tracking-tight wrap-anywhere">
            {primary?.name ?? props.label}
          </strong>
          {primary || cloudReady ? (
            <button
              type="button"
              data-pac-touch-connect=""
              aria-label={gt`Remote control of ${{ device: primary?.name ?? props.label }}`}
              onPointerDown={() => primary && prepare(primary)}
              onClick={(event) =>
                primary
                  ? control(primary, performance.timeOrigin + event.timeStamp)
                  : props.onCloud()
              }
            >
              {primary ? gt`Control computer` : gt`Open desktop`}
              <ArrowUpRightIcon aria-hidden size={17} />
            </button>
          ) : (
            <span className="text-sm font-medium opacity-75">
              {!online
                ? status
                : loading || (!desktop.value && !desktop.error)
                  ? gt`Checking…`
                  : desktop.value?.state === "unsupported"
                    ? gt`No remote desktop on this computer`
                    : gt`Desktop unavailable`}
            </span>
          )}
        </div>
        <RemoteArtwork />
      </section>
      <section data-pac-touch-glass="" className="px-4 pb-1.5">
        <button
          type="button"
          className="flex min-h-12 w-full items-center gap-2 text-left"
          onClick={hardware}
        >
          <span className="mr-auto truncate text-base font-semibold">{gt`Devices`}</span>
          {live && devices.length > 0 && (
            <span className="truncate text-xs opacity-75">{gt`${{ count: ready.length }} available for control`}</span>
          )}
          <ChevronRightIcon size={15} className="shrink-0 opacity-70" />
        </button>
        {primary && cloudReady && (
          <div data-pac-touch-device="">
            <MonitorIcon size={19} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{props.label}</span>
              <span className="mt-1 block truncate text-xs opacity-80">
                {gt`Cloud computer`} · {status}
              </span>
            </span>
            <button
              type="button"
              data-pac-touch-connect=""
              onClick={props.onCloud}
            >{gt`Open desktop`}</button>
          </div>
        )}
        {devices
          .filter((device) => device.id !== primary?.id)
          .map((device) => {
            const canOpen = ready.includes(device);
            return (
              <div key={device.id} data-pac-touch-device="">
                <LaptopIcon size={19} />
                <button type="button" onClick={hardware} className="min-w-0 flex-1 text-left">
                  <span className="block truncate text-sm font-semibold">{device.name}</span>
                  <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs opacity-80">
                    <i data-connection={canOpen ? "online" : "offline"} />
                    <span className="truncate">
                      {pacPlatformLabel(device.os) ?? device.os} · {deviceStatus(device)}
                    </span>
                  </span>
                </button>
                {canOpen ? (
                  <button
                    type="button"
                    data-pac-touch-connect=""
                    aria-label={gt`Remote control of ${{ device: device.name }}`}
                    onPointerDown={() => prepare(device)}
                    onClick={(event) => control(device, performance.timeOrigin + event.timeStamp)}
                  >{gt`Remote control`}</button>
                ) : (
                  <ChevronRightIcon aria-hidden size={14} className="opacity-60" />
                )}
              </div>
            );
          })}
        {error ? (
          <button
            type="button"
            className="min-h-11 w-full text-left text-xs wrap-anywhere"
            onClick={reload}
          >
            {gt`Could not load devices`} · {gt`Try again`}
          </button>
        ) : !devices.length ? (
          <p role="status" className="pb-3 text-sm opacity-75">
            {!online ? status : loading ? gt`Checking…` : gt`No other computers connected`}
          </p>
        ) : null}
      </section>
      <div data-pac-device-widgets="">
        <section data-pac-touch-glass="" data-pac-device-metrics="">
          <button
            type="button"
            className="flex min-h-11 w-full items-center justify-between gap-2 text-left"
            onClick={props.onSystem}
          >
            <span className="truncate text-sm font-semibold">{gt`Device status`}</span>
            <ChevronRightIcon size={15} className="shrink-0 opacity-70" />
          </button>
          <HomeMeters info={props.info} onOpen={props.onSystem} />
        </section>
        <button
          type="button"
          data-pac-touch-glass=""
          data-pac-network-widget=""
          className="flex min-w-0 flex-col items-start text-left"
          onClick={props.onNetwork}
        >
          <span className="flex min-h-11 w-full items-center gap-1.5 text-sm font-semibold">
            <NetworkIcon size={16} />
            <span className="mr-auto truncate">{gt`Network`}</span>
            <ChevronRightIcon size={15} className="shrink-0 opacity-70" />
          </span>
          <span className="mt-2 max-w-full truncate text-xl font-semibold tracking-tight tabular-nums">
            {online && props.readout.latencyMs !== null ? props.readout.latencyMs + " ms" : status}
          </span>
          <span className="mt-2 line-clamp-2 text-xs opacity-80">
            {online ? pathText : status}
            {online && mode
              ? " · " +
                (mode === "gateway"
                  ? gt`Relay only`
                  : mode === "switching"
                    ? gt`Switching…`
                    : gt`Auto`)
              : null}
          </span>
        </button>
      </div>
    </div>
  );
}
