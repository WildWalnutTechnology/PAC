import {
  COMPUTER_LINK,
  type PacAppUpdateResult,
  type PacComputerLinkState,
  type PacDeviceUpdateProgress,
  type PacDeviceUpdateProgressResponse,
  type PacNodeUpdateResult,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { ArrowUpCircleIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { UpdateProgress } from "../updates/UpdateProgress";
import type { PacApi } from "../api";
import { usePacApi } from "../usePacApi";
import { recentDeviceRead } from "./recentDeviceRead";
import { pacLinkPath } from "../workspace/computerLink.logic";
import {
  deviceUpdateErrorCode,
  deviceVersionState,
  platformLabel,
  sanitizeDeviceServiceText,
  type DeviceUpdateErrorCode,
  type LinkedDeviceWithManagement,
} from "./nodeUpdates.logic";
import { InlineError, PillButton, SettingsLine } from "./ui";

// The endpoint returns progress for every device on this connection. Share a burst of
// row mounts or poll ticks, but never reuse a sample across the next tick or an update.
const progressRead = recentDeviceRead(
  (api: PacApi) =>
    api.get<PacDeviceUpdateProgressResponse>(COMPUTER_LINK.updateProgress, {
      signal: AbortSignal.timeout(3_000),
    }),
  250,
);

/**
 * The version a device runs, one line in its settings. A device with the PAC App updates with
 * the App, and the cloud computer can ask that App to update; any other device gets a button
 * only when a newer release is out or the last update failed.
 */
export function DeviceVersionLine(props: {
  readonly slug: string;
  readonly verified: PacComputerLinkState | null;
  readonly onReload: () => void;
  /** The device runs the PAC App; null when this App's account data does not say. */
  readonly appManaged: boolean | null;
}) {
  const gt = useGT();
  const api = usePacApi();
  const [busy, setBusy] = useState(false);
  const [polledProgress, setPolledProgress] = useState<PacDeviceUpdateProgress | null>(null);
  const deviceProgress = api !== null ? polledProgress : null;
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const device =
    (props.verified?.devices.find((entry) => entry.slug === props.slug) as
      | LinkedDeviceWithManagement
      | undefined) ?? null;
  const view = deviceVersionState({
    device,
    loaded: props.verified !== null,
    appManaged: props.appManaged,
    failed: failure !== null,
  });

  const reloadLink = useEffectEvent(props.onReload);
  const hasProgress = deviceProgress !== null;
  const active = busy || hasProgress;

  // Polls device update progress while an update is running (started here or elsewhere) and
  // once on mount so returning to this page picks up an in-flight update.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls external device update progress endpoint
  useEffect(() => {
    if (api === null) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sawServerProgress = hasProgress;
    const poll = async () => {
      try {
        const answer = await progressRead.read(api);
        if (stopped) return;
        const next = answer.progress?.[props.slug] ?? null;
        if (next !== null) {
          sawServerProgress = true;
          setPolledProgress(next);
        } else if (sawServerProgress) {
          sawServerProgress = false;
          setPolledProgress(null);
          if (!busy) reloadLink();
          if (!busy) return;
        } else if (!busy) {
          return;
        }
      } catch {
        if (!busy && !sawServerProgress) return;
      }
      if (!stopped) timer = setTimeout(() => void poll(), 1_000);
    };
    timer = setTimeout(() => void poll(), active ? 400 : 0);
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [api, active, busy, hasProgress, props.slug]);

  const deviceServiceLabel = gt`device service`;
  const knownErrorText: Record<DeviceUpdateErrorCode, string> = {
    desktop_app_required: gt`Download PAC on that computer`,
    node_follows_app: gt`This device runs the PAC App and updates with the App.`,
    node_management_unknown: gt`Could not confirm how PAC is installed on this device yet. Try again later.`,
    node_release_unknown: gt`This cloud computer has not received the latest device service release yet. Try again later.`,
    device_unreachable: gt`Could not reach the device service on this device. Make sure it is online and allows cloud control.`,
    node_release_unavailable: gt`Could not download the device service update. Try again later.`,
    node_release_unsigned: gt`The update did not match PAC's release signature, so nothing was installed.`,
    node_release_no_build: gt`No device service build is available for this device's system yet.`,
  };

  const formatError = (cause: unknown): string => {
    const code = deviceUpdateErrorCode(cause);
    if (code !== null) return knownErrorText[code];
    if (cause instanceof Error && cause.message) {
      return sanitizeDeviceServiceText(cause.message, deviceServiceLabel);
    }
    return gt`The update failed.`;
  };

  const run = async (
    kind: "node" | "app",
    route: typeof COMPUTER_LINK.nodeUpdate | typeof COMPUTER_LINK.appUpdate,
    describe: (answer: unknown) => [boolean, string],
  ) => {
    if (api === null) return;
    progressRead.invalidate(api);
    setBusy(true);
    setPolledProgress({ kind, progress: { phase: "preparing" } });
    setError(null);
    setDone(null);
    try {
      const [ok, rawMessage] = describe(await api.post(pacLinkPath(route, { slug: props.slug })));
      const message = sanitizeDeviceServiceText(rawMessage, deviceServiceLabel);
      setFailure(ok ? null : message);
      setDone(ok ? message : null);
    } catch (cause) {
      setError(formatError(cause));
    }
    setBusy(false);
    setPolledProgress(null);
    progressRead.invalidate(api);
    props.onReload();
  };
  const updateNode = () =>
    run("node", COMPUTER_LINK.nodeUpdate, (answer) => {
      const result = answer as PacNodeUpdateResult;
      return [result.state !== "failed", result.message];
    });
  const updateApp = () =>
    run("app", COMPUTER_LINK.appUpdate, (answer) => {
      const result = answer as PacAppUpdateResult;
      return [result.state !== "failed" && result.state !== "unsupported", result.message];
    });

  const node = device?.node ?? null;
  const description =
    failure ??
    done ??
    (view.kind === "install-app"
      ? gt`Download PAC on that computer`
      : view.kind === "checking"
        ? gt`Checking the version…`
        : view.kind === "unreachable"
          ? gt`The version shows once the cloud computer can reach this device.`
          : view.kind === "app"
            ? node
              ? gt`${{ version: node.version }} · ${{ platform: platformLabel(node.platform) }} · updates with the PAC App`
              : gt`Updates with the PAC App`
            : node
              ? `${node.version} · ${platformLabel(node.platform)}`
              : gt`This device did not say which version it runs.`);

  const updating = busy || deviceProgress !== null;

  return (
    <div className="flex flex-col">
      <SettingsLine
        title={gt({ context: "the PAC version a device runs" })`Version`}
        description={description}
        control={
          updating ? (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <LoaderCircleIcon className="size-3.5 animate-spin" />
              {gt`Updating…`}
            </span>
          ) : view.kind === "app" ? (
            <PillButton disabled={api === null || !view.reachable} onClick={() => void updateApp()}>
              <ArrowUpCircleIcon />
              {gt`Have this device update PAC`}
            </PillButton>
          ) : view.kind === "outdated" ? (
            <PillButton disabled={api === null} onClick={() => void updateNode()}>
              <ArrowUpCircleIcon />
              {gt`Update to ${{ version: props.verified?.latestNodeVersion ?? "" }}`}
            </PillButton>
          ) : view.kind === "failed" ? (
            <PillButton disabled={api === null} onClick={() => void updateNode()}>
              {gt`Try again`}
            </PillButton>
          ) : null
        }
      />
      {deviceProgress ? (
        <UpdateProgress
          progress={deviceProgress.progress}
          {...(deviceProgress.version
            ? { status: gt`Updating to ${{ version: deviceProgress.version }}` }
            : {})}
          className="pb-3"
        />
      ) : null}
      <InlineError error={error} />
    </div>
  );
}
