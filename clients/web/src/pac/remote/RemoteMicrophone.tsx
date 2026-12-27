import { PAC_SCREEN_AUDIO_RATE } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";

import { Switch } from "~/components/ui/switch";
import { useStableCallback } from "~/hooks/useStableCallback";
import type { RemoteMicrophonePacket } from "./remoteMicrophone.worklet";
import workletUrl from "./remoteMicrophone.worklet.ts?worker&url";

interface RemoteMicrophoneOptions {
  /** The remote owner has allowed playback and the direct control channel is available. */
  readonly available: boolean;
  /** The remote playback endpoint acknowledged this session's request. */
  readonly enabled: boolean;
  readonly canStart: () => Promise<boolean>;
  readonly setEnabled: (enabled: boolean) => void;
  readonly send: (pcm: Uint8Array<ArrayBuffer>) => void;
}

interface MicrophoneSession {
  readonly stop: () => void;
  confirm?: () => void;
  confirmed: boolean;
}

const FRAME_BYTES = (PAC_SCREEN_AUDIO_RATE / 50) * 2;
const MAX_AGE_SECONDS = 0.08;

/** Microphone sharing belongs to a single explicit request. No preference or recording is kept. */
export function useRemoteMicrophone(options: RemoteMicrophoneOptions) {
  const gt = useGT();
  const session = useRef<MicrophoneSession | null>(null);
  const [state, setState] = useState<"off" | "starting" | "live" | "failed">("off");
  const active = state === "starting" || state === "live";
  const available =
    options.available &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof AudioContext !== "undefined" &&
    typeof AudioWorkletNode !== "undefined";
  const latest = useStableCallback(() => options);
  const stop = useStableCallback(() => session.current?.stop());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- close live and pending hardware access before the window or session disappears
  useLayoutEffect(() => () => stop(), [stop]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only a fresh host acknowledgement may connect an already requested input
  useLayoutEffect(() => {
    const current = session.current;
    if (!current) return;
    if (!available || (current.confirmed && !options.enabled)) return current.stop();
    if (options.enabled && !current.confirmed) {
      if (!current.confirm) return current.stop();
      current.confirm();
    }
  }, [available, options.enabled]);

  const start = async () => {
    if (
      !available ||
      session.current ||
      options.enabled ||
      document.hidden ||
      !navigator.userActivation?.isActive
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let source: MediaStreamAudioSourceNode | undefined;
    let worklet: AudioWorkletNode | undefined;
    let deadline: number | undefined;
    const finish = (failed: boolean) => {
      if (signal.aborted) return;
      controller.abort();
      session.current = null;
      window.clearTimeout(deadline);
      for (const track of stream?.getTracks() ?? []) track.stop();
      source?.disconnect();
      worklet?.disconnect();
      worklet?.port.close();
      if (context) void context.close().catch(() => {});
      setState(failed ? "failed" : "off");
      try {
        options.setEnabled(false);
      } catch {
        // The direct connection may already be gone. Local resources are released first.
      }
    };
    const leave = () => finish(false);
    const fail = () => finish(true);
    const current: MicrophoneSession = { stop: leave, confirmed: false };
    session.current = current;
    setState("starting");
    const permitted = () => !signal.aborted && latest().available && !document.hidden;
    const hidden = () => {
      if (document.hidden) leave();
    };
    document.addEventListener("visibilitychange", hidden, { signal });
    document.addEventListener("freeze", leave, { signal });
    window.addEventListener("pagehide", leave, { signal });
    navigator.mediaDevices.addEventListener("devicechange", leave, { signal });

    try {
      if (!(await options.canStart())) return fail();
      if (!permitted()) return leave();
      const captured = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: {
          channelCount: 1,
          sampleRate: PAC_SCREEN_AUDIO_RATE,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      // A browser permission prompt can outlive a session, even through a rapid stop/start.
      if (!permitted()) {
        for (const track of captured.getTracks()) track.stop();
        return leave();
      }
      stream = captured;
      const track = captured.getAudioTracks()[0];
      if (!track || track.readyState !== "live" || captured.getTracks().length !== 1) return fail();
      track.addEventListener("ended", leave, { signal });
      track.addEventListener("mute", leave, { signal });
      stream.addEventListener("inactive", leave, { signal });
      void navigator.permissions?.query({ name: "microphone" as PermissionName }).then(
        (permission) => {
          if (signal.aborted) return;
          if (permission.state === "denied") return leave();
          permission.addEventListener(
            "change",
            () => {
              if (permission.state !== "granted") leave();
            },
            { signal },
          );
        },
        () => {
          // Some engines only expose revocation through the track's ended event.
        },
      );
      // Bound the time a microphone can remain open without a working receiver.
      deadline = window.setTimeout(fail, 5_000);
      const audio = new AudioContext({
        sampleRate: PAC_SCREEN_AUDIO_RATE,
        latencyHint: "interactive",
      });
      context = audio;
      if (audio.sampleRate !== PAC_SCREEN_AUDIO_RATE) return fail();
      await Promise.all([audio.audioWorklet.addModule(workletUrl), audio.resume()]);
      if (!permitted()) return leave();
      if (audio.state !== "running") return fail();
      audio.addEventListener(
        "statechange",
        () => {
          if (audio.state !== "running") leave();
        },
        { signal },
      );
      // A zero-output sink downmixes to mono and has no connection to the local speakers.
      const node = new AudioWorkletNode(audio, "pac-remote-microphone", {
        channelCount: 1,
        channelCountMode: "explicit",
        numberOfInputs: 1,
        numberOfOutputs: 0,
      });
      worklet = node;
      node.addEventListener("processorerror", fail, { signal });
      node.port.addEventListener("messageerror", fail, { signal });
      node.port.addEventListener(
        "message",
        ({ data }: MessageEvent<RemoteMicrophonePacket>) => {
          if (
            !permitted() ||
            !current.confirmed ||
            !latest().enabled ||
            track.readyState !== "live" ||
            track.muted ||
            audio.state !== "running"
          )
            return leave();
          try {
            const { pcm, at } = data;
            if (
              !(pcm instanceof Uint8Array) ||
              pcm.byteLength !== FRAME_BYTES ||
              !Number.isFinite(at)
            )
              return fail();
            const age = audio.currentTime - at;
            if (age <= MAX_AGE_SECONDS && age >= -0.02) latest().send(pcm);
            node.port.postMessage("ack", []);
          } catch {
            fail();
          }
        },
        { signal },
      );
      node.port.start();
      current.confirm = () => {
        if (!permitted() || !latest().enabled || track.muted || track.readyState !== "live")
          return leave();
        try {
          source = audio.createMediaStreamSource(captured);
          source.connect(node);
          current.confirmed = true;
          window.clearTimeout(deadline);
          setState("live");
        } catch {
          fail();
        }
      };
      options.setEnabled(true);
    } catch {
      fail();
    }
  };

  const control = available ? (
    <div className="basis-full space-y-2">
      <label className="flex min-h-9 items-center justify-between gap-2">
        {gt`Play my microphone on the remote computer`}
        <Switch
          checked={active}
          disabled={options.enabled && !active}
          onCheckedChange={(on) => (on ? void start() : stop())}
        />
      </label>
      {state === "starting" && (
        <p role="status" className="text-xs text-muted-foreground">{gt`Starting microphone…`}</p>
      )}
      {state === "failed" && (
        <p
          role="status"
          className="text-xs text-destructive-foreground"
        >{gt`Could not start the microphone. Check microphone access and try again.`}</p>
      )}
    </div>
  ) : null;

  return { control, active, stop };
}
