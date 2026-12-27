import type { PacComputer, PacSnapshot } from "@t3tools/pac-bridge";
import { useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronRightIcon,
  CircleUserRoundIcon,
  Clock3Icon,
  LaptopIcon,
  LogOutIcon,
  MonitorIcon,
  MonitorSmartphoneIcon,
  ReceiptTextIcon,
  RotateCwIcon,
  SmartphoneIcon,
  TabletIcon,
} from "lucide-react";
import { useState } from "react";

import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { useNowMinute } from "~/hooks/useNowMinute";
import { usePacConnection } from "../connection/computerActions";
import { connectionFailureSummary } from "../connection/connectionSteps.logic";
import { recoveryLogText } from "../connection/recoveryLogText";
import {
  AccountDeviceRemoval,
  BulkOfflineDeviceRemoval,
  useAccountDeviceLines,
} from "../connection/PacAccountDevices";
import { PAC_APP_IDS } from "../desktop/desktop.logic";
import { DesktopGlyph } from "../desktop/glyphs";
import { PAC_WEBSITE_URL } from "../website";
import { AccountAvatar } from "./AccountAvatar";
import { PhoneCloudIcon, PhoneEntryHeader, PhoneMark } from "./PhoneGate";
import { pacComputerListStatus } from "./chooseComputer.logic";
import { LIST_STATUS, PENDING_DETAIL, PENDING_STATUS } from "./computerLabels";
import { pacBridge } from "./pacAccountStore";
import { accountComputerById, refreshAccountDetails, useAccountDetails } from "./useAccountDetails";

const openSite = (path: string) => void window.desktopBridge?.openExternal(PAC_WEBSITE_URL + path);

function RefreshComputers(props: { readonly busy: boolean; readonly refresh: () => void }) {
  const gt = useGT();
  return (
    <button
      type="button"
      data-pac-entry-circle=""
      aria-label={gt`Refresh`}
      disabled={props.busy}
      onClick={props.refresh}
    >
      <RotateCwIcon
        size={22}
        strokeWidth={1.9}
        className={props.busy ? "motion-safe:animate-spin" : undefined}
        aria-hidden
      />
    </button>
  );
}

function PickerAccount(props: {
  readonly user: PacSnapshot["account"]["user"];
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const { user } = props;
  const avatar = (
    <span data-pac-entry-avatar="">
      <AccountAvatar account={user} className="border-none font-medium text-white" />
    </span>
  );
  return (
    <Menu>
      <MenuTrigger
        render={
          <button type="button" aria-label={user?.email || gt`Account`} className="rounded-full" />
        }
      >
        {avatar}
      </MenuTrigger>
      <MenuPopup data-pac-phone-account-menu="" side="bottom" align="start" sideOffset={12}>
        <div className="flex min-w-0 items-center gap-4 p-4">
          {avatar}
          <div className="min-w-0">
            <strong className="block truncate text-lg">{user?.name || gt`Account`}</strong>
            <span className="block truncate text-sm">{user?.email}</span>
          </div>
        </div>
        <MenuItem onClick={() => openSite("/account")}>
          {gt`Account and subscription`} <CircleUserRoundIcon aria-hidden />
        </MenuItem>
        <MenuItem onClick={() => openSite("/computers")}>
          {gt`Check orders`} <ReceiptTextIcon aria-hidden />
        </MenuItem>
        <MenuItem onClick={props.refresh}>
          {gt`Refresh list`} <RotateCwIcon aria-hidden />
        </MenuItem>
        <MenuSeparator />
        <MenuItem variant="destructive" onClick={() => void pacBridge()?.signOut()}>
          {gt`Sign out`} <LogOutIcon aria-hidden />
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function PhoneDevices(props: {
  readonly snapshot: PacSnapshot;
  readonly error: string | null;
  readonly onBack: () => void;
  readonly refresh: () => void;
  readonly busy: boolean;
}) {
  const gt = useGT();
  const node = props.snapshot.deviceNode;
  const lines = useAccountDeviceLines(node.devices);
  const offline = lines.filter((line) => line.removable && !line.device.online);
  return (
    <main data-pac-phone-entry="devices">
      <div data-pac-entry-content="">
        <PhoneEntryHeader
          onBack={props.onBack}
          title={<h1>{gt`My devices`}</h1>}
          action={<RefreshComputers refresh={props.refresh} busy={props.busy} />}
        />
        <div data-pac-entry-card="this-device">
          <span className="grid size-15 place-items-center rounded-full bg-current/5">
            <SmartphoneIcon aria-hidden size={31} strokeWidth={1.7} />
          </span>
          <div className="grid min-w-0 gap-1.5">
            <strong className="truncate text-xl">{gt`iPhone`}</strong>
            <span className="truncate text-sm">
              {[gt`This device`, props.snapshot.account.user?.name].filter(Boolean).join(" · ")}
            </span>
            <span
              className="text-sm"
              data-pac-entry-status={node.state === "connected" ? "online" : node.state}
            >
              {node.state === "connected"
                ? gt`Online`
                : node.state === "connecting"
                  ? gt`Connecting…`
                  : gt`Not connected`}
            </span>
          </div>
        </div>
        <h2 className="mt-11 mb-3 px-3 text-sm text-pac-muted">{gt`Other devices on this account`}</h2>
        <ul data-pac-entry-card="devices">
          {lines.map((line) => {
            const { device } = line;
            const Icon =
              device.os === "ios"
                ? /ipad/i.test(line.title)
                  ? TabletIcon
                  : SmartphoneIcon
                : /book|laptop/i.test(line.title)
                  ? LaptopIcon
                  : MonitorIcon;
            return (
              <li key={line.key}>
                <Icon aria-hidden size={21} strokeWidth={1.75} />
                <div className="grid min-w-0 flex-1 gap-1">
                  <span className="truncate">{line.title}</span>
                  <span className="text-sm text-pac-muted">{line.description}</span>
                </div>
                {!device.online && line.removable && (
                  <AccountDeviceRemoval line={line}>
                    {(open) => (
                      <button
                        type="button"
                        onClick={open}
                        className="min-h-11 text-sm text-pac-bad-text"
                      >{gt`Remove`}</button>
                    )}
                  </AccountDeviceRemoval>
                )}
              </li>
            );
          })}
          {!lines.length && <li>{gt`No other devices`}</li>}
        </ul>
        {props.error && <p role="alert">{props.error}</p>}
        {offline.length > 0 && (
          <p className="mt-6 mb-7 px-3 text-pac-md leading-6 text-pac-muted">
            {gt`After a device is removed, your cloud computers can no longer reach it over the private network.`}
          </p>
        )}
        <BulkOfflineDeviceRemoval lines={offline}>
          {(open, count) => (
            <button type="button" data-pac-entry-primary="danger" onClick={open}>
              {gt`Remove ${{ count }} offline devices`}
            </button>
          )}
        </BulkOfflineDeviceRemoval>
      </div>
    </main>
  );
}

export function PhoneComputers(props: {
  readonly snapshot: PacSnapshot;
  readonly onConnect: (computer: PacComputer) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [devices, setDevices] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const { details } = useAccountDetails();
  const now = Date.parse(`${useNowMinute()}Z`);
  const attempts = usePacConnection((state) => state.attempts);
  const {
    account,
    computers,
    computersLoaded,
    computersError,
    pendingComputers = [],
  } = props.snapshot;
  const err = computersError
    ? connectionFailureSummary(recoveryLogText(computersError))
    : failed
      ? gt`Could not refresh computers.`
      : null;
  const empty = computersLoaded && !err && computers.length === 0 && pendingComputers.length === 0;
  const refresh = () => {
    const bridge = pacBridge();
    if (refreshing || !bridge) return;
    setFailed(false);
    setRefreshing(true);
    refreshAccountDetails();
    void bridge
      .refreshComputers()
      .catch(() => setFailed(true))
      .finally(() => setRefreshing(false));
  };
  if (devices)
    return (
      <PhoneDevices
        snapshot={props.snapshot}
        error={err}
        onBack={() => setDevices(false)}
        busy={refreshing}
        refresh={refresh}
      />
    );
  return (
    <main data-pac-phone-entry="picker" data-pac-touch-computers="">
      <div data-pac-entry-content="">
        <header className="flex items-start justify-between">
          <PickerAccount user={account.user} refresh={refresh} />
          <RefreshComputers busy={refreshing} refresh={refresh} />
        </header>
        <div data-pac-entry-name="">
          <h1>{gt`Choose a cloud computer`}</h1>
          <p>{[account.user?.name, account.user?.email].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="grid gap-5">
          {computers.map((item, index) => {
            const status = pacComputerListStatus(item, attempts[item.id], now);
            const plan = accountComputerById(details, item.id);
            const ready = item.connectionState === "ready";
            return (
              <button
                key={item.id}
                type="button"
                data-pac-entry-card="computer"
                disabled={!computersLoaded || !ready}
                onClick={() => props.onConnect(item)}
              >
                {index === 0 ? (
                  <DesktopGlyph kind="computer" appId={PAC_APP_IDS.computer} size={61} />
                ) : (
                  <PhoneCloudIcon />
                )}
                <span data-pac-entry-computer="">
                  <strong>{item.label}</strong>
                  <span className="truncate text-sm">
                    {[plan?.regionName, plan?.productName].filter(Boolean).join(" · ") ||
                      (item.connectionMode === "gateway" ? gt`Relay only` : gt`Auto`)}
                  </span>
                  <span data-pac-entry-status={ready ? status : "pending"}>
                    {item.connectionState === "switching"
                      ? gt`Switching…`
                      : ready
                        ? m(LIST_STATUS[status])
                        : gt`Not ready`}
                  </span>
                </span>
                {ready && <ChevronRightIcon aria-hidden size={19} strokeWidth={1.8} />}
                {!ready && (
                  <span data-pac-entry-note="">
                    {item.connectionState === "switching"
                      ? gt`Waiting for the computer to confirm its connection settings…`
                      : gt`Finish setup in PAC App on your computer, then refresh this list.`}
                  </span>
                )}
              </button>
            );
          })}
          {pendingComputers.map((order) => (
            <button
              key={order.id}
              type="button"
              data-pac-entry-card="computer"
              data-pac-picker-pending={order.state}
              onClick={() =>
                openSite("/computers/" + encodeURIComponent(order.id.replace(/^server-/u, "")))
              }
            >
              <PhoneCloudIcon />
              <span data-pac-entry-computer="">
                <strong>{order.label || gt`New computer`}</strong>
                <span data-pac-entry-status="pending">{m(PENDING_STATUS[order.state])}</span>
              </span>
              {order.state === "payment" ? (
                <ArrowUpRightIcon size={21} aria-hidden />
              ) : (
                <Clock3Icon size={21} aria-hidden />
              )}
            </button>
          ))}
          {pendingComputers.length > 0 && (
            <div data-pac-entry-card="orders">
              <Clock3Icon size={22} aria-hidden />
              <p>
                {m(
                  PENDING_DETAIL[
                    pendingComputers.find((item) => item.state === "payment")?.state ??
                      pendingComputers[0]!.state
                  ],
                )}
              </p>
            </div>
          )}
          {!computersLoaded && !err && <p role="status">{gt`Loading your computers…`}</p>}
          {err && (
            <div role="alert" data-pac-entry-card="problem">
              <p>{err}</p>
              <button
                type="button"
                data-pac-entry-primary=""
                onClick={refresh}
                disabled={refreshing}
              >{gt`Try again`}</button>
            </div>
          )}
        </div>
        {empty && (
          <div data-pac-entry-card="empty">
            <PhoneMark />
            <h2>{gt`No cloud computers available`}</h2>
            <p>{gt`Finish setup in PAC App on your computer. If you already have, check which account you’re signed in to.`}</p>
            <button type="button" data-pac-entry-primary="" onClick={refresh} disabled={refreshing}>
              <RotateCwIcon size={20} aria-hidden /> {gt`Refresh list`}
            </button>
          </div>
        )}
        <footer data-pac-entry-footer="">
          {empty ? (
            <button
              type="button"
              data-pac-entry-secondary=""
              onClick={() => void pacBridge()?.signOut()}
            >
              <CircleUserRoundIcon size={20} aria-hidden /> {gt`Switch account`}
            </button>
          ) : pendingComputers.length ? (
            <button type="button" data-pac-entry-primary="" onClick={() => openSite("/computers")}>
              {gt`Check orders`}
            </button>
          ) : (
            <button type="button" data-pac-entry-secondary="" onClick={() => setDevices(true)}>
              <MonitorSmartphoneIcon size={20} aria-hidden /> {gt`My devices`}
            </button>
          )}
        </footer>
      </div>
    </main>
  );
}
