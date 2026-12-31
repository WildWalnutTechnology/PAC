import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { isMacPlatform } from "~/lib/utils";
import { useLocalControlPanel } from "../connection/localControlPanels";
import { PacPageMessage } from "../PacPageFrame";

import { ScreenPreviewActions } from "./ScreenPreviewActions";

/** Local playback only. Closing the panel also releases a capture still awaiting permission. */
export function LocalScreenPreview({
  compact = false,
  deviceId,
  onControl,
}: {
  compact?: boolean;
  deviceId?: string | undefined;
  onControl?: (() => void) | undefined;
} = {}) {
  const gt = useGT();
  const panel = useLocalControlPanel(deviceId);
  const [captureId, setCaptureId] = useState(0);
  const dismiss = () => setCaptureId((id) => id + 1);
  return (
    <div
      className={
        compact
          ? "relative flex aspect-video min-w-0 flex-col items-center justify-center gap-1 bg-sidebar-foreground/4"
          : "relative flex min-h-0 flex-1 flex-col"
      }
    >
      {compact && panel ? (
        <Button
          variant="outline"
          size="sm-pill"
          title={gt`Return to the control panel`}
          onClick={panel.focus}
        >
          {gt`Controlling`}
        </Button>
      ) : (
        <ScreenPreviewCapture
          key={captureId}
          compact={compact}
          onControl={
            onControl &&
            (() => {
              dismiss();
              onControl();
            })
          }
          onStop={dismiss}
        />
      )}
    </div>
  );
}

function ScreenPreviewCapture({
  compact,
  onControl,
  onStop,
}: {
  compact: boolean;
  onControl: (() => void) | undefined;
  onStop: () => void;
}) {
  const gt = useGT();
  const [needsScreenPermission, setNeedsScreenPermission] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const capture = useRef<MediaStream | null>(null);
  const [phase, setPhase] = useState<"idle" | "asking" | "choosing" | "playing" | "failed">("idle");
  const busy = phase === "choosing" || phase === "asking";
  // getDisplayMedia runs in Electron even when remote control is disabled.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recheck macOS on return from System Settings and after a capture attempt
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (busy || phase === "playing" || !bridge || !isMacPlatform(navigator.platform)) return;
    let request = 0;
    const refresh = () => {
      const current = ++request;
      void bridge
        .checkSystemPermission("screen-recording")
        .then((allowed) => {
          if (current === request) setNeedsScreenPermission(!allowed);
        })
        .catch(() => undefined);
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      request++;
      window.removeEventListener("focus", refresh);
    };
  }, [busy, phase]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the OS capture as soon as the preview is dismissed
  useEffect(() => {
    const player = video.current;
    return () => {
      capture.current?.getTracks().forEach((track) => track.stop());
      capture.current = null;
      if (player) {
        player.pause();
        player.srcObject = null;
      }
    };
  }, []);
  const allowScreenRecording = () => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    setPhase("asking");
    void bridge
      .setupSnapShot("allow-screen-recording")
      .catch(() => bridge.openSystemSettings("screen-recording"))
      .then((result) => setPhase(result === false ? "failed" : "idle"))
      .catch(() => setPhase("failed"));
  };
  const choose = async () => {
    const player = video.current;
    if (!player) return;
    if (typeof navigator.mediaDevices?.getDisplayMedia !== "function") {
      setPhase("failed");
      return;
    }
    setPhase("choosing");
    let selected: MediaStream | undefined;
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      if (video.current !== player) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const track = stream.getVideoTracks()[0];
      if (!track) {
        stream.getTracks().forEach((item) => item.stop());
        setPhase("failed");
        return;
      }
      selected = stream;
      capture.current = stream;
      track.addEventListener(
        "ended",
        () => {
          if (video.current !== player || capture.current !== stream) return;
          player.srcObject = null;
          capture.current = null;
          setPhase("idle");
        },
        { once: true },
      );
      player.srcObject = stream;
      await player.play();
      if (video.current === player && capture.current === stream) setPhase("playing");
    } catch (error) {
      if (video.current !== player || (selected && capture.current !== selected)) return;
      selected?.getTracks().forEach((track) => track.stop());
      capture.current = null;
      player.srcObject = null;
      if (error instanceof DOMException && error.name === "AbortError") {
        setPhase("idle");
        return;
      }
      setPhase("failed");
    }
  };
  const statusText =
    phase === "failed"
      ? gt`Screen preview unavailable`
      : needsScreenPermission && phase !== "playing"
        ? gt({ context: "macOS privacy permission" })`Screen Recording`
        : undefined;
  return (
    <>
      <video
        ref={video}
        muted
        playsInline
        aria-label={gt`Screen`}
        hidden={compact && phase !== "playing"}
        className={
          compact
            ? "aspect-video w-full bg-black object-contain"
            : "absolute inset-0 size-full object-contain"
        }
      />
      {compact ? (
        <>
          {statusText && <span role="status">{statusText}</span>}
          {phase !== "playing" && (
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {needsScreenPermission && (
                <Button
                  size="sm"
                  variant="outline"
                  className="min-h-9 max-w-full pointer-coarse:min-h-11"
                  disabled={busy}
                  onClick={allowScreenRecording}
                >
                  {gt({ context: "button that opens the macOS permission prompt" })`Allow…`}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="min-h-9 max-w-full pointer-coarse:min-h-11"
                disabled={busy}
                onClick={() => void choose()}
              >
                {gt`Choose a screen to preview`}
              </Button>
            </div>
          )}
          <div className="absolute right-2 bottom-2">
            <ScreenPreviewActions
              onControl={onControl}
              onStop={phase === "playing" ? onStop : undefined}
            />
          </div>
        </>
      ) : (
        phase !== "playing" && (
          <PacPageMessage
            className="relative bg-background"
            busy={busy}
            title={statusText}
            action={
              !busy && (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {needsScreenPermission && (
                    <Button size="sm" variant="outline" onClick={allowScreenRecording}>
                      {gt({ context: "button that opens the macOS permission prompt" })`Allow…`}
                    </Button>
                  )}
                  <Button size="sm" variant="outline" onClick={() => void choose()}>
                    {gt`Choose a screen to preview`}
                  </Button>
                </div>
              )
            }
          />
        )
      )}
    </>
  );
}
