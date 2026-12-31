import { appUsage } from "../analytics";

import type { EnvironmentId } from "@t3tools/contracts";
import type { PacLinkedDevice } from "@t3tools/pac-contracts";
import { useGT, useLocale } from "gt-react";
import { useEffect, useId, useRef, useState } from "react";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { AssistanceEntry, type AssistanceSettingsCall } from "./AssistanceEntry";
import type { AssistanceFavoritesCall } from "./AssistanceFavorites";
import { useStableCallback } from "~/hooks/useStableCallback";
import type { ScreenInput } from "../connection/remoteScreenSession";
import { bindRemoteInput } from "../connection/remoteScreenInput";
import { CopyPillButton, PillButton } from "../settings/ui";
import { usePacApiFor } from "../usePacApi";
import { AssistanceFilesPanel } from "./AssistanceFilesPanel";
import type { AssistanceFiles } from "./remoteAssistanceFiles";
import {
  startAssistance,
  type AssistanceCall,
  type AssistanceStart,
  type AssistanceView,
} from "./remoteAssistance";

type Session = ReturnType<typeof startAssistance>;

function GuestDisplay(props: {
  readonly stream: MediaStream;
  readonly control: boolean;
  readonly send: Session["send"];
  readonly close: () => void;
}) {
  const gt = useGT();
  const video = useRef<HTMLVideoElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const [aspect, setAspect] = useState<number | null>(null);
  const { stream, control, send, close } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the video element owns one incoming track, never audio or the local display
  useEffect(() => {
    const player = video.current;
    if (!player) return;
    let live = true;
    const size = () => {
      const { videoWidth, videoHeight } = player;
      setAspect(videoWidth && videoHeight ? videoWidth / videoHeight : null);
    };
    player.addEventListener("loadedmetadata", size);
    player.addEventListener("resize", size);
    player.srcObject = stream;
    void player.play().catch(() => {
      if (live) close();
    });
    return () => {
      live = false;
      player.removeEventListener("loadedmetadata", size);
      player.removeEventListener("resize", size);
      player.srcObject = null;
    };
  }, [stream, close]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- send input only on the exact visible image, after a granted control session has video
  useEffect(() => {
    const canvas = overlay.current;
    if (!canvas || !control || !aspect) return;
    return bindRemoteInput(canvas, send, close);
  }, [control, send, aspect, close]);
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center bg-black [container-type:size]">
      <div
        className="relative"
        style={{
          width: aspect ? `min(100cqw, ${aspect * 100}cqh)` : "100%",
          aspectRatio: aspect ?? 16 / 9,
        }}
      >
        <video ref={video} muted playsInline className="block size-full" />
        {control && aspect && (
          <canvas
            ref={overlay}
            tabIndex={0}
            className="absolute inset-0 size-full touch-none cursor-default outline-none"
            aria-label={gt`Remote control`}
          />
        )}
      </div>
    </div>
  );
}

export default function AssistanceDialog(props: {
  readonly environmentId: EnvironmentId | null;
  readonly local: PacLinkedDevice | undefined;
  readonly allowControl: boolean;
  readonly call: AssistanceCall;
  readonly settings: AssistanceSettingsCall | undefined;
  readonly favorites: AssistanceFavoritesCall | undefined;
  readonly deviceId: string | undefined;
  readonly onStop: (listener: () => void) => () => void;
  readonly dismiss: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const api = usePacApiFor(props.environmentId);
  const session = useRef<Session | null>(null);
  const owner = useRef<AssistanceStart | null>(null);
  const [view, setView] = useState<AssistanceView | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [allowFiles, setAllowFiles] = useState(false);
  const [transfer, setTransfer] = useState<AssistanceFiles | null>(null);
  const consentId = useId();
  const filesId = useId();
  const [stream, setStream] = useState<MediaStream | null>(null);
  const reset = useStableCallback(() => {
    session.current?.close();
    session.current = null;
    owner.current = null;
    setView(null);
    setConfirming(false);
    setAccepted(false);
    setAllowFiles(false);
    setTransfer(null);
    setStream(null);
  });
  const close = useStableCallback(() => {
    reset();
    props.dismiss();
  });
  const { onStop } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop can revoke a session even when its renderer loses focus or is suspended
  useEffect(() => {
    const unsubscribe = onStop(close);
    const key = (event: KeyboardEvent) => {
      if (event.shiftKey && event.key === "Escape") close();
    };
    window.addEventListener("pagehide", close);
    window.addEventListener("keydown", key, true);
    return () => {
      unsubscribe();
      window.removeEventListener("pagehide", close);
      window.removeEventListener("keydown", key, true);
      session.current?.close();
      session.current = null;
    };
  }, [onStop, close]);
  const { local, allowControl } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- revoke the host's capture if the selected account, device, permission or ACO connection changes
  useEffect(() => {
    const start = owner.current;
    if (!start || !("source" in start)) return;
    if (
      api !== start.source.api ||
      start.source.deviceId !== local?.id ||
      start.source.slug !== local.slug ||
      (view && "mode" in view && view.mode === "control" && !allowControl)
    )
      close();
  }, [api, local, allowControl, view, close]);

  const begin = (start: AssistanceStart) => {
    if (session.current) return;
    owner.current = "source" in start ? start : null;
    const usage = appUsage(props.environmentId);
    usage.action("remote_assistance_requested");
    let connected = false;
    session.current = startAssistance(start, {
      call: props.call,
      change: (next) => {
        if (!connected && next.phase === "sharing") {
          connected = true;
          usage.action("remote_assistance_connected");
        }
        setView(next);
      },
      video: setStream,
      files: setTransfer,
    });
  };
  const send = useStableCallback((input: ScreenInput) => session.current?.send(input));
  const guest = view?.phase === "sharing" && !view.email;
  const done =
    view?.phase === "failed" || view?.phase === "ended" || view?.phase === "relay-unavailable";
  const expires =
    view && "expiresAt" in view
      ? new Date(view.expiresAt).toLocaleTimeString(locale, {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })
      : null;
  const title = gt`Remote assistance`;
  function description() {
    if (!view)
      return gt`Only share a code with someone you trust. Both of you must be signed in to PAC.`;
    switch (view.phase) {
      case "waiting":
        if (view.saved)
          return gt`Share this device ID with your helper. Review their PAC account before allowing access.`;
        return gt`Share this one-time code. You decide whether to grant access when the request arrives.`;
      case "requested":
        return gt`Verify the account before sharing your main display. Control also allows keyboard and mouse input.`;
      case "joining":
        return gt`Waiting for the other person to approve your request…`;
      case "failed":
        return gt`Could not start or continue assistance. Check the code, network and screen permissions.`;
      case "relay-unavailable":
        return gt`The assistance connection is unavailable. Check your network and cloud computer connection, then try again.`;
      case "ended":
        return gt`Remote assistance ended.`;
      case "sharing":
        if (view.email)
          return gt`Sharing your main display · Switch to PAC and press Shift + Esc to disconnect`;
        return view.mode === "control"
          ? gt`Controlling · Shift + Esc to disconnect`
          : gt`View only`;
      case "starting":
      case "connecting":
        return gt`Connecting…`;
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogPopup
        data-pac-task-dialog={guest ? undefined : ""}
        variant={guest ? "fullscreen" : "default"}
        showCloseButton={false}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <DialogHeader>
          <div className="flex items-center justify-between gap-3">
            <DialogTitle>{title}</DialogTitle>
            {guest && <PillButton tone="danger" onClick={close}>{gt`Disconnect`}</PillButton>}
          </div>
          <DialogDescription>{description()}</DialogDescription>
          {guest && transfer && <AssistanceFilesPanel files={transfer} />}
        </DialogHeader>
        {guest && stream ? (
          <GuestDisplay
            stream={stream}
            control={view.mode === "control"}
            send={send}
            close={close}
          />
        ) : (
          !done && (
            <DialogPanel>
              <div className="space-y-4 text-sm">
                {!view && (
                  <AssistanceEntry
                    source={local && api ? { api, deviceId: local.id, slug: local.slug } : null}
                    deviceId={props.deviceId}
                    settings={props.settings}
                    favorites={props.favorites}
                    begin={begin}
                  />
                )}
                {view?.phase === "waiting" && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-foreground/5 p-3">
                    <code className="select-text font-mono text-lg font-semibold tracking-wider">
                      {view.code.match(/.{4}/gu)?.join(" ")}
                    </code>
                    <CopyPillButton
                      text={view.code}
                      compact
                      ariaLabel={view.saved ? gt`Copy device ID` : gt`Copy code`}
                    />
                  </div>
                )}
                {view && "email" in view && view.email && (
                  <p className="break-all font-semibold" dir="ltr">
                    <bdi>{view.email}</bdi>
                  </p>
                )}
                {view?.phase === "requested" && allowControl && confirming && (
                  <>
                    <div className="flex items-start gap-2 text-destructive">
                      <Checkbox id={consentId} checked={accepted} onCheckedChange={setAccepted} />
                      <label
                        htmlFor={consentId}
                      >{gt`This person can open apps and change or delete files on this computer. Allow control only if you trust them.`}</label>
                    </div>
                    <div className="flex items-start gap-2">
                      <Checkbox id={filesId} checked={allowFiles} onCheckedChange={setAllowFiles} />
                      <label
                        htmlFor={filesId}
                      >{gt`Also allow file transfers. Each file must be accepted separately.`}</label>
                    </div>
                  </>
                )}
                {view?.phase === "sharing" && view.email && (
                  <p>
                    {view.mode === "control"
                      ? gt`This person can see and control your main display.`
                      : gt`This person can see your main display.`}
                  </p>
                )}
                {view?.phase === "sharing" && transfer && (
                  <AssistanceFilesPanel
                    files={transfer}
                    setHostPaused={(files, paused) =>
                      session.current?.setHostPaused(files, paused) ?? false
                    }
                  />
                )}
                {expires && (
                  <p className="text-xs tabular-nums text-muted-foreground">{gt`Expires at ${{ time: expires }}`}</p>
                )}
              </div>
            </DialogPanel>
          )
        )}
        {!guest && (
          <DialogFooter>
            {done && <PillButton onClick={reset}>{gt`Try again`}</PillButton>}
            {view?.phase === "waiting" && !view.saved && (
              <PillButton
                onClick={() => {
                  const start = owner.current;
                  if (start && "source" in start) {
                    reset();
                    begin(start);
                  }
                }}
              >{gt`Refresh code`}</PillButton>
            )}
            {view?.phase === "requested" && (
              <>
                <PillButton
                  onClick={() => session.current?.approve("view", view.email)}
                >{gt`Allow viewing`}</PillButton>
                {allowControl && (
                  <PillButton
                    tone={confirming ? "danger" : "default"}
                    disabled={confirming && !accepted}
                    onClick={() => {
                      if (!confirming) setConfirming(true);
                      else if (accepted)
                        session.current?.approve("control", view.email, allowFiles);
                    }}
                  >
                    {confirming ? gt`Confirm control` : gt`Allow control`}
                  </PillButton>
                )}
              </>
            )}
            <PillButton tone={view?.phase === "sharing" ? "danger" : "default"} onClick={close}>
              {view?.phase === "requested"
                ? gt`Decline`
                : view?.phase === "sharing"
                  ? gt`Disconnect`
                  : view && !done
                    ? (gt`Cancel`)
                    : gt`Close`}
            </PillButton>
          </DialogFooter>
        )}
      </DialogPopup>
    </Dialog>
  );
}
