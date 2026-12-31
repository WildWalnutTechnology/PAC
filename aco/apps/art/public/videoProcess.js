import { api, mediaURL } from "./common.js";
import { portraitGuide, portraitPixels } from "./portraitMatte.js";
import { colorRGB, smoothPortraitMask, removeKey, sharpenFrame } from "./videoPixels.js";
import { videoPortrait } from "./videoPortrait.js";

export function frameCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}
const surface = (c) => c.getContext("2d", { willReadFrequently: true });
function fillBackground(ctx, options) {
  const { width, height } = ctx.canvas;
  ctx.save();
  ctx.globalCompositeOperation = "destination-over";
  if (options.background === "photo" && options.photo) {
    const { width: w, height: h } = options.photo;
    const k = Math.max(width / w, height / h);
    ctx.drawImage(options.photo, (width - w * k) / 2, (height - h * k) / 2, w * k, h * k);
  } else if (options.background === "solid") {
    ctx.fillStyle = options.fill;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.restore();
}

// Preview and export use the same pixel pipeline. The segmenter stays inside
// the local decoder iframe and processes at most one downscaled frame at a time.
export function clipRenderer(width, height, signal) {
  if (width * height > 16777216 || Math.max(width, height) > 8192) throw Error("原视频过大，请先缩小尺寸。");
  const ratio = 512 / Math.max(width, height);
  const w = Math.max(1, Math.round(width * ratio));
  const h = Math.max(1, Math.round(height * ratio));
  const small = frameCanvas(w, h);
  const down = surface(small);
  const source = frameCanvas(width, height),
    ctx = surface(source);
  const output = frameCanvas(1, 1),
    result = output.getContext("2d");
  let previous,
    subject,
    visible = false;
  return {
    source,
    output,
    get visible() {
      return visible;
    },
    close() {
      subject?.close();
      previous = null;
      for (const c of [source, small, output]) c.width = c.height = 0;
    },
    async draw(input, options, sequence = false) {
      signal.throwIfAborted();
      ctx.clearRect(0, 0, width, height);
      if (typeof input.draw === "function") input.draw(ctx, 0, 0, width, height);
      else ctx.drawImage(input, 0, 0, width, height);
      let count = width * height;
      if (options.effect === "enhance") {
        if (options.sharpness) {
          const pixels = ctx.getImageData(0, 0, width, height);
          sharpenFrame(pixels, options.sharpness);
          ctx.putImageData(pixels, 0, 0);
        }
      } else if (options.subject === "color") {
        const pixels = ctx.getImageData(0, 0, width, height);
        count = removeKey(pixels.data, colorRGB(options.key), options.tolerance, options.feather);
        ctx.putImageData(pixels, 0, 0);
      } else {
        down.clearRect(0, 0, w, h);
        down.drawImage(source, 0, 0, w, h);
        subject ??= videoPortrait(signal);
        const mask = await subject.segment(small);
        signal.throwIfAborted();
        smoothPortraitMask(mask, sequence ? previous : null);
        if (sequence) previous = mask;
        // Estimate the colour model on the small frame, then follow edges at source resolution.
        const guide = portraitGuide(down.getImageData(0, 0, w, h), mask);
        const pixels = ctx.getImageData(0, 0, width, height);
        const refined = portraitPixels(pixels, guide, (options.threshold - 50) * 1.7, options.feather * 1.67);
        count = 0;
        for (let i = 3; i < refined.length; i += 4) if (refined[i] > 128) count++;
        ctx.putImageData(new ImageData(refined, width, height), 0, 0);
      }
      const hasSubject = count >= width * height * 0.001;
      if (hasSubject) visible = true;
      if (options.effect === "cutout") fillBackground(ctx, options);
      if (output.width !== options.width) output.width = options.width;
      if (output.height !== options.height) output.height = options.height;
      result.clearRect(0, 0, output.width, output.height);
      result.imageSmoothingEnabled = true;
      result.imageSmoothingQuality = "high";
      result.drawImage(source, 0, 0, output.width, output.height);
      return hasSubject;
    },
  };
}

const MAX = 96 * 1024 * 1024;
export async function processClip(asset, width, height, options, signal, progress) {
  if (!globalThis.VideoEncoder || !globalThis.VideoDecoder)
    throw Error("请在支持 WebCodecs 的桌面浏览器中打开。");
  // The app permits only same-origin workers. Use the bundle's static worker.
  globalThis[Symbol.for("mediabunny:workerUrl")] = new URL("./video/mediabunny.worker.js", import.meta.url);
  const {
    Input,
    BlobSource,
    ALL_FORMATS,
    Conversion,
    Output,
    BufferTarget,
    Mp4OutputFormat,
    WebMOutputFormat,
    canEncodeVideo,
    QUALITY_HIGH,
  } = await import("./video/mediabunny.min.mjs");
  signal.throwIfAborted();
  const file = await (await api(mediaURL(asset), { raw: true, signal })).blob();
  signal.throwIfAborted();
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const renderer = clipRenderer(width, height, signal);
  let conversion,
    frames = 0;
  let tooBig = false;
  const cancel = () => {
    if (conversion?.state === "executing") void conversion.cancel().catch(() => {});
  };
  const over = () => Error("处理后的视频超过 96 MB，请先剪短原片或降低分辨率。");
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw Error("没有可用的视频轨道。");
    const audio = options.sound && !!(await input.getPrimaryAudioTrack());
    const alpha =
      options.effect === "enhance" ? await track.canBeTransparent() : options.background === "transparent";
    const size = { width: options.width, height: options.height };
    for (const codec of alpha ? ["vp9", "vp8"] : ["avc", "vp9", "vp8"]) {
      signal.throwIfAborted();
      if (!(await canEncodeVideo(codec, size))) continue;
      const target = new BufferTarget();
      target.on("write", ({ end }) => {
        if (end > MAX) {
          tooBig = true;
          cancel();
        }
      });
      const mp4 = codec === "avc";
      const output = new Output({ format: mp4 ? new Mp4OutputFormat() : new WebMOutputFormat(), target });
      conversion = await Conversion.init({
        input,
        output,
        tracks: "primary",
        tags: {},
        showWarnings: false,
        video: {
          codec,
          quality: QUALITY_HIGH,
          processedWidth: size.width,
          processedHeight: size.height,
          allowTransformationMetadata: false,
          alpha: alpha ? "keep" : "discard",
          async process(sample) {
            signal.throwIfAborted();
            if (tooBig) throw over();
            await renderer.draw(sample, options, true);
            frames++;
            return renderer.output;
          },
        },
        audio: audio ? { codec: mp4 ? "aac" : "opus" } : { discard: true },
      });
      if (
        !conversion.isValid ||
        !conversion.utilizedTracks.some((t) => t.isVideoTrack()) ||
        (audio && !conversion.utilizedTracks.some((t) => t.isAudioTrack()))
      )
        continue;
      signal.throwIfAborted();
      signal.addEventListener("abort", cancel, { once: true });
      conversion.onProgress = (part, time) => progress(part, time, frames);
      await conversion.execute();
      signal.throwIfAborted();
      if (!target.buffer?.byteLength || !frames) throw Error("未能编码视频。");
      if (!renderer.visible) throw Error("没有检测到主体，请调整去背景模式和强度。");
      if (target.buffer.byteLength > MAX) throw over();
      return {
        blob: new Blob([target.buffer], { type: mp4 ? "video/mp4" : "video/webm" }),
        audio,
        alpha,
        frames,
      };
    }
    throw Error(
      audio
        ? "浏览器无法同时编码原片的画面与声音，请更换浏览器或关闭原声。"
        : "当前浏览器无法以此尺寸编码，请选择其他尺寸或格式。",
    );
  } catch (error) {
    if (tooBig) throw over();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    renderer.close();
    input.dispose();
  }
}
