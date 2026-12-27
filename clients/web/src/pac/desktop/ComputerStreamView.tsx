import { isMacPlatform } from "@t3tools/shared/keybindings";
import type { PacScreenQuality } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";

import { usePaperTouch } from "../shell/pacPhone";
import { ScreenLinkNotice, ScreenTools, ScreenTrackpad } from "../touch/ScreenTools";
import type { PacApi } from "../api";
import { useRemoteKeyboardCapture } from "../connection/remoteKeyboardCapture";
import { isPasteShortcut, settleWithin } from "../connection/remoteScreenClipboard";
import {
  probeDecoderSupport,
  remoteScreenPainter,
  requestedCodec,
} from "../connection/remoteScreenDecoder";
import { bindRemoteInput, bindRemoteView } from "../connection/remoteScreenInput";
import { pictureStyle, ScreenPointer, useScreenViewport } from "../connection/useScreenViewport";
import {
  INITIAL_SCREEN_STATE,
  startRemoteScreen,
  type ScreenSession,
  type ScreenSessionState,
} from "../connection/remoteScreenSession";
import { pasteScreenText, sendScreenKeys } from "../touch/screenKeys";
import { computerConnectionRetry } from "./computerConnectionRetry";
import { rememberComputerPicture } from "./computerPicture";
import { computerScreenUrl, type ComputerMediaViewer } from "./vncAccess";
import type { VncState } from "./VncView";

/** A stalled local WebCodecs probe must not block the noVNC fallback. */
const DECODER_PROBE_MS = 2_000;
/** Starts after ticket acquisition. This desktop is already running and needs no approval. */
const FIRST_FRAME_MS = 6_000;
/**
 * The Agent 电脑 as video: H.264 frames only when the screen changes, decoded by WebCodecs,
 * painted as they arrive and acknowledged so nothing queues up on the way; the pointer is this
 * computer's own cursor with the desktop's shape. The same props as VncView, which stays the
 * fallback for cloud computers that cannot stream.
 */
export function ComputerStreamView(props: {
  readonly api: PacApi;
  readonly desktopId?: string | undefined;
  readonly viewer?: ComputerMediaViewer | undefined;
  readonly viewOnly: boolean;
  /** Where the last frame is kept for the next window on this desktop. */
  readonly pictureKey?: string | null;
  readonly onState: (state: VncState) => void;
  readonly onClipboard: (text: string) => void;
  /** The stream failed before showing anything: the caller switches to VncView. */
  readonly onUnavailable: () => void;
}) {
  const gt = useGT();
  const touch = usePaperTouch();
  const toggleKeyboard = useRef<(() => void) | null>(null);
  const [quality, setQuality] = useState<PacScreenQuality>("auto");
  const qualityAtOpen = useEffectEvent(() => quality);
  const stage = useRef<HTMLDivElement>(null);
  const trackpad = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const session = useRef<ScreenSession | null>(null);
  const [touchMode, setTouchMode] = useState<"direct" | "trackpad">("direct");
  const {
    viewportSize: viewport,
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
  } = useScreenViewport(stage, canvas, session, touch);
  const [state, setState] = useState<ScreenSessionState>(INITIAL_SCREEN_STATE);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [painted, setPainted] = useState(false);
  const [canvasFocused, setCanvasFocused] = useState(false);
  const reportState = useEffectEvent(props.onState);
  const touchAtOpen = useEffectEvent(() => touch);
  const reportClipboard = useEffectEvent((text: string) => {
    if (!props.viewOnly) props.onClipboard(text);
  });
  const unavailable = useEffectEvent(props.onUnavailable);
  const keepPicture = useEffectEvent((surface: HTMLCanvasElement) =>
    rememberComputerPicture(props.pictureKey ?? null, surface),
  );
  const { api, desktopId } = props;
  const { viewerId, connectionId, expectedGeneration } = props.viewer ?? {};

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the stream of the Agent 电脑 open while mounted, reconnecting after drops
  useEffect(() => {
    const surface = canvas.current;
    if (surface === null) return;
    const mediaViewer =
      viewerId && connectionId ? { viewerId, connectionId, expectedGeneration } : undefined;
    const retry = computerConnectionRetry(() => connect());
    let viewer: ScreenSession | null = null;
    let painter: ReturnType<typeof remoteScreenPainter> | null = null;
    let showing = false;

    const teardown = () => {
      if (showing) keepPicture(surface);
      showing = false;
      viewer?.stop();
      painter?.clear();
      viewer = null;
      painter = null;
      session.current = null;
    };
    const connect = async (): Promise<void> => {
      // A previous socket's picture says nothing about the next handshake.
      let openingSocket = false;
      let receivedPicture = false;
      reportState("connecting");
      retry.connecting(() => {
        retry.dispose();
        unavailable();
      }, DECODER_PROBE_MS);
      const support = await probeDecoderSupport();
      if (retry.signal.aborted) return;
      retry.cancel();
      // The Agent screen always starts in H.264. noVNC sends only changed rectangles on
      // browsers without a decoder, avoiding a stream of expensive full JPEG frames.
      if (requestedCodec(support) === "jpeg") {
        unavailable();
        return;
      }
      painter = remoteScreenPainter(surface, {
        touch: touchAtOpen(),
        firstFrame: () => {
          retry.connected();
          receivedPicture = true;
          showing = true;
          setPainted(true);
          reportState("connected");
        },
        resized: (width, height) => {
          setSize({ width, height });
          fitPicture();
        },
        painted: (decodeMs) => viewer?.painted(decodeMs),
        dropped: () => viewer?.dropped(),
        keyframe: () => viewer?.keyframe(),
        fallback: () => viewer?.settings({ codec: "jpeg" }),
        invalid: () => viewer?.dropped(),
      });
      const current = painter;
      viewer = startRemoteScreen(
        {
          api,
          slug: "agent-computer",
          target: "",
          mode: "control",
          route: "relay",
          touch: touchAtOpen(),
          quality: qualityAtOpen(),
          clipboard: true,
          codec: requestedCodec(support),
          computerId: null,
          bridge: null,
          socketUrl: async () => {
            const url = await computerScreenUrl(
              api,
              desktopId,
              retry.signal,
              mediaViewer,
              viewport.current,
            );
            if (!retry.signal.aborted && painter === current) {
              openingSocket = true;
              retry.connecting(() => viewer?.stop(), FIRST_FRAME_MS);
            }
            return url;
          },
        },
        {
          state: (next) => {
            if (retry.signal.aborted || painter !== current) return;
            setState(next);
            if (next.phase === "ended" || next.phase === "failed") {
              setPainted(false);
              teardown();
              // Both protocols use the same ticket endpoint. A failed ticket or offline
              // network should back off, not immediately hit that endpoint again via noVNC.
              if (openingSocket && !receivedPicture && navigator.onLine !== false) unavailable();
              else {
                reportState("disconnected");
                retry.schedule();
              }
            }
          },
          stream: (stream) => current.stream(stream),
          video: (frame) => current.frame(frame),
          clipboard: (text) => reportClipboard(text),
        },
      );
      session.current = viewer;
      if (viewport.current) viewer.viewport(viewport.current.width, viewport.current.height);
    };
    void connect();
    return () => {
      retry.dispose();
      teardown();
    };
  }, [api, desktopId, viewerId, connectionId, expectedGeneration, viewport, fitPicture]);

  const controlSurface =
    !props.viewOnly && painted && state.phase === "ready" && state.mode === "control";
  const controlling = controlSurface && !state.stalled;

  useRemoteKeyboardCapture(controlling && canvasFocused);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attach authorized input before the first visible frame can receive a tap
  useLayoutEffect(() => {
    const surface = canvas.current;
    if (!surface || !painted) return;
    if (!controlling) return touch ? bindRemoteView(surface, { onPan, onPinch }) : undefined;
    surface.focus({ preventScroll: true });
    const initialFocusRaf = window.requestAnimationFrame(() => {
      if (canvas.current === surface) {
        surface.focus({ preventScroll: true });
      }
    });
    const unbind = bindRemoteInput(
      surface,
      sendInput,
      () => surface.blur(),
      {
        os: "linux",
        match: (event) =>
          isPasteShortcut(event, "linux") ||
          (isMacPlatform(navigator.platform) && isPasteShortcut(event, "darwin")),
        before: async (signal) => {
          const read = navigator.clipboard?.readText?.();
          if (read) {
            let text: string | undefined;
            await settleWithin(
              read.then(
                (value) => {
                  text = value;
                },
                () => undefined,
              ),
              1_000,
            );
            if (!signal.aborted && text) session.current?.sendClipboard(text);
          }
          if (!signal.aborted) {
            await new Promise((resolve) => window.setTimeout(resolve, 0));
          }
        },
      },
      touch
        ? {
            touchMode,
            trackpadSurface: trackpad.current,
            onCursor: showPointer,
            onPan,
            onPinch,
            onTouchKeyboard: () => toggleKeyboard.current?.(),
          }
        : undefined,
    );
    return () => {
      window.cancelAnimationFrame(initialFocusRaf);
      unbind();
    };
  }, [controlling, painted, touch, touchMode, showPointer, sendInput, onPan, onPinch]);

  // The desktop leaves its cursor out of the video while controlled: show ours with its shape.
  const cursor = controlling && state.cursorSync ? (state.cursor ?? "default") : null;
  const aspect = size ? size.width / size.height : null;
  const picture = (
    <div
      ref={stage}
      className={cn(
        "relative flex size-full scrollbar-gutter-both [container-type:size]",
        zoomed && !touch ? "overflow-auto" : "overflow-clip",
      )}
      data-pac-computer-stream=""
      onPointerDown={(event) => {
        if (controlling && event.target === event.currentTarget) {
          event.preventDefault();
          canvas.current?.focus({ preventScroll: true });
        }
      }}
    >
      <div
        data-pac-picture-zoom={zoomed && touch ? "" : undefined}
        className="relative m-auto shrink-0"
        style={
          aspect === null
            ? undefined
            : pictureStyle(`min(${100 * zoom}cqw, ${aspect * 100 * zoom}cqh)`, aspect)
        }
      >
        <canvas
          ref={canvas}
          role="application"
          aria-label={gt`Cloud computer screen`}
          tabIndex={controlling ? 0 : -1}
          data-keybinding-capture={controlling ? "" : undefined}
          onFocus={() => setCanvasFocused(true)}
          onBlur={() => setCanvasFocused(false)}
          className={cn(
            "block size-full touch-none select-none outline-none",
            controlling && !state.cursorSync && "cursor-none",
            !painted && "invisible",
          )}
          style={cursor === null ? undefined : { cursor }}
          onPointerDown={() => canvas.current?.focus({ preventScroll: true })}
        />
        {touch && <ScreenPointer pointer={pointer} />}
      </div>
      {touch && controlling && touchMode === "trackpad" && (
        <ScreenTrackpad surface={trackpad} aspect={aspect} zoom={zoom} />
      )}
    </div>
  );
  if (!touch && !state.stalled) return picture;
  return (
    <div data-pac-screen-frame="" className="size-full">
      <div data-pac-screen-picture="" inert={state.stalled}>
        {picture}
      </div>
      {state.stalled && <ScreenLinkNotice />}
      {touch && (controlSurface || (painted && props.viewOnly)) && (
        <ScreenTools
          os="linux"
          viewOnly={!controlSurface}
          toggleKeyboard={toggleKeyboard}
          stream={
            state.protocol === 2
              ? {
                  quality,
                  codec: state.codec,
                  offer2K:
                    state.codec === "h264" &&
                    state.displays.some(
                      (d) => d.index === state.display && Math.max(d.width, d.height) >= 2560,
                    ),
                  choose: (value) => {
                    setQuality(value);
                    session.current?.settings({ quality: value });
                  },
                }
              : undefined
          }
          resolution={size ? `${size.width} × ${size.height}` : null}
          fps={state.stats?.refreshFps ?? state.stats?.fps ?? null}
          roundTripMs={state.stats?.rttMs ?? null}
          stalled={state.stalled}
          surface={{ touchMode, setTouchMode, zoomed, toggleZoom, keyboardRef }}
          onKeys={(codes) => sendScreenKeys(session.current, codes)}
          onPaste={(text) => pasteScreenText(session.current, text, false)}
        />
      )}
    </div>
  );
}
