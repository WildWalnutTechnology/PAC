// One private model per editor. Only accept bounded bitmaps and return masks.
// The video pipeline keeps the model warm for successive frames on its port.
window.addEventListener(
  "message",
  async (event) => {
    if (parent === window || event.origin !== location.origin || event.source !== parent) return;
    const port = event.ports[0];
    if (port && event.data === "video-frames") return segmentClip(port);
    const image = event.data;
    if (!port || !(image instanceof ImageBitmap) || Math.max(image.width, image.height) > 768) return;
    let engine;
    try {
      engine = new window.SelfieSegmentation({
        locateFile: (name) => new URL("./portrait/" + name, location.href).href,
      });
      engine.setOptions({ modelSelection: 0, selfieMode: false });
      const { width, height } = image;
      const source = document.createElement("canvas"),
        mask = document.createElement("canvas");
      mask.width = width;
      mask.height = height;
      const ctx = mask.getContext("2d", { willReadFrequently: true });
      let result;
      engine.onResults(({ segmentationMask }) => {
        result = segmentationMask;
      });
      async function infer(flip, square) {
        const w = (source.width = square ? Math.max(width, height) : width);
        const h = (source.height = square ? Math.max(width, height) : height);
        const x = Math.floor((w - width) / 2),
          y = Math.floor((h - height) / 2);
        const input = source.getContext("2d");
        input.fillStyle = "#aaa";
        input.fillRect(0, 0, w, h);
        if (flip) input.setTransform(-1, 0, 0, 1, w, 0);
        input.drawImage(image, x, y);
        result = null;
        await engine.send({ image: source });
        if (!result) throw Error();
        ctx.resetTransform();
        ctx.clearRect(0, 0, width, height);
        if (flip) ctx.setTransform(-1, 0, 0, 1, width, 0);
        ctx.drawImage(result, flip ? w - width - x : x, y, width, height, 0, 0, width, height);
        const { data } = ctx.getImageData(0, 0, width, height);
        const score = new Uint8Array(width * height);
        for (let i = 0; i < score.length; i++) score[i] = data[4 * i + 3];
        return score;
      }
      // Mirrored views reduce directional bias. A square view preserves the
      // aspect of wide photos. Require stronger agreement away from the body.
      const a = await infer(false, false);
      const b = await infer(true, false);
      const wide = Math.max(width, height) / Math.min(width, height) > 1.25;
      const c = wide ? await infer(false, true) : a;
      const d = wide ? await infer(true, true) : b;
      const confidence = new Uint8Array(width * height);
      for (let i = 0; i < confidence.length; i++) {
        const pair = Math.min(a[i], b[i]) * 0.8 + Math.max(a[i], b[i]) * 0.2;
        const other = (c[i] + d[i]) * 0.5;
        confidence[i] = wide ? Math.round(pair * 0.6 + other * 0.4) : Math.round(pair);
      }
      await engine.close();
      engine = null;
      port.postMessage(confidence, [confidence.buffer]);
    } catch {
      port.postMessage(null);
    } finally {
      image.close();
      port.close();
      if (engine) await engine.close().catch(() => {});
    }
  },
  { once: true },
);

function segmentClip(port) {
  const engine = new window.SelfieSegmentation({
    locateFile: (name) => new URL("./portrait/" + name, location.href).href,
  });
  engine.setOptions({ modelSelection: 0, selfieMode: false });
  const source = document.createElement("canvas");
  const mask = document.createElement("canvas");
  const view = source.getContext("2d"),
    ctx = mask.getContext("2d", { willReadFrequently: true });
  source.width = source.height = 512;
  let busy = false,
    score = null;
  let x = 0,
    y = 0;
  engine.onResults(({ segmentationMask }) => {
    ctx.clearRect(0, 0, mask.width, mask.height);
    ctx.drawImage(segmentationMask, x, y, mask.width, mask.height, 0, 0, mask.width, mask.height);
    const pixels = ctx.getImageData(0, 0, mask.width, mask.height).data;
    score = new Uint8Array(mask.width * mask.height);
    for (let i = 0; i < score.length; i++) score[i] = pixels[4 * i + 3];
  });
  port.onmessage = async ({ data }) => {
    if (data === null) {
      port.close();
      await engine.close().catch(() => {});
      return;
    }
    if (!(data instanceof ImageBitmap)) return;
    if (busy || data.width > 512 || data.height > 512 || !data.width || !data.height) {
      data.close();
      return port.postMessage(null);
    }
    busy = true;
    try {
      if (mask.width !== data.width) mask.width = data.width;
      if (mask.height !== data.height) mask.height = data.height;
      x = Math.floor((512 - data.width) / 2);
      y = Math.floor((512 - data.height) / 2);
      view.fillStyle = "#aaa";
      view.fillRect(0, 0, 512, 512);
      view.drawImage(data, x, y);
      score = null;
      await engine.send({ image: source });
      port.postMessage(score, score ? [score.buffer] : []);
    } catch {
      port.postMessage(null);
    } finally {
      busy = false;
      data.close();
    }
  };
  port.postMessage("ready");
}
