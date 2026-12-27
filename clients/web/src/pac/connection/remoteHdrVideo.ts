/** HDR frames must reach the compositor as VideoFrames with their color metadata.
 * The SDR canvas remains the input, recording and screenshot surface. */
type OutputTrack = {
  readonly track: MediaStreamTrack;
  readonly writable: WritableStream<VideoFrame>;
};
type Generators = {
  VideoTrackGenerator?: new () => OutputTrack;
  MediaStreamTrackGenerator?: new (config: {
    kind: "video";
  }) => MediaStreamTrack & Pick<OutputTrack, "writable">;
};

function createTrack(): OutputTrack | null {
  const api = globalThis as Generators;
  if (api.VideoTrackGenerator) return new api.VideoTrackGenerator();
  if (api.MediaStreamTrackGenerator) {
    const track = new api.MediaStreamTrackGenerator({ kind: "video" });
    return { track, writable: track.writable };
  }
  return null;
}

export function supportsHdrOutput(): boolean {
  try {
    if (typeof matchMedia !== "function" || !matchMedia("(dynamic-range: high)").matches)
      return false;
    const test = createTrack();
    if (!test) return false;
    test.track.stop();
    return true;
  } catch {
    return false;
  }
}

export function openHdrOutput(video: HTMLVideoElement, onFailure: () => void) {
  const media = window.matchMedia("(dynamic-range: high)");
  if (!media.matches) return null;
  const generator = createTrack();
  if (!generator) return null;
  const { track, writable } = generator;
  const writer = writable.getWriter();
  let done = false;
  let writing = false;
  let pending: VideoFrame | null = null;
  let shown = false;
  let deadline: number | undefined;
  let retry: number | undefined;
  let initial: VideoFrame | null = null;
  const endStartup = () => {
    window.clearTimeout(deadline);
    window.clearInterval(retry);
    initial?.close();
    initial = null;
  };
  const close = () => {
    if (done) return;
    done = true;
    pending?.close();
    pending = null;
    endStartup();
    media.removeEventListener("change", check);
    video.removeEventListener("error", fail);
    video.removeEventListener("playing", show);
    track.removeEventListener("ended", fail);
    video.hidden = true;
    video.srcObject = null;
    track.stop();
    void writer.abort().catch(() => undefined);
  };
  const fail = () => {
    if (done) return;
    close();
    onFailure();
  };
  const check = () => {
    if (!media.matches) fail();
  };
  const show = () => {
    if (done) return;
    shown = true;
    endStartup();
    video.hidden = false;
  };
  // Keep at most one queued picture under compositor backpressure. A static
  // desktop may stop sending frames immediately after the last change.
  const flush = () => {
    if (done || writing || !pending) return;
    const picture = pending;
    pending = null;
    writing = true;
    void writer
      .write(picture)
      .catch(fail)
      .finally(() => {
        picture.close();
        writing = false;
        flush();
      });
  };
  try {
    media.addEventListener("change", check);
    video.addEventListener("error", fail);
    video.addEventListener("playing", show);
    track.addEventListener("ended", fail);
    video.muted = true;
    video.srcObject = new MediaStream([track]);
    void video.play().catch(fail);
  } catch {
    close();
    return null;
  }
  return {
    close,
    paint(frame: VideoFrame) {
      if (done) return;
      // Some engines omit metadata that they cannot represent through WebIDL.
      // Explicit SDR output from a decoder is never presented as HDR.
      const transfer: string | null = frame.colorSpace.transfer;
      if (transfer && transfer !== "pq" && transfer !== "smpte2084") return fail();
      if (!shown) {
        // Chromium attaches the media element asynchronously. If the first
        // write raced the attachment, there may never be another desktop update.
        initial?.close();
        initial = frame.clone();
        if (deadline === undefined) {
          deadline = window.setTimeout(fail, 4000);
          retry = window.setInterval(() => {
            if (!initial || writing || pending) return;
            pending = initial.clone();
            flush();
          }, 125);
        }
      }
      pending?.close();
      pending = frame.clone();
      flush();
    },
  };
}
