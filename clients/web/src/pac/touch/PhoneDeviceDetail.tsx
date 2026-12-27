import type { PacLinkedDevice } from "@t3tools/pac-contracts";
import { type ReactNode, useState } from "react";
import { useGT } from "gt-react";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  EllipsisIcon,
  LaptopIcon,
  MonitorIcon,
  NetworkIcon,
  MousePointer2Icon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  WifiOffIcon,
} from "lucide-react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Switch } from "~/components/ui/switch";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { usePacSnapshot } from "../account/pacAccountStore";
import {
  type AccountDeviceLine,
  AccountDeviceRemoval,
  useAccountDeviceLines,
} from "../connection/PacAccountDevices";
import { remoteScreenBlocker } from "../connection/remoteScreenAccess";
import { pacPlatformLabel } from "../workspace/computers.logic";
import "./phoneDeviceDetail.css";

export function usePhoneDeviceControlStatus() {
  const gt = useGT();
  return (device: PacLinkedDevice) => {
    if (!device.online) return gt`Offline`;
    switch (remoteScreenBlocker(device, null)) {
      case "permissions":
        return gt`Permission required`;
      case "unsupported":
        return gt`Unsupported`;
      case "desktop-unavailable":
        return gt`Desktop unavailable`;
      case "control-off":
      case "screen-off":
        return gt`Remote control off`;
      case "not-set-up":
        return gt`Not ready`;
      case null:
        return gt`Online`;
      default:
        return gt`Unavailable`;
    }
  };
}

export function PhoneDeviceDetail(props: {
  readonly device: Pick<PacLinkedDevice, "id" | "name"> & {
    readonly os: string;
    readonly online: boolean | null;
    readonly controlEnabled: boolean | null;
  };
  readonly settings?: {
    readonly accountLine: AccountDeviceLine | null;
    readonly advanced: ReactNode;
    readonly expanded: boolean;
    readonly removal?: ReactNode;
  };
  readonly ready: boolean;
  readonly status: string;
  readonly onReload: () => void;
  readonly onPrepare?: () => void;
  readonly onOpen: (clickedAt: number) => void;
  readonly onBack?: () => void;
  readonly onManage?: () => void;
}) {
  const gt = useGT();
  const { device, ready, status, settings } = props;
  const [expanded, setExpanded] = useState(settings?.expanded ?? false);
  const showPermission = device.online === true && device.controlEnabled !== null;
  const snapshot = usePacSnapshot();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  // A display name is not unique. Never offer another registration's address or removal.
  const lines = useAccountDeviceLines(snapshot?.deviceNode.devices ?? []);
  const matches = lines.filter((item) => item.device.deviceId === device.id);
  const line = settings ? settings.accountLine : matches.length === 1 ? matches[0] : null;
  const address = line?.device.address;
  const Icon = /book|laptop|notebook/i.test(device.name) ? LaptopIcon : MonitorIcon;
  const localControl = gt`Allow this cloud computer to control the device`;
  return (
    <div data-phone-device-detail="">
      {!settings && (
        <header>
          <button
            type="button"
            data-pac-phone-circle=""
            onClick={props.onBack}
            aria-label={gt`Back`}
          >
            <ChevronLeftIcon size={22} aria-hidden />
          </button>
          <h1>{gt`Device control`}</h1>
          <Menu>
            <MenuTrigger
              render={<button type="button" data-pac-phone-circle="" aria-label={gt`More`} />}
            >
              <EllipsisIcon size={22} aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={props.onReload}>
                <RefreshCwIcon aria-hidden />
                {gt`Refresh`}
              </MenuItem>
              <MenuItem onClick={props.onManage}>
                <SlidersHorizontalIcon aria-hidden />
                {gt`Advanced options`}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </header>
      )}
      <div data-phone-device-title="" data-online={device.online}>
        <Icon size={80} strokeWidth={1.55} aria-hidden />
        <h2>{device.name}</h2>
        <p>
          {device.online === false && line && !line.device.online
            ? (line.status ?? status)
            : [status, pacPlatformLabel(device.os) ?? device.os].filter(Boolean).join(" · ")}
        </p>
      </div>
      <div data-phone-device-group="">
        <div>
          <NetworkIcon size={21} aria-hidden />
          <span>{gt`Private network IP`}</span>
          <span className="select-text">{address || gt`Unavailable`}</span>
        </div>
        <button
          type="button"
          disabled={!address}
          onClick={() => address && copyToClipboard(address)}
        >
          {isCopied ? <CheckIcon size={21} aria-hidden /> : <CopyIcon size={21} aria-hidden />}
          <span>{isCopied ? gt`Copied` : gt`Copy IP`}</span>
        </button>
        <button
          type="button"
          data-device-options=""
          aria-expanded={settings ? expanded : undefined}
          onClick={settings ? () => setExpanded(!expanded) : props.onManage}
        >
          <SlidersHorizontalIcon size={21} aria-hidden />
          <span>{gt`Advanced options`}</span>
          <ChevronRightIcon size={17} aria-hidden />
        </button>
      </div>
      {settings && expanded && <div data-phone-device-advanced="">{settings.advanced}</div>}
      {(showPermission || device.online === false) && (
        <div data-phone-device-group="">
          {showPermission ? (
            <div>
              <MousePointer2Icon size={21} aria-hidden />
              <span>{localControl}</span>
              {/* The linked device publishes this permission. Only it can grant or revoke it. */}
              <Switch
                aria-label={localControl}
                checked={device.controlEnabled === true}
                disabled
                size="pac"
              />
            </div>
          ) : (
            <div>
              <WifiOffIcon size={21} aria-hidden />
              <p>{gt`The cloud computer can’t reach this device. Try again when it’s online.`}</p>
            </div>
          )}
        </div>
      )}
      {showPermission && (
        <p data-device-note="">{gt`Change this setting in PAC on the device itself.`}</p>
      )}
      {settings?.removal ??
        (line?.removable && (device.online !== true || line.device.headless === true) && (
          <AccountDeviceRemoval line={line}>
            {(open) => (
              <button
                type="button"
                data-phone-device-remove=""
                onClick={open}
              >{gt`Remove this device`}</button>
            )}
          </AccountDeviceRemoval>
        ))}
      <button
        type="button"
        data-phone-device-open=""
        disabled={!ready}
        onPointerDown={() => {
          if (ready) props.onPrepare?.();
        }}
        onClick={(event) => {
          if (ready) props.onOpen(event.timeStamp);
        }}
      >
        {(ready || device.online === false) && <MonitorIcon size={21} aria-hidden />}
        {ready ? gt`Remote control` : device.online === false ? gt`Device offline` : status}
      </button>
    </div>
  );
}
