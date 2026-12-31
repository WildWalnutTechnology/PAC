import { localDeviceIdentity, findLocalLinkedDevice } from "../workspace/computerLink.logic";
import { isPacRemoteWindowAction, isScreenTargetId, remoteActionUsesScreen, type PacRemoteWindowAction, type PacScreenCodec } from "@t3tools/pac-contracts";
import type { EnvironmentId } from "@t3tools/contracts";
import { useLocation, useRouter, useSearch } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useEnvironments } from "~/state/environments";

import { savedPacEnvironments } from "../account/PacAccountHost";
import { pacBridge, usePacSnapshot } from "../account/pacAccountStore";
import type { PacApiError } from "../api";
import { remoteScreenBlocker, remoteScreenBridge } from "../connection/remoteScreenAccess";
import { probeDecoderSupport, requestedCodec } from "../connection/remoteScreenDecoder";
import { prepareRemoteScreen } from "../connection/remoteScreenDirect";

import { PacPageMessage } from "../PacPageFrame";
import type { PacPageProps } from "../pages";
import { pacPagePath } from "../pages.logic";
import { bridgeComputerFor } from "../settings/data.logic";
import { PillButton } from "../settings/ui";
import { usePacApiFor, usePacComputer } from "../usePacApi";
import { useScreenAccess } from "./useScreenAccess";
import { encodeDeviceRemoteTarget } from "../workspace/remoteControlTargets.logic";
import { rememberRemoteConnection, useRemoteHistoryKey } from "../workspace/remoteHistory";
import { RemoteSessions, type RemoteSessionControls } from "./RemoteSessions";


import { RemoteScreenWindow } from "./RemoteScreenWindow";
import { RemoteTerminal } from "./RemoteTerminal";
import { RemoteAccessLoading, RemoteScreenLoading } from "./RemoteScreenLoading";
import { RemoteUnavailable } from "./RemoteUnavailable";
import { remotePageTarget } from "./openRemoteScreen";

/** A stalled WebCodecs capability query must not block a session that can use JPEG. */
const DECODER_PROBE_MS = 2_000;

function accessProblem(gt: ReturnType<typeof useGT>, error: PacApiError) {
  if (error.status === 401) return gt`Sign in again to open this computer.`;
  if (error.status === 403)
    return gt`Could not confirm the control setting. Check this device in Settings or try again.`;
  // usePacCachedRead discards unmounts. The remaining abort is the access deadline.
  if (error.kind === "aborted" || error.status === 408 || error.status === 504)
    return gt`The check timed out. Try again.`;
  if (error.kind === "network") return gt`Check the connection and try again.`;
  return error.message;
}

/** 远控 (/pac/remote/<slug>?environmentId=…): one device's screen, the whole window. */
export function RemotePage(props: PacPageProps) {
  const gt = useGT();
  const router = useRouter();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const { computer } = usePacComputer();
  const { slug, environmentId } = remotePageTarget(
    props.subpath,
    search,
    computer?.environmentId ?? null,
  );
  // A window of its own (desktop App) has nowhere to go back to.
  const close = () => {
    if (window.history.length > 1) router.history.back();
    else if (remoteScreenBridge() !== null) window.close();
    else void router.navigate({ to: pacPagePath("computers") });
  };
  const action = search.remoteAction ?? "control";
  const target = search.screenTarget;
  const selection = useLocation({ select: (location) => location.state.pacScreenWindow });
  const selectedWindow =
    (undefined);
  if (
    !slug.trim() ||
    !isPacRemoteWindowAction(action) ||
    (action !== "control" && target === undefined) ||
    (target !== undefined &&
      (!isScreenTargetId(target) ||
        typeof search.environmentId !== "string" ||
        !search.environmentId))
  ) {
    return (
      <PacPageMessage
        title={gt`This device link is invalid.`}
        action={<PillButton onClick={close}>{gt`Back`}</PillButton>}
      />
    );
  }
  // A phone can choose to watch when the computer allows recording but
  // denies input. Replace the control link and recheck the same device ID.
  const viewOnly =
    action === "control" && isScreenTargetId(target) && environmentId && !remoteScreenBridge()
      ? () =>
          void router.navigate({
            to: "/pac/$",
            params: { _splat: `remote/${encodeURIComponent(slug)}` },
            search: {
              environmentId: environmentId as EnvironmentId,
              screenTarget: target,
              remoteAction: "view",
            },
            state: selection ? { pacScreenWindow: selection } : {},
            replace: true,
          })
      : undefined;
  if (
    (environmentId) &&
    isScreenTargetId(target) &&
    (action === "control" || action === "view")
  ) {
    const bridge = remoteScreenBridge();
    const name = typeof search.name === "string" && search.name.trim() ? search.name : slug;
    return (
      <RemoteSessions
        key={JSON.stringify([slug, environmentId, target, action])}
        environmentId={environmentId as EnvironmentId}
        initial={{ slug, id: target, name, mode: action }}
        bridge={bridge}
        onClose={close}
        render={(tab, controls, closeTab) => (
          <DeviceScreen
            slug={tab.slug}
            deviceName={tab.name}
            environmentId={environmentId as EnvironmentId}
            action={tab.mode}
            expectedDeviceId={tab.id}
            sessions={controls}
            {...(tab.id === target && viewOnly && !controls.expanded
              ? { onViewOnly: viewOnly }
              : {})}
            {...(tab.id === target && typeof search.screenOpen === "string"
              ? { screenOpen: search.screenOpen }
              : {})}
            onClose={closeTab}
          />
        )}
      />
    );
  }
  return (
    <DeviceScreen
      key={JSON.stringify([slug, environmentId, target, action, selectedWindow])}
      window={selectedWindow}
      slug={slug}
      environmentId={environmentId as EnvironmentId | null}
      action={action}
      {...(target === undefined ? {} : { expectedDeviceId: target })}
      {...(viewOnly ? { onViewOnly: viewOnly } : {})}
      {...(typeof search.screenOpen === "string" ? { screenOpen: search.screenOpen } : {})}
      onClose={close}
    />
  );
}

export function DeviceScreen({
  slug,
  deviceName,
  environmentId,
  onClose,
  embedded = false,
  thumbnail = false,
  panelDeviceId,
  screenOpen,
  expectedDeviceId,
  onViewOnly,
  sessions,
  action = "control",
  window: shareWindow,
}: {
  slug: string;
  deviceName?: string;
  environmentId: EnvironmentId | null;
  onClose: () => void;
  embedded?: boolean;
  thumbnail?: boolean;
  panelDeviceId?: string;
  screenOpen?: string;
  expectedDeviceId?: string;
  onViewOnly?: () => void;
  sessions?: RemoteSessionControls;
  action?: PacRemoteWindowAction;
  /** Show only this window of the device (pac_link_screen_show). */
  window?: string | undefined;
}) {
  const gt = useGT();
  const usesScreen = remoteActionUsesScreen(action);
  const historyKey = useRemoteHistoryKey(environmentId);
  const api = usePacApiFor(environmentId);
  const snapshot = usePacSnapshot();
  const local = localDeviceIdentity(snapshot?.deviceNode);
  const [codec, setCodec] = useState<PacScreenCodec | "checking" | undefined>("checking");
  const link = useScreenAccess({
    api,
    slug,
    screenOpen,
    environmentId,
    action,
    embedded,
    local,
    codec,
    // The fast opening requests an entire screen. Window shares use a scoped relay ticket.
    target: shareWindow ? undefined : expectedDeviceId,
  });
  const { environments, isReady } = useEnvironments("all");
  const bridgeComputer =
    environmentId === null || snapshot === null
      ? null
      : bridgeComputerFor(environmentId, savedPacEnvironments(environments), snapshot.computers);
  const self = findLocalLinkedDevice(link.data?.devices ?? [], local);
  const matches = link.data?.available
    ? link.data.devices.filter((entry) => entry.slug === slug)
    : [];
  const device = matches.length === 1 ? matches[0]! : null;
  const missing =
    device === null ||
    (action === "files" && !isScreenTargetId(expectedDeviceId)) ||
    (expectedDeviceId !== undefined && expectedDeviceId !== device.id) ||
    (panelDeviceId !== undefined && panelDeviceId !== device.id);
  const localPanel =
    embedded && device !== null && panelDeviceId === device.id && device.id === self?.id;
  const blocker =
    device &&
    remoteScreenBlocker(
      device,
      !localPanel && device.id === self?.id ? device.hostname : null,
      thumbnail ? "view" : action,
    );
  const computerId = bridgeComputer?.id ?? null;
  const mobile =
    bridgeComputer?.connectionMode === "direct" &&
    bridgeComputer.connectionState === "ready" &&
    snapshot?.deviceNode.state === "connected"
      ? null
      : null;

  const blocked =
    link.error !== null || missing || blocker !== null || (usesScreen && device?.screen === null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- record the authenticated read and unsuccessful opens even when no session can start
  useEffect(() => {
    if (!api || embedded || !usesScreen || (!link.loading && !blocked)) return;
    void remoteScreenBridge()
      ?.startupStage?.(link.loading ? "checking" : "failed")
      .catch(() => undefined);
  }, [api, embedded, usesScreen, link.loading, blocked]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- start the node handshake before WebCodecs can block the renderer on first use
  useEffect(() => {
    const selected = panelDeviceId ?? (mobile ? expectedDeviceId : undefined);
    if (api && link.loading && selected && usesScreen) prepareRemoteScreen(computerId, selected);
  }, [api, computerId, link.loading, panelDeviceId, mobile, expectedDeviceId, usesScreen]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- check this renderer's WebCodecs support in parallel with the ACO permission read
  useEffect(() => {
    if (!usesScreen) return;
    let pending = true;
    const timer = setTimeout(() => {
      pending = false;
      setCodec("jpeg");
    }, DECODER_PROBE_MS);
    void probeDecoderSupport().then((support) => {
      if (!pending) return;
      clearTimeout(timer);
      setCodec(requestedCodec(support));
    });
    return () => {
      pending = false;
      clearTimeout(timer);
    };
  }, [usesScreen]);

  const back = embedded ? undefined : (
    <PillButton onClick={onClose}>{gt({ context: "leaves the remote screen" })`Back`}</PillButton>
  );
  // The opening permission read can finish before the native account inventory arrives.
  // Starting without its computer ID would skip device negotiation on a cold launch.
  const nativePending =
    environmentId && (remoteScreenBridge() || null) && !snapshot?.computersLoaded;
  const refreshInventory = () =>
    void pacBridge()
      ?.refreshComputers()
      .catch(() => undefined);
  const [leaving, setLeaving] = useState(false);
  const offerView =
    !!onViewOnly &&
    action === "control" &&
    blocker === "permissions" &&
    !!device &&
    remoteScreenBlocker(device, null, "view") === null;
  const canRetry =
    isScreenTargetId(expectedDeviceId) && blocker !== "this-device" && blocker !== "unsupported";

  const checking = api === null || link.loading;
  const unverified = usesScreen && device?.screen === null;

  const loading = usesScreen ? (
    <RemoteScreenLoading name={device?.name ?? deviceName} targetOs={device?.os} />
  ) : (
    <RemoteAccessLoading />
  );
  const retry = (offerView = false) =>
    !embedded && usesScreen ? (
      <div className="flex flex-wrap items-center justify-center gap-2">
        {offerView && onViewOnly && (
          <PillButton tone="primary" onClick={onViewOnly}>{gt`View only`}</PillButton>
        )}
        <PillButton onClick={link.reload}>{gt`Retry`}</PillButton>
        {back}
      </div>
    ) : (
      back
    );

  if (embedded && api === null)
    return <RemoteUnavailable device={slug} reason="computer-offline" />;
  if (api === null || link.loading) return loading;
  if (link.error !== null) {
    return (
      <div className="flex size-full flex-col bg-background">
        <PacPageMessage
          title={usesScreen && !embedded ? accessProblem(gt, link.error) : link.error.message}
          action={retry()}
        />
      </div>
    );
  }
  if (missing) {
    return (
      <div className="flex size-full flex-col bg-background">
        <RemoteUnavailable device={slug} reason="missing" action={back} />
      </div>
    );
  }
  if (blocker !== null) {
    return (
      <div className="flex size-full flex-col bg-background">
        <RemoteUnavailable
          device={device.name}
          reason={offerView ? "view-only" : blocker}
          action={canRetry ? retry(offerView) : back}
        />
      </div>
    );
  }
  if (action === "files" && !link.data?.canPinDeviceFiles) {
    return <PacPageMessage title={gt`Update ACO to transfer files securely.`} action={back} />;
  }
  if (action === "terminal") {
    return (
      <div className="relative h-dvh bg-background">
        <RemoteTerminal api={api} device={device} environmentId={environmentId} onClose={onClose} />
      </div>
    );
  }
  // A current ACO marks a failed target probe with null. An older ACO omits the field.
  if (usesScreen && device.screen === null)
    return <PacPageMessage title={gt`Connection unverified`} action={retry()} />;
  if (usesScreen && nativePending && snapshot?.computersError)
    return (
      <PacPageMessage
        title={gt`Check the connection and try again.`}
        action={
          <>
            <PillButton onClick={refreshInventory}>{gt`Retry`}</PillButton>
            {back}
          </>
        }
      />
    );
  if (usesScreen && (codec === "checking" || nativePending)) return loading;
  return (
    <RemoteScreenWindow
      key={`${environmentId}:${device.id}:${device.slug}:${action}:${shareWindow ?? ""}`}
      api={api}
      sessions={sessions}
      device={device}
      environmentId={environmentId}
      onViewOnly={onViewOnly}
      initialMode={action === "control" ? "control" : "view"}
      opening={link.opening}
      filesOnly={action === "files"}
      canPinDeviceFiles={link.data?.canPinDeviceFiles === true}
      onConnected={(mode) => {
        if (environmentId && !thumbnail && !localPanel && usesScreen) {
          rememberRemoteConnection(
            historyKey,
            encodeDeviceRemoteTarget(environmentId, device.id),
            mode,
          );
        }
      }}
      initialCodec={codec === "checking" ? undefined : codec}
      computerId={computerId}
      bridge={remoteScreenBridge()}
      mobile={isScreenTargetId(device.id) && device.screen?.direct !== false ? mobile : null}
      onClose={onClose}
      localPanel={localPanel}
      embedded={embedded}
      thumbnail={thumbnail}
      window={shareWindow}
    />
  );
}
