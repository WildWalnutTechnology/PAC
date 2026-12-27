import { trackScopedSubmission, trackSubmission } from "../submissionAnalytics";
import { usePacWorkspaceId } from "../workspaceScope";
import {
  localDeviceIdentity,
  findLocalLinkedDevice,
  isMobileConnection,
} from "../workspace/computerLink.logic";
import { isPacPhoneDevice } from "../shell/pacPhone";
import { PhoneHardwareDevice, PhoneHardwareList } from "./PhoneHardware";
import { useMobileBoard } from "./MobileAccess";
import { ConnectionBoard, type BoardDevice } from "./ConnectionBoard";
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { type PacAccountDevice, type PacDeviceInstall } from "@t3tools/pac-bridge";
import { useNavigate } from "@tanstack/react-router";
import {
  CLOUD_SIMULATOR_NAME,
  NODES,
  NODES_V2,
  remoteActionUsesScreen,
  type DeviceDetail,
  type DeviceGrantsOutcome,
  type DeviceGrantsRequest,
  type PacLinkedDevice,
  type PacRemoteWindowAction,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  CpuIcon,
  DownloadIcon,
  LaptopIcon,
  MonitorIcon,
  PlusIcon,
  SearchIcon,
  ServerIcon,
  SmartphoneIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { PacMorphIcon } from "~/pac/PacMorphIcon";
import { PAC_WEBSITE_URL } from "../website";
import { pacPagePath } from "../pages.logic";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Button } from "~/components/ui/button";
import { CommandDialog, CommandDialogPopup } from "~/components/ui/command";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";
import { useEnvironmentScope } from "~/state/session";

import { pacBridge, usePacSnapshot } from "../account/pacAccountStore";
import {
  BulkOfflineDeviceRemoval,
  useAccountDeviceLines,
  type AccountDeviceLine,
} from "../connection/PacAccountDevices";
import { remoteScreenBlocker } from "../connection/remoteScreenAccess";
import { prepareRemoteScreen } from "../connection/remoteScreenDirect";
import { useOpenRemoteScreen } from "../remote/openRemoteScreen";
import { HardwareForwardButton } from "../remote/DevicePortForwards";
import { RemoteUnavailableDialog, type RemoteUnavailableReason } from "../remote/RemoteUnavailable";
import { usePacApi, usePacComputer, usePacResource, type PacResource } from "../usePacApi";
import { usePacComputerLink } from "../workspace/useComputerLink";
import {
  encodeDeviceRemoteTarget,
  linkedRemoteTarget,
  type PacRemotePickerTarget,
} from "../workspace/remoteControlTargets.logic";
import { useRemoteHistory } from "../workspace/remoteHistory";
import { RemoteDeviceMenu, RemoteTargetList } from "../workspace/RemoteTargetList";
import { AssistanceButton } from "../remote/AssistanceButton";
import { DEVICE_RECHECK_MS } from "./recentDeviceRead";
import { deviceLinkStore, useDeviceLinkCheck } from "./useVerifiedDeviceLinks";
import {
  AccountOnlyDeviceCard,
  ComputerTileContent,
  ThisDeviceCard,
  ThisDeviceSignInCard,
  useCloudReachStatus,
} from "./DeviceNetworkBlocks";
import {
  deviceCards,
  ROLE_NOTE_MAX,
  type DeviceCapabilityKey,
  type DeviceCard,
} from "./data.logic";
import {
  buildUnifiedHardwareList,
  linkedScreenDevice,
  type CloudReach,
} from "./hardwareDevices.logic";
import { DeviceJobs } from "./DeviceJobs";
import { DeviceVersionLine } from "./DeviceVersionLine";
import { RemoteComputerUseSetting } from "./RemoteComputerUseSetting";
import { accountDeviceAppManaged } from "./nodeUpdates.logic";
import { useBridgeComputer } from "./useBridgeComputer";
import { mainProcessErrorText } from "../connection/computerSync.logic";
import type { PacSettingsPageProps } from "./index";
import { panelModule, SettingsPanel } from "./panels";
import { CloudSimulatorDetails, CloudSimulatorSetup } from "./CloudSimulatorSetup";
import { useCloudSimulator, type CloudSimulatorModel } from "./useCloudSimulator";
import {
  addDeviceTarget,
  appDownloadUrl,
  controlPlaneOrigin,
  type AddDeviceSystem,
} from "./addDevice.logic";
import {
  CollapsibleSettingsBlock,
  CopyPillButton,
  InfoCallout,
  InlineError,
  PillButton,
  ScopeTag,
  SettingsBlock,
  SettingsLine,
  SettingsNote,
  SettingsPageBody,
  StatusText,
} from "./ui";

const deviceSources = panelModule(() =>
  import("~/components/settings/IntegrationsSettings").then((m) => ({
    default: m.DevicesSettingsPanel,
  })),
);

// Pending and queued requests are acknowledged by ACO before the device applies them.
function deviceRequestAccepted(reply: DeviceGrantsOutcome) {
  return !reply.error && !["partial", "rejected", "declined"].includes(reply.status);
}

/**
 * 设备协同: one unified list of every physical device this cloud computer can connect to —
 * this computer, NODES hardware devices, and other devices on the account's private network.
 */
export default function HardwarePage({ rest, embedded }: PacSettingsPageProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const { computer } = usePacComputer();
  const snapshot = usePacSnapshot();
  const signedIn = snapshot?.account.status === "signed-in";
  const phone = isPacPhoneDevice() && !embedded;
  const desktop = window.__pacFormFactor === undefined && !phone;
  const localNode = signedIn && desktop ? snapshot.deviceNode : null;
  const accountDevices = signedIn ? snapshot.deviceNode.devices : [];
  const accountLines = useAccountDeviceLines(accountDevices);
  const devices = usePacResource<{ devices: DeviceDetail[] }>(NODES.list, {
    reportRefreshErrors: true,
    persist: false,
    reuseMs: DEVICE_RECHECK_MS,
    revalidateOnReuse: true,
  });
  const computerOnline = computer?.status === "online";
  const api = usePacApi();
  const accountPending =
    pacBridge() !== null &&
    (!snapshot ||
      snapshot.account.status === "restoring" ||
      snapshot.account.status === "signing-in");
  const canRead = computerOnline && api !== null;
  const availableDevices = Array.isArray(devices.data?.devices) ? devices.data.devices : undefined;
  const hasList = canRead && !accountPending && !devices.error && availableDevices !== undefined;
  // Keep independently verified account devices available, but never offer stale hardware grants.
  const cards = deviceCards(canRead && !devices.error ? (availableDevices ?? []) : []);
  const check = useDeviceLinkCheck(computerOnline ? api : null);
  const verified = check?.state ?? null;
  const recheckDevice = computerOnline && api ? deviceLinkStore(api).retry : undefined;
  // A verified response already includes the registrations. On a cold visit the
  // lighter read lets a click proceed before the other devices finish their SSH checks.
  const link = usePacComputerLink(
    verified ? null : (computer?.environmentId ?? null),
    DEVICE_RECHECK_MS,
  );
  const registrations = verified ?? link.state;
  const screenDevices = computerOnline && registrations?.available ? registrations.devices : [];
  const unified = buildUnifiedHardwareList({
    registrations: screenDevices,
    localNode,
    hardwareCards: cards,
    accountLines,
    order: embedded ? "board" : "online",
    linkDevices: verified?.available ? verified.devices : null,
  });
  const computerName = computer?.label ?? registrations?.cloudName ?? null;
  const otherAccountLines = unified.others
    .map((item) => item.accountLine)
    .filter((line): line is AccountDeviceLine => line !== null);
  const showSignInCard = desktop && !signedIn && !accountPending && pacBridge() !== null;
  const [adding, setAdding] = useState<"mac" | "emulator" | null>(null);
  const installer = useDeviceInstaller();
  const environmentId = computer?.environmentId ?? null;
  const history = useRemoteHistory(environmentId);
  const [finding, setFinding] = useState(false);
  const canManageSimulator = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const simulator = useCloudSimulator(
    computer && environmentId
      ? {
          id: environmentId,
          name: computer.label,
          api: computerOnline ? api : null,
          canManage: canManageSimulator,
        }
      : null,
  );
  const installedSimulator = simulator.installed ? simulator.target : null;
  const mobile = useMobileBoard({
    api: embedded && computerOnline ? api : null,
    environmentId: embedded ? environmentId : null,
    peers: embedded ? accountDevices : [],
    links: embedded ? screenDevices : [],
  });
  const total = unified.totalCount + Number(installedSimulator !== null) + mobile.cards.length;
  const signedInDevices =
    computerOnline && !embedded ? (
      <PillButton
        tone="ghost"
        className="min-h-8 px-2.5 text-xs"
        onClick={() =>
          void navigate({
            to: pacPagePath("settings", "privacy"),
            hash: "authorised-devices",
            hashScrollIntoView: false,
          })
        }
      >
        {gt`Devices signed in to this computer`}
        <ChevronRightIcon />
      </PillButton>
    ) : null;
  // Cached registrations can populate cards, but cannot confirm an empty list.
  // Report a failed check even if local cards are still visible.
  const linkFailed = check !== null && (verified === null || verified.reason === "no-node");
  // A finished check that names why links are unavailable (relay only, not configured) is still a
  // definite answer: the list is empty and its setup actions apply. Only no answer is a failure.
  const needsLinks = linkFailed || (total === 0 && verified === null);
  const listReady =
    hasList && !needsLinks && (!devices.loading || (devices.refreshing && total > 0));
  const showEmpty = listReady && total === 0 && !showSignInCard;
  const deviceNotice = !listReady ? (
    <DeviceListNotice
      devices={devices}
      online={canRead}
      pending={accountPending || (needsLinks && (check === null || check.retrying))}
      onRetry={() => {
        if (!hasList) devices.reload();
        if (needsLinks && check !== null) recheckDevice?.();
      }}
      partial={total > 0}
    />
  ) : null;
  const computerId = useBridgeComputer()?.id ?? null;
  const localStatus = useCloudReachStatus(unified.localReach, computerName, localNode, computerId);
  const openRemote = useOpenRemoteScreen(registrations?.canPrepareScreen ? api : null);
  const [unavailable, setUnavailable] = useState<{
    readonly device: string;
    readonly reason: RemoteUnavailableReason;
  } | null>(null);
  const self = findLocalLinkedDevice(screenDevices, localDeviceIdentity(localNode));
  /** A card's click: the device's screen, or what is missing for it. */
  const remoteEntry = (
    title: string,
    linked: PacLinkedDevice | null,
    action: PacRemoteWindowAction = "control",
  ) => {
    const reason: RemoteUnavailableReason | null =
      environmentId === null || !computerOnline || !registrations?.available
        ? "computer-offline"
        : linked === null
          ? "missing"
          : remoteScreenBlocker(linked, linked.id === self?.id ? linked.hostname : null, action);
    return (event: { readonly timeStamp: number }) => {
      if (reason === null && linked !== null && environmentId !== null) {
        if (remoteActionUsesScreen(action)) prepareRemoteScreen(computerId, linked.id);
        openRemote({
          environmentId,
          deviceId: linked.id,
          ...(action === "control" ? {} : { action }),
          slug: linked.slug,
          name: linked.name,
          clickedAt: performance.timeOrigin + event.timeStamp,
        });
      } else {
        setUnavailable({ device: title, reason: reason ?? "missing" });
      }
    };
  };
  const remoteActions = (title: string, linked: PacLinkedDevice | null) => {
    if (!linked || !environmentId || linked.id === self?.id) return null;
    const key = encodeDeviceRemoteTarget(environmentId, linked.id);
    return (
      <RemoteDeviceMenu
        key={key}
        device={linked}
        environmentId={environmentId}
        label={title}
        open={(action, event) => remoteEntry(title, linked, action)(event)}
        favorite={history?.favorites.includes(key)}
        onToggle={history ? () => history.toggleFavorite(key) : undefined}
      />
    );
  };
  const quickTargets: PacRemotePickerTarget[] = [];
  if (finding && environmentId) {
    for (const item of unified.others) {
      const linked = linkedScreenDevice(item, accountLines, screenDevices);
      if (!linked || linked.id === self?.id) continue;
      const target = linkedRemoteTarget(
        environmentId,
        linked,
        false,
        item.title,
        registrations?.canPinDeviceFiles,
      );
      if (target) quickTargets.push(target);
    }
  }
  const assistance = <AssistanceButton compact environmentId={environmentId} device={self} />;
  const findDevice = environmentId && unified.others.length > 0 && (
    <PillButton
      className="size-9 px-0 pointer-coarse:size-11"
      aria-label={gt`Find a device`}
      title={gt`Find a device`}
      onClick={() => setFinding(true)}
    >
      <SearchIcon />
    </PillButton>
  );
  const versionLine = (item: (typeof unified.others)[number], linked: PacLinkedDevice | null) => {
    if (linked === null) return undefined;
    return (
      <DeviceVersionLine
        verified={verified}
        onReload={() => {
          if (api) deviceLinkStore(api).reload();
        }}
        slug={linked.slug}
        appManaged={accountDeviceAppManaged(item.accountLine?.device)}
      />
    );
  };
  const forwardAction = (card: DeviceCard) =>
    hasList && environmentId && availableDevices ? (
      <HardwareForwardButton
        key={JSON.stringify([environmentId, card.id])}
        environmentId={environmentId}
        devices={availableDevices}
        deviceId={card.id}
      />
    ) : null;
  const otherDetails = (item: (typeof unified.others)[number], linked: PacLinkedDevice | null) =>
    item.kind === "hardware" ? (
      <DeviceCardView
        card={item.card}
        forwardAction={forwardAction(item.card)}
        accountLine={item.accountLine}
        reach={item.reach}
        computerName={computerName}
        onChanged={devices.reload}
        visual={false}
        footer={versionLine(item, linked)}
      />
    ) : (
      <AccountOnlyDeviceCard
        item={item}
        computerName={computerName}
        footer={versionLine(item, linked)}
      />
    );
  const openAddDevice = () => {
    setAdding("mac");
    void installer.generate();
  };
  const manageSimulator = () => setAdding("emulator");
  const addDevice = (
    <PillButton onClick={openAddDevice}>
      <PlusIcon />
      <T>Add device</T>
    </PillButton>
  );

  if (phone && rest.startsWith("device/")) {
    const [, selected, mode] = rest.split("/");
    // Resolve against the current computer on every render. Never use a display
    // name or a cached copy of a device to choose a control or grant target.
    const matches = unified.others.filter(
      (item) => item.key === selected || encodeURIComponent(item.key) === selected,
    );
    const item = matches.length === 1 ? matches[0] : null;
    const linked =
      item && verified?.available && computerOnline && environmentId
        ? linkedScreenDevice(item, accountLines, verified.devices)
        : null;
    const reload = () => {
      devices.reload();
      recheckDevice?.();
    };
    return (
      <SettingsPageBody title={gt`Device control`} wide hideHeading>
        {deviceNotice}
        {item ? (
          <PhoneHardwareDevice
            key={item.key}
            item={item}
            computerName={computerName}
            linked={linked}
            reload={reload}
            expanded={mode === "advanced"}
            open={remoteEntry(item.title, linked)}
            actions={remoteActions(item.title, linked)}
            advanced={
              <>
                {item.kind === "hardware" && (
                  <DeviceCardView
                    phoneDetails
                    visual={false}
                    card={item.card}
                    forwardAction={forwardAction(item.card)}
                    accountLine={item.accountLine}
                    reach={item.reach}
                    computerName={computerName}
                    onChanged={devices.reload}
                  />
                )}
                {versionLine(item, linked)}
              </>
            }
            removal={
              item.kind === "hardware" ? (
                <HardwareDeviceRemoval
                  card={item.card}
                  accountLine={item.accountLine}
                  onRemoved={devices.reload}
                >
                  {(open) => (
                    <button type="button" data-phone-device-remove="" onClick={open}>
                      {gt`Remove this device`}
                    </button>
                  )}
                </HardwareDeviceRemoval>
              ) : null
            }
          />
        ) : listReady ? (
          <SettingsNote boxed>{gt`Device unavailable`}</SettingsNote>
        ) : null}
        <RemoteUnavailableDialog target={unavailable} onClose={() => setUnavailable(null)} />
      </SettingsPageBody>
    );
  }

  const boardDevices: BoardDevice[] = embedded
    ? [
        ...(localNode
          ? [
              {
                key: "local",
                local: true as const,
                name: localNode.hostname ?? gt`This device`,
                kind: "computer",
                connectionLabel:
                  localNode.state === "connecting"
                    ? gt`Connecting…`
                    : localNode.state === "connected"
                      ? localStatus?.label
                      : undefined,
                connected:
                  localNode.state === "connected" &&
                  (unified.localReach === null ? null : unified.localReach === "reachable"),
                details: {
                  node: localNode,
                  onReconnected: recheckDevice,
                  reach: unified.localReach,
                  computerName,
                  computerId,
                  extraBody: unified.localHardwareCard ? (
                    <DeviceHardwareDetails
                      card={unified.localHardwareCard}
                      onChanged={devices.reload}
                    />
                  ) : undefined,
                },
              },
            ]
          : []),
        ...unified.others.map((item): BoardDevice => {
          const linked = linkedScreenDevice(item, accountLines, screenDevices);
          return {
            key: item.key,
            name: item.title,
            kind:
              item.title +
              " " +
              (item.kind === "hardware"
                ? item.card.os
                : item.kind === "linked"
                  ? item.device.os
                  : (item.accountLine.device.os ?? "")),
            cloudOnly: item.kind === "linked",
            connected: item.reach === null ? null : item.reach === "reachable",
            open: remoteEntry(item.title, linked),
            openLabel: gt`Remote control ${{ device: item.title }}`,
            remoteActions: remoteActions(item.title, linked),
            details: otherDetails(item, linked),
          };
        }),
        ...mobile.cards,
        ...(installedSimulator
          ? [
              {
                key: `emulator:${installedSimulator.id}`,
                name: CLOUD_SIMULATOR_NAME,
                kind: "Android",
                connected: false,
                status: "installed" as const,
                details: (
                  <div className="flex flex-col gap-3">
                    <CloudSimulatorDetails computer={installedSimulator.name} />
                    {installedSimulator.canManage ? (
                      <div>
                        <PillButton onClick={manageSimulator}>{gt`Manage emulator`}</PillButton>
                      </div>
                    ) : null}
                  </div>
                ),
              },
            ]
          : []),
      ]
    : [];
  return (
    <SettingsPageBody
      title={gt`Devices and remote control`}
      tag={<ScopeTag scope="computer" computer={computer} />}
      wide={embedded === true}
      hideHeading={embedded === true}
      actions={
        embedded || phone ? undefined : (
          <>
            {assistance}
            {findDevice}
            {addDevice}
          </>
        )
      }
    >
      {phone ? (
        <PhoneHardwareList
          items={unified.others}
          computerName={computerName}
          notice={deviceNotice}
          empty={showEmpty}
          actions={
            <>
              {assistance}
              {findDevice}
              {addDevice}
              <BulkOfflineDeviceRemoval
                lines={otherAccountLines.filter((line) => !line.device.online)}
              >
                {(open, count) => (
                  <PillButton tone="danger" onClick={open}>
                    {gt`Clean up offline (${{ count }})`}
                  </PillButton>
                )}
              </BulkOfflineDeviceRemoval>
            </>
          }
          simulator={
            installedSimulator && (
              <div data-phone-setting-row="">
                <SmartphoneIcon size={23} aria-hidden />
                <div className="min-w-0 flex-1">
                  <strong>{CLOUD_SIMULATOR_NAME}</strong>
                  <CloudSimulatorDetails computer={installedSimulator.name} />
                </div>
                {installedSimulator.canManage ? (
                  <PillButton onClick={manageSimulator}>{gt`Manage emulator`}</PillButton>
                ) : null}
              </div>
            )
          }
        />
      ) : embedded ? (
        <ConnectionBoard
          devices={boardDevices}
          history={mobile.history}
          historyNotice={mobile.notice}
          addDevice={openAddDevice}
          actions={
            <>
              {assistance}
              {findDevice}
              <BulkOfflineDeviceRemoval lines={otherAccountLines}>
                {(open, count) => (
                  <PillButton tone="danger" onClick={open}>
                    {gt`Clean up offline (${{ count }})`}
                  </PillButton>
                )}
              </BulkOfflineDeviceRemoval>
              {addDevice}
            </>
          }
        >
          {showSignInCard ? <ThisDeviceSignInCard /> : null}
          {deviceNotice}
          {mobile.notice}
          {mobile.unverifiedList}
          {showEmpty &&
          !mobile.notice &&
          !mobile.unverifiedList &&
          !mobile.loading &&
          !mobile.history.length ? (
            <SettingsNote>
              <T>
                No devices connected yet. Add a device to let Agents use its terminal, screen,
                camera or GPU.
              </T>
            </SettingsNote>
          ) : null}
        </ConnectionBoard>
      ) : (
        <SettingsBlock
          title={listReady ? gt`Devices for Agents · ${{ count: total }}` : gt`Devices for Agents`}
          action={
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {listReady &&
              unified.totalCount > 0 &&
              verified?.available &&
              (localNode === null || unified.localReach !== null) &&
              unified.others.every((item) => item.reach !== null) ? (
                <span className="text-xs text-muted-foreground">
                  {gt`${{ count: unified.onlineCount }} online`}
                </span>
              ) : null}
              {signedInDevices}
              <BulkOfflineDeviceRemoval lines={otherAccountLines}>
                {(open, count) => (
                  <PillButton tone="danger" onClick={open}>
                    {gt`Clean up offline (${{ count }})`}
                  </PillButton>
                )}
              </BulkOfflineDeviceRemoval>
            </div>
          }
        >
          <div className="mt-3 flex flex-col gap-2.5">
            {deviceNotice}
            <div className="flex min-w-0 flex-col gap-2.5">
              {localNode !== null ? (
                <ThisDeviceCard
                  node={localNode}
                  onReconnected={recheckDevice}
                  reach={unified.localReach}
                  computerName={computerName}
                  computerId={computerId}
                  visual={false}
                  extraBody={
                    unified.localHardwareCard ? (
                      <DeviceHardwareDetails
                        card={unified.localHardwareCard}
                        onChanged={devices.reload}
                      />
                    ) : undefined
                  }
                />
              ) : showSignInCard ? (
                <ThisDeviceSignInCard />
              ) : null}
              {unified.others.map((item) => {
                const linked = linkedScreenDevice(item, accountLines, screenDevices);
                const remote = (
                  <div className="flex items-center gap-1">
                    <PillButton
                      onClick={remoteEntry(item.title, linked)}
                      aria-label={gt`Remote control ${{ device: item.title }}`}
                    >
                      <MonitorIcon />
                      {gt`Remote control`}
                    </PillButton>
                    {remoteActions(item.title, linked)}
                  </div>
                );
                return item.kind === "hardware" ? (
                  <DeviceCardView
                    key={item.key}
                    card={item.card}
                    forwardAction={forwardAction(item.card)}
                    accountLine={item.accountLine}
                    reach={item.reach}
                    computerName={computerName}
                    onChanged={devices.reload}
                    visual={false}
                    action={remote}
                    footer={versionLine(item, linked)}
                  />
                ) : (
                  <AccountOnlyDeviceCard
                    key={item.key}
                    item={item}
                    computerName={computerName}
                    visual={false}
                    action={remote}
                    footer={versionLine(item, linked)}
                  />
                );
              })}
            </div>

            {installedSimulator ? (
              <div className="flex flex-wrap items-start gap-3.5 rounded-pac-card border border-foreground/10 bg-card px-5 py-4">
                <SmartphoneIcon className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
                <div className="flex min-w-[min(100%,12rem)] flex-1 flex-col gap-1">
                  <span className="text-sm font-semibold text-foreground">
                    {CLOUD_SIMULATOR_NAME}
                  </span>
                  <CloudSimulatorDetails computer={installedSimulator.name} />
                </div>
                {installedSimulator.canManage ? (
                  <PillButton onClick={manageSimulator}>{gt`Manage emulator`}</PillButton>
                ) : null}
              </div>
            ) : null}
            {showEmpty ? (
              <div className="rounded-pac-card border border-dashed border-foreground/12 px-5 py-7 text-center text-sm text-muted-foreground">
                <T>
                  No devices connected yet. Add a device to let Agents use its terminal, screen,
                  camera or GPU.
                </T>
              </div>
            ) : null}
          </div>
        </SettingsBlock>
      )}

      {phone && signedInDevices}
      {!embedded && listReady ? (
        <SettingsNote>
          <T>Install PAC App on another device and sign in with the same account to see it here.</T>
        </SettingsNote>
      ) : null}

      {computerOnline && !embedded ? (
        <>
          <SettingsBlock id="agent-access" title={gt`Agent access`}>
            <RemoteComputerUseSetting
              devices={listReady && verified && !check?.retrying ? screenDevices : null}
            />
          </SettingsBlock>
          <CollapsibleSettingsBlock
            title={gt`Simulators & device sources`}
            description={gt`Local mobile simulators, device hubs and test device sources for Agents.`}
            forceOpen={rest === "devices"}
          >
            <SettingsPanel panel={deviceSources} />
          </CollapsibleSettingsBlock>
        </>
      ) : null}

      {finding && environmentId && (
        <CommandDialog open onOpenChange={setFinding}>
          <CommandDialogPopup
            data-pac-task-dialog=""
            aria-label={gt`Find a device`}
            className="overflow-hidden"
          >
            <RemoteTargetList
              key={environmentId}
              devicesOnly
              environmentId={environmentId}
              targets={quickTargets}
              onClose={() => setFinding(false)}
              onSelect={(target, event) => {
                if (target.kind !== "device") return;
                remoteEntry(target.label, target.device)(event);
              }}
            />
          </CommandDialogPopup>
        </CommandDialog>
      )}
      <AddDeviceDialog
        open={adding !== null}
        onOpenChange={(open) => {
          if (!open) setAdding(null);
        }}
        devices={accountDevices}
        installer={installer}
        simulator={simulator}
        initialChoice={adding ?? "mac"}
      />
      <RemoteUnavailableDialog target={unavailable} onClose={() => setUnavailable(null)} />
    </SettingsPageBody>
  );
}

function DeviceListNotice(props: {
  readonly devices: PacResource<{ devices: DeviceDetail[] }>;
  readonly online: boolean;
  readonly pending: boolean;
  readonly onRetry: () => void;
  readonly partial: boolean;
}) {
  const gt = useGT();
  const { devices } = props;
  if (!props.online) {
    return (
      <InfoCallout>
        <T>Connect this computer to see the full device list and manage access.</T>
      </InfoCallout>
    );
  }
  if (devices.loading || (props.pending && !devices.error)) {
    return (
      <div
        role="status"
        data-pac-preload-motion={props.partial ? "" : undefined}
        className="flex items-center gap-2 py-2 text-sm text-muted-foreground"
      >
        <Spinner size="sm" />
        {devices.refreshing ? gt`Refreshing devices…` : gt`Loading devices…`}
      </div>
    );
  }
  return (
    <InfoCallout action={<PillButton onClick={props.onRetry}>{gt`Retry`}</PillButton>}>
      <p role="alert">
        {props.partial
          ? gt`Some devices may be missing. We couldn't load the full list.`
          : gt`Couldn't load devices for this computer.`}
      </p>
      {devices.error ? (
        <details className="mt-1 text-xs wrap-anywhere">
          <summary className="cursor-pointer">{gt`Technical details`}</summary>
          <p className="mt-1 select-text">{devices.error.message}</p>
        </details>
      ) : null}
    </InfoCallout>
  );
}

function useCapabilityLabels(): Record<DeviceCapabilityKey, string> {
  const gt = useGT();
  return {
    gpu: gt`GPU`,
    exec: gt`Terminal`,
    files: gt({ context: "device capability" })`Files`,
    screen: gt`Screen and keyboard`,
    camera: gt`Camera`,
    mic: gt`Microphone`,
    clipboard: gt`Clipboard`,
    forward: gt`Port forwarding`,
  };
}

function DeviceIcon(props: { readonly os: string }) {
  const Icon = props.os === "darwin" ? LaptopIcon : props.os === "linux" ? ServerIcon : MonitorIcon;
  return (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-foreground/10 bg-secondary/60">
      <Icon className="size-4 text-foreground/80" />
    </span>
  );
}

function DeviceCardView(props: {
  readonly card: DeviceCard;
  readonly forwardAction: ReactNode;
  readonly accountLine: AccountDeviceLine | null;
  readonly reach: CloudReach | null;
  readonly computerName: string | null;
  readonly onChanged: () => void;
  readonly visual: boolean;
  readonly phoneDetails?: boolean;
  /** Next to the device's name (remote control). */
  readonly action?: ReactNode;
  /** Under the device's row, always shown (its version). */
  readonly footer?: ReactNode;
}) {
  const gt = useGT();
  const api = usePacApi();
  const { card, accountLine } = props;
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const offline = card.status === "offline";

  const reachStatus = useCloudReachStatus(props.reach, props.computerName);
  // The cloud computer reaches it even though the device service has not caught up yet.
  const cardStatus =
    props.reach === "reachable" && card.status === "offline" ? "available" : card.status;
  const statusLabel =
    reachStatus?.label ??
    {
      available: gt`Online`,
      busy: gt`In use`,
      paused: gt`Paused`,
      offline: gt`Offline`,
    }[cardStatus];
  const statusTone = reachStatus?.tone ?? (cardStatus === card.status ? card.tone : "ok");

  const subtitle = card.roleNote
    ? `“${card.roleNote}”`
    : (accountLine?.description ??
      gt`Not described yet. Agents use a device once it says what it is for.`);

  const toggleLending = async (checked: boolean) => {
    if (api === null) return;
    setBusy(true);
    setError(null);
    try {
      const result = await trackSubmission(
        api,
        "device_lending_request",
        () => api.post<DeviceGrantsOutcome>(NODES_V2.pause(card.id), { paused: !checked }),
        deviceRequestAccepted,
      );
      if (result.error) setError(result.error);
      props.onChanged();
    } catch (cause) {
      setError(cause);
    }
    setBusy(false);
  };

  const lendingSwitch = (
    <Switch
      size="pac"
      checked={card.lending}
      disabled={api === null || busy || offline}
      onCheckedChange={(checked) => void toggleLending(checked)}
      aria-label={gt`Lend ${{ name: card.name }} to Pac`}
    />
  );
  if (props.phoneDetails) {
    return (
      <>
        <SettingsLine title={gt`Lend ${{ name: card.name }} to Pac`} control={lendingSwitch} />
        <DeviceHardwareDetails card={card} onChanged={props.onChanged} />
        {props.forwardAction}
        <InlineError error={error} />
      </>
    );
  }
  return (
    <div className="rounded-pac-card border border-foreground/10 bg-card">
      {props.visual ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="block w-full rounded-pac-card text-left outline-none hover:bg-foreground/3 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ComputerTileContent
            icon={<MonitorIcon size={44} strokeWidth={1.75} />}
            title={card.name}
            status={<StatusText tone={statusTone}>{statusLabel}</StatusText>}
            accessory={
              <PacMorphIcon name={expanded ? "down" : "right"} className="text-muted-foreground" />
            }
          />
        </button>
      ) : (
        <div className="flex items-center gap-3.5 px-5 py-4">
          <DeviceIcon os={card.os} />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-semibold text-foreground">{card.name}</span>
              <StatusText tone={statusTone}>{statusLabel}</StatusText>
            </div>
            <span className="truncate text-xs text-muted-foreground">{subtitle}</span>
          </div>
          {props.action}
          {accountLine?.device.address ? (
            <CopyPillButton
              compact
              text={accountLine.device.address}
              label={gt`Copy IP`}
              copiedLabel={gt`Copied`}
              ariaLabel={gt`Copy IP for ${{ device: card.name }}`}
            />
          ) : null}
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? gt`Collapse` : gt`Expand`}
            onClick={() => setExpanded((value) => !value)}
            className="flex size-8 pointer-coarse:size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/6 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <PacMorphIcon name={expanded ? "down" : "right"} />
          </button>
          {lendingSwitch}
        </div>
      )}

      {expanded ? (
        <div className="flex flex-col gap-4 border-t border-foreground/6 px-5 py-4">
          {props.visual ? (
            <SettingsLine title={gt`Lend ${{ name: card.name }} to Pac`} control={lendingSwitch} />
          ) : null}
          {props.visual && accountLine?.device.address ? (
            <CopyPillButton
              compact
              text={accountLine.device.address}
              label={gt`Copy IP`}
              copiedLabel={gt`Copied`}
              ariaLabel={gt`Copy IP for ${{ device: card.name }}`}
            />
          ) : null}
          <DeviceHardwareDetails card={card} onChanged={props.onChanged} />
          {props.forwardAction}
          <div className="flex items-center justify-between gap-3 border-t border-foreground/6 pt-3 text-xs text-muted-foreground">
            <span className="min-w-0 truncate">{accountLine?.description ?? ""}</span>
            <HardwareDeviceRemoval
              card={card}
              accountLine={accountLine}
              onRemoved={props.onChanged}
            >
              {(open) => (
                <PillButton
                  tone="danger"
                  onClick={open}
                  aria-label={gt`Remove ${{ device: card.name }}`}
                >
                  <Trash2Icon />
                  <T>Remove device</T>
                </PillButton>
              )}
            </HardwareDeviceRemoval>
          </div>
          <InlineError error={error} />
        </div>
      ) : error ? (
        <div className="border-t border-foreground/6 px-5 py-2.5">
          <InlineError error={error} />
        </div>
      ) : null}

      {props.footer ? (
        <div className="border-t border-foreground/6 px-5">{props.footer}</div>
      ) : null}

      {card.capabilities.some((capability) => capability.key === "gpu" && capability.on) ? (
        <div className="flex items-center gap-2 border-t border-foreground/6 px-5 py-3 text-sm leading-5.5 text-muted-foreground">
          <CpuIcon className="size-3.5 text-success" />
          <T>Tasks that need a GPU go to this device; other tasks leave it alone.</T>
        </div>
      ) : null}
    </div>
  );
}

function DeviceHardwareDetails(props: {
  readonly card: DeviceCard;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const api = usePacApi();
  const labels = useCapabilityLabels();
  const { card } = props;
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [outcome, setOutcome] = useState<DeviceGrantsOutcome["status"] | null>(null);
  const draft = note ?? card.roleNote;
  const offline = card.status === "offline";

  const grants = async (body: DeviceGrantsRequest) => {
    if (!api) return;
    setBusy(true);
    setError(null);
    try {
      const result = await trackSubmission(
        api,
        "device_settings_request",
        () => api.post<DeviceGrantsOutcome>(NODES_V2.grants(card.id), body),
        deviceRequestAccepted,
      );
      setOutcome(result.status);
      if (result.error) setError(result.error);
      props.onChanged();
    } catch (cause) {
      setError(cause);
    }
    setBusy(false);
  };

  return (
    <div className="flex flex-col gap-4">
      <label className="flex flex-col gap-2">
        <span className="text-sm font-semibold text-foreground">
          <T>What this device is for</T>
        </span>
        <div className="rounded-2xl border border-input bg-background p-4 focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring">
          <textarea
            value={draft}
            maxLength={ROLE_NOTE_MAX}
            rows={2}
            onChange={(event) => setNote(event.target.value)}
            placeholder={gt`e.g. Use its RTX 4090 for training and CUDA builds. Never restart it.`}
            className="w-full resize-none bg-transparent text-sm leading-5.5 text-foreground outline-none placeholder:text-muted-foreground/60 dark:placeholder:text-placeholder"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm leading-5.5 text-muted-foreground">
            <span>
              <T>Plain words. Agents read this before every task they send here.</T>
            </span>
            <span className="ml-auto shrink-0 font-mono text-xs tabular-nums">
              {draft.length} / {ROLE_NOTE_MAX}
            </span>
          </div>
        </div>
        {note !== null && note !== card.roleNote ? (
          <div className="flex gap-2">
            <PillButton
              disabled={busy || api === null}
              onClick={() => {
                void grants({ ops: [{ op: "note", text: draft.trim() }] });
                setNote(null);
              }}
            >
              <T>Save</T>
            </PillButton>
            <PillButton tone="ghost" onClick={() => setNote(null)}>
              <T>Cancel</T>
            </PillButton>
          </div>
        ) : null}
      </label>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-semibold text-foreground">
          <T>Agents may use</T>
        </span>
        <div className="flex flex-wrap gap-2">
          {card.capabilities.map((capability) => (
            <button
              key={capability.key}
              type="button"
              aria-pressed={capability.on}
              disabled={busy || api === null || offline}
              onClick={() =>
                void grants({
                  ops: [{ op: capability.on ? "deny" : "allow", cap: capability.key }],
                })
              }
              className={cn(
                "flex min-h-8 pointer-coarse:min-h-11 items-center gap-2 rounded-full px-3 text-pac-sm font-medium leading-4.5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50",
                capability.on
                  ? "bg-pac-action text-pac-ink"
                  : "border border-dashed border-foreground/25 text-muted-foreground hover:text-foreground",
              )}
            >
              <PacMorphIcon name={capability.on ? "check" : "add"} size={14} />
              {labels[capability.key]}
            </button>
          ))}
          {card.capabilities.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              <T>This device has not reported its capabilities yet.</T>
            </span>
          ) : null}
        </div>
      </div>

      <DeviceJobs card={card} />
      {card.active.map((call) => (
        <div key={call.callId} className="flex items-center gap-2 text-xs text-muted-foreground">
          <StatusText tone="warn">
            {gt`In use: ${{ cap: call.cap }} for ${{ who: call.botId ? gt`a Bot` : gt`a session` }}`}
          </StatusText>
          <PillButton
            tone="ghost"
            className="px-3"
            onClick={() =>
              api &&
              void api
                .post(NODES_V2.cancelCall(call.callId), {})
                .then(props.onChanged, (cause: unknown) => setError(cause))
            }
          >
            <T>Stop</T>
          </PillButton>
        </div>
      ))}

      {outcome === "pending" || card.waitingForDevice > 0 ? (
        <p className="text-sm leading-5.5 text-warning">
          <T>
            Waiting for confirmation on the device itself. Narrowing applies at once; widening needs
            a yes there.
          </T>
        </p>
      ) : outcome === "queued" ? (
        <p className="text-sm leading-5.5 text-muted-foreground">
          <T>The device is offline; the change applies when it is back.</T>
        </p>
      ) : null}

      {card.outdated ? (
        <p className="text-sm leading-5.5 text-warning">
          <T>Pac on this device is out of date; update it to offer every capability.</T>
        </p>
      ) : null}

      <InlineError error={error} />
    </div>
  );
}

/**
 * Removes a device from this cloud computer: its channel key is revoked and running calls stop.
 * An offline device that is also on the account's private network leaves that network too.
 */
function HardwareDeviceRemoval(props: {
  readonly card: DeviceCard;
  readonly accountLine: AccountDeviceLine | null;
  readonly onRemoved: () => void;
  readonly children: (open: () => void) => ReactNode;
}) {
  const gt = useGT();
  const api = usePacApi();
  const { card, accountLine } = props;
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accountNodeId = accountLine?.removable ? accountLine.device.nodeId : null;

  const remove = async () => {
    if (api === null) return;
    setRemoving(true);
    setError(null);
    try {
      await trackSubmission(api, "device_remove", async () => {
        await api.delete(NODES.remove(card.id));
        if (accountNodeId !== null) await pacBridge()?.removeAccountDevice(accountNodeId);
      });
      setOpen(false);
      props.onRemoved();
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message ? cause.message : gt`Couldn't remove this device.`,
      );
    }
    setRemoving(false);
  };

  return (
    <>
      {props.children(() => {
        setError(null);
        setOpen(true);
      })}
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!removing) setOpen(next);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Remove ${{ device: card.name }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {error ??
                gt`${{ device: card.name }} is removed from this cloud computer: Agents can no longer use it, and anything running on it now stops. To bring it back, sign in to PAC on it again, or for a Linux server run a new install command there.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose disabled={removing} render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={removing || api === null}
              onClick={() => void remove()}
            >
              {removing ? <Spinner size="sm" /> : null}
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

interface DeviceInstaller {
  readonly install: PacDeviceInstall | null;
  readonly busy: boolean;
  readonly error: string | null;
  /** Asks the account for a fresh one-time command. */
  readonly generate: () => Promise<void>;
}

/** The one-time install command, made by the click that opens the dialog and on request. */
export function useDeviceInstaller(): DeviceInstaller {
  const environmentId = usePacWorkspaceId();
  const gt = useGT();
  const [install, setInstall] = useState<PacDeviceInstall | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generate = async () => {
    const bridge = pacBridge();
    if (bridge === null) return;
    setBusy(true);
    setError(null);
    try {
      setInstall(
        await trackScopedSubmission(environmentId, "device_install_command", () =>
          bridge.createDeviceInstall(),
        ),
      );
    } catch (cause) {
      setInstall(null);
      setError(mainProcessErrorText(cause) ?? gt`Couldn't make an install command.`);
    }
    setBusy(false);
  };
  return { install, busy, error, generate };
}

/**
 * 添加设备: a Mac, a Windows PC or a Linux desktop gets the PAC App; a Linux server joins with
 * one command. An Android emulator can be installed on the selected cloud computer.
 */
export function AddDeviceDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly devices: ReadonlyArray<PacAccountDevice>;
  readonly installer: DeviceInstaller;
  readonly simulator: CloudSimulatorModel;
  readonly initialChoice?: "mac" | "emulator";
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup data-pac-task-dialog="" className="max-w-xl">
        {props.open ? (
          <AddDeviceBody
            devices={props.devices}
            installer={props.installer}
            simulator={props.simulator}
            initialChoice={props.initialChoice ?? "mac"}
          />
        ) : null}
        <DialogFooter>
          <DialogClose render={<Button />}>
            <T>Done</T>
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function InstallStep(props: {
  readonly index: number;
  readonly title: string;
  readonly done?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <li className="flex gap-3">
      <span
        className={cn(
          "mt-0.5 flex size-5.5 shrink-0 items-center justify-center rounded-full text-xs font-medium tabular-nums",
          props.done
            ? "bg-success/15 text-success"
            : "border border-foreground/16 text-muted-foreground",
        )}
      >
        {props.done ? <CheckIcon className="size-3.5" /> : props.index}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p className="text-sm font-medium leading-6 text-foreground">{props.title}</p>
        {props.children}
      </div>
    </li>
  );
}

function serverInstallCommand(base: string, systemService: boolean): string {
  return systemService ? base.replace(/\|\s*sh\s+-s\s+--\s+/u, "| sudo sh -s -- --system ") : base;
}

type DeviceChoice = AddDeviceSystem | "emulator";

function AddDeviceBody(props: {
  readonly devices: ReadonlyArray<PacAccountDevice>;
  readonly installer: DeviceInstaller;
  readonly simulator: CloudSimulatorModel;
  readonly initialChoice: "mac" | "emulator";
}) {
  const gt = useGT();
  const bridge = pacBridge();
  const { install } = props.installer;
  const [system, setSystem] = useState<DeviceChoice>(props.initialChoice);
  const [linux, setLinux] = useState<"desktop" | "server">("desktop");
  // The devices that were here when the dialog opened: one that is not among them is the new one.
  const [known] = useState(() => new Set(props.devices.map((device) => device.hostname)));
  const arrived =
    props.devices.find((device) => !known.has(device.hostname) && !isMobileConnection(device)) ??
    null;
  const target = system === "emulator" ? null : addDeviceTarget(system, linux);
  const origin = controlPlaneOrigin(install, PAC_WEBSITE_URL);
  const systems: ReadonlyArray<{ readonly value: DeviceChoice; readonly label: string }> = [
    { value: "mac", label: gt`Mac` },
    { value: "windows", label: gt`Windows` },
    { value: "linux", label: gt`Linux` },
    { value: "emulator", label: gt`Cloud emulator` },
  ];
  const choice = (active: boolean) =>
    active ? "bg-pac-action text-pac-ink hover:bg-pac-action" : undefined;

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Add a device</T>
        </DialogTitle>
        <DialogDescription>
          {target === null ? (
            props.simulator.target === null ? (
              <T>Install an Android emulator on a connected cloud computer.</T>
            ) : (
              gt`Install an Android emulator on ${{ computer: props.simulator.target.name }}.`
            )
          ) : (
            <T>
              Install PAC on a Mac, a Windows PC or a Linux desktop and sign in with this account. A
              Linux server joins with one command.
            </T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <ol className="flex flex-col gap-5">
          <InstallStep index={1} title={gt`What would you like to add?`}>
            <div className="flex flex-wrap gap-1.5">
              {systems.map((entry) => (
                <PillButton
                  key={entry.value}
                  tone={system === entry.value ? "default" : "ghost"}
                  aria-pressed={system === entry.value}
                  className={choice(system === entry.value)}
                  onClick={() => {
                    if (entry.value === "emulator" && system !== "emulator") {
                      props.simulator.recheck();
                    }
                    setSystem(entry.value);
                  }}
                >
                  {entry.label}
                </PillButton>
              ))}
            </div>
            {system === "linux" ? (
              <div className="flex flex-col gap-1.5 pt-1">
                <div className="flex flex-wrap gap-1.5">
                  {(["desktop", "server"] as const).map((kind) => (
                    <PillButton
                      key={kind}
                      tone={linux === kind ? "default" : "ghost"}
                      aria-pressed={linux === kind}
                      className={choice(linux === kind)}
                      onClick={() => setLinux(kind)}
                    >
                      {kind === "desktop" ? gt`Linux desktop` : gt`Linux server (VPS)`}
                    </PillButton>
                  ))}
                </div>
                <p className="text-sm leading-5.5 text-muted-foreground">
                  {linux === "desktop"
                    ? gt`A computer with a screen that you use: it gets the PAC App.`
                    : gt`A server without a screen: one command adds it, and your cloud computers work on it over SSH.`}
                </p>
              </div>
            ) : null}
          </InstallStep>

          {target === null ? (
            <InstallStep index={2} title={gt`Check cloud computer resources`}>
              <CloudSimulatorSetup key={props.simulator.target?.id} model={props.simulator} />
            </InstallStep>
          ) : target === "server" ? (
            <ServerInstallSteps installer={props.installer} bridge={bridge !== null} />
          ) : (
            <>
              <InstallStep index={2} title={gt`Download PAC on that computer`}>
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={appDownloadUrl(origin, target)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-9 items-center gap-2 rounded-full bg-pac-action px-4 text-sm font-semibold leading-5 text-pac-ink outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <DownloadIcon className="size-3.5" />
                    {target === "mac"
                      ? gt`Download PAC for Mac`
                      : target === "windows"
                        ? gt`Download PAC for Windows`
                        : gt`Download PAC for Linux (AppImage)`}
                  </a>
                  <CopyPillButton
                    compact
                    text={appDownloadUrl(origin, target)}
                    label={gt`Copy link`}
                    copiedLabel={gt`Copied`}
                  />
                </div>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {gt`Open this page on that computer, or copy the link over to it. Install PAC, open it and sign in with this account.`}
                </p>
              </InstallStep>
              <ArrivalStep index={3} arrived={arrived} />
            </>
          )}
          {target === "server" ? <ArrivalStep index={4} arrived={arrived} /> : null}
        </ol>

        {target === "server" ? (
          <div className="mt-5 flex flex-col gap-1.5 border-t border-foreground/8 pt-4 text-sm leading-5.5 text-muted-foreground">
            <p>
              <T>
                What the command does: it installs the device service, adds that computer to your
                account and starts it at login. Your cloud computers can then work on it over SSH.
                On that computer, “pac-node cloud-control off” stops that and “pac-node uninstall”
                removes it.
              </T>
            </p>
            <p>
              <T>
                Whoever runs the command adds their computer to your account, so do not share it.
              </T>
            </p>
          </div>
        ) : null}
      </DialogPanel>
    </>
  );
}

function ArrivalStep(props: { readonly index: number; readonly arrived: PacAccountDevice | null }) {
  const gt = useGT();
  return (
    <InstallStep
      index={props.index}
      title={gt`The device shows up here`}
      done={props.arrived !== null}
    >
      {props.arrived === null ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner size="sm" />
          <T>Waiting for the new device. You can leave this open or close it.</T>
        </p>
      ) : (
        <p className="text-sm leading-relaxed text-foreground">
          {gt`${{ device: props.arrived.name ?? props.arrived.hostname }} has been added to your account.`}
        </p>
      )}
    </InstallStep>
  );
}

/** Linux server (VPS): the one-time install command, as a login or a system service. */
function ServerInstallSteps(props: {
  readonly installer: DeviceInstaller;
  readonly bridge: boolean;
}) {
  const gt = useGT();
  const { install, busy, error } = props.installer;
  const [systemService, setSystemService] = useState(false);
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a clock for the command's remaining time
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const command = install === null ? null : serverInstallCommand(install.unix, systemService);
  const minutesLeft =
    install === null ? 0 : Math.ceil((Date.parse(install.expiresAt) - nowMs) / 60_000);
  const expired = install !== null && minutesLeft <= 0;
  const copied = command !== null && copiedCommand === command;

  const copy = () => {
    if (command === null) return;
    void navigator.clipboard?.writeText(command).then(
      () => setCopiedCommand(command),
      () => undefined,
    );
  };

  return (
    <>
      <InstallStep index={2} title={gt`Copy this command`} done={copied && !expired}>
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap gap-1.5">
            {(["login", "system"] as const).map((mode) => {
              const active = (mode === "system") === systemService;
              return (
                <PillButton
                  key={mode}
                  tone={active ? "default" : "ghost"}
                  aria-pressed={active}
                  className={active ? "bg-pac-action text-pac-ink hover:bg-pac-action" : undefined}
                  onClick={() => setSystemService(mode === "system")}
                >
                  {mode === "login" ? gt`At login` : gt`System service (starts at boot)`}
                </PillButton>
              );
            })}
          </div>
          <p className="text-sm leading-5.5 text-muted-foreground">
            {systemService
              ? gt`Recommended for servers, Mac minis and unattended PCs: comes back online after a reboot before anyone signs in. Needs administrator privileges.`
              : gt`Starts when you sign in on that computer. No administrator password needed.`}
          </p>
        </div>
        {command === null ? (
          <div className="flex h-16 items-center gap-2 rounded-xl border border-foreground/10 bg-foreground/4 px-3 text-sm text-muted-foreground">
            {busy ? <Spinner size="sm" /> : null}
            {busy
              ? gt`Making the command…`
              : !props.bridge
                ? gt`Install commands are made in the Pac desktop App.`
                : gt`No command yet.`}
          </div>
        ) : (
          <pre
            className={cn(
              "max-h-28 overflow-auto whitespace-pre-wrap break-all rounded-xl border border-foreground/10 bg-foreground/4 px-3 py-2.5 font-mono text-sm leading-5.5 text-foreground select-all",
              expired && "text-muted-foreground line-through",
            )}
          >
            {command}
          </pre>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {command !== null && !expired ? (
            <Button size="sm" onClick={copy}>
              {copied ? <CheckIcon className="size-3.5" /> : null}
              {copied ? gt`Copied` : gt`Copy command`}
            </Button>
          ) : null}
          {install !== null || error !== null ? (
            <PillButton
              onClick={() => void props.installer.generate()}
              disabled={busy || !props.bridge}
            >
              {busy ? <Spinner size="sm" /> : null}
              <T>New command</T>
            </PillButton>
          ) : null}
          {install !== null ? (
            <span className="text-xs text-muted-foreground">
              {expired
                ? gt`This command has expired. Make a new one.`
                : gt`Works once · ${{ minutes: minutesLeft }} min left`}
            </span>
          ) : null}
        </div>
        <InlineError error={error} />
      </InstallStep>

      <InstallStep index={3} title={gt`Paste it into a terminal on that server`}>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {systemService
            ? gt`Open Terminal there (or connect over SSH), paste the command, press Return and enter the administrator password if sudo asks.`
            : gt`Open a terminal on the server or connect to it over SSH, paste the command and press Return.`}
        </p>
        <p className="text-sm leading-relaxed text-muted-foreground">
          <T>
            It takes about a minute and ends by saying the computer has joined your account. If the
            download is slow, the installer prints how to finish by hand.
          </T>
        </p>
      </InstallStep>
    </>
  );
}
