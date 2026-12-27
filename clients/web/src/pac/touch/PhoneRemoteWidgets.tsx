import { isScreenTargetId, type PacRemoteWindowAction } from "@t3tools/pac-contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArrowLeftRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EyeIcon,
  FolderSyncIcon,
  LaptopIcon,
  MonitorIcon,
  MonitorPlayIcon,
  RefreshCwIcon,
  TerminalIcon,
} from "lucide-react";
import { useState } from "react";

import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "~/components/ui/menu";
import { remoteScreenBlocker } from "../connection/remoteScreenAccess";
import { PAC_APP_IDS } from "../desktop/desktop.logic";
import { DesktopGlyph } from "../desktop/glyphs";
import { pacPagePath } from "../pages.logic";
import { useOpenRemoteScreen } from "../remote/openRemoteScreen";
import { useTerminalAccess } from "../remote/RemoteTerminal";
import { latencyLabel } from "../shell/accountMenu.logic";
import { linkedDeviceByTarget } from "../workspace/remoteControlTargets.logic";
import { PhoneComputerSwitch } from "./PhoneAccount";
import type { PhoneApps } from "./PhoneApps";
import { usePhoneDeviceControlStatus } from "./PhoneDeviceDetail";
import type { PhoneHomeProps } from "./PhoneWidgets";
import { useCloudDesktop, useRemoteDevices } from "./useRemoteDevices";
import "./phoneRemoteWidgets.css";

interface WidgetProps {
  readonly home: PhoneHomeProps;
  readonly visible: boolean;
}

export function CloudToolsWidget({
  home,
  apps,
  visible,
}: WidgetProps & { readonly apps: PhoneApps }) {
  const gt = useGT();
  const { tone, latencyMs, path } = home.readout;
  const online = tone === "online";
  const { cloudReady, desktop } = useCloudDesktop(visible && online ? home.api : null);
  const status = !online
    ? tone === "connecting"
      ? gt`Connecting…`
      : gt`Offline`
    : path === "direct"
      ? gt({ context: "connection path, peer to peer" })`Direct`
      : path === "relay"
        ? gt({ context: "connection path through a relay server" })`Relay`
        : gt`Connected`;
  const computer = apps.byId.get(PAC_APP_IDS.computer);
  const actions = [
    computer,
    apps.byId.get(PAC_APP_IDS.browser),
    apps.byId.get(PAC_APP_IDS.terminal),
    apps.byId.get("files"),
  ];
  return (
    <section data-today-tools="cloud" aria-label={gt`Cloud computer`}>
      <header>
        <button
          type="button"
          data-tools-machine=""
          onClick={home.onSystem}
          aria-label={gt`Work computer`}
        >
          <DesktopGlyph phone kind="system" appId={PAC_APP_IDS.system} size={36} />
          <strong>{home.name}</strong>
        </button>
        <PhoneComputerSwitch>
          <ArrowLeftRightIcon size={18} aria-hidden />
          <span className="sr-only">{gt`Switch cloud computer`}</span>
        </PhoneComputerSwitch>
        <button
          type="button"
          data-tools-path=""
          onClick={home.onNetwork}
          aria-label={gt`Network management`}
        >
          <i data-online={online} />
          <span>
            {status}
            {online && latencyMs !== null && " · " + latencyLabel(latencyMs)}
          </span>
          <ChevronRightIcon size={15} aria-hidden />
        </button>
      </header>
      <div data-tools-actions="">
        {actions.map(
          (app) =>
            app && (
              <button
                type="button"
                key={app.id}
                data-today-action={app.id}
                disabled={!visible || !online || !home.api || (app === computer && !cloudReady)}
                onClick={app === computer ? home.onCloud : app.launch}
              >
                {app.icon(46)}
                <span>{app.title}</span>
              </button>
            ),
        )}
      </div>
      {online && (desktop.error || desktop.value?.state === "unsupported") && (
        <button type="button" data-tools-retry="" onClick={() => void desktop.reload()}>
          {desktop.error ? gt`Try again` : gt`No remote desktop on this computer`}
          <RefreshCwIcon size={15} aria-hidden />
        </button>
      )}
    </section>
  );
}

export function RemoteDevicesWidget({
  home,
  visible,
  openDevices,
  title,
}: WidgetProps & { readonly openDevices: () => void; readonly title: string }) {
  const gt = useGT();
  const router = useRouter();
  const online = home.readout.tone === "online";
  const links = useRemoteDevices(visible && online ? home.api : null);
  const devices = links.devices.filter(
    (entry) =>
      isScreenTargetId(entry.id) && linkedDeviceByTarget(links.devices, entry.id) === entry,
  );
  // A recheck can temporarily clear or reorder the list. Keep the chosen ID even
  // through an empty result so a later click can never target a replacement.
  const [id, setId] = useState<string | null>(null);
  if (id === null && links.live) {
    const first =
      devices.find((entry) => entry.screen !== null && !remoteScreenBlocker(entry, null)) ??
      devices.find((entry) => !entry.blocker) ??
      devices[0];
    if (first) setId(first.id);
  }
  const { live, canTransfer } = links;
  const open = useOpenRemoteScreen(home.api);
  const controlStatus = usePhoneDeviceControlStatus();
  const device = devices.find((entry) => entry.id === id);
  const terminal = useTerminalAccess({ environmentId: device ? home.environmentId : null, device });
  const valid = live && !!device && !device.blocker;
  const display = valid && device.screen !== null;
  const enabled = {
    control: display && !remoteScreenBlocker(device, null),
    view: display && !remoteScreenBlocker(device, null, "view"),
    files: valid && canTransfer,
    terminal: valid && terminal,
  };
  const status = (entry: (typeof devices)[number]) =>
    entry.screen === null && !entry.blocker ? gt`Desktop unavailable` : controlStatus(entry);
  const actions = [
    ["control", MonitorPlayIcon, gt`Remote control`],
    ["view", EyeIcon, gt`View only`],
    ["files", FolderSyncIcon, gt`Transfer files`],
    ["terminal", TerminalIcon, gt`Remote terminal`],
  ] as const;
  const launch = (action: PacRemoteWindowAction, clickedAt: number) => {
    if (!device || !enabled[action]) return;
    open({
      environmentId: home.environmentId,
      deviceId: device.id,
      slug: device.slug,
      name: device.name,
      action,
      clickedAt,
    });
  };
  const manage = () => void router.navigate({ to: pacPagePath("computers") });
  const empty = online && live && devices.length === 0;
  const placeholder = () => {
    if (!online) return home.readout.tone === "connecting" ? gt`Connecting…` : gt`Offline`;
    if (links.loading || !visible) return gt`Checking…`;
    if (links.error) return gt`Try again`;
    return links.devices.length === 0 && live ? gt`No linked devices` : gt`Unavailable`;
  };
  return (
    <section data-today-tools="devices" aria-label={title}>
      <header>
        <strong>{title}</strong>
        <button type="button" data-tools-manage="" onClick={openDevices}>
          {gt`Device control`}
          <ChevronRightIcon size={16} aria-hidden />
        </button>
      </header>
      {devices.length === 0 ? (
        <button
          type="button"
          data-tools-empty=""
          disabled={links.loading || !visible}
          onClick={links.error ? links.retry : empty ? manage : openDevices}
        >
          <LaptopIcon size={19} aria-hidden />
          <span>{placeholder()}</span>
          {empty && <span data-tools-manage="">{gt`Manage devices`}</span>}
          {links.error ? (
            <RefreshCwIcon size={18} aria-hidden />
          ) : (
            !links.loading && visible && <ChevronRightIcon size={16} aria-hidden />
          )}
        </button>
      ) : (
        <Menu>
          <MenuTrigger data-tools-target="">
            <MonitorIcon size={19} aria-hidden />
            <strong>{device?.name ?? gt`Choose a computer to control`}</strong>
            <ChevronDownIcon size={15} aria-hidden />
            {device && (
              <span data-tools-state="" data-ready={enabled.control}>
                {links.loading ? gt`Checking…` : status(device)}
              </span>
            )}
          </MenuTrigger>
          <MenuPopup align="start" data-today-targets="">
            <MenuRadioGroup value={id} onValueChange={setId}>
              {devices.map((entry) => (
                <MenuRadioItem key={entry.id} value={entry.id}>
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                    <span className="max-w-1/2 text-sm text-muted-foreground">{status(entry)}</span>
                    <MenuRadioItemIndicator />
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuPopup>
        </Menu>
      )}
      <div data-tools-actions="">
        {actions.map(([action, Icon, label]) => (
          <button
            type="button"
            key={action}
            data-today-action={action}
            disabled={!enabled[action]}
            onClick={(event) => launch(action, performance.timeOrigin + event.timeStamp)}
          >
            <span data-tools-icon="">
              <Icon size={23} strokeWidth={1.85} aria-hidden />
            </span>
            <span>{label}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
