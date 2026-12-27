import type { PacScreenCodec, PacScreenStream } from "@t3tools/pac-contracts";

import { openHdrOutput, supportsHdrOutput } from "./remoteHdrVideo";
import type { ScreenVideoFrame } from "./remoteScreenProtocol";

/** The profile a device's hardware encoder uses (High, level 4.0). */
const H264_PROBE = "avc1.640028";
/** Main profile, level 5.1: 4K at 60 frames a second. */
const HEVC_PROBE = "hev1.1.6.L153.B0";
/** Main 4:4:4, 8 bits, level 5.1. */
const HEVC_444_PROBE = "hev1.4.10.L153.9E.8";
/** Undecoded H.264 frames allowed to wait; beyond it delta frames are dropped until a key frame. */
const MAX_DECODE_QUEUE = 4;
const KEYFRAME_REQUEST_GAP_MS = 1_000;
const MAX_DECODER_FAILURES = 3;
const FIRST_DECODE_TIMEOUT_MS = 1_500;

export interface DecoderSupport {
  readonly webCodecs: boolean;
  /** `VideoDecoder.isConfigSupported` for H.264; null when it was not asked. */
  readonly h264: boolean | null;
}

/** The codec the controller asks for when opening: JPEG unless it can decode H.264. */
export function requestedCodec(support: DecoderSupport): PacScreenCodec | undefined {
  return support.webCodecs && support.h264 === true ? undefined : "jpeg";
}

export async function probeDecoderSupport(): Promise<DecoderSupport> {
  if (typeof VideoDecoder === "undefined") return { webCodecs: false, h264: null };
  try {
    const { supported } = await VideoDecoder.isConfigSupported({
      codec: H264_PROBE,
      optimizeForLatency: true,
    });
    return { webCodecs: true, h264: supported === true };
  } catch {
    return { webCodecs: true, h264: false };
  }
}

export type ManualVideo = "av1" | "hdr";

export async function canDecodeManualVideo(format: ManualVideo): Promise<boolean> {
  if (typeof VideoDecoder === "undefined" || (format === "hdr" && !supportsHdrOutput()))
    return false;
  try {
    const answer = await VideoDecoder.isConfigSupported({
      codec: format === "av1" ? "av01.0.13M.08" : "hev1.2.4.L153.B0",
      optimizeForLatency: true,
    });
    return answer.supported === true;
  } catch {
    return false;
  }
}

/** Asked only for a device that offers HEVC, and again for its 4:4:4 variant. */
export async function canDecodeHevc(full444 = false): Promise<boolean> {
  if (typeof VideoDecoder === "undefined") return false;
  try {
    const { supported } = await VideoDecoder.isConfigSupported({
      codec: full444 ? HEVC_444_PROBE : HEVC_PROBE,
      optimizeForLatency: true,
    });
    return supported === true;
  } catch {
    return false;
  }
}

export type H264Decision = "decode" | "drop" | "drop-and-request-keyframe";

/**
 * When an H.264 frame may go to the decoder. A decoder starts at a key frame; until it has one,
 * and after an error or an overflowing queue, delta frames are dropped and a key frame is asked
 * for (at most once a second). After repeated decoder errors the session falls back to JPEG.
 */
export function createH264Gate() {
  let needKey = true;
  let failures = 0;
  let lastRequest = Number.NEGATIVE_INFINITY;
  const dropUntilKey = (now: number): H264Decision => {
    needKey = true;
    if (now - lastRequest < KEYFRAME_REQUEST_GAP_MS) return "drop";
    lastRequest = now;
    return "drop-and-request-keyframe";
  };
  return {
    accept(frame: { readonly key: boolean }, queued: number, now: number): H264Decision {
      if (frame.key) {
        needKey = false;
        return "decode";
      }
      if (needKey || queued > MAX_DECODE_QUEUE) return dropUntilKey(now);
      return "decode";
    },
    /** A new `stream`: its first frame is a key frame. */
    restart() {
      needKey = true;
    },
    decoded() {
      failures = 0;
    },
    failed(now: number): "keyframe" | "fallback" {
      failures += 1;
      needKey = true;
      lastRequest = now;
      return failures >= MAX_DECODER_FAILURES ? "fallback" : "keyframe";
    },
  };
}

export interface PainterEvents {
  /** Limit GPU submissions if a touch viewer stops compositing. */
  readonly touch?: boolean | undefined;
  readonly firstFrame: () => void;
  /** The picture's size in device pixels changed. */
  readonly resized: (width: number, height: number) => void;
  readonly painted: (decodeMs: number, display: number | undefined) => void;
  readonly dropped: () => void;
  readonly keyframe: () => void;
  /** Restore the previous mode for unsupported optional formats, or use JPEG after H.264 fails. */
  readonly fallback: (from: "hevc" | "h264" | "jpeg444" | ManualVideo) => void;
  /** The element is mounted only after the asynchronous HDR capability check. */
  readonly hdrVideo?: () => HTMLVideoElement | null;
  /** A JPEG that cannot be decoded. */
  readonly invalid: () => void;
}

/**
 * Paints the device's frames on the canvas. JPEG: one decode at a time, keeping only the newest
 * waiting frame. H.264: WebCodecs `VideoDecoder`, configured from the latest `stream`.
 */
export function remoteScreenPainter(
  canvas: HTMLCanvasElement,
  events: PainterEvents,
  now: () => number = () => performance.now(),
) {
  let stopped = false;
  let first = true;
  let pending: ScreenVideoFrame | null = null;
  let drawing = false;
  let rejectedFullColor = false;
  let generation = 0;
  let stream: PacScreenStream | null = null;
  let decoder: VideoDecoder | null = null;
  let hdr: ReturnType<typeof openHdrOutput> = null;
  const gate = createH264Gate();
  const started = new Map<number, number>();
  /** Paint acknowledgements of frames inside the decoder, by timestamp. */
  const acks = new Map<number, () => void>();

  const paint = (
    source: CanvasImageSource,
    width: number,
    height: number,
    decodeMs: number,
    acknowledgePaint?: () => void,
  ) => {
    if (stopped) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      events.resized(width, height);
    }
    // desynchronized: frames reach the screen without waiting for the page's next composite.
    const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
    if (!ctx) throw new Error("Canvas 2D unavailable");
    ctx.drawImage(source, 0, 0);
    acknowledgePaint?.();
    events.painted(decodeMs, stream?.display);
    if (first) {
      first = false;
      events.firstFrame();
    }
  };

  const drawJpegs = async () => {
    drawing = true;
    for (;;) {
      const frame = pending;
      if (frame === null || stopped) break;
      pending = null;
      if (rejectedFullColor) {
        frame.acknowledgePaint?.();
        events.dropped();
        continue;
      }
      const start = now();
      const startedOn = generation;
      let bitmap: ImageBitmap | undefined;
      try {
        bitmap = await createImageBitmap(new Blob([frame.data], { type: "image/jpeg" }));
        if (startedOn !== generation) {
          frame.acknowledgePaint?.();
          events.dropped();
          continue;
        }
        paint(bitmap, bitmap.width, bitmap.height, now() - start, frame.acknowledgePaint);
      } catch (error) {
        if (startedOn === generation) {
          if (stopped || !stream?.jpeg444) throw error;
          // Some platform decoders only support interleaved JPEG. Keep the
          // previous picture and release window credits until fallback arrives.
          rejectedFullColor = true;
          events.fallback("jpeg444");
        }
        frame.acknowledgePaint?.();
        events.dropped();
      } finally {
        bitmap?.close();
      }
    }
    drawing = false;
  };

  /** Frames that will never be painted are acknowledged too, or they would hold the window. */
  const releaseAcks = () => {
    for (const ack of acks.values()) ack();
    acks.clear();
  };

  let firstOutput: ReturnType<typeof setTimeout> | undefined;
  const cancelFirstOutput = () => {
    if (firstOutput === undefined) return;
    clearTimeout(firstOutput);
    firstOutput = undefined;
  };

  // A 2D canvas can accept 60 drawImage calls while WebKit presents less
  // than one new picture per second. Keep the first two draws immediate.
  // If the page misses refreshes, retain only the newest *decoded* frame.
  // Never discard H.264 dependencies or wait indefinitely in the background.
  type Output = { picture: VideoFrame; elapsed: number; ack: (() => void) | undefined };
  let latest: Output | undefined;
  let refresh: number | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let unpresented = 0;
  const releaseLatest = () => {
    const held = latest;
    latest = undefined;
    if (!held) return;
    held.picture.close();
    held.ack?.();
    events.dropped();
  };
  const draw = ({ picture, elapsed, ack }: Output) => {
    try {
      hdr?.paint(picture);
      paint(picture, picture.displayWidth, picture.displayHeight, elapsed, ack);
    } finally {
      picture.close();
    }
  };
  const presentLatest = () => {
    if (retry !== undefined) clearTimeout(retry);
    retry = undefined;
    const held = latest;
    latest = undefined;
    if (held) draw(held);
  };
  const onRefresh = () => {
    refresh = undefined;
    unpresented = 0;
    if (!latest) return;
    // A busy display has room for just this draw. Wait until a refresh
    // with no backlog before resuming immediate submissions.
    unpresented = 2;
    refresh = requestAnimationFrame(onRefresh);
    presentLatest();
  };
  const submit = (output: Output) => {
    if (!events.touch) return draw(output);
    if (refresh === undefined) refresh = requestAnimationFrame(onRefresh);
    if (unpresented < 2) {
      unpresented++;
      return draw(output);
    }
    releaseLatest();
    latest = output;
    // When rAF is throttled, allow a single update per 80 ms. The existing
    // rAF remains armed so the foreground path resumes on the next refresh.
    retry ??= setTimeout(presentLatest, 80);
  };

  const closeDecoder = () => {
    hdr?.close();
    hdr = null;
    cancelFirstOutput();
    if (refresh !== undefined) cancelAnimationFrame(refresh);
    if (retry !== undefined) clearTimeout(retry);
    refresh = undefined;
    retry = undefined;
    unpresented = 0;
    releaseLatest();
    if (decoder && decoder.state !== "closed") decoder.close();
    decoder = null;
    started.clear();
    releaseAcks();
  };

  const failed = () => {
    if (gate.failed(now()) === "keyframe") return events.keyframe();
    gate.decoded(); // The next codec gets its own attempts.
    events.fallback(stream?.hdr ? "hdr" : stream?.av1 ? "av1" : stream?.hevc ? "hevc" : "h264");
  };

  const openDecoder = (current: PacScreenStream) => {
    const next = new VideoDecoder({
      output: (picture) => {
        if (stopped || decoder !== next) {
          picture.close();
          return;
        }
        cancelFirstOutput();
        const start = started.get(picture.timestamp);
        started.delete(picture.timestamp);
        const ack = acks.get(picture.timestamp);
        acks.delete(picture.timestamp);
        gate.decoded();
        submit({ picture, elapsed: start === undefined ? 0 : now() - start, ack });
      },
      error: () => {
        if (stopped || decoder !== next) return;
        closeDecoder();
        failed();
      },
    });
    next.configure({
      codec: current.codecString,
      codedWidth: current.width,
      codedHeight: current.height,
      optimizeForLatency: true,
    });
    decoder = next;
    if (current.hdr) {
      const video = events.hdrVideo?.();
      if (video) {
        try {
          hdr = openHdrOutput(video, () => {
            if (!stopped && decoder === next) events.fallback("hdr");
          });
        } catch {
          hdr = null;
        }
      }
      if (!hdr) events.fallback("hdr");
    }
    // WebCodecs can accept a key frame without producing output or an error.
    // The sender may then be waiting for paint credit. Start once per decoder
    // so incoming deltas cannot postpone recovery and idle screens stay idle.
    firstOutput = setTimeout(() => {
      if (stopped || decoder !== next) return;
      closeDecoder();
      events.dropped();
      failed();
    }, FIRST_DECODE_TIMEOUT_MS);
  };

  const decodeH264 = (frame: ScreenVideoFrame) => {
    if (typeof VideoDecoder === "undefined" || stream === null || stream.codec !== "h264") {
      frame.acknowledgePaint?.();
      events.dropped();
      return;
    }
    const decision = gate.accept(frame, decoder?.decodeQueueSize ?? 0, now());
    if (decision !== "decode") {
      frame.acknowledgePaint?.();
      events.dropped();
      if (decision === "drop-and-request-keyframe") events.keyframe();
      return;
    }
    try {
      if (decoder === null) openDecoder(stream);
      const timestamp = frame.captureMs * 1000;
      started.set(timestamp, now());
      if (frame.acknowledgePaint) acks.set(timestamp, frame.acknowledgePaint);
      decoder!.decode(
        new EncodedVideoChunk({ type: frame.key ? "key" : "delta", timestamp, data: frame.data }),
      );
    } catch {
      frame.acknowledgePaint?.();
      closeDecoder();
      events.dropped();
      failed();
    }
  };

  return {
    stream(next: PacScreenStream) {
      if (stopped) return;
      const changed =
        stream === null ||
        stream.display !== next.display ||
        stream.codecString !== next.codecString ||
        stream.hdr !== next.hdr ||
        stream.jpeg444 !== next.jpeg444 ||
        stream.width !== next.width ||
        stream.height !== next.height;
      stream = next;
      if (changed) {
        // In-flight JPEG decodes cannot be cancelled. Their pixels must never
        // overwrite the new monitor, even when both have identical dimensions.
        generation++;
        rejectedFullColor = false;
        if (pending) {
          pending.acknowledgePaint?.();
          pending = null;
          events.dropped();
        }
        closeDecoder();
      }
      gate.restart();
    },
    frame(frame: ScreenVideoFrame) {
      if (stopped) return;
      if (frame.codec === "h264") {
        decodeH264(frame);
        return;
      }
      if (pending !== null) {
        // The newer frame cumulatively covers the superseded JPEG. Sending a
        // separate ACK here would let a burst outrun the actual canvas paint.
        events.dropped();
      }
      pending = frame;
      if (!drawing)
        void drawJpegs().catch(() => {
          drawing = false;
          if (!stopped) events.invalid();
        });
    },
    clear() {
      stopped = true;
      pending = null;
      closeDecoder();
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}
