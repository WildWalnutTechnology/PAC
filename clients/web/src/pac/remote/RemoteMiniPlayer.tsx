
import { useGT } from "gt-react";
import { type Ref, type RefObject, useEffect, useImperativeHandle, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";

import { PillButton } from "../settings/ui";

async function exitIfOwned(video: HTMLVideoElement) {
  if (document.pictureInPictureElement !== video) return;
  try {
    await document.exitPictureInPicture();
  } catch {
    // The OS can revoke PiP or close its window before this request is handled.
  }
}

// A motionless desktop might not paint again after capture starts. Repaint a single
// unchanged pixel without inheriting or modifying the viewer's drawing state.
function seedFrame(canvas: HTMLCanvasElement, track: MediaStreamTrack) {
  const context = canvas.getContext("2d");
  if (!context || !canvas.width || !canvas.height) throw new Error("No remote frame");
  if ("requestFrame" in track && typeof track.requestFrame === "function") track.requestFrame();
  context.putImageData(context.getImageData(0, 0, 1, 1), 0, 0);
}

interface MiniPlayerProps {
  readonly canvas: RefObject<HTMLCanvasElement | null>;
  readonly onActiveChange?: ((active: boolean) => void) | undefined;
  readonly ref?: Ref<RemoteMiniPlayerHandle>;
}

export interface RemoteMiniPlayerHandle {
  toggle(): void;
}

export function RemoteMiniPlayer(props: MiniPlayerProps) {
  if (
    typeof document === "undefined" ||
    !document.pictureInPictureEnabled ||
    typeof document.exitPictureInPicture !== "function" ||
    typeof HTMLVideoElement.prototype.requestPictureInPicture !== "function" ||
    typeof HTMLCanvasElement.prototype.captureStream !== "function"
  )
    return null;
  return <MiniPlayer {...props} />;
}

function MiniPlayer({ canvas, onActiveChange, ref }: MiniPlayerProps) {
  const gt = useGT();
  const reportActive = useStableCallback((active: boolean) => onActiveChange?.(active));
  const host = useRef<HTMLSpanElement>(null);
  const close = useRef<(() => void) | null>(null);
  const [state, setState] = useState<"idle" | "starting" | "active" | "failed">("idle");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a mini player cannot outlive its remote session
  useEffect(() => () => close.current?.(), []);

  const toggle = async () => {
    if (close.current) return close.current();
    const container = host.current;
    const surface = canvas.current;
    if (!container || !surface) return;

    // One video per attempt keeps delayed PiP promises and leave events isolated from retries.
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    container.append(video);
    const controller = new AbortController();
    const { signal } = controller;
    let stream: MediaStream | undefined;
    let active = false;
    let redraw: number | undefined;
    let deadline: number | undefined;
    const finish = (next: "idle" | "failed") => {
      if (signal.aborted) return;
      controller.abort();
      window.clearInterval(redraw);
      window.clearTimeout(deadline);
      close.current = null;
      void exitIfOwned(video);
      for (const track of stream?.getTracks() ?? []) track.stop();
      video.pause();
      video.srcObject = null;
      video.remove();
      if (active) reportActive(false);
      if (container.isConnected) setState(next);
    };
    const leave = () => finish("idle");
    const fail = () => finish("failed");
    close.current = leave;
    setState("starting");
    // A hidden tab or closed control panel still owns its live PiP. Only navigation,
    // release of the stream or dismissal of the actual window ends it.
    window.addEventListener("pagehide", leave, { signal });
    video.addEventListener("leavepictureinpicture", leave, { signal });
    video.addEventListener("error", fail, { signal });
    try {
      // Rate limiting can discard the last update before an otherwise idle desktop.
      stream = surface.captureStream();
      const track = stream.getVideoTracks()[0];
      if (!track) return fail();
      stream.addEventListener("inactive", leave, { signal });
      track.addEventListener("ended", leave, { signal });
      video.srcObject = stream;
      deadline = window.setTimeout(fail, 5_000);
      redraw = window.setInterval(() => {
        try {
          seedFrame(surface, track);
        } catch {
          fail();
        }
      }, 150);
      seedFrame(surface, track);
      await video.play();
      if (signal.aborted) return;
      if (!container.isConnected) return leave();
      window.clearInterval(redraw);
      await video.requestPictureInPicture();
      if (signal.aborted) return exitIfOwned(video);
      if (!container.isConnected) return leave();
      window.clearTimeout(deadline);
      setState("active");
      active = true;
      reportActive(true);
    } catch {
      fail();
    }
  };

  const run = useStableCallback(() => void toggle());
  useImperativeHandle(ref, () => ({ toggle: run }), [run]);

  return (
    <>
      <span ref={host} hidden />
      <PillButton onClick={() => void toggle()}>
        {state === "active"
          ? gt`Exit picture in picture`
          : state === "starting"
            ? (gt`Cancel`)
            : gt`Picture in picture`}
      </PillButton>
      {state === "failed" && <p role="status">{gt`Could not open picture in picture.`}</p>}
    </>
  );
}
