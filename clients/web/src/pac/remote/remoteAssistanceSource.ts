import {
  COMPUTER_LINK,
  isScreenTargetId,
  type PacComputerLinkState,
  type PacScreenMode,
} from "@t3tools/pac-contracts";
import type { PacApi } from "../api";
import { remoteScreenBlocker } from "../connection/remoteScreenAccess";
import { remoteScreenPainter } from "../connection/remoteScreenDecoder";
import { startRemoteScreen, type ScreenInput } from "../connection/remoteScreenSession";

export interface AssistanceSource {
  readonly api: PacApi;
  readonly deviceId: string;
  readonly slug: string;
}

/** Keep the signed-in device user's existing authorization on the host. The peer only
 * receives a video track and, with separate consent, a channel for ordinary screen input. */
export async function openAssistanceSource(
  source: AssistanceSource,
  mode: PacScreenMode,
  signal: AbortSignal,
  lost: () => void,
) {
  const { api, deviceId, slug } = source;
  if (!isScreenTargetId(deviceId)) throw new Error("Invalid assistance target");
  const link = await api.get<PacComputerLinkState>(COMPUTER_LINK.state, {
    query: { screen: slug },
    signal,
  });
  signal.throwIfAborted();
  const matches = link.devices.filter((entry) => entry.slug === slug || entry.id === deviceId);
  const device = matches.length === 1 && matches[0];
  if (
    !link.available ||
    !device ||
    device.id !== deviceId ||
    device.slug !== slug ||
    !device.screen ||
    remoteScreenBlocker(device, null, mode)
  )
    throw new Error("Local display unavailable");
  const canvas = document.createElement("canvas");
  const first = Promise.withResolvers<void>();
  let closed = false;
  let proved = false;
  let ready = false;
  const fail = () => {
    if (closed) return;
    first.reject(new Error("Screen approval required"));
    lost();
  };
  const painter = remoteScreenPainter(canvas, {
    firstFrame: () => first.resolve(),
    resized: () => {},
    painted: (ms) => session.painted(ms),
    dropped: () => session.dropped(),
    keyframe: () => session.keyframe(),
    fallback: () => session.settings({ codec: "jpeg" }),
    invalid: fail,
  });
  const session = startRemoteScreen(
    {
      api,
      slug,
      target: deviceId,
      mode,
      route: "relay",
      bridge: null,
      computerId: null,
      quality: "balanced",
      clipboard: false,
      limits: { maxEdge: 1920, fps: 30, bitrateKbps: 6000 },
    },
    {
      state(state) {
        if (closed) return;
        if (state.phase === "waiting" && state.controllerFingerprint) proved = true;
        if (state.phase === "ended" || state.phase === "failed") return fail();
        if (state.phase !== "ready") return;
        // Never send a legacy session, an unverified alias or an unexpected permission level.
        if (!proved || state.protocol !== 2 || state.mode !== mode) return fail();
        ready = true;
      },
      stream: (stream) => {
        if (ready) painter.stream(stream);
      },
      video: (frame) => {
        if (ready) painter.frame(frame);
      },
      clipboard: () => {},
    },
  );
  session.viewport(1920, 1080);
  const stop = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", stop);
    first.reject(new Error("Screen sharing ended"));
    if (ready && mode === "control") session.send({ kind: "reset" });
    session.stop();
    painter.clear();
  };
  signal.addEventListener("abort", stop, { once: true });
  const timeout = window.setTimeout(fail, 90_000);
  try {
    await first.promise;
    signal.throwIfAborted();
    return {
      canvas,
      input(event: ScreenInput) {
        if (ready && !closed && mode === "control") session.send(event);
      },
    };
  } catch (error) {
    stop();
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}
