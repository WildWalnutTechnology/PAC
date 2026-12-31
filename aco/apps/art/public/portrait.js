import { portraitGuide } from "./portraitMatte.js";

// Never segment a modified preview that already includes brush strokes.
export async function identifyPortrait(pixels, signal) {
  const source = document.createElement("canvas");
  source.width = pixels.width;
  source.height = pixels.height;
  source.getContext("2d").putImageData(pixels, 0, 0);
  try {
    const mask = await portraitMask(source, signal);
    signal.throwIfAborted();
    return portraitGuide(pixels, mask);
  } finally {
    source.width = source.height = 0;
  }
}

// MediaPipe's classic runtime uses a document to load its local WebAssembly.
// A short-lived document avoids enabling WebAssembly on the editor itself.
export function portraitMask(source, signal) {
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.title = "本机人像分割";
    const channel = new MessageChannel();
    const unavailable = () => finish(null);
    const timer = setTimeout(unavailable, 30000);
    let ended = false;
    function finish(result) {
      if (ended) return;
      ended = true;
      signal.removeEventListener("abort", unavailable);
      clearTimeout(timer);
      channel.port1.close();
      channel.port2.close();
      frame.remove();
      if (!result || !(result instanceof Uint8Array) || result.length !== source.width * source.height)
        return reject(Error("人像识别不可用，请尝试拾取背景色。"));
      let foreground = 0,
        background = 0;
      for (const v of result) {
        if (v > 178) foreground++;
        if (v < 76) background++;
      }
      if (foreground < result.length * 0.008 || background < result.length * 0.005)
        return reject(Error("没有检测到清晰的人像，可改用拾取背景。"));
      resolve(result);
    }
    if (signal.aborted) return unavailable();
    channel.port1.onmessage = (e) => finish(e.data);
    frame.onload = async () => {
      try {
        const bitmap = await createImageBitmap(source);
        if (ended) return bitmap.close();
        frame.contentWindow.postMessage(bitmap, location.origin, [bitmap, channel.port2]);
      } catch {
        unavailable();
      }
    };
    frame.onerror = unavailable;
    signal.addEventListener("abort", unavailable, { once: true });
    frame.src = new URL("./portrait.html", import.meta.url).href;
    document.body.append(frame);
  });
}
