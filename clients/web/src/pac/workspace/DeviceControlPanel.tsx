import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { COMPUTER, type ComputerStatus } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";

import { usePacSnapshot } from "../account/pacAccountStore";
import { usePacCachedRead } from "../cache/pacCache";
import { WindowCover } from "../desktop/AppWindow";
import { ComputerWindow } from "../desktop/ComputerWindow";
import { PacPageMessage } from "../PacPageFrame";
import { DeviceScreen } from "../remote";
import { RemoteUnavailable } from "../remote/RemoteUnavailable";
import { usePacApiFor } from "../usePacApi";
import { localDeviceIdentity } from "./computerLink.logic";
import { rememberRemoteConnection, useRemoteHistoryKey } from "./remoteHistory";
import { RemoteTargetList } from "./RemoteTargetList";
import {
  buildRemoteControlTargets,
  encodeCloudRemoteTarget,
  parseRemoteControlSurfaceTarget,
  resolveLinkedDeviceHost,
  type PacRemoteControlTarget,
} from "./remoteControlTargets.logic";
import { computerDesktopForThread } from "./threadComputer";
import { reloadPacComputerLink, usePacComputerLink, usePacComputerLinks } from "./useComputerLink";
import { usePacComputers } from "./useComputers";

function CloudComputerControlView(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly title?: string | undefined;
  readonly visible: boolean;
  readonly previewOnly?: boolean | undefined;
}) {
  const gt = useGT();
  const targetApi = usePacApiFor(props.environmentId);
  const historyKey = useRemoteHistoryKey(props.environmentId);
  const computer =
    usePacComputers().find((entry) => entry.environmentId === props.environmentId) ?? null;
  const displayTitle = computer?.label ?? props.title ?? gt`Agent computer`;
  const resolveByThread =
    props.threadRef !== undefined && props.threadRef.environmentId === props.environmentId;
  const status = usePacCachedRead<ComputerStatus>({
    api: resolveByThread ? targetApi : null,
    path: resolveByThread ? COMPUTER.status : null,
    scope: null,
    ...(resolveByThread ? { query: { threadId: props.threadRef.threadId } } : {}),
    persist: false,
  });

  if (targetApi === null) {
    return props.visible ? (
      <RemoteUnavailable device={displayTitle} reason="computer-offline" />
    ) : null;
  }
  if (resolveByThread && status.data === undefined) {
    return (
      <div className="relative min-h-0 flex-1" hidden={!props.visible}>
        <WindowCover
          title={status.error?.message ?? gt`Connecting to your computer…`}
          busy={status.error === null}
        />
      </div>
    );
  }
  const desktopId =
    resolveByThread && status.data !== undefined && props.threadRef !== undefined
      ? computerDesktopForThread(status.data, props.threadRef)
      : undefined;
  return (
    <ComputerWindow
      key={desktopId ?? props.environmentId}
      api={targetApi}
      environmentId={props.environmentId}
      {...(desktopId ? { desktopId } : {})}
      title={displayTitle}
      visible={props.visible}
      compact
      onConnected={() => {
        if (!props.previewOnly)
          rememberRemoteConnection(
            historyKey,
            encodeCloudRemoteTarget(props.environmentId),
            "control",
          );
      }}
      previewOnly={props.previewOnly === true}
    />
  );
}

function LinkedDeviceControlView(props: {
  readonly hostEnvironmentId: EnvironmentId;
  readonly deviceId: string;
  readonly window?: string | undefined;
  readonly title?: string | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const preferredLink = usePacComputerLink(props.hostEnvironmentId);
  const computers = usePacComputers();
  const links = usePacComputerLinks();
  const resolved = resolveLinkedDeviceHost({
    deviceId: props.deviceId,
    preferredHostEnvironmentId: props.hostEnvironmentId,
    computers,
    links,
  });
  const hostEnvironmentId = resolved?.hostEnvironmentId ?? props.hostEnvironmentId;
  const hostApi = usePacApiFor(hostEnvironmentId);

  if (resolved && hostApi) {
    return (
      <DeviceScreen
        key={`${resolved.hostEnvironmentId}:${resolved.device.id}`}
        embedded
        panelDeviceId={resolved.device.id}
        slug={resolved.device.slug}
        environmentId={resolved.hostEnvironmentId}
        window={props.window}
        onClose={props.onClose}
      />
    );
  }
  if (!hostApi) {
    return (
      <RemoteUnavailable
        device={resolved?.device.name ?? props.title ?? gt`Computer`}
        reason="computer-offline"
      />
    );
  }
  if (preferredLink.error) {
    return (
      <PacPageMessage
        title={preferredLink.error}
        action={<Button onClick={preferredLink.reload}>{gt`Retry`}</Button>}
      />
    );
  }
  if (!preferredLink.state) return <PacPageMessage busy title={gt`Connecting…`} />;
  return <RemoteUnavailable device={props.title ?? props.deviceId} reason="missing" />;
}

function InlineRemoteControlChooser(props: {
  readonly currentEnvironmentId: EnvironmentId;
  readonly onSelect: (target: PacRemoteControlTarget) => void;
}) {
  const gt = useGT();
  const computers = usePacComputers();
  const links = usePacComputerLinks();
  const snapshot = usePacSnapshot();
  const onlineCloudIds = computers
    .filter((computer) => !computer.isLocal && computer.status === "online")
    .map((computer) => computer.environmentId)
    .join("\n");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads linked devices from online cloud computers when choosing a remote-control target
  useEffect(() => {
    if (onlineCloudIds === "") return;
    for (const id of onlineCloudIds.split("\n")) {
      if (id !== "") reloadPacComputerLink(id as EnvironmentId);
    }
  }, [onlineCloudIds]);

  const targets = buildRemoteControlTargets({
    computers,
    links,
    localDevice: localDeviceIdentity(snapshot?.deviceNode),
    currentEnvironmentId: props.currentEnvironmentId,
  });
  const waitingForLinks =
    onlineCloudIds !== "" &&
    onlineCloudIds.split("\n").some((id) => id !== "" && links[id] == null);

  if (targets.length === 0 && waitingForLinks)
    return <PacPageMessage busy title={gt`Connecting…`} />;

  return (
    <div className="scrollbar-gutter-both flex min-h-0 flex-1 items-center-safe justify-center overflow-y-auto px-2">
      <div className="w-full min-w-0 max-w-md py-6">
        <h3 className="mb-3 text-center text-sm font-medium text-foreground">
          <T>Choose a computer to control</T>
        </h3>
        <RemoteTargetList
          inline
          environmentId={props.currentEnvironmentId}
          targets={targets}
          links={links}
          onSelect={props.onSelect}
        />
      </div>
    </div>
  );
}

export function DeviceControlPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly target?: string | undefined;
  readonly deviceId?: string | undefined;
  readonly title?: string | undefined;
  readonly visible?: boolean | undefined;
  readonly previewOnly?: boolean | undefined;
  readonly onSelectTarget?: ((target: PacRemoteControlTarget) => void) | undefined;
  readonly onClose: () => void;
}) {
  const [chosen, setChosen] = useState<string>();
  const rawTarget = props.target ?? props.deviceId ?? chosen;
  const visible = props.visible !== false;
  const parsed = parseRemoteControlSurfaceTarget(rawTarget, props.environmentId);

  if (parsed?.kind === "cloud") {
    return (
      <CloudComputerControlView
        environmentId={parsed.environmentId}
        threadRef={props.threadRef}
        title={props.title}
        visible={visible}
        previewOnly={props.previewOnly}
      />
    );
  }
  if (!visible) return null;
  if (parsed?.kind === "device") {
    return (
      <LinkedDeviceControlView
        hostEnvironmentId={parsed.hostEnvironmentId}
        deviceId={parsed.deviceId}
        window={parsed.window}
        title={props.title}
        onClose={props.onClose}
      />
    );
  }
  return (
    <InlineRemoteControlChooser
      currentEnvironmentId={props.environmentId}
      onSelect={(picked) =>
        props.onSelectTarget ? props.onSelectTarget(picked) : setChosen(picked.key)
      }
    />
  );
}
