import { hasBorder, paintBorderedShape } from "./shape.js";
import { vectorSVG } from "./imagePixels.js";
import { textFont, paragraphRows } from "./textLayout.js";
import { prepareTypeFaces } from "./typeFace.js";
import { api, clamp, download, isVideo, mediaURL, uid } from "./common.js";

export const mediaKind = (id) => (isVideo(id) ? "video" : "image");
export const titles = {
  frame: "画板",
  rect: "矩形",
  ellipse: "椭圆",
  path: "画笔",
  line: "线条",
  text: "文字",
  image: "图片",
  video: "视频",
};
export const layerName = (n) => n.name || n.text?.slice(0, 32) || titles[n.kind];
export function bounds(nodes) {
  const corners = nodes.map((n) => {
    const a = ((n.angle || 0) * Math.PI) / 180;
    const w = Math.abs(n.w * Math.cos(a)) + Math.abs(n.h * Math.sin(a));
    const h = Math.abs(n.h * Math.cos(a)) + Math.abs(n.w * Math.sin(a));
    const pad = n.kind === "path" || n.kind === "line" ? (n.stroke ?? 3) / 2 : 0;
    return { x: n.x + (n.w - w) / 2 - pad, y: n.y + (n.h - h) / 2 - pad, w: w + 2 * pad, h: h + 2 * pad };
  });
  if (!corners.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x = Math.min(...corners.map((n) => n.x)),
    y = Math.min(...corners.map((n) => n.y));
  return {
    x,
    y,
    w: Math.max(...corners.map((n) => n.x + n.w)) - x,
    h: Math.max(...corners.map((n) => n.y + n.h)) - y,
  };
}

export async function tracedSvg(n) {
  const img = await picture(mediaURL(n.asset));
  const width = img.naturalWidth,
    height = img.naturalHeight;
  if (Math.max(width, height) > 768) throw Error("描摹采样图过大，请重新矢量化。");
  const surface = document.createElement("canvas");
  surface.width = width;
  surface.height = height;
  const ctx = surface.getContext("2d");
  ctx.drawImage(img, 0, 0);
  return vectorSVG(
    ctx.getImageData(0, 0, width, height).data,
    width,
    height,
    n.vector.colors,
    width,
    height,
    n.vector.smooth,
  );
}

export async function vectorPicture(node, element) {
  const svg = await tracedSvg(node);
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    if (!element) return await picture(url);
    if (!element.isConnected) return;
    element.src = url;
    await element.decode();
    element.dataset.vector = "ready";
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function picture(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(Error("图片读取失败，请确认文件完整。"));
    img.src = src;
  });
}
// Describe a reference without sending its pixels to the planning Agent. The
// same small sample can be reused as a starting palette for a brand guide.
export async function sampleImage(src, crop = [0, 0, 1, 1]) {
  const img = await picture(src);
  return sampleSurface(img, img.naturalWidth, img.naturalHeight, crop);
}

function sampleSurface(img, naturalWidth, naturalHeight, crop = [0, 0, 1, 1]) {
  const [x, y, w, h] = crop;
  const width = Math.max(1, Math.round(w * naturalWidth));
  const height = Math.max(1, Math.round(h * naturalHeight));
  const buffer = document.createElement("canvas");
  buffer.width = buffer.height = 64;
  const ctx = buffer.getContext("2d");
  ctx.drawImage(img, x * naturalWidth, y * naturalHeight, width, height, 0, 0, 64, 64);
  const { data } = ctx.getImageData(0, 0, 64, 64);
  const bins = new Map();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const key = ((data[i] >> 5) << 6) | ((data[i + 1] >> 5) << 3) | (data[i + 2] >> 5);
    const cell = bins.get(key) || { rgb: [0, 0, 0], count: 0 };
    for (let c = 0; c < 3; c++) cell.rgb[c] += data[i + c];
    cell.count++;
    bins.set(key, cell);
  }
  const swatches = [];
  for (const { rgb, count } of [...bins.values()].sort((a, b) => b.count - a.count)) {
    const color = rgb.map((value) => Math.round(value / count));
    if (swatches.some((s) => Math.hypot(...s.map((v, i) => v - color[i])) < 62)) continue;
    swatches.push(color);
    if (swatches.length === 5) break;
  }
  const palette = swatches.map((rgb) => "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join(""));
  return { width, height, palette };
}

export function videoFrame(src, seconds = 0) {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.preload = "auto";
    v.muted = true;
    v.playsInline = true;
    const timer = setTimeout(() => fail(), 20000);
    function fail() {
      clearTimeout(timer);
      reject(Error("当前浏览器无法解码这段视频，请下载原片查看。"));
    }
    v.onerror = fail;
    const done = () => {
      clearTimeout(timer);
      resolve(v);
    };
    v.onloadeddata = () => {
      if (seconds > 0) {
        v.onseeked = done;
        v.currentTime = Math.min(seconds, Math.max(v.duration - 0.03, 0));
      } else done();
    };
    v.src = src;
  });
}
// Browser recordings can be streamed WebM files with no duration header.
// A seek to the end lets the decoder measure the last presentation time.
export function seekVideo(video, seconds) {
  if (!video.seeking && Math.abs(video.currentTime - seconds) < 0.0005 && video.readyState >= 2)
    return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = () => finish(true);
    const failed = () => finish(false);
    const timer = setTimeout(failed, 6000);
    function finish(ok) {
      clearTimeout(timer);
      video.removeEventListener("seeked", done);
      video.removeEventListener("error", failed);
      video.removeEventListener("emptied", failed);
      if (ok) resolve();
      else reject(Error("无法定位视频帧。"));
    }
    video.addEventListener("seeked", done);
    video.addEventListener("error", failed);
    video.addEventListener("emptied", failed);
    try {
      video.currentTime = seconds;
    } catch {
      failed();
    }
  });
}
export async function durationOf(video) {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  const position = video.currentTime;
  await seekVideo(video, 1e8);
  const seconds = Number.isFinite(video.duration) ? video.duration : video.currentTime;
  await seekVideo(video, position);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds >= 1e8) throw Error("暂时无法读取视频时长。");
  return seconds;
}
// "seeked" can fire before Chromium makes the decoded frame available to
// drawImage. Avoid storing an empty transparent reference, including on WebM
// recordings without a duration header. An opaque black frame is valid.
export async function captureVideoFrame(video, seconds, limit = 2160) {
  await seekVideo(video, seconds);
  const scale = Math.min(1, limit / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const ctx = canvas.getContext("2d");
  const probe = document.createElement("canvas");
  probe.width = probe.height = 16;
  const sample = probe.getContext("2d", { willReadFrequently: true });
  for (const delay of [0, 16, 32, 64, 128, 256]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (video.error || !video.currentSrc) break;
    if (video.readyState < 2 || video.seeking) continue;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    sample.drawImage(canvas, 0, 0, 16, 16);
    const pixels = sample.getImageData(0, 0, 16, 16).data;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) return canvas;
  }
  throw Error("无法读取这段视频的画面，请选择其他时间点或更换视频。");
}

export function releaseVideo(video) {
  video.pause();
  video.onseeked = video.onerror = video.onloadeddata = null;
  video.removeAttribute("src");
  video.load();
}
// A text agent receives measured facts only. Video bytes, pixels and audio stay
// in the project. Seek a single decoder instead of fetching the clip per frame.
export async function sampleReference(id) {
  const src = mediaURL(id);
  if (!isVideo(id)) return sampleImage(src);
  const v = await videoFrame(src);
  try {
    const width = v.videoWidth,
      height = v.videoHeight;
    const seconds = Math.round((await durationOf(v)) * 100) / 100;
    const samples = [];
    if (!Number.isFinite(seconds) || seconds < 0.1) return { kind: "video", width, height };
    const total = Math.min(6, Math.ceil(seconds));
    const small = document.createElement("canvas");
    small.width = small.height = 24;
    const ctx = small.getContext("2d", { willReadFrequently: true });
    let last;
    for (let i = 0; i < total; i++) {
      const t = Number(((i * seconds) / total).toFixed(2));
      if (i) await seekVideo(v, t);
      ctx.drawImage(v, 0, 0, 24, 24);
      const data = ctx.getImageData(0, 0, 24, 24).data;
      const diff = last
        ? Math.round(data.reduce((sum, v, j) => sum + Math.abs(last[j] - v), 0) / (24 * 24 * 3))
        : 0;
      samples.push({ t, palette: sampleSurface(v, width, height).palette.slice(0, 3), meanRGBChange: diff });
      last = data;
    }
    return { kind: "video", width, height, seconds, samples };
  } finally {
    releaseVideo(v);
  }
}

export async function assetNode(asset, name, prompt) {
  const video = isVideo(asset);
  const item = video ? await videoFrame(mediaURL(asset)) : await picture(mediaURL(asset));
  const w = item.naturalWidth || item.videoWidth,
    h = item.naturalHeight || item.videoHeight;
  if (video) releaseVideo(item);
  const s = Math.min(1, 8192 / Math.max(w, h));
  return {
    id: uid(),
    name: name.slice(0, 160),
    kind: mediaKind(asset),
    asset,
    x: 0,
    y: 0,
    w: Math.max(1, Math.round(w * s)),
    h: Math.max(1, Math.round(h * s)),
    ...(prompt ? { prompt } : {}),
  };
}
export async function upload(blob) {
  if (blob.size > 96 * 1024 * 1024) throw Error("视频不能超过 96 MB。");
  return (await api("api/assets", { method: "POST", binary: blob })).id;
}
export const toBlob = (canvas, type = "image/png") =>
  new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error("导出失败，请减小尺寸。"))), type, 0.94),
  );

export async function referenceBlob(id) {
  const blob = await (await api(mediaURL(id), { raw: true })).blob();
  if (blob.size <= 8 * 1024 * 1024 && ["image/png", "image/jpeg", "image/webp"].includes(blob.type))
    return blob;
  const img = await picture(mediaURL(id));
  const s = Math.min(1, 2160 / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.width * s));
  canvas.height = Math.max(1, Math.round(img.height * s));
  canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
  return toBlob(canvas, "image/webp");
}

export async function asReference(id) {
  const blob = await referenceBlob(id);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(Error("读取参考图失败。"));
    reader.readAsDataURL(blob);
  });
}

export function drawText(ctx, n) {
  const size = n.fontSize ?? 48;
  ctx.font = textFont(n);
  ctx.textBaseline = "middle";
  ctx.textAlign = n.align ?? "left";
  const x = n.align === "center" ? n.w / 2 : n.align === "right" ? n.w : 0;
  let y = size * 0.63;
  ctx.beginPath();
  ctx.rect(0, 0, n.w, n.h);
  ctx.clip();
  for (const para of n.text.split("\n")) {
    for (const line of paragraphRows(ctx, para, n.w)) {
      ctx.fillText(line, x, y);
      y += size * 1.25;
    }
  }
}

async function draw(ctx, n) {
  ctx.save();
  ctx.translate(n.x + n.w / 2, n.y + n.h / 2);
  ctx.rotate(((n.angle || 0) * Math.PI) / 180);
  ctx.scale(n.flipX ? -1 : 1, n.flipY ? -1 : 1);
  ctx.translate(-n.w / 2, -n.h / 2);
  ctx.globalAlpha = n.opacity ?? 1;
  ctx.fillStyle = ctx.strokeStyle = n.color ?? (n.kind === "frame" ? "#ffffff" : "#161619");
  if (n.kind === "image" || n.kind === "video") {
    const img =
      n.kind === "image"
        ? await (n.vector ? vectorPicture(n) : picture(mediaURL(n.asset)))
        : await videoFrame(
            mediaURL(n.asset),
            document.querySelector('[data-node="' + n.id + '"] video')?.currentTime,
          );
    const w = img.naturalWidth || img.videoWidth,
      h = img.naturalHeight || img.videoHeight;
    const [left, top, width, height] = n.crop || [0, 0, 1, 1];
    try {
      ctx.drawImage(img, left * w, top * h, width * w, height * h, 0, 0, n.w, n.h);
    } finally {
      if (n.kind === "video") releaseVideo(img);
    }
  } else if (n.kind === "text") drawText(ctx, n);
  else if (n.kind === "path" || n.kind === "line") {
    ctx.beginPath();
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.lineWidth = n.stroke || 3;
    const points =
      n.kind === "path"
        ? n.points
        : [
            [0, 0],
            [1, 1],
          ];
    points.forEach(([x, y], i) => ctx[i ? "lineTo" : "moveTo"](x * n.w, y * n.h));
    ctx.stroke();
  } else if (hasBorder(n)) paintBorderedShape(ctx, n);
  else {
    ctx.beginPath();
    if (n.kind === "ellipse") ctx.ellipse(n.w / 2, n.h / 2, n.w / 2, n.h / 2, 0, 0, 2 * Math.PI);
    else ctx.roundRect(0, 0, n.w, n.h, n.radius || 0);
    ctx.fill();
  }
  ctx.restore();
}
export async function raster(nodes, { scale = 1, background, area = bounds(nodes) } = {}) {
  if (!nodes.length || !area.w || !area.h) throw Error("画布上还没有可导出的内容。");
  if (area.w * area.h * scale ** 2 > 32_000_000 || Math.max(area.w, area.h) * scale > 16384)
    throw Error("导出尺寸过大，请选择部分图层或降低倍率。");
  await prepareTypeFaces(nodes);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(area.w * scale);
  canvas.height = Math.ceil(area.h * scale);
  const ctx = canvas.getContext("2d");
  if (background && background !== "auto") {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.scale(scale, scale);
  ctx.translate(-area.x, -area.y);
  for (const n of nodes) if (!n.hidden) await draw(ctx, n);
  return canvas;
}
export async function exportRaster(nodes, title, type, options) {
  const canvas = await raster(nodes, options);
  const blob = await toBlob(canvas, type);
  const url = URL.createObjectURL(blob);
  download(url, title + "." + (type === "image/jpeg" ? "jpg" : type.split("/")[1]));
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
export async function composite(source, result, box) {
  const url = URL.createObjectURL(result);
  let base, generated;
  try {
    [base, generated] = await Promise.all([picture(mediaURL(source)), picture(url)]);
  } finally {
    URL.revokeObjectURL(url);
  }
  const canvas = document.createElement("canvas");
  const w = (canvas.width = base.naturalWidth),
    h = (canvas.height = base.naturalHeight);
  if (w * h > 32_000_000) throw Error("参考图尺寸太大，请先缩小。");
  const ctx = canvas.getContext("2d");
  ctx.drawImage(base, 0, 0);
  ctx.beginPath();
  ctx.rect(Math.round(box.x * w), Math.round(box.y * h), Math.round(box.w * w), Math.round(box.h * h));
  ctx.clip();
  if (box.shape) {
    const layer = document.createElement("canvas");
    layer.width = w;
    layer.height = h;
    const overlay = layer.getContext("2d");
    overlay.drawImage(generated, 0, 0, w, h);
    overlay.globalCompositeOperation = "destination-in";
    overlay.drawImage(await picture(mediaURL(box.shape)), 0, 0, w, h);
    ctx.drawImage(layer, 0, 0);
  } else ctx.drawImage(generated, 0, 0, w, h);
  return upload(await toBlob(canvas));
}

export function regionToCrop(n, box) {
  const [x, y, w, h] = n.crop ?? [0, 0, 1, 1];
  const a = clamp(box.x, 0, 0.999),
    b = clamp(box.y, 0, 0.999);
  return [x + w * a, y + h * b, w * clamp(box.w, 0.001, 1 - a), h * clamp(box.h, 0.001, 1 - b)];
}
