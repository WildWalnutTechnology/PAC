import { PAC_SCREEN_AUDIO_RATE } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { type Ref, useRef, useState, useEffect, useImperativeHandle } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { Switch } from "~/components/ui/switch";

export interface RemoteAudioHandle {
  toggle(): void;
  play(samples: Int16Array): void;
  /** Silences or restores playback here; false while no audio is shared. */
  toggleMute(): boolean;
}

export function remotePlayer(context: AudioContext) {
  const volume = context.createGain();
  volume.connect(context.destination);
  let next = 0;
  return {
    context,
    level(value: number) {
      volume.gain.setTargetAtTime(value, context.currentTime, 0.01);
    },
    play(samples: Int16Array) {
      const now = context.currentTime;
      // Drop late bursts rather than letting audio drift behind the interactive stream.
      if (context.state !== "running" || samples.length === 0 || next - now > 0.15) return;
      const buffer = context.createBuffer(1, samples.length, PAC_SCREEN_AUDIO_RATE);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) data[i] = samples[i]! / 32768;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(volume);
      if (next < now + 0.003) next = now + 0.035;
      source.start(next);
      next += buffer.duration;
    },
    close() {
      volume.disconnect();
      void context.close().catch(() => {});
    },
  };
}

export function RemoteAudio({
  ref,
  enabled,
  request,
}: {
  readonly ref: Ref<RemoteAudioHandle>;
  readonly enabled: boolean;
  readonly request: (on: boolean) => void;
}) {
  const gt = useGT();
  const player = useRef<ReturnType<typeof remotePlayer> | null>(null);
  const [volume, setVolume] = useState(80);
  const beforeMute = useRef(80);
  const [requested, setRequested] = useState(false);
  const [failed, setFailed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- close the device audio output on revocation or session end
  useEffect(
    () => () => {
      player.current?.close();
      player.current = null;
    },
    [],
  );
  const stop = useStableCallback(() => {
    player.current?.close();
    player.current = null;
    setRequested(false);
    request(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a missing host acknowledgement must not leave a player open
  useEffect(() => {
    if (!requested || enabled) return;
    const timer = window.setTimeout(() => {
      stop();
      setFailed(true);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [requested, enabled, stop]);
  const toggle = async (on: boolean) => {
    setFailed(false);
    if (!on) return stop();
    if (player.current) return;
    let next: ReturnType<typeof remotePlayer> | null = null;
    try {
      next = remotePlayer(new AudioContext({ latencyHint: "interactive" }));
      player.current = next;
      next.level(volume / 100);
      setRequested(true);
      await next.context.resume();
      if (player.current === next) request(true);
    } catch {
      // Closing a pending AudioContext rejects resume(), sometimes after the next click.
      if (player.current !== next) return;
      if (next) stop();
      setFailed(true);
    }
  };
  useImperativeHandle(ref, () => ({
    play(samples) {
      player.current?.play(samples);
    },
    toggleMute() {
      if (!player.current) return false;
      const next = volume > 0 ? 0 : beforeMute.current || 80;
      if (volume > 0) beforeMute.current = volume;
      setVolume(next);
      player.current.level(next / 100);
      return true;
    },
    toggle() {
      void toggle(!requested);
    },
  }));
  return (
    <div className="basis-full space-y-2">
      <label className="flex min-h-9 items-center justify-between gap-2">
        {gt`Device audio`}
        <Switch checked={requested} onCheckedChange={(on) => void toggle(on)} />
      </label>
      {requested && (
        <label className="flex items-center gap-3">
          {gt`Volume`}
          <input
            className="min-w-0 flex-1 accent-foreground"
            type="range"
            min={0}
            max={100}
            value={volume}
            onChange={(e) => {
              const value = Number(e.currentTarget.value);
              setVolume(value);
              player.current?.level(value / 100);
            }}
          />
          {volume}%
        </label>
      )}
      {failed && (
        <p
          role="status"
          className="text-xs text-muted-foreground"
        >{gt`Could not play device audio.`}</p>
      )}
    </div>
  );
}
