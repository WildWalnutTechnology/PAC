import { isCommunity } from "../community";
import { type PacAssistanceState, validateAssistanceSdp } from "@t3tools/pac-contracts";
import type { ScreenInput, ScreenMode } from "../connection/remoteScreenSession";
import { createAssistanceFiles, type AssistanceFiles } from "./remoteAssistanceFiles";
import { assistanceInput } from "./remoteAssistancePeer.logic";

export interface AssistancePeer {
  offer(): Promise<string>;
  answer(offerSDP: string): Promise<string>;
  accept(answerSDP: string): Promise<void>;
  send(input: ScreenInput): void;
  close(): void;
}

export type AssistancePeerEndReason = "disconnected" | "no-route";

interface PeerOptions {
  readonly mode: ScreenMode;
  readonly iceServers: NonNullable<PacAssistanceState["iceServers"]>;
  readonly connected: () => void;
  readonly ended: (reason: AssistancePeerEndReason) => void;
  /** Provided only for a separate, mutual file-transfer grant. */
  readonly files?: ((transfer: AssistanceFiles) => void) | undefined;
}

type Participant =
  | {
      readonly role: "host";
      readonly canvas: HTMLCanvasElement;
      readonly input: (input: ScreenInput) => void;
    }
  | { readonly role: "guest"; readonly video: (stream: MediaStream) => void };

const INPUT_CHANNEL = "pac-assistance-input-v1";
const FILE_CHANNEL = "pac-assistance-files-v2";
const INPUT_BACKLOG = 32 * 1024;
const INPUT_BURST = 240;

/** The source may have painted its only frame before WebRTC started listening. */
function publishCurrentFrame(canvas: HTMLCanvasElement, track: MediaStreamTrack) {
  const context = canvas.getContext("2d");
  if (!context || !canvas.width || !canvas.height) throw new Error("Screen unavailable");
  if ("requestFrame" in track && typeof track.requestFrame === "function") track.requestFrame();
  context.save();
  try {
    context.resetTransform();
    context.globalCompositeOperation = "copy";
    context.drawImage(canvas, 0, 0);
  } finally {
    context.restore();
  }
}

/** One consent decision, one SDP exchange and one video track. No renegotiation or mode upgrades. */
export function createAssistancePeer(options: PeerOptions & Participant): AssistancePeer {
  if (isCommunity) throw new Error("Remote assistance is disabled in this build.");
  const { mode, role } = options;
  const allowFiles = mode === "control" && typeof options.files === "function";
  const pc = new RTCPeerConnection({
    iceServers: options.iceServers.map((server) => ({ ...server, urls: [...server.urls] })),
  });
  const closed = Promise.withResolvers<void>();
  let phase: "new" | "negotiating" | "offered" | "connecting" | "active" | "closed" = "new";
  let channel: RTCDataChannel | null = null;
  let fileChannel: RTCDataChannel | null = null;
  let transfer: ReturnType<typeof createAssistanceFiles> | null = null;
  let track: MediaStreamTrack | null = null;
  let transport: RTCDtlsTransport | null = null;
  let timer = 0;
  let disconnectTimer = 0;
  let refreshTimer = 0;
  let budget = INPUT_BURST;
  let lastInput = performance.now();

  const assertOpen = () => {
    if (phase === "closed") throw new DOMException("Peer closed", "AbortError");
  };
  const reset = () => {
    if (options.role === "host" && mode === "control") options.input({ kind: "reset" });
  };
  const finish = (reason?: AssistancePeerEndReason) => {
    if (phase === "closed") return;
    const active = phase === "active";
    phase = "closed";
    closed.resolve();
    window.clearTimeout(timer);
    window.clearTimeout(disconnectTimer);
    window.clearTimeout(refreshTimer);
    pc.onconnectionstatechange = null;
    pc.ontrack = null;
    pc.ondatachannel = null;
    pc.onicegatheringstatechange = null;
    if (track) {
      track.onended = null;
      track.stop();
    }
    if (transport) transport.onstatechange = null;
    if (channel) {
      channel.onmessage = channel.onopen = channel.onclose = channel.onerror = null;
      channel.close();
    }
    if (transfer) transfer.close();
    else if (fileChannel) {
      fileChannel.onmessage = fileChannel.onopen = fileChannel.onclose = fileChannel.onerror = null;
      fileChannel.close();
    }
    pc.close();
    try {
      if (active) reset();
    } finally {
      if (reason) options.ended(reason);
    }
  };
  const fail = () => finish("disconnected");
  const deadline = (milliseconds: number) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(fail, milliseconds);
  };
  const ready = () => {
    if (phase !== "connecting" || pc.connectionState !== "connected" || !track) return;
    if (mode === "control" && channel?.readyState !== "open") return;
    if (allowFiles && fileChannel?.readyState !== "open") return;
    if (track.readyState !== "live") return fail();
    window.clearTimeout(timer);
    phase = "active";
    try {
      if (allowFiles && fileChannel) {
        fileChannel.onopen = null;
        transfer = createAssistanceFiles(fileChannel, role);
      }
      if (options.role === "guest") options.video(new MediaStream([track]));
      else {
        publishCurrentFrame(options.canvas, track);
        // A guest can attach its video element after the initial static frame was decoded.
        // Refresh once after mount, without keeping an idle desktop drawing indefinitely.
        refreshTimer = window.setTimeout(() => {
          if (phase !== "active" || !track) return;
          try {
            publishCurrentFrame(options.canvas, track);
          } catch {
            fail();
          }
        }, 250);
      }
      if (phase === "active") options.connected();
      if (phase === "active" && transfer) options.files?.(transfer);
    } catch {
      fail();
    }
  };
  pc.onconnectionstatechange = () => {
    switch (pc.connectionState) {
      case "connected":
        window.clearTimeout(disconnectTimer);
        disconnectTimer = 0;
        ready();
        break;
      case "disconnected":
        if (!disconnectTimer) {
          disconnectTimer = window.setTimeout(fail, 3_000);
          if (phase === "active") reset();
        }
        break;
      case "closed":
      case "failed":
        fail();
        break;
    }
  };
  pc.ontrack = (event) => {
    if (role !== "guest" || track || event.track.kind !== "video") {
      event.track.stop();
      fail();
      return;
    }
    track = event.track;
    track.onended = fail;
    ready();
  };

  const bind = (input: RTCDataChannel) => {
    channel = input;
    input.onopen = ready;
    input.onerror = input.onclose = fail;
    input.onmessage = (event) => {
      if (options.role !== "host" || mode !== "control" || phase !== "active") return fail();
      if (pc.connectionState !== "connected") return;
      const now = performance.now();
      budget = Math.min(INPUT_BURST, budget + ((now - lastInput) * 480) / 1_000);
      lastInput = now;
      if (budget < 1 || typeof event.data !== "string" || !/^[ -~]{1,256}$/u.test(event.data))
        return fail();
      budget -= 1;
      try {
        const value = assistanceInput(JSON.parse(event.data));
        if (!value) return fail();
        options.input(value);
      } catch {
        fail();
      }
    };
    ready();
  };
  const bindFiles = (incoming: RTCDataChannel) => {
    fileChannel = incoming;
    incoming.onopen = ready;
    incoming.onmessage = incoming.onclose = incoming.onerror = fail;
    ready();
  };
  pc.ondatachannel = ({ channel: incoming }) => {
    if (
      role !== "guest" ||
      mode !== "control" ||
      !incoming.ordered ||
      incoming.negotiated ||
      incoming.protocol !== "" ||
      incoming.maxPacketLifeTime !== null ||
      incoming.maxRetransmits !== null
    ) {
      incoming.close();
      fail();
      return;
    }
    if (incoming.label === INPUT_CHANNEL && !channel) return bind(incoming);
    if (allowFiles && incoming.label === FILE_CHANNEL && !fileChannel) return bindFiles(incoming);
    incoming.close();
    fail();
  };

  // Some browsers leave WebRTC operations pending indefinitely if close races negotiation.
  const wait = async <T>(result: Promise<T>): Promise<T> => {
    const value = await Promise.race([
      result,
      closed.promise.then(() => {
        throw new DOMException("Peer closed", "AbortError");
      }),
    ]);
    assertOpen();
    return value;
  };
  const exchange = async <T>(work: () => Promise<T>) => {
    phase = "negotiating";
    deadline(12_000);
    try {
      return await work();
    } catch (error) {
      fail();
      throw error;
    }
  };
  const local = async (description: RTCSessionDescriptionInit) => {
    assertOpen();
    await wait(pc.setLocalDescription(description));
    assertOpen();
    if (pc.iceGatheringState !== "complete") {
      await wait(
        new Promise<void>((resolve) => {
          pc.onicegatheringstatechange = () => {
            if (pc.iceGatheringState === "complete") resolve();
          };
        }),
      );
      pc.onicegatheringstatechange = null;
    }
    const sdp = pc.localDescription?.sdp ?? "";
    validateAssistanceSdp(sdp, mode, role === "host" ? "sendonly" : "recvonly");
    // The desktop proxy policy can leave a complete gathering with no advertised
    // candidates. There is no trickle ICE after this exchange. A TCP/TLS TURN
    // allocation can still appear as a UDP relay candidate in the SDP.
    if (window.desktopBridge?.pac?.assistance && !/^a=candidate:\S+/mu.test(sdp)) {
      finish("no-route");
      throw new DOMException("No assistance route available", "NetworkError");
    }
    return sdp;
  };
  const connecting = () => {
    assertOpen();
    phase = "connecting";
    deadline(20_000);
    transport = pc.getTransceivers()[0]?.receiver.transport ?? null;
    if (transport)
      transport.onstatechange = () => {
        if (transport?.state === "closed" || transport?.state === "failed") fail();
      };
    ready();
  };

  return {
    async offer() {
      if (options.role !== "host" || phase !== "new")
        throw new Error("Unexpected assistance offer");
      return exchange(async () => {
        const { canvas } = options;
        if (!canvas.width || !canvas.height) throw new Error("Screen unavailable");
        const stream = canvas.captureStream(30);
        const video = stream.getVideoTracks()[0];
        if (!video || stream.getTracks().length !== 1) {
          for (const item of stream.getTracks()) item.stop();
          throw new Error("Expected a single canvas video track");
        }
        track = video;
        video.onended = fail;
        video.contentHint = "detail";
        const scale = Math.max(
          1,
          Math.max(canvas.width, canvas.height) / 1920,
          Math.min(canvas.width, canvas.height) / 1080,
        );
        pc.addTransceiver(video, {
          direction: "sendonly",
          streams: [stream],
          sendEncodings: [
            { maxFramerate: 30, maxBitrate: 5_000_000, scaleResolutionDownBy: scale },
          ],
        });
        if (mode === "control") bind(pc.createDataChannel(INPUT_CHANNEL, { ordered: true }));
        if (allowFiles) bindFiles(pc.createDataChannel(FILE_CHANNEL, { ordered: true }));
        const sdp = await local(await wait(pc.createOffer()));
        assertOpen();
        phase = "offered";
        deadline(60_000);
        return sdp;
      });
    },
    async answer(offerSDP) {
      if (role !== "guest" || phase !== "new") throw new Error("Unexpected assistance answer");
      return exchange(async () => {
        validateAssistanceSdp(offerSDP, mode, "sendonly");
        await wait(pc.setRemoteDescription({ type: "offer", sdp: offerSDP }));
        const transceivers = pc.getTransceivers();
        const video = transceivers[0];
        if (
          transceivers.length !== 1 ||
          video?.receiver.track.kind !== "video" ||
          video.sender.track
        ) {
          throw new Error("Expected one incoming video track");
        }
        video.direction = "recvonly";
        const sdp = await local(await wait(pc.createAnswer()));
        connecting();
        return sdp;
      });
    },
    async accept(answerSDP) {
      if (role !== "host" || phase !== "offered")
        throw new Error("Unexpected assistance confirmation");
      return exchange(async () => {
        validateAssistanceSdp(answerSDP, mode, "recvonly");
        await wait(pc.setRemoteDescription({ type: "answer", sdp: answerSDP }));
        connecting();
      });
    },
    send(input) {
      if (
        role !== "guest" ||
        mode !== "control" ||
        phase !== "active" ||
        pc.connectionState !== "connected" ||
        channel?.readyState !== "open"
      )
        return;
      const value = assistanceInput(input);
      if (!value) return;
      if (channel.bufferedAmount > INPUT_BACKLOG) return fail();
      if (value.kind === "move" && channel.bufferedAmount >= INPUT_BACKLOG / 4) return;
      try {
        channel.send(JSON.stringify(value));
      } catch {
        fail();
      }
    },
    close: () => finish(),
  };
}
