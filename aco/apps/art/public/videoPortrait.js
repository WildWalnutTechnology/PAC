// The single-frame editor combines several masks. For a clip the dedicated
// decoder receives one frame at a time, with temporal smoothing in videoPixels.
export function videoPortrait(signal) {
  const frame = document.createElement("iframe"),
    channel = new MessageChannel();
  const port = channel.port1;
  frame.hidden = true;
  frame.title = "本机视频人像分割";
  let closed = false,
    pending;
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    pending?.(null);
    port.postMessage(null);
    port.close();
    channel.port2.close();
    frame.remove();
  }
  function receive() {
    if (closed || pending) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timeout = setTimeout(close, 30000);
      pending = (value) => {
        clearTimeout(timeout);
        pending = null;
        resolve(value);
      };
    });
  }
  const ready = receive();
  port.onmessage = ({ data }) => pending?.(data);
  port.onmessageerror = frame.onerror = close;
  frame.onload = () => {
    if (!closed) frame.contentWindow.postMessage("video-frames", location.origin, [channel.port2]);
  };
  frame.src = new URL("./portrait.html", import.meta.url).href;
  signal.throwIfAborted();
  signal.addEventListener("abort", close, { once: true });
  document.body.append(frame);
  return {
    close,
    async segment(canvas) {
      const fail = () => {
        close();
        signal.throwIfAborted();
        throw Error("本机人像分割不可用，请尝试按颜色去背景。");
      };
      if ((await ready) !== "ready" || closed || pending) return fail();
      const bitmap = await createImageBitmap(canvas);
      if (closed) {
        bitmap.close();
        return fail();
      }
      const result = receive();
      port.postMessage(bitmap, [bitmap]);
      const mask = await result;
      if (!(mask instanceof Uint8Array) || mask.length !== canvas.width * canvas.height) return fail();
      return mask;
    },
  };
}
