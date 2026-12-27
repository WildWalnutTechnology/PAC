import { useNavigate } from "@tanstack/react-router";
import type { PacLinkedDevice } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  LaptopIcon,
  MonitorIcon,
  NetworkIcon,
  PlusIcon,
  RefreshCwIcon,
  ServerIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { ensureLocalApi } from "~/localApi";
import { switchPacComputer } from "../connection/computerActions";
import { remoteScreenBlocker } from "../connection/remoteScreenAccess";
import { DesktopGlyph } from "../desktop/glyphs";
import { pacPagePath } from "../pages.logic";
import { PhoneDeviceDetail, usePhoneDeviceControlStatus } from "../touch/PhoneDeviceDetail";
import { usePacComputer } from "../usePacApi";
import { PAC_WEBSITE_URL } from "../website";
import { useCloudReachStatus } from "./DeviceNetworkBlocks";
import type { UnifiedOtherDevice } from "./hardwareDevices.logic";
import { SettingsGroup, SettingsLink, SettingsTile } from "./PhoneSettingsRows";
import { useCloudComputerChoices } from "./useBridgeComputer";
import "./phoneHardware.css";

/** The desktop board's explicit choices. Merely scrolling this list never switches computers. */
function CloudChoices() {
  const gt = useGT();
  const navigate = useNavigate();
  const { computer, computers } = usePacComputer();
  const choices =
    useCloudComputerChoices(computers) ??
    computers.map((item) => ({
      ...item,
      id: item.environmentId,
      enabled: true,
      choose: () => switchPacComputer(item),
    }));
  return (
    <SettingsGroup title={gt`Cloud computers`}>
      {choices.map((cloud) => {
        const current = computer !== null && cloud.environmentId === computer.environmentId;
        return (
          <button
            type="button"
            key={cloud.id}
            data-phone-setting-row=""
            data-icon=""
            data-hardware-computer=""
            disabled={!cloud.enabled}
            aria-pressed={current}
            onClick={() => {
              if (current && cloud.status === "online") {
                void navigate({ to: pacPagePath("settings", "my-pac") });
              } else {
                cloud.choose();
              }
            }}
          >
            <DesktopGlyph kind="computer" appId="pac.computer" size={41} />
            <span>
              {cloud.label}
              <small>
                {cloud.status === "online"
                  ? gt`Online`
                  : cloud.status === "connecting"
                    ? gt`Connecting…`
                    : gt`Offline`}
              </small>
            </span>
            {current && <CheckIcon size={20} aria-hidden />}
          </button>
        );
      })}
      <button
        type="button"
        data-phone-setting-row=""
        data-icon=""
        onClick={() => void ensureLocalApi().shell.openExternal(PAC_WEBSITE_URL + "/computers/new")}
      >
        <SettingsTile icon={PlusIcon} tone="blue" />
        {gt`Add cloud computer`}
      </button>
    </SettingsGroup>
  );
}

function devicePlatform(item: UnifiedOtherDevice) {
  return item.kind === "hardware"
    ? item.card.os
    : item.kind === "linked"
      ? item.device.os
      : (item.accountLine.device.os ?? "");
}

function useDeviceStatus(item: UnifiedOtherDevice, computerName: string | null) {
  const gt = useGT();
  const reach = useCloudReachStatus(item.reach, computerName);
  if (item.reach === "offline" || (item.accountLine?.device.online === false && !item.online))
    return gt`Offline`;
  if (reach) return reach.label;
  if (item.kind === "hardware" && item.card.status === "paused") return gt`Paused`;
  return item.online ? gt`Online` : gt`Offline`;
}

function DeviceRow(props: {
  readonly item: UnifiedOtherDevice;
  readonly computerName: string | null;
}) {
  const { item } = props;
  const navigate = useNavigate();
  const status = useDeviceStatus(item, props.computerName);
  const os = devicePlatform(item);
  const icon = /book|laptop|notebook/i.test(item.title)
    ? LaptopIcon
    : os === "linux"
      ? ServerIcon
      : MonitorIcon;
  const key = encodeURIComponent(item.key);
  return (
    <button
      type="button"
      data-phone-setting-row=""
      data-icon=""
      data-phone-hardware-key={key}
      onClick={() => void navigate({ to: pacPagePath("settings", "hardware/device/" + key) })}
    >
      <SettingsTile icon={icon} tone={item.online ? "blue" : "gray"} />
      <span>{item.title}</span>
      <span data-phone-setting-value="">{status}</span>
      <ChevronRightIcon size={16} aria-hidden />
    </button>
  );
}

export function PhoneHardwareList(props: {
  readonly computerName: string | null;
  readonly items: ReadonlyArray<UnifiedOtherDevice>;
  readonly actions: ReactNode;
  readonly simulator: ReactNode;
  readonly notice: ReactNode;
  readonly empty: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <div data-phone-hardware="">
      <CloudChoices />
      <SettingsGroup title={gt`My devices`}>
        {props.items.map((item) => (
          <DeviceRow key={item.key} item={item} computerName={props.computerName} />
        ))}
        {props.simulator}
        {props.empty && (
          <p className="p-4 text-base text-muted-foreground">{gt`No linked devices`}</p>
        )}
        <div data-hardware-actions="">{props.actions}</div>
      </SettingsGroup>
      {props.notice}
      <SettingsGroup>
        <SettingsLink
          label={gt`My cloud computer`}
          value={props.computerName}
          onClick={() => void navigate({ to: pacPagePath("settings", "my-pac") })}
          icon={<DesktopGlyph kind="computer" appId="pac.computer" size={30} />}
        />
        <SettingsLink
          label={gt`Network management`}
          onClick={() => void navigate({ to: pacPagePath("settings", "network") })}
          icon={<SettingsTile icon={NetworkIcon} tone="blue" />}
        />
      </SettingsGroup>
    </div>
  );
}

export function PhoneHardwareDevice(props: {
  readonly item: UnifiedOtherDevice;
  readonly linked: PacLinkedDevice | null;
  readonly computerName: string | null;
  readonly advanced: ReactNode;
  readonly expanded: boolean;
  readonly actions: ReactNode;
  readonly removal: ReactNode;
  readonly reload: () => void;
  readonly open: (event: { readonly timeStamp: number }) => void;
}) {
  const gt = useGT();
  const { item, linked } = props;
  const status = useDeviceStatus(item, props.computerName);
  const controlStatus = usePhoneDeviceControlStatus();
  const ready = linked !== null && remoteScreenBlocker(linked, null) === null;
  const online =
    linked?.online ??
    (item.reach === "offline" ||
    item.accountLine?.device.online === false ||
    (item.kind === "hardware" && item.card.status === "offline")
      ? false
      : null);
  const advanced = (
    <>
      <div data-hardware-manage="">
        <button type="button" onClick={props.reload}>
          <RefreshCwIcon size={19} aria-hidden />
          {gt`Refresh`}
        </button>
        {linked?.online && !ready && (
          <button type="button" onClick={props.open}>{gt`Show details`}</button>
        )}
        {props.actions}
      </div>
      {props.advanced}
    </>
  );
  return (
    <PhoneDeviceDetail
      device={{
        id: linked?.id ?? item.key,
        name: item.title,
        os: devicePlatform(item),
        online,
        controlEnabled: linked?.controlEnabled ?? null,
      }}
      ready={ready}
      status={linked ? controlStatus(linked) : status}
      settings={{
        advanced,
        expanded: props.expanded,
        accountLine: item.accountLine,
        removal: props.removal,
      }}
      onReload={props.reload}
      onOpen={(timeStamp) => props.open({ timeStamp })}
    />
  );
}
