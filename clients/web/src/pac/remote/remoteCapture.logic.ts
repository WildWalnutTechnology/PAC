export const MAX_RECORDING_BYTES = 256 * 1024 * 1024;
const MAX_FPS = 30;
const FLUSH_LIMIT_MS = 3_000;
const FLUSH_FRAME_MS = 100;

export function recordingFormat() {
  if (
    typeof MediaRecorder === "undefined" ||
    typeof MediaRecorder.isTypeSupported !== "function" ||
    typeof HTMLCanvasElement === "undefined" ||
    typeof HTMLCanvasElement.prototype.captureStream !== "function"
  ) {
    return undefined;
  }
  return ["video/mp4;codecs=avc1", "video/webm;codecs=vp8", "video/webm", "video/mp4"].find(
    (type) => MediaRecorder.isTypeSupported(type),
  );
}

export function saveCapture(blob: Blob, extension: "png" | "mp4" | "webm") {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `PAC-${new Date().toISOString().replaceAll(":", "-")}.${extension}`;
  try {
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

// Only the viewer's bounded pen strokes belong in the PNG. Never serialize arbitrary SVG markup.
function screenshotCanvas(canvas: HTMLCanvasElement) {
  const ink = canvas.parentElement?.querySelector<SVGSVGElement>(
    ":scope > svg[data-pac-remote-ink]",
  );
  if (!ink) return canvas;
  const lines = ink.querySelectorAll<SVGPolylineElement>(":scope > polyline");
  const bounds = ink.getBoundingClientRect();
  const box = ink.viewBox.baseVal;
  if (!lines.length || !bounds.width || !box.width || !box.height) return canvas;
  const output = document.createElement("canvas");
  output.width = canvas.width;
  output.height = canvas.height;
  const context = output.getContext("2d", { alpha: false });
  if (!context) throw new Error("No screenshot canvas");
  context.drawImage(canvas, 0, 0);
  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = (4 * output.width) / bounds.width;
  for (const line of lines) {
    const color = line.getAttribute("stroke");
    if (!color || !/^#[\da-f]{6}$/iu.test(color)) continue;
    context.strokeStyle = color;
    context.beginPath();
    for (let index = 0; index < line.points.numberOfItems; index++) {
      const point = line.points.getItem(index);
      context.lineTo((point.x * output.width) / box.width, (point.y * output.height) / box.height);
    }
    context.stroke();
  }
  return output;
}

export async function saveScreenshot(canvas: HTMLCanvasElement) {
  const source = screenshotCanvas(canvas);
  const image = await new Promise<Blob | null>((resolve) => source.toBlob(resolve, "image/png"));
  if (!image?.size) throw new Error("Empty screenshot");
  saveCapture(image, "png");
}

type RecordingResult = {
  readonly blob: Blob;
  readonly reason: "finished" | "limit" | "interrupted";
};

export function startRemoteRecording(source: HTMLCanvasElement, mimeType: string) {
  if (!source.width || !source.height) throw new Error("No remote frame");

  // Fixed, even dimensions keep AVC recordings playable across stream resizes and display switches.
  const output = document.createElement("canvas");
  output.width = source.width + (source.width % 2);
  output.height = source.height + (source.height % 2);
  const context = output.getContext("2d", { alpha: false });
  if (!context) throw new Error("No recording canvas");
  const stream = output.captureStream(MAX_FPS);
  const release = () => {
    for (const track of stream.getTracks()) track.stop();
    output.width = 0;
    output.height = 0;
  };

  try {
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: Math.min(
        12_000_000,
        Math.max(2_500_000, output.width * output.height * 2),
      ),
    });
    const chunks: Blob[] = [];
    let size = 0;
    let reason: RecordingResult["reason"] = "finished";
    const result = Promise.withResolvers<RecordingResult>();
    let nextFrame = performance.now();
    let redraw: number | undefined;
    let deadline: number | undefined;
    let startedAt: number | undefined;
    let stopping = false;
    const clearTimers = () => {
      window.clearInterval(redraw);
      window.clearTimeout(deadline);
    };
    const finish = () => {
      clearTimers();
      if (recorder.state !== "inactive") recorder.stop();
    };
    // A single-frame AVC recording can end before a player presents it.
    // Allow two more canvas updates after the encoder starts. Keep using the
    // frozen image, even if a new session has reused the viewer's canvas.
    const canFlush = () =>
      startedAt !== undefined && performance.now() - startedAt >= 2 * FLUSH_FRAME_MS;
    const flush = () => {
      if (recorder.state !== "recording") return;
      try {
        context.drawImage(output, 0, 0);
        if (canFlush()) recorder.requestData();
      } catch {
        reason = "interrupted";
        finish();
      }
    };
    const stop = () => {
      if (stopping || recorder.state === "inactive") return;
      stopping = true;
      if (size >= MAX_RECORDING_BYTES || (size > 0 && canFlush())) return finish();
      window.clearInterval(redraw);
      redraw = window.setInterval(flush, FLUSH_FRAME_MS);
      deadline = window.setTimeout(finish, FLUSH_LIMIT_MS);
      flush();
    };
    const frame = () => {
      if (stopping || recorder.state !== "recording" || !source.width || !source.height) return;
      const now = performance.now();
      if (now < nextFrame) return;
      nextFrame = Math.max(now, nextFrame + 1000 / MAX_FPS);
      const scale = Math.min(output.width / source.width, output.height / source.height);
      const w = Math.round(source.width * scale);
      const h = Math.round(source.height * scale);
      try {
        if (w < output.width || h < output.height)
          context.fillRect(0, 0, output.width, output.height);
        context.drawImage(
          source,
          Math.floor((output.width - w) / 2),
          Math.floor((output.height - h) / 2),
          w,
          h,
        );
      } catch {
        // An encoder failure must not bubble into the live remote screen decoder.
        reason = "interrupted";
        finish();
      }
    };
    recorder.onstart = () => {
      startedAt = performance.now();
      if (stopping) flush();
    };
    recorder.ondataavailable = ({ data }) => {
      if (!data.size) return;
      chunks.push(data);
      size += data.size;
      if (stopping) {
        if (canFlush() || size >= MAX_RECORDING_BYTES) finish();
      } else if (size >= MAX_RECORDING_BYTES && recorder.state === "recording") {
        reason = "limit";
        stop();
      }
    };
    recorder.onerror = () => {
      reason = "interrupted";
      finish();
    };
    recorder.onstop = () => {
      clearTimers();
      release();
      result.resolve({
        blob: new Blob(chunks, { type: recorder.mimeType || mimeType }),
        reason,
      });
    };
    recorder.start(1_000);
    // captureStream only produces frames on canvas updates, including when the desktop is idle.
    redraw = window.setInterval(frame, 1_000);
    frame();
    return { frame, stop, result: result.promise };
  } catch (error) {
    release();
    throw error;
  }
}
