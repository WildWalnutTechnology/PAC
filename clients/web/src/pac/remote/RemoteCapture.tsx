import { useGT } from "gt-react";
import { CameraIcon, CircleDotIcon, SquareIcon, VideoIcon } from "lucide-react";
import { type Ref, type RefObject, useEffect, useImperativeHandle, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { cn } from "~/lib/utils";

import { formatBytes } from "../settings/data.logic";
import { PillButton } from "../settings/ui";
import {
  MAX_RECORDING_BYTES,
  recordingFormat,
  saveCapture,
  saveScreenshot,
  startRemoteRecording,
} from "./remoteCapture.logic";

export interface RemoteCaptureHandle {
  readonly frame: () => void;
  readonly finish: () => Promise<void> | undefined;
}

function RecordingTimer() {
  const [seconds, setSeconds] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only the recording indicator needs a running clock
  useEffect(() => {
    const started = performance.now();
    const timer = window.setInterval(
      () => setSeconds(Math.floor((performance.now() - started) / 1_000)),
      1_000,
    );
    return () => window.clearInterval(timer);
  }, []);
  const digits = (value: number) => String(value).padStart(2, "0");
  return (
    <span className="tabular-nums">
      {digits(Math.floor(seconds / 60))}:{digits(seconds % 60)}
    </span>
  );
}

export function RemoteCapture({
  ref,
  canvas,
  root,
  ready,
  sessionKey,
  refocus,
}: {
  readonly ref: Ref<RemoteCaptureHandle>;
  readonly canvas: RefObject<HTMLCanvasElement | null>;
  readonly root: RefObject<HTMLElement | null>;
  readonly ready: boolean;
  readonly sessionKey: number;
  readonly refocus: () => void;
}) {
  const gt = useGT();
  const [recording, setRecording] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [overlay, setOverlay] = useState<HTMLElement | null>(null);
  const [format] = useState(recordingFormat);
  const active = useRef<{
    sessionKey: number;
    frame: () => void;
    stop: () => void;
    done: Promise<void>;
  } | null>(null);
  const screenshot = useRef<Promise<void> | null>(null);

  useImperativeHandle(
    ref,
    () => ({
      frame: () => active.current?.frame(),
      finish: () => {
        const video = active.current;
        const image = screenshot.current;
        if (!video && !image) return;
        video?.stop();
        return Promise.all([image, video?.done]).then(() => undefined);
      },
    }),
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a recording belongs to one live connection, even on reconnect to the same device
  useEffect(() => {
    if (!ready) return;
    return () => {
      if (active.current?.sessionKey === sessionKey) active.current.stop();
    };
  }, [ready, sessionKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- warn before the browser destroys a recorder with unsaved chunks
  useEffect(() => {
    if (!recording) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (!active.current) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [recording]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expire feedback without interrupting remote input
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5_000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const takeScreenshot = () => {
    const source = canvas.current;
    if (!ready || !source || screenshot.current) return;
    setOverlay(root.current);
    setNotice(null);
    screenshot.current = saveScreenshot(source)
      .catch(() => setNotice(gt`Could not save the screenshot.`))
      .finally(() => {
        screenshot.current = null;
      });
    refocus();
  };

  const start = () => {
    const source = canvas.current;
    if (!ready || !source || !format || active.current) return;
    setOverlay(root.current);
    setNotice(null);
    const failed = gt`Could not record the remote screen.`;
    try {
      const video = startRemoteRecording(source, format);
      setRecording(true);
      const done = video.result
        .then(({ blob, reason }) => {
          if (!blob.size) {
            setNotice(failed);
            return;
          }
          saveCapture(blob, blob.type.startsWith("video/mp4") ? "mp4" : "webm");
          if (reason === "limit") setNotice(gt`Recording stopped at 256 MB. Download started.`);
          if (reason === "interrupted")
            setNotice(gt`Recording was interrupted. Downloading the available video.`);
        })
        .catch(() => setNotice(failed))
        .finally(() => {
          active.current = null;
          setRecording(false);
        });
      active.current = { sessionKey, frame: video.frame, stop: video.stop, done };
    } catch {
      setNotice(failed);
    }
    refocus();
  };

  const stop = () => {
    active.current?.stop();
    refocus();
  };
  const title = gt`Screenshot and recording`;
  const stopLabel = gt`Stop and download recording`;
  return (
    <>
      <Menu>
        <MenuTrigger
          disabled={!ready && !recording}
          render={
            <PillButton
              tone="ghost"
              title={title}
              aria-label={title}
              className={cn(
                "min-h-8 min-w-8 shrink-0 px-2 pointer-coarse:min-w-11 [&_svg]:size-4",
                recording && "text-pac-bad-text",
              )}
            />
          }
        >
          {recording ? <CircleDotIcon /> : <CameraIcon />}
        </MenuTrigger>
        <MenuPopup align="end" width="content">
          <MenuItem
            disabled={!ready || typeof HTMLCanvasElement.prototype.toBlob !== "function"}
            onClick={takeScreenshot}
          >
            <CameraIcon />
            {gt`Save screenshot`}
          </MenuItem>
          {recording ? (
            <MenuItem onClick={stop}>
              <SquareIcon />
              {stopLabel}
            </MenuItem>
          ) : (
            <MenuItem disabled={!ready || !format} onClick={start}>
              <VideoIcon />
              {format ? gt`Record screen without audio` : gt`Screen recording unavailable`}
              {format && (
                <span className="text-xs text-muted-foreground">
                  ≤ {formatBytes(MAX_RECORDING_BYTES)}
                </span>
              )}
            </MenuItem>
          )}
        </MenuPopup>
      </Menu>
      {overlay &&
        (recording || notice) &&
        createPortal(
          <div className="pointer-events-none absolute inset-x-3 bottom-3 z-30 flex flex-wrap items-center justify-center gap-2">
            {notice && (
              <span
                role="status"
                className="rounded-xl border border-foreground/10 bg-background px-3 py-2 text-sm text-foreground shadow-md"
              >
                {notice}
              </span>
            )}
            {recording && (
              <PillButton
                tone="ghost"
                title={stopLabel}
                aria-label={stopLabel}
                className="pointer-events-auto border border-foreground/10 bg-background px-3 text-pac-bad-text shadow-md hover:bg-pac-card"
                onClick={stop}
              >
                <SquareIcon className="fill-current" />
                {gt`Recording`}
                <RecordingTimer />
              </PillButton>
            )}
          </div>,
          overlay,
        )}
    </>
  );
}
