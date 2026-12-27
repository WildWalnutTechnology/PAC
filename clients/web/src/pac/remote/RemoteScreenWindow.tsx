import { appUsage } from "../analytics";
import { pacApiScope } from "../cache/pacCache";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  PacLinkedDevice,
  PacRemoteScreenBridge,
  PacScreenCodec,
  PacScreenQuality,
  PacScreenRoute,
  PacScreenStartupStage,
} from "@t3tools/pac-contracts";
import { PAC_SCREEN_MAX_DISPLAYS, PAC_SCREEN_MAX_VIRTUAL_DISPLAYS } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import {
  ActivityIcon,
  ArrowLeftRightIcon,
  ChevronDownIcon,
  ClipboardIcon,
  FolderIcon,
  KeyboardIcon,
  LogOutIcon,
  Maximize2Icon,
  MicIcon,
  Minimize2Icon,
  MonitorIcon,
  Settings2Icon,
  ScanIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { openClipboardPaste } from "./clipboardTransfer";
import type { PacApi } from "../api";
import { PacMorphIcon } from "../PacMorphIcon";
import { registerLocalControlPanel } from "../connection/localControlPanels";
import { useRemoteKeyboardCapture } from "../connection/remoteKeyboardCapture";
import { screenErrorToBlocker } from "../connection/remoteScreenAccess";
import type { MobileScreen } from "../connection/mobileScreen";
import {
  createClipboardSync,
  readClipboardImage,
  settleWithin,
  writeClipboardImage,
  type ClipboardProblem,
} from "../connection/remoteScreenClipboard";
import { remoteScreenPainter } from "../connection/remoteScreenDecoder";
import type { CopiedDeviceFiles } from "../connection/remoteScreenProtocol";
import {
  bindLocalScreenClick,
  bindRemoteInput,
  bindRemoteView,
} from "../connection/remoteScreenInput";
import { usePaperTouch } from "../shell/pacPhone";
import { ScreenLinkNotice, ScreenTools, ScreenTrackpad } from "../touch/ScreenTools";
import { pasteScreenText, sendScreenKeys } from "../touch/screenKeys";
import { comboInputs, keyCombos } from "../connection/remoteScreenKeys";
import {
  readRemoteScreenPrefs,
  writeRemoteScreenPrefs,
  type RemoteScreenPrefs,
} from "../connection/remoteScreenPrefs";
import {
  INITIAL_SCREEN_STATE,
  startRemoteScreen,
  type HevcFallback,
  type ScreenSession,
  type ScreenOpening,
  type ScreenSessionState,
} from "../connection/remoteScreenSession";
import { PillButton, StatusDot } from "../settings/ui";
import { RemoteFilesPanel, RemoteTransferList, useRemoteTransfers } from "./RemoteFiles";
import { RemoteAudio, type RemoteAudioHandle } from "./RemoteAudio";
import { useRemoteMicrophone } from "./RemoteMicrophone";
import { RemoteTerminal, RemoteTerminalButton } from "./RemoteTerminal";
import { RemoteCapture, type RemoteCaptureHandle } from "./RemoteCapture";
import type { RemoteSessionControls } from "./RemoteSessions";
import { CompactControls, useCompactViewer } from "./RemoteCompact";
import { useMappedDrive } from "./useMappedDrive";
import { RemoteControlCenter } from "./RemoteControlCenter";
import { RemoteGamepad } from "./RemoteGamepad";
import { pictureStyle, ScreenPointer, useScreenViewport } from "../connection/useScreenViewport";
import { RemoteKeyboardDeck } from "./RemoteKeyboardDeck";
import { RemoteInk } from "./RemoteInk";
import { RemoteMiniPlayer, type RemoteMiniPlayerHandle } from "./RemoteMiniPlayer";
import { RemoteScreenLoading } from "./RemoteScreenLoading";
import { RemoteShortcutSettings } from "./RemoteShortcutSettings";
import { RemoteUnavailable } from "./RemoteUnavailable";
import { useRemoteShortcuts } from "./useRemoteShortcuts";

/** The clipboard text waits this long at most before the paste key goes out. */
const PASTE_WAIT_MS = 1_000;
/** An image takes longer than text. Later than this the paste key goes out without it. */
const IMAGE_PASTE_WAIT_MS = 5_000;
/** Larger pastes do not hold back other input; the paste key is dropped instead. */
const FILE_PASTE_WAIT_BYTES = 16 * 1024 * 1024;
/** How close to the top edge the pointer brings the toolbar back in full screen. */
const REVEAL_EDGE_PX = 8;

const REMOTE_UI_SELECTOR =
  '[role="toolbar"], [role="menu"], [data-slot="menu-popup"], [role="dialog"], [role="alertdialog"], [data-pac-remote-files], [data-pac-remote-center], [data-pac-remote-terminal], input, textarea, select, button, a[href], [contenteditable="true"], [contenteditable="plaintext-only"]';

const isInRemoteUi = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(REMOTE_UI_SELECTOR) !== null;

function droppedFiles(transfer: DataTransfer) {
  return Array.from(transfer.items)
    .filter((item) => item.kind === "file" && !item.webkitGetAsEntry?.()?.isDirectory)
    .flatMap((item) => item.getAsFile() ?? []);
}

const scheduledFocusFrames = new WeakMap<HTMLCanvasElement, number>();

function cancelCanvasFocus(surface: HTMLCanvasElement) {
  const id = scheduledFocusFrames.get(surface);
  if (id !== undefined) {
    window.cancelAnimationFrame(id);
    scheduledFocusFrames.delete(surface);
  }
}

function scheduleCanvasFocus(surface: HTMLCanvasElement | null, force = true) {
  if (!surface || (!force && isInRemoteUi(document.activeElement))) return;
  surface.focus({ preventScroll: true });
  cancelCanvasFocus(surface);
  const id = window.requestAnimationFrame(() => {
    if (scheduledFocusFrames.get(surface) === id) scheduledFocusFrames.delete(surface);
    if (surface.isConnected && (force || !isInRemoteUi(document.activeElement))) {
      surface.focus({ preventScroll: true });
    }
  });
  scheduledFocusFrames.set(surface, id);
}

function bindStandaloneFocus(
  surface: HTMLCanvasElement,
  onUiFocus: (focused: boolean) => void,
): () => void {
  const controller = new AbortController();
  document.addEventListener("focusin", (event) => onUiFocus(isInRemoteUi(event.target)), {
    signal: controller.signal,
  });
  document.addEventListener("focusout", (event) => onUiFocus(isInRemoteUi(event.relatedTarget)), {
    signal: controller.signal,
  });
  window.addEventListener(
    "focus",
    () => {
      if (!isInRemoteUi(document.activeElement)) surface.focus({ preventScroll: true });
    },
    { signal: controller.signal },
  );
  return () => controller.abort();
}

type Notice =
  | "pointer"
  | ClipboardProblem
  | "video-fallback"
  | "h264-fallback"
  | "hevc-fallback"
  | "hevc-slow"
  | "hevc444-off"
  | "display-busy"
  | "display-failed"
  | "files-failed"
  | "files-sending"
  | "files-ready"
  | "files-too-many"
  | "files-folders"
  | "files-copied";

const HEVC_NOTICES = {
  failed: "hevc-fallback",
  slow: "hevc-slow",
  color: "hevc444-off",
} as const satisfies Record<HevcFallback, Notice>;

interface SessionRequest {
  readonly route: PacScreenRoute;
  readonly pacVideoOnly?: boolean;
  readonly keepViewOnly?: boolean;
  /** Bumped to open a new session with the same choices. */
  readonly attempt: number;
}

interface KeyboardLock {
  readonly lock?: () => Promise<void>;
  readonly unlock?: () => void;
}

function ToolbarButton(props: ComponentProps<"button"> & { readonly pressed?: boolean }) {
  const { pressed, className, ...rest } = props;
  return (
    <button
      type="button"
      aria-pressed={pressed}
      {...rest}
      className={cn(
        "inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-2 text-sm whitespace-nowrap pointer-coarse:min-h-11 pointer-coarse:min-w-11 leading-5 text-foreground outline-none transition-colors hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent aria-pressed:bg-foreground/10 [&_svg]:size-4 [&_svg]:shrink-0",
        className,
      )}
    />
  );
}

function ToolbarChoice<V extends string>(props: {
  readonly label: string;
  readonly icon?: ReactNode;
  readonly className?: string;
  readonly display: ReactNode;
  readonly value: V;
  readonly options: ReadonlyArray<{
    readonly value: V;
    readonly label: ReactNode;
    readonly disabled?: boolean;
  }>;
  readonly onChange: (value: V) => void;
  readonly disabled?: boolean;
  /** Commands under the choices. */
  readonly actions?: ReactNode;
}) {
  const valueId = useId();
  return (
    <Menu>
      <MenuTrigger
        disabled={props.disabled}
        render={
          <ToolbarButton
            aria-label={props.label}
            aria-describedby={valueId}
            title={props.label}
            className={props.className}
          />
        }
      >
        {props.icon}
        <span
          id={valueId}
          className={cn(
            "flex max-w-40 items-center gap-1.5",
            props.icon && "@max-[1080px]/viewer:hidden",
          )}
        >
          {props.display}
        </span>
        <ChevronDownIcon
          className={cn(
            "opacity-65 @max-[440px]/viewer:hidden",
            props.icon && "@max-[1080px]/viewer:hidden",
          )}
        />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuRadioGroup
          value={props.value}
          onValueChange={(value: unknown) => {
            const next = props.options.find((option) => option.value === value);
            if (next && !next.disabled) props.onChange(next.value);
          }}
        >
          {props.options.map((option) => (
            <MenuRadioItem
              key={option.value}
              value={option.value}
              disabled={option.disabled}
              closeOnClick
            >
              {option.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        {props.actions}
      </MenuPopup>
    </Menu>
  );
}

/** Control surfaces request control. Sidebar thumbnails never bind input or share the clipboard. */
export function RemoteScreenWindow(props: {
  readonly api: PacApi;
  readonly device: PacLinkedDevice;
  /** Omit to let the device negotiate H.264 when available. */
  readonly initialCodec?: PacScreenCodec | undefined;
  /** The desktop App's id of the cloud computer, for direct connections. */
  readonly computerId: string | null;
  readonly bridge: PacRemoteScreenBridge | null;
  readonly mobile?: MobileScreen | null | undefined;
  readonly onClose: () => void;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly sessions?: RemoteSessionControls | undefined;
  readonly onConnected?: ((mode: "view" | "control") => void) | undefined;
  readonly initialMode?: "control" | "view" | undefined;
  readonly opening?: ScreenOpening | undefined;
  readonly filesOnly?: boolean | undefined;
  readonly canPinDeviceFiles?: boolean;
  readonly embedded?: boolean;
  readonly thumbnail?: boolean;
  readonly previewDisplay?: number;
  readonly onPreviewSwap?: (() => void) | undefined;
  readonly onPreviewFloating?: (active: boolean) => void;
  readonly localPanel?: boolean;
  /** Share only this window of the device (an app name, window id or simulator alias). */
  readonly window?: string | undefined;
}) {
  const gt = useGT();
  const {
    change: changeCompact,
    opacity: compactOpacity,
    failed: compactFailed,
  } = useCompactViewer(props.bridge, props.sessions?.onCompact);
  const floating = compactOpacity !== null;
  const standby = props.sessions?.foreground === false;
  const wall = props.sessions?.wall === true;
  const trimmed = floating || wall;
  const touch = usePaperTouch() && !props.localPanel && !props.thumbnail && !trimmed;
  const { api, device, computerId, bridge } = props;
  const canDirect = bridge !== null || !!props.mobile;
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const hdrVideo = useRef<HTMLVideoElement>(null);
  const audio = useRef<RemoteAudioHandle>(null);
  const capture = useRef<RemoteCaptureHandle>(null);
  const mini = useRef<RemoteMiniPlayerHandle>(null);
  const reported = useRef(false);
  const connected = useEffectEvent((mode: "view" | "control") => {
    if (!reported.current && !props.thumbnail && !standby && !wall && !props.localPanel) {
      reported.current = true;
      appUsage(pacApiScope(api)).action(`remote_${mode}_connected`);
    }
    if (!props.thumbnail) props.onConnected?.(mode);
  });
  /** The area the picture is drawn in; its size in device pixels caps the encoded size. */
  const stage = useRef<HTMLDivElement>(null);
  const trackpad = useRef<HTMLDivElement>(null);
  const toggleKeyboard = useRef<(() => void) | null>(null);
  const openTouchPad = useRef<(() => void) | null>(null);
  const resume = useRef<HTMLButtonElement>(null);
  const session = useRef<ScreenSession | null>(null);
  const previewTarget = useRef(props.previewDisplay);
  const clipboard = useRef<ReturnType<typeof createClipboardSync> | null>(null);
  const [prefs, setPrefs] = useState<RemoteScreenPrefs>(() => {
    const saved = readRemoteScreenPrefs(device.id);
    return props.thumbnail ? { ...saved, quality: "smooth", clipboard: false } : saved;
  });
  const prefsAtStart = useRef(prefs);
  const jpegOnly = useRef(false);
  /** HEVC failed or was too slow here. The saved choice stays; reconnects in this window use H.264. */
  const hevcBlocked = useRef(false);
  /** Virtual displays leave with a session; a reconnect asks for as many again. */
  const virtualDisplays = useRef(0);
  const [request, setRequest] = useState<SessionRequest>(() => ({
    route: prefs.route === "direct" && !canDirect ? "auto" : prefs.route,
    attempt: 0,
  }));
  const [state, setState] = useState<ScreenSessionState>(INITIAL_SCREEN_STATE);
  const [painted, setPainted] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [released, setPaused] = useState(false);
  /** Watching by choice: the session keeps its control, and this window sends none. */
  const [viewing, setViewing] = useState(false);
  const paused = released || viewing || standby || floating;
  const [fullscreen, setFullscreen] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const {
    viewportSize,
    fitPicture,
    pointer,
    showPointer,
    sendInput,
    keyboardRef,
    onPan,
    onPinch,
    zoom,
    zoomed,
    toggleZoom,
    originalSize,
    changeZoom,
    toggleOriginal,
  } = useScreenViewport(stage, canvas, session, touch);
  const [deck, setDeck] = useState(false);
  const [padTarget, setPadTarget] = useState<HTMLDivElement | null>(null);
  const [sideDisplay, setSideDisplay] = useState<number | null>(null);
  const [sideFloating, setSideFloating] = useState(false);
  const [center, setCenter] = useState(false);
  const [terminal, setTerminal] = useState(false);
  const [ink, setInk] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [copiedFiles, setCopiedFiles] = useState<CopiedDeviceFiles | null>(null);
  const pastingFiles = useRef(false);
  const [canvasFocused, setCanvasFocused] = useState(false);
  const [uiFocused, setUiFocused] = useState(false);
  const rttId = useId();
  const transfers = useRemoteTransfers(api, device);
  const filesAllowed = props.canPinDeviceFiles === true;
  /** A browser hands over copied files with the shortcut itself; the desktop App on request. */
  const nativePaste = filesAllowed && !bridge?.pasteFiles;

  const ready = state.phase === "ready";
  const upgraded = ready && (state.protocol ?? 1) >= 2;
  const viewOnly = props.initialMode === "view" || request.keepViewOnly === true;
  const watching = viewOnly || state.mode === "view";
  const hasControl =
    !viewOnly &&
    !terminal &&
    !ink &&
    !props.thumbnail &&
    ready &&
    state.mode === "control" &&
    painted &&
    !paused;
  const foreground = useEffectEvent(() => !standby && !floating);
  const playAudio = useEffectEvent((samples: Int16Array) => {
    if (!standby) audio.current?.play(samples);
  });
  const controlSurface = hasControl && state.switchingDisplay === null;
  const controlling = controlSurface && !state.stalled;
  const canMapDrive =
    hasControl &&
    filesAllowed &&
    !!bridge?.supportsDrive &&
    state.host.supportsDrive &&
    !props.embedded &&
    !props.localPanel &&
    !props.window &&
    !touch;
  const {
    state: drive,
    start: startDrive,
    stop: stopDrive,
    receive: receiveDrive,
  } = useMappedDrive(canMapDrive, device.id, session);
  const keyboardActive =
    controlling && !props.localPanel && (props.embedded ? canvasFocused : !uiFocused);
  const clipboardSyncing = !props.localPanel && controlling && upgraded && prefs.clipboard;
  const clipboardFocused = clipboardSyncing && (!props.embedded || canvasFocused);
  // A slow clipboard read can finish between a native blur and the React focus update.
  const canShareClipboard = useEffectEvent(
    () =>
      clipboardSyncing &&
      (!props.embedded || (document.hasFocus() && document.activeElement === canvas.current)),
  );
  // The device leaves its cursor out of the video and syncs the shape: show this computer's
  // cursor with the remote shape. Devices without cursor sync still bake it in, so hide ours.
  const remoteCursor =
    controlling && !props.localPanel && state.cursorSync ? (state.cursor ?? "default") : null;
  const ended = state.phase === "failed" || state.phase === "ended";
  const unavailableReason = state.phase === "failed" ? screenErrorToBlocker(state.errorCode) : null;
  const effectiveRoute: PacScreenRoute =
    request.route === "direct" && !canDirect ? "auto" : request.route;

  useRemoteKeyboardCapture(keyboardActive, bridge);
  const microphone = useRemoteMicrophone({
    available: hasControl && !props.localPanel && state.supportsMicrophone,
    enabled: state.microphone,
    canStart: async () =>
      Boolean(root.current?.getClientRects().length && (await bridge?.canStartMicrophone?.())),
    setEnabled: (enabled) => session.current?.settings({ microphone: enabled }),
    send: (pcm) => session.current?.sendMicrophone(pcm),
  });
  const stopMicrophone = microphone.stop;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- suspend, lock and account changes must also cancel a pending permission prompt
  useEffect(() => bridge?.onMicrophoneStop?.(stopMicrophone), [bridge, stopMicrophone]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hidden Electron windows can continue receiving frames and clipboard events
  useEffect(
    () =>
      bridge?.onClientLocked?.(() => {
        stopMicrophone();
        stopDrive();
        void changeCompact(null);
        clipboard.current?.cancel();
        session.current?.stop();
        void capture.current?.finish();
        setSideDisplay(null);
        setDeck(false);
        setCenter(false);
        setInk(false);
        setFilesOpen(false);
      }),
    [bridge, stopMicrophone, changeCompact, stopDrive],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a parked thread panel can be hidden while the Electron window stays visible
  useEffect(() => {
    const surface = root.current;
    if (!microphone.active || !surface || !props.embedded) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => !entry.isIntersecting)) stopMicrophone();
    });
    observer.observe(surface);
    return () => observer.disconnect();
  }, [microphone.active, props.embedded, stopMicrophone]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an ended or background screen cannot keep the native window floating
  useEffect(() => {
    if (ended || standby) void changeCompact(null);
    if (!standby && !floating) return;
    stopMicrophone();
    if (document.pointerLockElement === canvas.current && canvas.current)
      document.exitPointerLock?.();
  }, [standby, ended, floating, stopMicrophone, changeCompact]);

  // Account discovery can finish after the relay is already streaming. Read the direct
  // connection details at the next explicit start, without tearing down an approved session.
  const readConnection = useEffectEvent(() => ({
    computerId,
    bridge,
    mobile: props.mobile,
    touch,
    route: effectiveRoute,
    opening: request.attempt === 0 ? props.opening : undefined,
    directAvailable: request.attempt === 0 ? device.screen?.direct : undefined,
  }));
  const startup = useRef(new Set<PacScreenStartupStage>());
  const markStartup = useEffectEvent((stage: PacScreenStartupStage) => {
    if (props.embedded || props.thumbnail || request.attempt !== 0 || startup.current.has(stage))
      return;
    startup.current.add(stage);
    void bridge?.startupStage?.(stage).catch(() => {});
  });

  const updatePrefs = (change: Partial<RemoteScreenPrefs>) => {
    const next = { ...prefs, ...change };
    prefsAtStart.current = next;
    setPrefs(next);
    writeRemoteScreenPrefs(device.id, next);
  };
  const restart = (change: Partial<SessionRequest> = {}) => {
    // Only an explicit reconnect can renew a native tab after the App was locked.
    props.sessions?.onReconnect?.();
    virtualDisplays.current = state.displays.filter((display) => display.virtual).length;
    setViewing(false);
    setSideDisplay(null);
    setDeck(false);
    setTerminal(false);
    setInk(false);
    setCenter(false);
    setPaused(false);
    setPainted(false);
    setSize(null);
    // An explicit reconnect always obtains a new direct ticket. If RTC
    // failed, do not keep selecting the same broken media path, or request
    // control on behalf of a viewer whose permission was reduced.
    setRequest((current) => ({
      ...current,
      ...(props.mobile && state.rtcVideo && state.phase === "failed" ? { pacVideoOnly: true } : {}),
      ...(props.mobile && state.rtcVideo && watching ? { keepViewOnly: true } : {}),
      ...change,
      attempt: current.attempt + 1,
    }));
  };

  const offerFiles = useEffectEvent((copied: CopiedDeviceFiles) =>
    setCopiedFiles(filesAllowed ? copied : null),
  );

  /** Resolves to "skip" when files are still on their way, so an old clipboard is not pasted. */
  const sendLocalClipboard = useEffectEvent(async (signal: AbortSignal) => {
    const viewer = session.current;
    const sync = clipboard.current;
    const folder = filesAllowed ? viewer?.clipboardFolder() : null;
    const pasted =
      folder && viewer && sync
        ? await openClipboardPaste(bridge, device.id, viewer.supportsClipboardFolders(), signal)
        : null;
    if (typeof pasted === "string") {
      setNotice(pasted);
      return "skip";
    }
    if (!viewer || !sync || !folder || !pasted) {
      return await settleWithin(
        sync?.push({ signal, timeoutMs: PASTE_WAIT_MS }) ?? Promise.resolve(),
        IMAGE_PASTE_WAIT_MS,
      );
    }
    const current = () => session.current === viewer && !signal.aborted && canShareClipboard();
    if (!current() || sync.holds(pasted.fingerprint) || pastingFiles.current) {
      await pasted.release?.();
      if (!current()) return "skip";
      if (!pastingFiles.current) return;
      setNotice("files-sending");
      return "skip";
    }
    pastingFiles.current = true;
    let waited = false;
    let ready = false;
    const sending = (async () => {
      const files = await pasted.prepare();
      if (!current() || viewer.clipboardFolder() !== folder) return;
      const paths = await transfers.upload(files, folder);
      if (!current() || viewer.clipboardFolder() !== folder || paths.length !== files.length)
        return;
      ready = await viewer.sendClipboardFiles(paths, pasted.archive);
      if (ready && current()) await sync.holdFiles(pasted.fingerprint);
    })()
      .catch(() => undefined)
      .finally(async () => {
        await pasted.release?.();
        pastingFiles.current = false;
        if (!current()) return;
        if (!ready) setNotice("files-failed");
        else if (waited) setNotice("files-ready");
      });
    const size = pasted.fingerprint.reduce((total, file) => total + file.size, 0);
    await settleWithin(sending, size > FILE_PASTE_WAIT_BYTES ? 0 : IMAGE_PASTE_WAIT_MS);
    if (ready && current()) return;
    waited = true;
    if (pastingFiles.current && current()) setNotice("files-sending");
    return "skip";
  });

  const downloadCopiedFiles = async () => {
    const viewer = session.current;
    if (!copiedFiles || !viewer || !filesAllowed || !clipboardSyncing) return;
    const sync = clipboard.current;
    const { offer } = copiedFiles;
    setCopiedFiles(null);
    const copied = await transfers.downloadMany(
      copiedFiles.files,
      true,
      offer === undefined
        ? undefined
        : () =>
            session.current === viewer ? viewer.packClipboardFiles(offer) : Promise.resolve(null),
    );
    if (!copied || session.current !== viewer) return;
    await sync?.holdFiles(null);
    setNotice("files-copied");
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one session owns the connection and the canvas until the request changes or the window closes
  useEffect(() => {
    const surface = canvas.current;
    if (!surface || props.filesOnly) return;
    let live = true;
    let changedDisplays = false;
    let granted: "control" | "view" = "view";
    let receivedVideo = false;
    let showingTarget = previewTarget.current === undefined;
    let phase: ScreenSessionState["phase"] | undefined;
    let hevcFallback: ScreenSessionState["hevcFallback"] = null;
    let videoFallback: ScreenSessionState["videoFallback"] = null;
    const connection = readConnection();
    const painter = remoteScreenPainter(surface, {
      hdrVideo: () => hdrVideo.current,
      touch: connection.touch,
      firstFrame: () => {
        if (!live) return;
        setPainted(true);
        connected(granted);
        markStartup("first-frame");
      },
      resized: (width, height) => {
        if (!live) return;
        setSize({ width, height });
        fitPicture();
      },
      painted: (decodeMs, display) => {
        viewer.painted(decodeMs, display);
        capture.current?.frame();
      },
      dropped: () => viewer.dropped(),
      keyframe: () => viewer.keyframe(),
      fallback: (from) => {
        if (from === "jpeg444") return viewer.settings({ jpeg444: false });
        if (from === "av1" || from === "hdr") return viewer.videoFailed(from);
        if (from === "hevc") return viewer.hevcFailed();
        jpegOnly.current = true;
        viewer.settings({ codec: "jpeg" });
        if (live) setNotice("h264-fallback");
      },
      invalid: () => {
        viewer.stop();
        painter.clear();
        if (!live) return;
        markStartup("failed");
        setPainted(false);
        setState((current) => ({ ...current, phase: "failed", message: null, errorCode: null }));
      },
    });
    const start = prefsAtStart.current;
    const viewer = startRemoteScreen(
      {
        api,
        slug: device.slug,
        target: device.id,
        mode: props.thumbnail || viewOnly ? "view" : "control",
        limits: props.thumbnail ? undefined : start.limits,
        ...connection,
        retryDirect: request.attempt > 0,
        pacVideoOnly: request.pacVideoOnly === true,
        quality: start.quality,
        clipboard:
          foreground() &&
          !viewOnly &&
          !props.embedded &&
          !props.localPanel &&
          !props.thumbnail &&
          start.clipboard,
        muteHost: start.muteHost,
        lockOnEnd: start.lockOnEnd,
        ...(props.thumbnail ? {} : { hevc: hevcBlocked.current ? "off" : start.hevc }),
        virtualDisplays: virtualDisplays.current,
        codec: jpegOnly.current ? "jpeg" : props.initialCodec,
        ...(props.window === undefined ? {} : { window: props.window }),
      },
      {
        startup: (stage) => {
          if (live) markStartup(stage);
        },
        state: (next) => {
          if (!live) return;
          if (phase !== next.phase && next.phase !== "ended") markStartup(next.phase);
          phase = next.phase;
          if (next.mode) granted = next.mode;
          const { changingDisplays, problem } = next.host;
          if (changedDisplays && !changingDisplays && problem)
            setNotice(problem === "busy" ? "display-busy" : "display-failed");
          changedDisplays = changingDisplays;
          if (next.videoFallback && next.videoFallback !== videoFallback)
            setNotice("video-fallback");
          videoFallback = next.videoFallback;
          if (next.hevcFallback && next.hevcFallback !== hevcFallback) {
            if (next.hevcFallback !== "color") hevcBlocked.current = true;
            setNotice(HEVC_NOTICES[next.hevcFallback]);
          }
          hevcFallback = next.hevcFallback;
          if (next.phase === "ended" || next.phase === "failed") {
            painter.clear();
            setPainted(false);
          }
          setState(next);
        },
        stream: (stream) => {
          showingTarget =
            previewTarget.current === undefined || stream.display === previewTarget.current;
          if (showingTarget) painter.stream(stream);
        },
        video: (frame) => {
          if (!showingTarget) {
            frame.acknowledgePaint?.();
            return;
          }
          if (!receivedVideo && live) {
            receivedVideo = true;
            markStartup("first-video");
          }
          painter.frame(frame);
        },
        ...(!props.localPanel && !props.thumbnail && typeof AudioContext === "function"
          ? {
              audio: (samples: Int16Array) => {
                if (live) playAudio(samples);
              },
            }
          : {}),
        clipboard: (text) => {
          if (!live || !canShareClipboard()) return;
          setCopiedFiles(null);
          void sync.receive(text);
        },
        ...(filesAllowed && !props.localPanel && !props.thumbnail
          ? {
              ...(connection.bridge?.supportsDrive ? { drive: receiveDrive } : {}),
              clipboardFiles: (copied: CopiedDeviceFiles) => {
                if (!live || !canShareClipboard()) return;
                sync.forgetFiles();
                offerFiles(copied);
              },
            }
          : {}),
        ...(typeof ClipboardItem === "function" && !props.localPanel && !props.thumbnail
          ? {
              clipboardImage: (png: Uint8Array<ArrayBuffer>) => {
                if (live && canShareClipboard()) void sync.receiveImage(png);
              },
            }
          : {}),
      },
    );
    const sync = createClipboardSync({
      read: () => navigator.clipboard.readText(),
      write: (text) => navigator.clipboard.writeText(text),
      send: (text) => live && canShareClipboard() && viewer.sendClipboard(text),
      readImage: readClipboardImage,
      writeImage: writeClipboardImage,
      sendImage: async (png) =>
        live && canShareClipboard() && (await viewer.sendClipboardImage(png)),
      problem: (problem) => {
        if (live) setNotice(problem);
      },
    });
    session.current = viewer;
    clipboard.current = sync;
    setCopiedFiles(null);
    if (viewportSize.current)
      viewer.viewport(viewportSize.current.width, viewportSize.current.height);
    return () => {
      live = false;
      stopDrive();
      stopMicrophone();
      sync.cancel();
      session.current = null;
      clipboard.current = null;
      viewer.stop();
      painter.clear();
    };
  }, [
    api,
    device.slug,
    device.id,
    request.attempt,
    request.pacVideoOnly,
    stopMicrophone,
    stopDrive,
    receiveDrive,
    hdrVideo,
    viewOnly,
    filesAllowed,
    props.filesOnly,
    props.initialCodec,
    props.embedded,
    props.localPanel,
    props.thumbnail,
    props.window,
    prefsAtStart,
    session,
    clipboard,
    viewportSize,
    fitPicture,
    virtualDisplays,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retarget the live view-only stream without requesting another device session
  useLayoutEffect(() => {
    const target = props.previewDisplay;
    if (target === undefined || !ready) return;
    if (state.mode !== "view" || !state.displays.some((display) => display.index === target)) {
      session.current?.stop();
      return;
    }
    // Let the outstanding switch reach the painter before requesting another.
    // Otherwise dropping its last frame would also drop the switch acknowledgement.
    if (state.switchingDisplay !== null) return;
    previewTarget.current = target;
    if (state.display !== target) session.current?.settings({ display: target });
  }, [
    props.previewDisplay,
    ready,
    state.mode,
    state.displays,
    state.display,
    state.switchingDisplay,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attach authorized input before the first visible frame can receive a tap
  useLayoutEffect(() => {
    const surface = canvas.current;
    if (!surface || !painted || props.thumbnail || standby || floating) return;
    const gestures = { onPan, onPinch };
    if (!controlling) return props.localPanel ? undefined : bindRemoteView(surface, gestures);
    if (!props.embedded) scheduleCanvasFocus(surface, false);
    if (props.localPanel) {
      const unregister = registerLocalControlPanel({
        deviceId: device.id,
        focus: () => surface.focus(),
      });
      const unbind = bindLocalScreenClick(
        surface,
        (input) => session.current?.send(input),
        () => setPaused(true),
      );
      return () => {
        cancelCanvasFocus(surface);
        unbind();
        unregister();
      };
    }
    const unbindWindowFocus = props.embedded ? null : bindStandaloneFocus(surface, setUiFocused);
    const unbind = bindRemoteInput(
      surface,
      sendInput,
      () => {
        setPaused(true);
        resume.current?.focus();
      },
      clipboardSyncing
        ? {
            os: device.os,
            native: nativePaste,
            before: (signal) => sendLocalClipboard(signal),
          }
        : undefined,
      {
        relativeMouse: prefs.relativeMouse,
        touchMode: prefs.touchMode,
        trackpadSurface: touch ? trackpad.current : null,
        onTouchKeyboard: touch ? () => toggleKeyboard.current?.() : undefined,
        sensitivity: prefs.sensitivity,
        swapCtrlMeta: prefs.swapCtrlMeta,
        preciseScroll: state.supportsPreciseScroll,
        onCursor: showPointer,
        ...gestures,
        ...(!props.embedded
          ? {
              captureWindowKeys: (event: KeyboardEvent) =>
                !isInRemoteUi(event.target) && !isInRemoteUi(document.activeElement),
            }
          : {}),
      },
    );
    markStartup("input-ready");
    return () => {
      cancelCanvasFocus(surface);
      unbindWindowFocus?.();
      unbind();
    };
  }, [
    controlling,
    painted,
    showPointer,
    sendInput,
    onPan,
    onPinch,
    props.thumbnail,
    standby,
    floating,
    prefs.relativeMouse,
    prefs.touchMode,
    prefs.sensitivity,
    prefs.swapCtrlMeta,
    state.supportsPreciseScroll,
    clipboardSyncing,
    nativePaste,
    device.id,
    device.os,
    props.embedded,
    props.localPanel,
    session,
    touch,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop the remote clipboard producer while control is released or a terminal owns input
  useEffect(() => {
    if (
      !upgraded ||
      state.mode !== "control" ||
      props.embedded ||
      props.localPanel ||
      !prefs.clipboard ||
      (!paused && !terminal)
    )
      return;
    const viewer = session.current;
    viewer?.settings({ clipboard: false });
    return () => {
      if (session.current === viewer && prefsAtStart.current.clipboard)
        viewer?.settings({ clipboard: true });
    };
  }, [
    upgraded,
    state.mode,
    props.embedded,
    props.localPanel,
    prefs.clipboard,
    paused,
    terminal,
    session,
    prefsAtStart,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a panel shares the PAC window with chat, so its clipboard follows the canvas as well as native window focus
  useEffect(() => {
    if (!clipboardFocused) return;
    const viewer = session.current;
    const sync = clipboard.current;
    const push = () => {
      if (!canShareClipboard()) return;
      if (props.embedded) viewer?.settings({ clipboard: true });
      // WebKit requires an explicit paste gesture. Reading here can consume the
      // first tap on a phone, and would send a clipboard just by resuming the app.
      if (!touch) void sync?.push();
    };
    const cancel = () => {
      sync?.cancel();
      if (props.embedded) viewer?.settings({ clipboard: false });
    };
    if (document.hasFocus()) push();
    window.addEventListener("focus", push);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("focus", push);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, [clipboardFocused, props.embedded, session, clipboard, touch]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the document's full-screen state, which Esc and the system can change
  useEffect(() => {
    const sync = () => {
      setFullscreen(document.fullscreenElement !== null);
      setRevealed(false);
    };
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the Keyboard Lock (system shortcuts go to the device) while controlling in full screen
  useEffect(() => {
    if (!fullscreen || !keyboardActive) return;
    const keyboard = (navigator as Navigator & { readonly keyboard?: KeyboardLock }).keyboard;
    void keyboard?.lock?.().catch(() => undefined);
    return () => keyboard?.unlock?.();
  }, [fullscreen, keyboardActive]);

  const refocusStandalone = () => {
    if (controlling && !props.embedded && !props.localPanel) scheduleCanvasFocus(canvas.current);
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen?.().catch(() => undefined);
    refocusStandalone();
  };

  const disconnect = () => {
    session.current?.stop();
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    const pending = capture.current?.finish();
    if (pending) void pending.then(props.onClose);
    else props.onClose();
  };

  useImperativeHandle(props.sessions?.disconnect, () => disconnect);

  const changeQuality = (quality: PacScreenQuality) => {
    updatePrefs({ quality });
    session.current?.settings({
      quality,
      ...(state.supportsHighFps && prefs.quality === "original" && quality !== "original"
        ? { limits: prefs.limits }
        : {}),
    });
    refocusStandalone();
  };

  const changeRoute = (route: PacScreenRoute) => {
    updatePrefs({ route });
    restart({ route });
  };

  const toggleClipboard = () => {
    const next = !prefs.clipboard;
    updatePrefs({ clipboard: next });
    if (!props.embedded) session.current?.settings({ clipboard: next });
    refocusStandalone();
  };

  const sendCombo = (codes: readonly string[]) => {
    for (const input of comboInputs(codes)) session.current?.send(input);
    refocusStandalone();
  };

  const setViewMode = (on: boolean) => {
    setViewing(on);
    setInk(false);
    if (on) {
      setDeck(false);
      stopMicrophone();
    } else {
      setPaused(false);
      canvas.current?.focus({ preventScroll: true });
    }
  };

  const shortcuts = useRemoteShortcuts({
    enabled:
      !standby && !floating && !props.thumbnail && !props.localPanel && !props.filesOnly && !touch,
    bridge,
    owns: (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-pac-record-shortcut]")) return false;
      if (target instanceof HTMLElement && target.isContentEditable) return false;
      if (target instanceof HTMLInputElement && target.type === "text") return false;
      if (terminal && target instanceof Element && target.closest("[data-pac-remote-terminal]"))
        return false;
      return !props.embedded || root.current?.contains(document.activeElement) === true;
    },
    run: (shortcut) => {
      if (shortcut === "disconnect") {
        disconnect();
        return true;
      }
      if (shortcut === "nextWindow") {
        if (props.sessions?.next) {
          props.sessions.next();
          return true;
        }
        if (!bridge?.focusNextWindow) return false;
        void bridge.focusNextWindow().catch(() => undefined);
        return true;
      }
      if (!ready || !painted) return false;
      // The modifiers of this shortcut are already down on the device.
      session.current?.send({ kind: "reset" });
      switch (shortcut) {
        case "control":
          if (state.mode !== "control" || viewOnly || terminal) return false;
          setInk(false);
          setViewing(false);
          setPaused(!paused);
          if (paused) canvas.current?.focus({ preventScroll: true });
          return true;
        case "view":
          if (state.mode !== "control" || viewOnly || terminal) return false;
          setViewMode(!viewing);
          return true;
        case "previousDisplay":
        case "nextDisplay": {
          const at = state.displays.findIndex((display) => display.index === state.display);
          const count = state.displays.length;
          if (at < 0 || count < 2) return false;
          const step = shortcut === "nextDisplay" ? 1 : count - 1;
          chooseDisplay(state.displays[(at + step) % count]!.index);
          return true;
        }
        case "center":
          setCenter(!center);
          setFilesOpen(false);
          if (center) refocusStandalone();
          return true;
        case "mini":
          if (!mini.current) return false;
          mini.current.toggle();
          return true;
        case "stats":
          setStatsOpen(!statsOpen);
          return true;
        case "files":
          if (watching || terminal || !filesAllowed) return false;
          setCenter(false);
          if (!filesOpen) setSideDisplay(null);
          setFilesOpen(!filesOpen);
          if (filesOpen) refocusStandalone();
          return true;
        case "muteAudio":
          return audio.current?.toggleMute() ?? false;
        case "boss":
          return false;
      }
    },
  });

  const routeLabels = {
    auto: gt({ context: "remote screen connection path" })`Auto`,
    direct: gt`Device channel`,
    relay: gt`ACO relay`,
    p2p: gt`P2P direct`,
    turn: gt`TURN relay`,
  };
  const path = state.path === "direct" ? (state.devicePath ?? "direct") : state.path;
  const pathLabel = path && routeLabels[path];
  const rtcLabel = state.rtcVideo ? "RTC" : state.rtcInput ? "RTC ⌨" : null;
  const pathDetail = state.rtcInput
    ? gt`Video stays on PAC. RTC carries encrypted copies of keyboard and mouse input.`
    : state.rtcVideo
      ? gt`Video uses RTC. Round trip measures the PAC control connection.`
      : path === "turn"
        ? gt`Video goes through a TURN server. It bypasses the cloud computer.`
        : path === "direct"
          ? gt`The device channel is open. Its P2P or TURN route is unknown.`
          : state.directProblem;
  const qualityLabels: Record<PacScreenQuality, string> = {
    auto: gt({ context: "remote screen quality" })`Auto`,
    smooth: gt({ context: "remote screen quality" })`Smooth`,
    balanced: gt({ context: "remote screen quality" })`Balanced`,
    high: gt({ context: "remote screen quality" })`High`,
    original: gt({ context: "remote screen quality" })`Original`,
  };
  const activeQuality = state.quality && qualityLabels[state.quality];
  const activeDisplay = state.displays.find((display) => display.index === state.display);
  const resolutionLabel = (quality: PacScreenQuality) => {
    if (quality === "original" && path === "relay") return gt`Original · High via ACO`;
    // Auto follows the link; the native cap for Original depends on the device's PAC version.
    // H.264 tiers are one step sharper than JPEG ones (screen-protocol-v2 section 5).
    const fixedEdges =
      (state.stream?.codec ?? state.codec) === "h264"
        ? { smooth: 1280, balanced: 1920, high: 2560 }
        : { smooth: 1280, balanced: 1600, high: 1920 };
    if (!activeDisplay || quality === "auto" || quality === "original")
      return qualityLabels[quality];
    const { width, height } = activeDisplay;
    const scale = Math.min(
      1,
      Math.min(fixedEdges[quality], (state.supportsLimits && prefs.limits.maxEdge) || Infinity) /
        Math.max(width, height),
    );
    return `${qualityLabels[quality]} · ${Math.max(1, Math.round(width * scale))} × ${Math.max(1, Math.round(height * scale))}`;
  };
  const status =
    state.phase === "connecting"
      ? effectiveRoute === "relay" || state.directProblem
        ? gt`Connecting via ACO…`
        : gt`Connecting…`
      : state.phase === "waiting"
        ? state.controllerFingerprint
          ? gt`Click Allow on ${{ name: device.name }} to continue.`
          : gt`Connecting to ${{ name: device.name }}…`
        : state.phase === "failed"
          ? state.message || gt`Could not open the remote screen.`
          : state.phase === "ended"
            ? gt`Screen sharing ended.`
            : !painted || state.switchingDisplay !== null
              ? gt`Waiting for the first frame…`
              : controlling
                ? gt`Controlling · Shift + Esc to release`
                : viewOnly
                  ? gt`View only`
                  : viewing
                    ? gt`View mode`
                    : state.mode === "control"
                      ? gt`Control released`
                      : gt`Control not granted`;
  const notices: Record<Notice, string> = {
    pointer: gt`Pointer lock is unavailable. Try again in full screen.`,
    read: gt`PAC cannot read this computer's clipboard, so it was not sent to ${{ device: device.name }}.`,
    write: gt`PAC cannot write to this computer's clipboard; text copied on ${{ device: device.name }} stays there.`,
    "image-too-large": gt`The copied image is over 8 MB and was not sent.`,
    "too-large": gt`The copied text is over 1 MB and was not sent.`,
    "display-busy": gt`${{ device: device.name }} is still changing its displays. Try again shortly.`,
    "display-failed": gt`${{ device: device.name }} could not change its virtual displays.`,
    timeout: gt`Reading this computer's clipboard took too long, so it was not synced before pasting.`,
    "video-fallback": gt`The selected video format could not keep up. Switched back to H.264.`,
    "hevc-fallback": gt`This computer could not decode HEVC, so the screen switched to H.264.`,
    "hevc-slow": gt`This computer was too slow to decode HEVC, so the screen switched to H.264.`,
    "hevc444-off": gt`4:4:4 color was turned off because the connection or a computer could not keep up.`,
    "files-failed": gt`The transfer failed.`,
    "files-sending": gt`Sending the files to ${{ device: device.name }}. Paste again when they are ready.`,
    "files-ready": gt`The files are on ${{ device: device.name }}. Paste again to use them.`,
    "files-too-many": gt`Up to 100 files can be pasted at a time.`,
    "files-folders": gt`Folders cannot be pasted. Compress them first or choose the files inside.`,
    "files-copied": gt`The files are in Downloads and ready to paste on this computer.`,
    "h264-fallback": gt`This computer could not decode the video, so the screen switched to JPEG.`,
  };
  const showTouchTools =
    touch && (controlSurface || (watching && ready && painted)) && !ink && !terminal && !filesOpen;
  const darkViewer = showTouchTools || (touch && ended && unavailableReason === null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sync iPhone status-bar contrast to the visible viewer and restore it on exit
  useEffect(() => {
    if (!darkViewer || window.__pacFormFactor !== "phone") return;
    const notify = () => {
      window.dispatchEvent(new Event("pac-screen-appearance"));
    };
    notify();
    return notify;
  }, [darkViewer]);
  const floatingToolbar = fullscreen && !touch && !statsOpen && !terminal && !microphone.active;
  const showToolbar =
    !floatingToolbar || center || revealed || paused || !painted || deck || filesOpen;
  const aspect = size ? size.width / size.height : null;
  const primaryDisplay = state.switchingDisplay ?? state.display;
  const secondaryDisplays = state.displays.filter((display) => display.index !== primaryDisplay);
  const second = secondaryDisplays.find((display) => display.index === sideDisplay);
  const chooseDisplay = (display: number) => {
    if (!upgraded || state.switchingDisplay !== null || display === state.display) return;
    setInk(false);
    if (display === second?.index) setSideDisplay(state.display);
    session.current?.settings({ display });
    refocusStandalone();
  };
  const split = second !== undefined && !sideFloating;
  // A window share names the window it shows (a simulator's device, an app's document).
  const windowLabel = state.sharedWindow
    ? state.sharedWindow.title || state.sharedWindow.app
    : (props.window ?? null);
  // Phones and embedded panels have no room to work with more displays than the device has.
  const canAddDisplays =
    state.host.supportsVirtualDisplays && !touch && !props.embedded && !props.localPanel;
  const showDisplayControl =
    state.displays.length > 1 || (ready && !upgraded) || (canAddDisplays && painted);
  const changeVirtualDisplay = (change: () => void) => {
    // Every change renumbers the displays, and the device ends a side view whose layout changed.
    setSideDisplay(null);
    setInk(false);
    change();
    refocusStandalone();
  };
  const route = !ended && path ? path : effectiveRoute;
  const rtt =
    ready && !state.stalled && state.stats?.rttMs != null ? `${state.stats.rttMs} ms` : null;
  // Touch rails consume part of the frame. Anchor the pad to the remaining
  // picture area, keeping both the lower buttons and the close control usable.
  const gamepadLayer = ready && painted && !props.localPanel && !watching && (
    <div
      ref={setPadTarget}
      className={cn(
        "pointer-events-none absolute inset-0 z-10",
        !touch && split && "right-1/2 @max-[700px]/viewer:right-0 @max-[700px]/viewer:bottom-1/2",
      )}
    />
  );
  const disconnectButton = (
    <PillButton
      tone="danger"
      className="min-h-8 min-w-8 px-2 pointer-coarse:min-w-11 @min-[920px]/viewer:px-3"
      onClick={disconnect}
      aria-label={gt`Disconnect`}
      title={gt`Disconnect`}
    >
      <LogOutIcon />
      <span className="max-w-32 truncate @max-[440px]/viewer:hidden @min-[700px]/viewer:@max-[920px]/viewer:hidden">{gt`Disconnect`}</span>
    </PillButton>
  );

  const toolbar = (
    <div
      role="toolbar"
      data-pac-native-titlebar={
        !props.embedded && !props.sessions?.expanded && !fullscreen ? "" : undefined
      }
      aria-label={gt`Remote screen of ${{ device: device.name }}`}
      onPointerLeave={() => setRevealed(false)}
      className={cn(
        "z-30 flex min-h-12 shrink-0 items-center gap-1 border-b border-foreground/10 bg-background px-2 py-1 text-foreground transition-transform duration-200 focus-within:translate-y-0 @max-[700px]/viewer:flex-wrap",
        floatingToolbar && "absolute inset-x-0 top-0",
        !showToolbar && "-translate-y-full",
      )}
    >
      <div className="mr-auto flex min-w-0 flex-1 items-center gap-2 px-1.5">
        <StatusDot tone={ended ? "error" : controlling ? "ok" : "warn"} />
        <div className="min-w-0">
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  data-pac-titlebar-control=""
                  className="block w-fit max-w-full truncate text-sm font-semibold leading-5"
                />
              }
            >
              {device.name}
              {windowLabel && (
                <span className="font-normal text-muted-foreground"> · {windowLabel}</span>
              )}
            </TooltipTrigger>
            <TooltipPopup>
              {windowLabel ? `${device.name} · ${windowLabel}` : device.name}
            </TooltipPopup>
          </Tooltip>
          {painted && (
            <div role="status" className="truncate text-xs leading-4 text-muted-foreground">
              {controlling && props.embedded && !canvasFocused ? (
                gt`Click to control`
              ) : controlling ? (
                <>
                  <span className="@max-[1160px]/viewer:hidden">{status}</span>
                  <span className="@min-[1160px]/viewer:hidden">{gt`Controlling`}</span>
                </>
              ) : (
                status
              )}
            </div>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {microphone.active && (
          <ToolbarButton
            aria-label={gt`Stop sharing microphone`}
            title={gt`Stop sharing microphone`}
            className="bg-destructive/10 text-destructive hover:bg-destructive/20"
            onClick={stopMicrophone}
          >
            <MicIcon />
            <span className="@max-[1100px]/viewer:hidden">{gt`Stop sharing microphone`}</span>
          </ToolbarButton>
        )}
        <ToolbarChoice
          label={gt`Connection`}
          className={cn(
            "px-2.5 text-pac-sm font-medium @max-[440px]/viewer:px-2",
            route === "p2p"
              ? "bg-pac-ok/10 text-pac-ok-text hover:bg-pac-ok/15"
              : "bg-foreground/5 hover:bg-foreground/10",
          )}
          display={
            <>
              <PacMorphIcon
                name={route === "p2p" ? "peer-to-peer" : route === "relay" ? "cloud" : "route"}
              />
              <span className="max-w-32 truncate @max-[450px]/viewer:max-w-20">
                {routeLabels[route]}
              </span>
            </>
          }
          value={effectiveRoute}
          options={[
            { value: "auto", label: !canDirect ? routeLabels.auto : gt`Auto · prefer P2P` },
            {
              value: "direct",
              label: !canDirect
                ? gt`Direct · needs the PAC desktop App`
                : gt`Device channel · P2P or TURN`,
              disabled: !canDirect,
            },
            { value: "relay", label: gt`Relay through the cloud computer` },
          ]}
          onChange={changeRoute}
        />
        <ToolbarButton
          pressed={statsOpen}
          onClick={() => {
            setStatsOpen(!statsOpen);
            refocusStandalone();
          }}
          aria-label={gt`Connection details`}
          aria-describedby={rtt ? rttId : undefined}
          title={gt`Connection details`}
        >
          <ActivityIcon className={rtt ? "@max-[440px]/viewer:hidden" : undefined} />
          {rtt && (
            <span id={rttId} className="text-xs tabular-nums">
              <span className="sr-only">{gt`Round trip`} </span>
              <span>{rtt}</span>
            </span>
          )}
        </ToolbarButton>
      </div>
      {!showTouchTools && (
        <div className="shrink-0 @min-[700px]/viewer:hidden">{disconnectButton}</div>
      )}
      <div
        data-pac-screen-commands={showDisplayControl ? "multi" : "single"}
        className="flex min-w-0 items-center gap-1 overflow-x-auto whitespace-nowrap @max-[420px]/viewer:gap-0.5 @max-[700px]/viewer:w-full @max-[700px]/viewer:justify-center-safe @max-[700px]/viewer:border-t @max-[700px]/viewer:border-foreground/6 @max-[700px]/viewer:pt-1 @min-[900px]/viewer:shrink-0"
      >
        <div
          aria-hidden
          className="mx-1 h-4 w-px shrink-0 bg-foreground/10 @max-[700px]/viewer:hidden"
        />
        {!props.localPanel && (
          <ToolbarButton
            aria-label={gt`Control center`}
            title={gt`Control center`}
            pressed={center}
            disabled={!painted || terminal}
            onClick={() => {
              setCenter(!center);
              setFilesOpen(false);
              if (center) refocusStandalone();
            }}
          >
            <Settings2Icon />
          </ToolbarButton>
        )}
        <div className="flex shrink-0 items-center gap-1">
          <ToolbarChoice
            label={`${gt`Resolution`} · ${gt`Quality`}`}
            icon={<SlidersHorizontalIcon />}
            display={
              <>
                <span className="truncate">{activeQuality ?? gt`Quality`}</span>
                {size && (
                  <span className="text-xs tabular-nums text-muted-foreground @max-[1240px]/viewer:hidden">
                    {size.width} × {size.height}
                  </span>
                )}
              </>
            }
            value={state.jpeg444Requested ? "original" : prefs.quality}
            disabled={!upgraded}
            options={(Object.keys(qualityLabels) as PacScreenQuality[]).map((value) => ({
              value,
              label: resolutionLabel(value),
            }))}
            onChange={changeQuality}
          />
          {showDisplayControl ? (
            <ToolbarChoice
              label={gt`Display`}
              icon={<MonitorIcon />}
              display={
                <span className="truncate">
                  {state.display !== null ? gt`Display ${{ index: state.display }}` : gt`Display`}
                </span>
              }
              value={String(state.display ?? 1)}
              disabled={!upgraded || state.switchingDisplay !== null}
              options={state.displays.map((display) => ({
                value: String(display.index),
                label: display.virtual
                  ? gt`Display ${{ index: display.index }} · virtual`
                  : display.main
                    ? gt`Display ${{ index: display.index }} · main`
                    : gt`Display ${{ index: display.index }}`,
              }))}
              onChange={(value) => chooseDisplay(Number(value))}
              actions={
                canAddDisplays && (
                  <>
                    <MenuSeparator />
                    <MenuItem
                      disabled={
                        state.host.changingDisplays ||
                        !controlling ||
                        state.displays.length >= PAC_SCREEN_MAX_DISPLAYS ||
                        state.displays.filter((display) => display.virtual).length >=
                          PAC_SCREEN_MAX_VIRTUAL_DISPLAYS
                      }
                      onClick={() =>
                        changeVirtualDisplay(() => session.current?.addVirtualDisplay())
                      }
                    >
                      {gt`Add virtual display`}
                    </MenuItem>
                    {state.displays
                      .filter((display) => display.virtual)
                      .map((display) => (
                        <MenuItem
                          key={display.index}
                          disabled={state.host.changingDisplays || !controlling}
                          onClick={() =>
                            changeVirtualDisplay(() =>
                              session.current?.removeVirtualDisplay(display.index),
                            )
                          }
                        >
                          {gt`Remove display ${{ index: display.index }}`}
                        </MenuItem>
                      ))}
                  </>
                )
              }
            />
          ) : null}
        </div>
        <div aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-foreground/10" />
        <ToolbarButton
          pressed={!watching && !props.localPanel && prefs.clipboard}
          disabled={props.localPanel || !upgraded || !controlling}
          onClick={toggleClipboard}
          aria-label={gt`Sync clipboard`}
          title={
            state.clipboardReason === "image_too_large"
              ? gt`The image copied on the device is over 8 MB and was not sent.`
              : state.clipboardReason === "too_many_files"
                ? gt`Up to 100 files copied on the device can be sent at a time.`
                : state.clipboardReason === "files_failed"
                  ? gt`The device could not put the files on its clipboard.`
                  : (state.clipboardReason ?? gt`Sync clipboard`)
          }
        >
          <ClipboardIcon />
        </ToolbarButton>
        <ToolbarButton
          disabled={watching || terminal || !filesAllowed}
          pressed={filesOpen}
          onClick={() => {
            const closing = filesOpen;
            setCenter(false);
            if (!closing) setSideDisplay(null);
            setFilesOpen(!closing);
            if (closing) refocusStandalone();
          }}
          aria-label={gt({ context: "remote screen toolbar: files on the device" })`Files`}
          title={
            filesAllowed
              ? gt({ context: "remote screen toolbar: files on the device" })`Files`
              : gt`Update ACO to transfer files securely.`
          }
        >
          <FolderIcon />
        </ToolbarButton>
        {!showTouchTools && (
          <Menu>
            <MenuTrigger
              disabled={!controlling || props.localPanel}
              render={<ToolbarButton aria-label={gt`Send keys`} title={gt`Send keys`} />}
            >
              <KeyboardIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => setDeck(!deck)}>
                {deck ? gt`Close keyboard` : gt`On-screen keyboard`}
              </MenuItem>
              {keyCombos(device.os).map((combo) => (
                <MenuItem key={combo.id} onClick={() => sendCombo(combo.codes)}>
                  {combo.label}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        )}
        {!props.localPanel && (
          <RemoteCapture
            ref={capture}
            canvas={canvas}
            root={root}
            ready={ready && painted}
            sessionKey={request.attempt}
            refocus={refocusStandalone}
          />
        )}
        <ToolbarButton
          pressed={originalSize}
          disabled={!painted}
          onClick={() => {
            toggleOriginal();
            refocusStandalone();
          }}
          aria-label={gt`Original size`}
          title={gt`Original size`}
        >
          <ScanIcon />
        </ToolbarButton>
        <div
          aria-hidden
          className="mx-1 h-4 w-px shrink-0 bg-foreground/10 @max-[440px]/viewer:hidden"
        />
        {ready &&
          !terminal &&
          state.switchingDisplay === null &&
          state.mode === "control" &&
          painted && (
            <ToolbarButton
              ref={resume}
              onClick={() => {
                if (paused) canvas.current?.focus({ preventScroll: true });
                setInk(false);
                setViewing(false);
                setPaused(!paused);
              }}
              className={
                paused ? "bg-pac-action px-3 text-pac-ink hover:bg-pac-action/90" : undefined
              }
              title={paused ? gt`Resume control` : `${gt`Release control`} · Shift + Esc`}
            >
              <PacMorphIcon name={paused ? "resume" : "pause"} />
              <span className="@max-[1160px]/viewer:sr-only">
                {paused ? gt`Resume control` : gt`Release control`}
              </span>
            </ToolbarButton>
          )}
        {(!touch || document.fullscreenEnabled) && (
          <ToolbarButton
            onClick={toggleFullscreen}
            disabled={
              !fullscreen &&
              (!document.fullscreenEnabled ||
                typeof document.documentElement.requestFullscreen !== "function")
            }
            aria-label={fullscreen ? gt`Exit full screen` : gt`Full screen`}
            title={fullscreen ? gt`Exit full screen` : gt`Full screen`}
          >
            {fullscreen ? <Minimize2Icon /> : <Maximize2Icon />}
          </ToolbarButton>
        )}
      </div>
      {!showTouchTools && (
        <div className="ml-1 shrink-0 @max-[700px]/viewer:hidden">{disconnectButton}</div>
      )}
    </div>
  );

  const stat = (label: string, value: string | null) =>
    value === null ? null : (
      <span className="flex items-baseline gap-1.5">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular-nums text-foreground">{value}</span>
      </span>
    );
  const codec = state.stream?.codec ?? state.codec ?? (painted ? "jpeg" : null);
  const stats = statsOpen ? (
    <div
      role="group"
      data-pac-screen-metrics=""
      aria-label={gt`Connection details`}
      className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-5 gap-y-1 border-b border-foreground/10 bg-background px-4 py-1.5 text-xs leading-4"
    >
      {stat(gt`Path`, pathLabel)}
      {stat(gt`Quality`, activeQuality)}
      {stat(gt`Resolution`, size ? `${size.width} × ${size.height}` : null)}
      {stat(
        state.stats?.refreshFps != null ? gt`Canvas draw rate` : gt`Frame rate`,
        state.stats ? `${state.stats.fps} fps` : null,
      )}
      {state.stats?.refreshFps != null &&
        stat(gt`Estimated display frame rate`, `${state.stats.refreshFps} fps`)}
      {stat(gt`Bitrate`, state.stats ? `${state.stats.kbps} kbps` : null)}
      {stat(gt`Round trip`, rtt)}
      {stat(gt`Dropped frames`, state.stats ? String(state.stats.dropped) : null)}
      {stat(gt`Decode time`, state.stats ? state.stats.decodeMs + " ms" : null)}
      {stat(gt`Encode time`, state.device ? state.device.encodeMs + " ms" : null)}
      {stat(
        gt`Target bitrate`,
        state.device?.targetKbps ? state.device.targetKbps + " kbps" : null,
      )}
      {stat(
        gt`Encoding`,
        codec === "h264"
          ? state.stream?.av1
            ? "AV1"
            : state.stream?.hdr
              ? "HEVC · HDR"
              : state.stream?.hevc
                ? state.stream.hevc444
                  ? "HEVC 4:4:4"
                  : "HEVC"
                : state.rtcVideo
                  ? "H.264 · RTC"
                  : "H.264"
          : codec === "jpeg"
            ? state.jpeg444Requested && state.stream?.jpeg444
              ? "JPEG 4:4:4"
              : "JPEG"
            : null,
      )}
      {pathDetail && (
        <span className="min-w-0 text-muted-foreground wrap-anywhere">{pathDetail}</span>
      )}
      {ready && props.mobile && (state.rtcVideo || state.rtcInput) && (
        <PillButton
          onClick={() => {
            setStatsOpen(false);
            restart({ pacVideoOnly: true });
          }}
        >
          {state.rtcInput ? gt`Reconnect using PAC only` : gt`Reconnect with PAC video`}
        </PillButton>
      )}
      {ready &&
        state.path === "relay" &&
        effectiveRoute === "auto" &&
        canDirect &&
        computerId &&
        device.screen?.direct !== false && (
          <PillButton
            onClick={() => {
              if (touch) setStatsOpen(false);
              restart();
            }}
          >{gt`Reconnect · prefer P2P`}</PillButton>
        )}
    </div>
  ) : null;

  if (props.filesOnly && !filesAllowed)
    return <p role="status">{gt`Update ACO to transfer files securely.`}</p>;
  if (props.filesOnly)
    return (
      <div
        className={cn("relative flex min-h-0 bg-background", props.embedded ? "flex-1" : "h-dvh")}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          const files = droppedFiles(e.dataTransfer);
          if (files.length) void transfers.upload(files);
        }}
      >
        <RemoteFilesPanel
          api={api}
          device={device}
          transfers={transfers}
          standalone
          onClose={props.onClose}
        />
        <RemoteTransferList transfers={transfers} />
      </div>
    );

  if (props.thumbnail) {
    const visible =
      painted &&
      (props.previewDisplay === undefined ||
        (state.display === props.previewDisplay &&
          state.stream?.display === props.previewDisplay &&
          state.switchingDisplay === null));
    const swap = gt`Swap displays`;
    return (
      <>
        {props.previewDisplay !== undefined && (
          <div
            role="toolbar"
            aria-label={gt`Display ${{ index: props.previewDisplay }} · View only`}
            className="flex shrink-0 items-center gap-2 bg-background px-3 py-1 text-xs text-foreground"
          >
            <span className="mr-auto truncate">{gt`Display ${{ index: props.previewDisplay }} · View only`}</span>
            {ready && visible && (
              <ToolbarButton
                aria-label={swap}
                title={swap}
                disabled={!props.onPreviewSwap}
                onClick={props.onPreviewSwap}
              >
                <ArrowLeftRightIcon />
              </ToolbarButton>
            )}
            {ready && visible && (
              <RemoteMiniPlayer canvas={canvas} onActiveChange={props.onPreviewFloating} />
            )}
            <ToolbarButton aria-label={gt`Close preview`} onClick={props.onClose}>
              <XIcon />
            </ToolbarButton>
          </div>
        )}
        <div
          ref={stage}
          className={cn(
            "relative grid w-full place-items-center",
            props.previewDisplay ? "min-h-0 flex-1" : "aspect-video",
          )}
        >
          <canvas
            ref={canvas}
            aria-label={
              props.previewDisplay
                ? gt`Display ${{ index: props.previewDisplay }}`
                : gt`Screen of ${{ device: device.name }}`
            }
            hidden={!visible}
            className="absolute inset-0 size-full object-contain"
          />
          {!visible && (
            <span role="status" className="px-3 text-center text-xs">
              {ready ? gt`Waiting for the first frame…` : status}
            </span>
          )}
        </div>
      </>
    );
  }

  return (
    <div
      ref={root}
      data-pac-dark-viewer={darkViewer ? "" : undefined}
      className={cn(
        "@container/viewer relative flex w-full min-w-0 flex-col overflow-hidden bg-background",
        props.embedded || props.sessions ? "min-h-0 flex-1" : "h-dvh",
        trimmed &&
          "group/compact [&>:not([data-pac-viewer-content],[data-pac-window-controls])]:hidden",
      )}
      onPointerMove={(event) => {
        if (fullscreen && !revealed && event.clientY <= REVEAL_EDGE_PX) setRevealed(true);
      }}
    >
      {compactOpacity !== null && (
        <CompactControls opacity={compactOpacity} change={changeCompact} />
      )}
      {showTouchTools ? (
        <header data-pac-screen-status="">
          <StatusDot tone={watching || state.stalled ? "warn" : "ok"} />
          <strong className="truncate">{device.name}</strong>
          {watching && (
            <span role="status" className="shrink-0 text-xs text-white/80">{gt`View only`}</span>
          )}
          <button
            type="button"
            data-pac-screen-path={path ?? "connecting"}
            disabled={state.stalled}
            aria-label={[gt`Connection details`, pathLabel, rtcLabel, rtt]
              .filter(Boolean)
              .join(" · ")}
            aria-expanded={statsOpen}
            onClick={() => setStatsOpen(!statsOpen)}
          >
            <ActivityIcon size={15} />
            <span>
              {[
                rtcLabel,
                path === "p2p"
                  ? "P2P"
                  : path === "turn"
                    ? "TURN"
                    : path === "relay"
                      ? "ACO"
                      : pathLabel,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            {rtt && <span className="tabular-nums text-white/75">{rtt}</span>}
          </button>
          <button type="button" className="shrink-0" onClick={disconnect}>{gt`Disconnect`}</button>
        </header>
      ) : touch && !painted ? null : (
        toolbar
      )}
      {!showToolbar && (
        <button
          type="button"
          aria-label={gt`Show toolbar`}
          className="absolute left-1/2 top-0 z-20 hidden h-8 w-24 -translate-x-1/2 justify-center rounded-b-full bg-black/40 pt-1 text-white pointer-coarse:flex"
          onClick={() => setRevealed(true)}
        >
          <ChevronDownIcon className="size-4" />
        </button>
      )}
      {!showTouchTools && stats}
      {props.localPanel && ready && state.mode === "control" && painted && (
        <p className="shrink-0 border-b border-border px-3 py-2 text-xs text-muted-foreground">
          {gt`Click the screen, then type in the selected window. Choose Resume control for another click.`}
        </p>
      )}
      {state.protocol === 1 && ready ? (
        <p className="shrink-0 border-b border-foreground/10 bg-background px-4 py-1.5 text-xs leading-4 text-muted-foreground">
          {gt`Update PAC on ${{ device: device.name }} to choose the quality and display and to sync the clipboard.`}
        </p>
      ) : null}
      {notice ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-foreground/10 bg-background px-4 py-1.5 text-xs leading-4 text-warning">
          <span className="min-w-0 flex-1">{notices[notice]}</span>
          <button
            type="button"
            aria-label={gt`Dismiss`}
            onClick={() => setNotice(null)}
            className="flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/6"
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      ) : null}
      {canMapDrive && drive.phase !== "off" && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-foreground/10 bg-background px-4 py-1.5 text-xs leading-4 text-muted-foreground"
        >
          <span className="min-w-0 flex-1">
            {drive.phase === "mounted"
              ? gt`Folder shared read-only on ${{ device: device.name }} as ${{ drive: drive.label }}`
              : drive.phase === "failed"
                ? gt`Could not share the folder. Check WebDAV support on the device and try again.`
                : gt`Connecting read-only folder…`}
          </span>
          <button
            type="button"
            onClick={() => stopDrive()}
            className="shrink-0 rounded-full px-2 py-1 font-medium text-foreground hover:bg-foreground/6"
          >
            {drive.phase === "failed"
              ? gt`Dismiss`
              : drive.phase === "starting"
                ? gt`Cancel`
                : gt`Stop sharing`}
          </button>
        </div>
      )}
      {copiedFiles && filesAllowed && clipboardSyncing ? (
        <div
          data-pac-copied-files=""
          className="flex shrink-0 items-center gap-2 border-b border-foreground/10 bg-background px-4 py-1.5 text-xs leading-4 text-muted-foreground"
        >
          <span className="min-w-0 flex-1 truncate">
            {copiedFiles.files.length === 0
              ? gt`Folders copied on the device cannot be sent.`
              : copiedFiles.files.length === 1
                ? gt`Copied on ${{ device: device.name }}: ${{ name: copiedFiles.files[0]!.name }}`
                : gt`${{ count: copiedFiles.files.length }} files copied on ${{ device: device.name }}`}
          </span>
          {copiedFiles.files.length > 0 && (
            <button
              type="button"
              onClick={() => void downloadCopiedFiles()}
              className="shrink-0 rounded-full px-2 py-1 font-medium text-foreground hover:bg-foreground/6"
            >
              {gt`Save to this computer`}
            </button>
          )}
          <button
            type="button"
            aria-label={gt`Dismiss`}
            onClick={() => setCopiedFiles(null)}
            className="flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-foreground/6"
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      ) : null}
      <div
        data-pac-viewer-content=""
        data-pac-screen-frame={showTouchTools ? "" : undefined}
        className={cn(
          "relative flex min-h-0 flex-1",
          split && "@max-[700px]/viewer:flex-col",
          trimmed && "[&>:not([data-pac-session-stage])]:hidden",
        )}
      >
        {terminal && ready && painted && state.mode === "control" && (
          <RemoteTerminal
            environmentId={props.environmentId}
            api={api}
            device={device}
            onClose={() => {
              setTerminal(false);
            }}
          />
        )}
        {!props.localPanel && ready && painted && (
          <RemoteControlCenter
            open={center}
            close={() => {
              setCenter(false);
              refocusStandalone();
            }}
            prefs={prefs}
            setJpeg444={(jpeg444) => session.current?.settings({ jpeg444 })}
            setManualVideo={(manualVideo) => session.current?.settings({ manualVideo })}
            setHevc444={(hevc444) => session.current?.settings({ hevc444 })}
            setPrivacy={(privacy) => session.current?.settings({ privacy })}
            update={(change) => {
              updatePrefs(
                change.limits && change.limits.fps > 60
                  ? { ...change, limits: { ...change.limits, fps: 60 } }
                  : change,
              );
              if (change.limits) session.current?.settings({ limits: change.limits });
              const { muteHost, lockOnEnd, hevc } = change;
              if (hevc !== undefined) {
                hevcBlocked.current = false;
                session.current?.settings({ hevc });
              }
              if (muteHost !== undefined) session.current?.settings({ muteHost });
              if (lockOnEnd !== undefined) session.current?.settings({ lockOnEnd });
            }}
            zoom={zoom}
            setZoom={changeZoom}
            state={state}
            lockPointer={
              controlling && typeof HTMLCanvasElement.prototype.requestPointerLock === "function"
                ? () => {
                    setCenter(false);
                    canvas.current?.focus();
                    void Promise.resolve(canvas.current?.requestPointerLock()).catch(() =>
                      setNotice("pointer"),
                    );
                  }
                : undefined
            }
            shortcuts={
              !touch && (
                <RemoteShortcutSettings
                  mac={shortcuts.mac}
                  shortcuts={shortcuts.shortcuts}
                  change={shortcuts.change}
                  bossTaken={shortcuts.bossTaken}
                  unavailable={[
                    ...(bridge?.setBossKey ? [] : (["boss"] as const)),
                    ...(bridge?.focusNextWindow || props.sessions?.next
                      ? []
                      : (["nextWindow"] as const)),
                  ]}
                />
              )
            }
            tools={
              <>
                {canMapDrive && (
                  <PillButton
                    onClick={() => {
                      setCenter(false);
                      if (drive.phase === "starting" || drive.phase === "mounted") stopDrive();
                      else void startDrive();
                    }}
                  >
                    {drive.phase === "starting" || drive.phase === "mounted"
                      ? gt`Stop sharing`
                      : gt`Share a folder (read-only)`}
                  </PillButton>
                )}
                {state.mode === "control" && !viewOnly && (
                  <PillButton
                    onClick={() => {
                      setViewMode(!viewing);
                      setCenter(false);
                    }}
                  >
                    {viewing ? gt`Exit view mode` : gt`View mode`}
                  </PillButton>
                )}
                <PillButton
                  onClick={() => {
                    setInk(!ink);
                    if (controlling) setPaused(true);
                    setCenter(false);
                  }}
                >
                  {ink ? gt`Done` : gt`Local annotations`}
                </PillButton>
                {props.sessions && !props.sessions.expanded && !touch && (
                  <PillButton
                    onClick={() => {
                      setCenter(false);
                      props.sessions?.open();
                    }}
                  >{gt`Device tabs`}</PillButton>
                )}
                {bridge?.setCompactWindow &&
                  bridge.standaloneWindow &&
                  !props.embedded &&
                  !fullscreen && (
                    <>
                      <PillButton
                        onClick={() => {
                          setCenter(false);
                          void changeCompact(0.9);
                        }}
                      >{gt`Floating window`}</PillButton>
                      {compactFailed && (
                        <p role="status">{gt`Could not open a floating window.`}</p>
                      )}
                    </>
                  )}
                <RemoteMiniPlayer ref={mini} canvas={canvas} />
                {upgraded && state.supportsSideView && secondaryDisplays.length > 0 && (
                  <ToolbarChoice
                    label={gt`Side by side`}
                    display={gt`Side by side`}
                    disabled={state.switchingDisplay !== null}
                    icon={<MonitorIcon />}
                    value={String(second?.index ?? 0)}
                    options={[
                      { value: "0", label: gt`Off` },
                      ...secondaryDisplays.map((display) => ({
                        value: String(display.index),
                        label: gt`Display ${{ index: display.index }} · View only`,
                      })),
                    ]}
                    onChange={(value) => {
                      setSideDisplay(Number(value) || null);
                      setCenter(false);
                      refocusStandalone();
                    }}
                  />
                )}
                {state.mode === "control" && props.environmentId && (
                  <RemoteTerminalButton
                    environmentId={props.environmentId}
                    device={device}
                    showLabel
                    onClick={() => {
                      setTerminal(true);
                      setCenter(false);
                      setInk(false);
                    }}
                  />
                )}
                {state.supportsAudio && (
                  <RemoteAudio
                    ref={audio}
                    enabled={state.audio}
                    request={(on) => session.current?.settings({ audio: on })}
                  />
                )}
                {microphone.control}
                <PillButton onClick={() => restart()}>{gt`Reconnect`}</PillButton>
              </>
            }
            gamepad={
              state.mode === "control" && (
                <RemoteGamepad
                  active={keyboardActive && !center && !filesOpen && !deck}
                  sessionKey={request.attempt}
                  deviceId={device.id}
                  send={(input) => session.current?.send(input)}
                  onCursor={showPointer}
                  touch={{
                    target: padTarget,
                    open: openTouchPad,
                    allowed: controlling,
                    active: controlling && !center && !filesOpen && !deck && !dragging,
                    showScreen: () => {
                      setDeck(false);
                      setCenter(false);
                      refocusStandalone();
                    },
                  }}
                />
              )
            }
          />
        )}
        <div
          ref={stage}
          data-pac-session-stage=""
          inert={state.stalled || standby || floating}
          data-pac-screen-picture={showTouchTools ? "" : undefined}
          className={cn(
            "relative flex min-h-0 min-w-0 flex-1 bg-black scrollbar-gutter-both [container-type:size]",
            zoomed && !touch ? "overflow-auto" : "overflow-clip",
            // A single window floats on the stage instead of touching its edges like a display.
            props.window !== undefined && !zoomed && "p-3",
          )}
          onPointerDown={(event) => {
            if (controlling && !props.localPanel && event.target === event.currentTarget) {
              event.preventDefault();
              canvas.current?.focus({ preventScroll: true });
            }
          }}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            if (watching || ink || !filesAllowed) {
              event.dataTransfer.dropEffect = "none";
              return;
            }
            event.dataTransfer.dropEffect = "copy";
            setDragging(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null))
              setDragging(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            if (watching || ink || !filesAllowed) return;
            const files = droppedFiles(event.dataTransfer);
            if (files.length > 0) void transfers.upload(files);
          }}
        >
          <div
            data-pac-picture-zoom={zoomed && touch ? "" : undefined}
            className={cn("relative m-auto shrink-0", !painted && "hidden")}
            style={
              aspect && size
                ? pictureStyle(
                    originalSize && !trimmed
                      ? size.width / (window.devicePixelRatio || 1) + "px"
                      : `min(${100 * (trimmed ? 1 : zoom)}cqw, ${aspect * 100 * (trimmed ? 1 : zoom)}cqh)`,
                    aspect,
                  )
                : undefined
            }
          >
            <canvas
              ref={canvas}
              role="application"
              tabIndex={controlling ? 0 : -1}
              data-keybinding-capture={controlling && !props.localPanel ? "" : undefined}
              aria-label={gt`Screen of ${{ device: device.name }}`}
              onFocus={() => {
                setCanvasFocused(true);
                setUiFocused(false);
              }}
              onBlur={() => setCanvasFocused(false)}
              className={cn(
                "block size-full select-none outline-none",
                "touch-none",
                controlling &&
                  !props.localPanel &&
                  (!state.cursorSync || prefs.relativeMouse) &&
                  "cursor-none",
                !painted && "hidden",
              )}
              style={remoteCursor && !prefs.relativeMouse ? { cursor: remoteCursor } : undefined}
            />
            {!props.localPanel && state.supportsHdr && (
              <video
                ref={hdrVideo}
                className="pointer-events-none absolute inset-0 size-full object-fill"
                aria-hidden="true"
                muted
                playsInline
                disablePictureInPicture
                hidden
              />
            )}
            <ScreenPointer pointer={pointer} />
            {ink && painted && <RemoteInk key={state.display} close={() => setInk(false)} />}
            {painted && state.switchingDisplay !== null && (
              <div className="absolute inset-0 grid place-content-center gap-1 bg-black/70 px-4 text-center text-sm text-white">
                <span>{gt`Display ${{ index: state.switchingDisplay }}`}</span>
                <span className="text-xs text-white/80">{status}</span>
              </div>
            )}
          </div>
          {touch && gamepadLayer}
          {touch && controlling && prefs.touchMode === "trackpad" && (
            <ScreenTrackpad surface={trackpad} aspect={originalSize ? null : aspect} zoom={zoom} />
          )}
          {!painted ? (
            unavailableReason !== null ? (
              <div className="absolute inset-0 flex bg-background">
                <RemoteUnavailable
                  device={device.name}
                  reason={unavailableReason}
                  detail={state.message}
                  action={
                    <>
                      <PillButton onClick={() => restart()}>{gt`Reconnect`}</PillButton>
                      <PillButton tone="ghost" onClick={props.onClose}>
                        {gt({ context: "button, closes the remote screen" })`Close`}
                      </PillButton>
                    </>
                  }
                />
              </div>
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center">
                {ended ? (
                  <>
                    <MonitorIcon aria-hidden="true" className="size-8 text-white/60" />
                    <p className="max-w-md px-6 text-sm leading-5.5 text-white/80">{status}</p>
                    <div className="flex gap-2">
                      <PillButton
                        className="border-white/32 text-white hover:bg-white/10"
                        onClick={() => restart()}
                      >
                        {gt`Reconnect`}
                      </PillButton>
                      <PillButton
                        tone="ghost"
                        className="text-white hover:bg-white/10"
                        onClick={props.onClose}
                      >
                        {gt({ context: "button, closes the remote screen" })`Close`}
                      </PillButton>
                    </div>
                  </>
                ) : (
                  <RemoteScreenLoading
                    targetOs={device.os}
                    status={
                      <>
                        <span>{status}</span>
                        {pathLabel && (
                          <span className="text-xs text-muted-foreground">{pathLabel}</span>
                        )}
                        {state.phase === "waiting" && state.controllerFingerprint && (
                          <span className="text-xs tabular-nums text-muted-foreground">
                            {gt`Controller fingerprint · ${{ fingerprint: state.controllerFingerprint }}`}
                          </span>
                        )}
                        <PillButton className="mt-3 min-h-11 min-w-32" onClick={disconnect}>
                          {gt({ context: "button, closes the remote screen" })`Close`}
                        </PillButton>
                      </>
                    }
                  />
                )}
              </div>
            )
          ) : null}
          {dragging ? (
            <div className="pointer-events-none absolute inset-3 z-10 flex items-center justify-center rounded-pac-card border-2 border-dashed border-white/60 bg-black/50 text-sm font-medium text-white">
              {gt`Drop to send to the Downloads folder of ${{ device: device.name }}`}
            </div>
          ) : null}
          <RemoteTransferList transfers={transfers} />
        </div>
        {state.stalled && !terminal && !filesOpen && <ScreenLinkNotice />}
        {showTouchTools && !center && (
          <ScreenTools
            key={watching ? "view" : "control"}
            os={device.os}
            viewOnly={watching}
            stalled={state.stalled}
            onDisconnect={disconnect}
            roundTripMs={state.stats?.rttMs ?? null}
            fps={state.stats?.refreshFps ?? state.stats?.fps ?? null}
            resolution={size ? `${size.width} × ${size.height}` : null}
            controls={toolbar}
            toggleKeyboard={toggleKeyboard}
            onShowGamepad={controlling && padTarget ? () => openTouchPad.current?.() : undefined}
            showDetails={() => setStatsOpen(true)}
            stream={
              upgraded && !state.jpeg444Requested
                ? {
                    quality: prefs.quality,
                    choose: changeQuality,
                    codec,
                    offer2K:
                      codec === "h264" &&
                      !!activeDisplay &&
                      Math.max(activeDisplay.width, activeDisplay.height) >= 2560 &&
                      (!state.supportsLimits ||
                        ((!prefs.limits.maxEdge || prefs.limits.maxEdge >= 2560) &&
                          (!prefs.limits.fps || prefs.limits.fps >= 60))),
                  }
                : undefined
            }
            details={stats ? { content: stats, close: () => setStatsOpen(false) } : null}
            surface={{
              keyboardRef,
              touchMode: prefs.touchMode,
              setTouchMode: (touchMode) => updatePrefs({ touchMode }),
              zoomed,
              toggleZoom,
            }}
            onKeys={(codes) => sendScreenKeys(session.current, codes)}
            onPaste={(text) => pasteScreenText(session.current, text, device.os === "darwin")}
          />
        )}
        {!touch && gamepadLayer}
        {second && ready && painted && !props.localPanel && (
          <aside
            className={cn(
              "flex min-h-0 min-w-0 flex-col border-border bg-black text-white",
              sideFloating
                ? "absolute top-3 right-3 z-10 max-w-[calc(100%-1.5rem)] overflow-hidden rounded-xl border shadow-md"
                : "flex-1 border-l",
            )}
          >
            <RemoteScreenWindow
              thumbnail
              previewDisplay={second.index}
              onPreviewSwap={
                state.switchingDisplay === null && state.display !== null
                  ? () => chooseDisplay(second.index)
                  : undefined
              }
              api={api}
              device={device}
              initialCodec={props.initialCodec}
              computerId={computerId}
              bridge={bridge}
              mobile={props.mobile}
              onPreviewFloating={(active) => {
                setSideFloating(active);
                if (active) refocusStandalone();
              }}
              onClose={() => {
                setSideDisplay(null);
                refocusStandalone();
              }}
            />
          </aside>
        )}
        {filesAllowed && filesOpen && !watching ? (
          <RemoteFilesPanel
            api={api}
            device={device}
            transfers={transfers}
            onClose={() => {
              setFilesOpen(false);
              refocusStandalone();
            }}
          />
        ) : null}
      </div>
      {deck && controlling && !props.localPanel && (
        <RemoteKeyboardDeck
          deviceId={device.id}
          mac={device.os === "darwin"}
          send={(input) => session.current?.send(input)}
          onClose={() => {
            setDeck(false);
            refocusStandalone();
          }}
        />
      )}
    </div>
  );
}
