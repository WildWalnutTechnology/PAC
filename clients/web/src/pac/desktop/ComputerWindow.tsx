import { trackScopedSubmission, trackSubmission } from "../submissionAnalytics";
import {
  COMPUTER,
  DEFAULT_COMPUTER_DESKTOP_ID,
  type ComputerActivity,
  type ComputerControlRequest,
  type ComputerControlState,
  type ComputerEvent,
  type ComputerStatus,
} from "@t3tools/pac-contracts";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ActivityIcon,
  CheckIcon,
  ExternalLinkIcon,
  Maximize2Icon,
  MonitorIcon,
  MonitorOffIcon,
  MousePointerClickIcon,
  PanelBottomIcon,
  PanelRightIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import * as Option from "effect/Option";
import { T, useGT, useLocale } from "gt-react";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { CommandBlock } from "~/components/CommandBlock";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { useEnvironmentThread } from "~/state/threads";

import { isPacApiError, type PacApi } from "../api";
import { usePacCachedRead } from "../cache/pacCache";
import { Spinner } from "~/components/ui/spinner";
import { PacLoaderBlock } from "../cache/PacLoading";


import { PacStatusDot } from "../shell/PacStatusDot";
import { ComputerLaunchScreen } from "./AppLaunch";
import { takeComputerStart } from "./appWarmup";
import { ComputerAgentOverlay, type ComputerPointer } from "./ComputerAgentOverlay";
import { computerConnectionRetry } from "./computerConnectionRetry";
import { computerPictureKey, useComputerPicture } from "./computerPicture";
import {
  computerControlView,
  mergeActivity,
  resolutionLabel,
  type ComputerControlView,
} from "./desktop.logic";
import {
  computerTask,
  drivingThreadId,
  type ComputerTask,
  type TaskStep,
  type TaskTurnItem,
} from "./computerTask.logic";
import { ComputerStreamView } from "./ComputerStreamView";
import { DesktopHandbackDialog } from "./DesktopHandbackDialog";
import { useComputerControl } from "./useComputerControl";
import { VncView, type VncState } from "./VncView";

/** While the Agent 电脑 starts, how often to ask again (each ask also returns its phase). */
const START_RETRY_MS = 1_000;
/** Older agents may wake a desktop without emitting a status event. */
const IDLE_PREVIEW_POLL_MS = 15_000;
/** While every desktop slot is taken, how often to ask for one. */
const BUSY_RETRY_MS = 5_000;
/** A window nobody looks at lets go of its desktop after this long, as a parked one closes. */
const HIDDEN_RELEASE_MS = 60_000;
/** Older servers send only recent individual events. Also recover if the stream never opens. */
const ACTIVITY_FALLBACK_MS = 1_500;
/** After the video stream fails on a desktop, its next windows open noVNC directly for a while. */
const STREAM_FALLBACK_MS = 5 * 60_000;
const failedStreams = new WeakMap<PacApi, Set<string>>();
const streamFailed = (api: PacApi | null, desktop: string) =>
  api !== null && failedStreams.get(api)?.has(desktop) === true;
const forgetStreamFailure = (api: PacApi, desktop: string) =>
  failedStreams.get(api)?.delete(desktop);
const rememberStreamFailure = (api: PacApi, desktop: string) => {
  let desktops = failedStreams.get(api);
  if (!desktops) failedStreams.set(api, (desktops = new Set()));
  desktops.add(desktop);
  window.setTimeout(() => forgetStreamFailure(api, desktop), STREAM_FALLBACK_MS);
};
const isDocumentVisible = () => getDocumentActivity().visible;
const isDocumentActive = () => {
  const { visible, focused } = getDocumentActivity();
  return visible && focused;
};
function isComputerEvent(data: unknown): data is ComputerEvent {
  return (
    typeof data === "object" &&
    data !== null &&
    typeof (data as { type?: unknown }).type === "string"
  );
}

/**
 * The Agent 电脑 window (07 · 7.8): title with system and resolution, who is in control with 接管 /
 * 归还, the picture, and the agent's actions beside it.
 */
export function ComputerWindow(props: ComputerWindowProps) {
  // Workspace previews, desktop thumbnails and snapshots may watch a running desktop only.
  const observeOnly = !!(props.observeOnly || props.previewOnly);
  const personalBrowser = props.browserMode && !observeOnly;
  const activity = personalBrowser ? isDocumentActive : isDocumentVisible;
  const documentVisible = useSyncExternalStore(subscribeDocumentActivity, activity, activity);
  const showPicture = props.visible && documentVisible;
  const [attempt, setAttempt] = useState(0);
  const [retryOpen, setRetryOpen] = useState(false);
  // Survives losing focus and reconnecting. Only an explicit launch or retry may displace a holder.
  const takeover = useRef(props.takeOverOnOpen ?? true);
  // The event stream owns browser input. Closing it also releases control when minimized.
  if ((props.browserMode || observeOnly) && !showPicture) return null;
  // Control, activity, and the choice of a fallback are scoped to this one desktop.
  const key = JSON.stringify([
    props.environmentId,
    props.desktopId ?? DEFAULT_COMPUTER_DESKTOP_ID,
    attempt,
  ]);
  return (
    <ComputerDesktop
      key={key}
      {...props}
      observeOnly={observeOnly}
      onDesktopOpen={retryOpen ? () => setRetryOpen(false) : props.onDesktopOpen}
      visible={showPicture}
      consumeTakeover={() => {
        const explicit = takeover.current;
        takeover.current = false;
        return explicit;
      }}
      onReconnect={() => {
        takeover.current = true;
        setRetryOpen(props.onDesktopOpen === null);
        setAttempt(attempt + 1);
      }}
    />
  );
}

interface ComputerWindowProps {
  readonly onConnected?: (() => void) | undefined;
  /** Whether this window holds input on the desktop. */
  readonly onHoldingControl?: ((holding: boolean) => void) | undefined;
  readonly api: PacApi | null;
  readonly environmentId: EnvironmentId | null;
  readonly visible: boolean;
  /** Which Agent 电脑 desktop to connect to ("default" when omitted, or "bot:<botId>"). */
  readonly desktopId?: string | undefined;
  /** Optional custom heading (e.g. a bot's name) instead of the generic "Agent computer". */
  readonly title?: string | undefined;
  readonly titlePicker?: ReactNode;
  /** Open the personal desktop's Chrome with input enabled. */
  readonly browserMode?: boolean;
  readonly takeOverOnOpen?: boolean;
  /** In a side sheet: only the picture, no task or activity column. */
  readonly compact?: boolean;
  /** Draw the screen inside a monitor. While watching, a click on the picture takes control. */
  readonly device?: boolean;
  readonly previewOnly?: boolean;
  readonly observeOnly?: boolean;
  /** Desktop launches are acknowledged once. Null means a restored window, undefined a standalone view. */
  readonly onDesktopOpen?: (() => void) | null | undefined;
  /** Optional action to pop the side-drawer desktop out into the Desktop page. */
  readonly onExpand?: (() => void) | undefined;
  /** Optional close button for side-drawer usage. */
  readonly onClose?: (() => void) | undefined;
}

function ComputerDesktop(
  props: ComputerWindowProps & {
    readonly consumeTakeover: () => boolean;
    readonly onReconnect: () => void;
  },
) {
  const gt = useGT();
  // The Desktop keeps the windows of every space mounted. One that has not been looked at must
  // neither start its desktop nor count as its viewer: the computer runs only a few at a time.
  const [awake, setAwake] = useState(props.visible);
  if (props.visible && !awake) setAwake(true);
  const desktopId =
    props.desktopId && props.desktopId !== DEFAULT_COMPUTER_DESKTOP_ID
      ? props.desktopId
      : undefined;
  // Older ACO versions may ignore desktopId and answer from the standalone desktop.
  const identity = usePacCachedRead<ComputerStatus>({
    api: props.api,
    scope: null,
    path: desktopId && awake ? COMPUTER.status : null,
    query: { desktopId },
  });
  const wrongDesktop = identity.data !== undefined && identity.data.desktopId !== desktopId;
  const api = desktopId && identity.data?.desktopId !== desktopId ? null : props.api;
  const desktopTitle = props.title ?? gt`Agent computer`;
  const browserMode = props.browserMode && !desktopId && !props.previewOnly && !props.observeOnly;
  const [status, setStatus] = useState<ComputerStatus | null>(null);
  const running = api !== null && status?.state === "running";
  const {
    viewerId,
    connection,
    control,
    lease,
    connect,
    disconnect,
    update,
    postControl,
    busy: changingControl,
    takeRequest,
    browserReady,
    browserFailed,
    browserUnavailable,
  } = useComputerControl({
    api,
    desktopId,
    interactive: !props.observeOnly && !props.previewOnly,
    browser: Boolean(browserMode && running && props.visible),
    consumeTakeover: props.consumeTakeover,
  });
  // Unbound desktop previews can paint before hello. Input always needs a fresh
  // socket for this exact grant, even when two windows share the same viewer id.
  const mediaViewer = lease ?? undefined;
  const mediaKey = lease?.expectedGeneration ?? "view";
  const holding = lease !== null;
  const reportHolding = useEffectEvent((value: boolean) => props.onHoldingControl?.(value));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells a keeper (computerKeepAlive) whether closing this window would hand control back
  useEffect(() => reportHolding(holding), [holding]);
  /** The desktop stopped while this window was watching it. */
  const [asleep, setAsleep] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a hidden window stops watching after a while, unless closing its stream would hand control back
  useEffect(() => {
    if (props.visible || holding || !awake) return;
    const timer = window.setTimeout(() => {
      setAwake(false);
      setAsleep(false);
      setStatus(null);
    }, HIDDEN_RELEASE_MS);
    return () => window.clearTimeout(timer);
  }, [props.visible, holding, awake]);
  const [activity, setActivity] = useState<ReadonlyArray<ComputerActivity>>([]);
  const panelId = useId();
  const [panelPreference, setPanelPreference] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [vnc, setVnc] = useState<VncState>("connecting");
  const reportState = (next: VncState) => {
    setVnc(next);
    if (next === "connected") props.onConnected?.();
  };
  // The video stream failed before showing anything on this cloud computer: use noVNC.
  const streamDesktop = desktopId ?? DEFAULT_COMPUTER_DESKTOP_ID;
  const [failedStream, setFailedStream] = useState(() =>
    streamFailed(api, streamDesktop) ? api : null,
  );
  // The client may arrive after mount (offline, or still connecting): look up its record then.
  const [streamApi, setStreamApi] = useState(api);
  if (streamApi !== api) {
    setStreamApi(api);
    setStatus(null);
    setFailedStream(streamFailed(api, streamDesktop) ? api : null);
  }
  const pictureKey = computerPictureKey(props.environmentId, desktopId);
  const picture = useComputerPicture(pictureKey);
  /** Starts (and waits for) the Agent 电脑 again; set while the effect is live. */
  const startRef = useRef<(() => void) | null>(null);
  const [restarting, setRestarting] = useState(false);
  const busy = changingControl || restarting;
  const [now, setNow] = useState(() => Date.now());
  const frameRef = useRef<HTMLDivElement | null>(null);
  const showPointer = useRef<((point: ComputerPointer) => void) | null>(null);
  const driver = drivingThreadId(activity, now);
  const task = useComputerTask(props.environmentId, driver);
  const baseView = computerControlView({ control, viewerId, activity, now });
  // 7.8: the step is the driving thread's own (its todo list) when the Harness keeps one.
  const view: ComputerControlView =
    baseView.kind === "agent" && task !== null
      ? { kind: "agent", working: task.running || baseView.working, step: task.step }
      : baseView;

  const onEvent = useEffectEvent((event: ComputerEvent) => {
    switch (event.type) {
      case "pointer":
        if (event.generation === control?.generation) showPointer.current?.(event);
        return;
      case "control":
        update(event.control, "event");
        return;
      case "status":
        setStatus(event.status);
        setAsleep(event.status.state === "idle");
        update(event.status.control, "event");
        return;
      case "activity":
        setActivity((current) => mergeActivity(current, [event.item]));
        setNow(Date.now());
        return;
      case "clipboard":
        if (props.visible && lease)
          void navigator.clipboard?.writeText(event.text).catch(() => undefined);
        return;
      case "hello":
        connect(event.connectionId);
        if (event.activity) {
          const { reset, items } = event.activity;
          setActivity((current) => (reset ? items : mergeActivity(current, items)));
          setNow(Date.now());
        }
        return;
    }
  });

  const desktopWindow = props.onDesktopOpen !== undefined;
  const pendingOpen = !!props.onDesktopOpen;
  const shouldOpen = useEffectEvent(() => pendingOpen);
  const visible = useEffectEvent(() => props.visible);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the Agent 电脑 on the computer and follows its control and activity
  useEffect(() => {
    if (api === null || browserUnavailable || !awake) return;
    const retry = computerConnectionRetry(() => start());
    const desktopQuery = desktopId ? { desktopId } : undefined;
    let observe = desktopWindow || !!props.observeOnly;
    let sequence = 0;
    const start = (): void => {
      if (retry.signal.aborted) return;
      const request = ++sequence;
      retry.cancel();
      // A hidden window's pending retry must not start a desktop after the user has left.
      const readOnly = observe || !visible();
      if (!readOnly) setAsleep(false);
      const warmed = readOnly ? undefined : takeComputerStart(api, desktopId, retry.signal);
      const timeout = warmed?.timeout ?? AbortSignal.timeout(30_000);
      const options = {
        ...(desktopQuery ? { query: desktopQuery } : {}),
        signal: AbortSignal.any([retry.signal, timeout]),
      };
      const statusRequest = readOnly
        ? api.get<ComputerStatus>(COMPUTER.status, options)
        : (warmed?.pending ?? api.post<ComputerStatus>(COMPUTER.start, undefined, options));
      void statusRequest
        .then((next) => {
          if (retry.signal.aborted || request !== sequence) return;
          setStatus(next);
          setAsleep(readOnly && next.state === "idle");
          if (next.control) update(next.control, "start");
          setError(null);
          if (readOnly && next.state === "idle" && !props.observeOnly) return;
          if (next.state === "starting" || next.state === "idle") {
            retry.schedule(
              next.state === "idle" && props.observeOnly ? IDLE_PREVIEW_POLL_MS : START_RETRY_MS,
            );
          }
        })
        .catch((cause: unknown) => {
          if (retry.signal.aborted || request !== sequence) return;
          if (
            timeout.aborted ||
            (isPacApiError(cause) &&
              // ACO also uses 503 for a missing desktop dependency. Only retry gateway errors.
              (cause.kind === "network" ||
                ["http_502", "http_503", "http_504"].includes(cause.code)))
          ) {
            retry.schedule();
          } else if (isPacApiError(cause) && cause.code === "resource_busy") {
            // A warm-up only takes a free slot. This window may also take an unused desktop's.
            retry.schedule(warmed ? 0 : BUSY_RETRY_MS);
            if (warmed) return;
          }
          setError(isPacApiError(cause) ? cause.message : String(cause));
        });
    };
    // The effect below consumes a local open. Restored windows only check status, including
    // after a connection change, until someone selects the window or presses Start.
    if (!shouldOpen()) start();
    startRef.current = () => {
      observe = !!props.observeOnly;
      start();
    };
    let synced = false;
    let requested = false;
    const loadActivity = () => {
      if (synced || requested || retry.signal.aborted) return;
      requested = true;
      void api
        .get<{ items: ComputerActivity[] }>(COMPUTER.activity, {
          ...(desktopQuery ? { query: desktopQuery } : {}),
          signal: retry.signal,
        })
        .then((result) => {
          if (!synced && !retry.signal.aborted)
            setActivity((current) => mergeActivity(result.items, current));
        })
        .catch(() => undefined);
    };
    const fallback = window.setTimeout(loadActivity, ACTIVITY_FALLBACK_MS);
    const unsubscribe = api.subscribe(
      COMPUTER.events,
      {
        onDisconnect: disconnect,
        onEvent: (message) => {
          if (retry.signal.aborted || !isComputerEvent(message.data)) return;
          if (message.data.type === "hello") {
            window.clearTimeout(fallback);
            if (message.data.activity) synced = true;
            else loadActivity();
          }
          if (message.data.type === "status" && message.data.status.state === "running") {
            sequence++;
            retry.cancel();
            setError(null);
          }
          onEvent(message.data);
        },
      },
      // ACO sends a heartbeat every 15 seconds. Allow two missed beats.
      { query: { viewerId, ...desktopQuery, activity: "sync" }, idleTimeoutMs: 45_000 },
    );
    const tick = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => {
      startRef.current = null;
      disconnect();
      retry.dispose();
      unsubscribe();
      window.clearTimeout(fallback);
      window.clearInterval(tick);
    };
  }, [
    api,
    desktopId,
    viewerId,
    props.observeOnly,
    desktopWindow,
    disconnect,
    update,
    browserUnavailable,
    awake,
  ]);

  const resume = useEffectEvent(() => {
    if (!startRef.current) return;
    if (props.onDesktopOpen) {
      props.onDesktopOpen();
      if (!running) startRef.current();
    } else if (!desktopWindow && asleep) startRef.current();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume a desktop open only once its window and connection are ready
  useEffect(() => {
    if (props.visible && api && awake && !browserUnavailable && (pendingOpen || !desktopWindow))
      resume();
  }, [props.visible, pendingOpen, api, awake, browserUnavailable, desktopWindow]);

  // Automatic browser leases and reconnects call postControl directly.
  const submitControl = (request: ComputerControlRequest) =>
    trackScopedSubmission(props.environmentId, `desktop_control_${request.action}`, () =>
      postControl(request),
    );
  const sendControl = async (request: ComputerControlRequest) => {
    if (!api || busy || !connection) return;
    try {
      await submitControl(request);
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: isPacApiError(cause) ? cause.message : String(cause),
      });
    }
  };
  const restart = async () => {
    if (api === null) return;
    setRestarting(true);
    setError(null);
    try {
      setStatus(
        await trackSubmission(api, "desktop_restart_request", () =>
          api.post<ComputerStatus>(
            COMPUTER.restart,
            undefined,
            desktopId ? { query: { desktopId } } : undefined,
          ),
        ),
      );
      forgetStreamFailure(api, streamDesktop);
      setFailedStream(null);
    } catch (cause) {
      setError(isPacApiError(cause) ? cause.message : String(cause));
    }
    setRestarting(false);
    startRef.current?.();
  };

  const takeControl = () => void sendControl(takeRequest);
  const panelTitle = task
    ? gt({ context: "the agent's task in the Agent computer" })`Task`
    : gt`Agent activity`;
  const video = !browserMode && !!status?.stream && failedStream !== api;
  const handbackTask = control?.waiting.length === 0 ? control.task : undefined;
  const device = props.device === true && !props.browserMode;

  const phoneAgent =
    false;
  const canTakeControl =
    !busy && connection !== null && control !== null && (true);
  const darkViewer = false;
  const expanded = false;

  const panelOpen = running && (panelPreference ?? ((activity.length > 0)));
  // A stopped or starting computer may not report its screen yet.
  const shape = status?.screen;
  const screenRatio =
    shape && shape.width > 0 && shape.height > 0 ? `${shape.width} / ${shape.height}` : undefined;
  const controlButtons =
    running && !props.previewOnly ? (
      view.kind === "you" ? (
        handbackTask ? (
          <DesktopHandbackDialog
            key={handbackTask.generation}
            title={handbackTask.title}
            external={handbackTask.external === true}
            trigger={
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !api}
              >{gt`Hand back control`}</Button>
            }
            submit={(choice) =>
              submitControl({
                viewerId,
                action: "release",
                taskGeneration: handbackTask.generation,
                ...choice,
              })
            }
          />
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !api}
            onClick={() => void sendControl({ viewerId, action: "release" })}
          >
            {control?.waiting.length ? gt`Pass control` : gt`Hand back control`}
          </Button>
        )
      ) : view.kind === "other" && control?.controller !== viewerId ? (
        <>
          <Button
            size="sm"
            variant="outline"
            disabled={!canTakeControl || view.waiting}
            onClick={() => void sendControl({ ...takeRequest, action: "request" })}
          >
            {view.waiting ? <T>Waiting for control…</T> : <T>Request control</T>}
          </Button>
          <Button size="sm" disabled={!canTakeControl} onClick={takeControl}>
            <T>Take over</T>
          </Button>
        </>
      ) : device ? null : (
        <Button size="sm" disabled={!canTakeControl} onClick={takeControl}>
          {(((
            <T>Take over</T>
          )))}
        </Button>
      )
    ) : null;
  return (
    <div
      className={cn(
        "@container/computer flex min-w-0 flex-col text-pac-fg",
        device ? "min-h-max" : "min-h-0 flex-1 bg-pac-base",
      )}
      hidden={!props.visible}
      data-pac-computer-window=""
      data-phone-agent={(undefined)}
      data-pac-dark-viewer={(undefined)}
      data-expanded={(undefined)}
    >
      {!props.browserMode &&
      (running || props.compact || props.titlePicker || props.onClose || props.onExpand) ? (
        <header
          data-phone-inline-controls={(undefined)}
          className={cn(
            "flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1",
            device
              ? "order-last mt-4 rounded-xl bg-pac-card px-3 py-1.5 ring-1 ring-pac-fg/8"
              : "border-b border-pac-fg/8 bg-pac-card px-3 py-1.5",
          )}
        >
          <div className="flex min-w-0 max-w-full items-center gap-3">
            {props.titlePicker ??
              (props.compact && !device ? (
                <SharedTooltipTrigger
                  label={desktopTitle}
                  side="bottom"
                  render={<h2 className="truncate text-pac-sm font-semibold" />}
                >
                  {desktopTitle}
                </SharedTooltipTrigger>
              ) : null)}
            {running ? (
              <span className="hidden min-w-0 items-center gap-2 text-xs text-pac-muted @min-[720px]/computer:flex">
                <MonitorIcon aria-hidden className="size-4 shrink-0" />
                <span className="truncate">{status.os}</span>
                {status.screen.width > 0 && status.screen.height > 0 ? (
                  <span className="font-pac-mono">{resolutionLabel(status.screen)}</span>
                ) : null}
              </span>
            ) : null}
            {running && !props.previewOnly ? (
              <ControlStatus view={view} task={control?.task} />
            ) : null}
          </div>
          <div className="ms-auto flex max-w-full shrink-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
            {running && !props.compact && !phoneAgent ? (
              <ComputerTool
                label={panelTitle}
                panelId={panelId}
                expanded={panelOpen}
                onClick={() => setPanelPreference(!panelOpen)}
              >
                <PanelRightIcon className="hidden size-4 @min-[800px]/computer:block" />
                <PanelBottomIcon className="size-4 @min-[800px]/computer:hidden" />
              </ComputerTool>
            ) : null}
            {running ? (
              <ComputerTool
                label={(gt`Full screen`)}
                onClick={() => {
                  void frameRef.current?.requestFullscreen?.().catch(() => undefined);
                }}
              >
                <Maximize2Icon className="size-3.5" />
              </ComputerTool>
            ) : null}
            {(controlButtons)}
            {props.onExpand ? (
              <ComputerTool label={gt`Open in Desktop`} onClick={props.onExpand}>
                <ExternalLinkIcon className="size-3.5" />
              </ComputerTool>
            ) : null}
            {props.onClose ? (
              <ComputerTool label={gt`Close`} onClick={props.onClose}>
                <XIcon className="size-3.5" />
              </ComputerTool>
            ) : null}
          </div>
        </header>
      ) : null}
      <div
        data-computer-content=""
        className="flex min-h-0 flex-1 flex-col @min-[800px]/computer:flex-row"
      >
        <ComputerDeviceFrame device={device}>
          <div
            ref={frameRef}
            data-computer-frame=""
            className={
              device
                ? "relative aspect-[16/10] w-full overflow-hidden rounded-sm bg-black [&:fullscreen]:aspect-auto [&:fullscreen]:rounded-none"
                : "relative min-h-0 min-w-0 flex-1 bg-pac-fg/4 [&:fullscreen]:bg-black"
            }
            style={device && screenRatio ? { aspectRatio: screenRatio } : undefined}
          >
            {props.visible && running && (!browserMode || browserReady) ? (
              video ? (
                <ComputerStreamView
                  key={mediaKey}
                  api={api}
                  desktopId={desktopId}
                  viewer={mediaViewer}
                  viewOnly={!lease}
                  pictureKey={pictureKey}
                  onState={reportState}
                  onClipboard={(text) =>
                    void navigator.clipboard?.writeText(text).catch(() => undefined)
                  }
                  onUnavailable={() => {
                    rememberStreamFailure(api, streamDesktop);
                    setFailedStream(api);
                  }}
                />
              ) : (
                <VncView
                  browser={!!browserMode}
                  key={mediaKey}
                  api={api}
                  desktopId={desktopId}
                  viewer={mediaViewer}
                  viewOnly={!lease}
                  pictureKey={browserMode ? null : pictureKey}
                  onState={reportState}
                  onClipboard={(text) =>
                    void navigator.clipboard?.writeText(text).catch(() => undefined)
                  }
                />
              )
            ) : null}
            {props.visible &&
            running &&
            vnc === "connected" &&
            connection &&
            !props.browserMode &&
            !props.previewOnly &&
            !props.observeOnly &&
            control?.controller === null &&
            !control.task?.paused &&
            view.kind === "agent" ? (
              <ComputerAgentOverlay
                key={`${connection.connectionId}:${control.generation}`}
                showPointer={showPointer}
                embeddedCursor={video}
                working={view.working && activity.at(-1)?.status === "ok"}
              />
            ) : null}
            {browserFailed ? (
              <ComputerNotice title={gt`Could not open ${{ name: "Chrome" }}`} detail={undefined}>
                <Button variant="outline" onClick={props.onReconnect}>{gt`Retry`}</Button>
              </ComputerNotice>
            ) : asleep && !props.previewOnly && !props.observeOnly ? (
              <ComputerNotice
                asleep
                title={gt`The Agent computer is asleep`}
                detail={
                  // ACO names a phase only when it stopped the desktop for another one.
                  status?.phase
                    ? gt`It was stopped to make room for another desktop. Files and logins are saved.`
                    : undefined
                }
              >
                <Button
                  variant="outline"
                  onClick={() => (browserMode ? props.onReconnect() : startRef.current?.())}
                >{gt`Start`}</Button>
              </ComputerNotice>
            ) : (
              <ComputerCover
                browser={!!props.browserMode}
                phoneBrowser={false}
                onReconnect={props.onReconnect}
                previewOnly={!!props.previewOnly}
                online={props.api !== null}
                status={
                  wrongDesktop
                    ? {
                        ...identity.data!,
                        state: "unsupported",
                        message: gt`Update the server to enable it.`,
                      }
                    : status
                }
                error={identity.error?.message ?? error}
                vnc={browserMode && !browserReady ? "connecting" : vnc}
                picture={picture}
                busy={busy}
                onRestart={identity.error ? identity.reload : () => void restart()}
              />
            )}
            {device &&
            running &&
            vnc === "connected" &&
            !props.previewOnly &&
            !props.observeOnly &&
            view.kind !== "you" ? (
              <button
                type="button"
                data-pac-computer-take-over=""
                disabled={!canTakeControl}
                onClick={takeControl}
                className="group absolute inset-0 z-20 flex cursor-pointer items-center justify-center outline-none transition-colors hover:bg-black/25 focus-visible:bg-black/25 disabled:cursor-default disabled:hover:bg-transparent"
              >
                <span className="flex items-center gap-1.5 rounded-full bg-black/75 px-3.5 py-2 text-xs font-medium text-white opacity-0 shadow-lg backdrop-blur-sm transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 group-disabled:hidden [@media(hover:none)]:opacity-100">
                  <MousePointerClickIcon aria-hidden className="size-3.5" />
                  {gt`Click to take over`}
                </span>
              </button>
            ) : null}
          </div>
        </ComputerDeviceFrame>
        {!props.compact ? (
          <aside
            id={panelId}
            hidden={!panelOpen || (false)}
            aria-label={panelTitle}
            className="flex h-[38%] min-h-0 shrink-0 flex-col border-t border-pac-fg/8 bg-pac-card @min-[800px]/computer:h-auto @min-[800px]/computer:w-[clamp(16rem,26cqw,20rem)] @min-[800px]/computer:border-t-0 @min-[800px]/computer:border-l"
          >
            <h3 className="flex h-11 shrink-0 items-center px-4 text-pac-sm font-semibold">
              {panelTitle}
            </h3>
            {task !== null && driver !== null ? (
              <TaskPanel task={task} threadId={driver} environmentId={props.environmentId} />
            ) : (
              <ActivityList items={activity} environmentId={props.environmentId} />
            )}
          </aside>
        ) : null}
      </div>

    </div>
  );
}

function ComputerTool(props: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly panelId?: string;
  readonly expanded?: boolean;
}) {
  return (
    <SharedTooltipTrigger
      label={props.label}
      side="bottom"
      render={
        <Button
          size="icon-sm"
          variant={props.expanded ? "secondary" : "ghost-muted"}
          aria-label={props.label}
          aria-controls={props.panelId}
          aria-expanded={props.expanded}
          onClick={props.onClick}
        />
      }
    >
      {props.children}
    </SharedTooltipTrigger>
  );
}

/** A monitor drawn around the picture: dark bezel, chin and stand. Without `device`, the picture alone. */
function ComputerDeviceFrame(props: { readonly device: boolean; readonly children: ReactNode }) {
  if (!props.device) return props.children;
  return (
    <div data-pac-computer-device="" className="mx-auto w-full max-w-[34rem] select-none">
      <div className="rounded-pac-card bg-pac-bezel p-1.5 pb-0 shadow-pac-device ring-1 ring-black/30 dark:ring-white/12">
        {props.children}
        <div aria-hidden className="flex h-4 items-center justify-center">
          <span className="size-1 rounded-full bg-white/25" />
        </div>
      </div>
      <div
        aria-hidden
        className="mx-auto h-6 w-[20%] bg-linear-to-b from-pac-fg/22 to-pac-fg/10 [clip-path:polygon(14%_0,86%_0,100%_100%,0_100%)]"
      />
      <div aria-hidden className="mx-auto h-1.5 w-[36%] rounded-full bg-pac-fg/16" />
    </div>
  );
}

function ControlStatus(props: {
  readonly view: ComputerControlView;
  readonly task: ComputerControlState["task"];
}) {
  const gt = useGT();
  const { view } = props;
  const text =
    view.kind === "you"
      ? props.task
        ? gt`Waiting for you to hand back control`
        : gt`You are in control`
      : props.task?.paused
        ? gt`Draft paused`
        : view.kind === "other"
          ? view.label
            ? gt`${{ name: view.label }} is in control`
            : gt`Another viewer is in control`
          : view.working
            ? gt`Agent is working · step ${{ step: view.step }}`
            : gt`Agent can act · you are watching`;
  const working = !props.task?.paused && view.kind === "agent" && view.working;
  return (
    <SharedTooltipTrigger
      label={text}
      side="bottom"
      render={<span className="flex min-w-0 items-center gap-2 text-xs text-pac-muted" />}
    >
      {view.kind === "you" ? (
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-pac-ok" />
      ) : (
        <PacStatusDot status={working ? "running" : props.task?.paused ? "decision" : "idle"} />
      )}
      <span className="truncate">{text}</span>
    </SharedTooltipTrigger>
  );
}

function ComputerCover(props: {
  readonly browser: boolean;
  readonly phoneBrowser: boolean;
  readonly onReconnect: () => void;
  readonly previewOnly: boolean;
  readonly online: boolean;
  readonly status: ComputerStatus | null;
  readonly error: string | null;
  readonly vnc: VncState;
  /** The last frame seen of this desktop, shown while the picture comes back. */
  readonly picture: string | null;
  readonly busy: boolean;
  readonly onRestart: () => void;
}) {
  const gt = useGT();
  const { status } = props;
  if (!props.online) {
    return (
      <ComputerNotice title={gt`Offline`} detail={gt`The picture comes back when you reconnect.`} />
    );
  }
  if (status?.state === "unsupported") {
    return (
      <ComputerNotice
        title={gt`This computer cannot run the Agent computer`}
        detail={status.message}
      />
    );
  }
  if (status?.state === "failed" || (props.error !== null && status?.state !== "running")) {
    return (
      <ComputerNotice
        title={gt`The Agent computer did not start`}
        detail={props.error ?? status?.message}
      >
        {status?.state === "failed" && status.setupCommand ? (
          <CommandBlock className="max-w-full" command={status.setupCommand} />
        ) : null}
        <Button variant="outline" disabled={props.busy} onClick={props.onRestart}>
          <T>Restart</T>
        </Button>
      </ComputerNotice>
    );
  }
  if (status?.state === "running" && props.vnc === "connected") return null;
  if (props.browser && !props.phoneBrowser) {
    return <PacLoaderBlock page className="absolute inset-0 items-center bg-pac-base" />;
  }
  const starting = status?.state === "idle" || status?.state === "starting";
  const label =
    status === null
      ? gt`Connecting to your computer…`
      : starting
        ? status.phase || gt`Starting the virtual desktop…`
        : props.vnc === "disconnected"
          ? gt`Reconnecting…`
          : gt`Opening the picture…`;
  if (props.phoneBrowser) {
    return (
      <div data-phone-browser-status="" role="status">
        <Spinner />
        <span>{label}</span>
        {props.vnc === "disconnected" && !starting && (
          <button
            type="button"
            disabled={props.busy}
            onClick={props.onReconnect}
          >{gt`Reconnect`}</button>
        )}
      </div>
    );
  }
  // A desktop that is starting again no longer looks like its last frame.
  if (props.picture && !starting) {
    return (
      <div
        role="status"
        data-pac-computer-picture=""
        className="absolute inset-0 z-10 flex items-center justify-center overflow-hidden"
      >
        <img
          alt=""
          src={props.picture}
          draggable={false}
          className="absolute inset-0 size-full object-contain brightness-75 select-none"
        />
        {/* A miniature keeps the picture quiet, as its launch screen does. */}
        <span
          className={
            props.previewOnly
              ? "sr-only"
              : "relative max-w-[calc(100%-2rem)] truncate rounded-full bg-black/75 px-3.5 py-2 text-xs font-medium text-white shadow-lg backdrop-blur-sm"
          }
        >
          {label}
        </span>
      </div>
    );
  }
  return <ComputerLaunchScreen label={label} previewOnly={props.previewOnly} />;
}

function ComputerNotice(props: {
  readonly title: string;
  readonly detail: string | undefined;
  /** Stopped on purpose, not by a problem. */
  readonly asleep?: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <div
      data-computer-notice=""
      className="scrollbar-gutter-both absolute inset-0 flex flex-col items-center justify-center-safe overflow-y-auto bg-pac-base p-5 text-center"
    >
      <div className="flex w-full max-w-md flex-col items-center gap-4 pointer-coarse:[&>button]:min-h-11 pointer-coarse:[&>button]:min-w-24">
        <div role="status" className="flex max-w-full flex-col items-center gap-2 wrap-anywhere">
          <span
            aria-hidden
            className="mb-2 grid size-12 place-items-center rounded-full bg-pac-fg/5"
          >
            {props.children && !props.asleep ? (
              <TriangleAlertIcon className="size-5.5 text-pac-bad" />
            ) : (
              <MonitorOffIcon className="size-5.5 text-pac-muted" />
            )}
          </span>
          <h2 className="text-base/6 font-semibold">{props.title}</h2>
          {props.detail ? (
            <p className="text-sm/5.5 whitespace-pre-wrap text-pac-muted">{props.detail}</p>
          ) : null}
        </div>
        {props.children}
      </div>
    </div>
  );
}

/** The task of the thread driving the Agent 电脑, from the same thread events the workspace shows. */
function useComputerTask(
  environmentId: EnvironmentId | null,
  threadId: string | null,
): ComputerTask | null {
  const state = useEnvironmentThread(
    environmentId,
    threadId === null ? null : ThreadId.make(threadId),
  );
  const projection = Option.getOrNull(state.data);
  if (projection === null || threadId === null) return null;
  return computerTask({
    title: projection.thread.title,
    runs: projection.runs,
    turnItems: projection.turnItems as ReadonlyArray<TaskTurnItem>,
  });
}

/** 任务: the thread's title and its steps; a click opens the thread in the workspace. */
function TaskPanel(props: {
  readonly task: ComputerTask;
  readonly threadId: string;
  readonly environmentId: EnvironmentId | null;
}) {
  const navigate = useNavigate();
  const { task } = props;
  const open =
    props.environmentId === null
      ? undefined
      : () =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId: props.environmentId!, threadId: props.threadId },
          });
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" data-pac-computer-task="">
      <button
        type="button"
        disabled={open === undefined}
        onClick={open}
        className="px-2 pb-3 text-left text-sm/5.5 font-semibold wrap-anywhere enabled:hover:underline"
      >
        {task.title}
      </button>
      <ol className="flex flex-col gap-1">
        {task.steps.map((step) => (
          <TaskStepRow key={step.id} step={step} onOpen={open} />
        ))}
      </ol>
    </div>
  );
}

function TaskStepRow(props: {
  readonly step: TaskStep;
  readonly onOpen: (() => void) | undefined;
}) {
  const { step } = props;
  return (
    <li>
      <button
        type="button"
        disabled={props.onOpen === undefined}
        onClick={props.onOpen}
        className={cn(
          "flex w-full items-start gap-2.5 rounded-lg border px-2 py-2.5 text-left wrap-anywhere",
          step.state === "active"
            ? "border-pac-running-blue/20 bg-pac-running-blue/6"
            : "border-transparent enabled:hover:bg-foreground/5",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full",
            step.state === "done" && "bg-success/15 text-success",
            step.state === "failed" && "bg-destructive/15 text-destructive",
            step.state === "active" && "border-2 border-pac-running-blue",
            step.state === "pending" && "border border-muted-foreground/60",
          )}
        >
          {step.state === "done" ? <CheckIcon className="size-3" /> : null}
          {step.state === "failed" ? <XIcon className="size-3" /> : null}
          {step.state === "active" ? (
            <span className="size-2 rounded-full bg-pac-running-blue" />
          ) : null}
        </span>
        <span className="min-w-0">
          <span
            className={cn(
              "block text-sm",
              step.state === "pending" ? "text-muted-foreground" : "text-foreground",
              step.state === "active" && "font-medium",
            )}
          >
            {step.text}
          </span>
          {step.detail ? (
            <span className="block font-mono text-xs text-muted-foreground">{step.detail}</span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

function ActivityList(props: {
  readonly items: ReadonlyArray<ComputerActivity>;
  readonly environmentId: EnvironmentId | null;
}) {
  const navigate = useNavigate();
  const locale = useLocale();
  const items = props.items.toReversed();
  if (items.length === 0) {
    return (
      <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-3 overflow-y-auto px-5 pb-5 text-center text-pac-muted">
        <span
          aria-hidden
          className="grid size-12 shrink-0 place-items-center rounded-full bg-pac-fg/5"
        >
          <ActivityIcon className="size-5.5" />
        </span>
        <p className="max-w-56 text-pac-sm/5 text-balance">
          <T>When an agent uses the Agent computer, each step shows up here.</T>
        </p>
      </div>
    );
  }
  return (
    <ol className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2 pb-3">
      {items.map((item) => {
        const threadId = item.threadId;
        const open =
          threadId && props.environmentId
            ? () =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: { environmentId: props.environmentId!, threadId },
                })
            : undefined;
        return (
          <li key={item.id}>
            <button
              type="button"
              disabled={open === undefined}
              onClick={open}
              className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2.5 text-left wrap-anywhere enabled:hover:bg-foreground/5"
            >
              <span
                className={cn(
                  "mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full",
                  item.status === "ok"
                    ? "bg-success/15 text-success"
                    : "bg-destructive/15 text-destructive",
                )}
              >
                {item.status === "ok" ? (
                  <CheckIcon className="size-3" />
                ) : (
                  <XIcon className="size-3" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm/5.5 text-pac-fg">{item.summary}</span>
                <span className="mt-1 flex items-baseline gap-2 text-xs text-pac-muted">
                  <span className="min-w-0 font-mono">{item.tool}</span>
                  <time className="ms-auto shrink-0 tabular-nums" dateTime={item.at}>
                    {new Date(item.at).toLocaleTimeString(locale)}
                  </time>
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
