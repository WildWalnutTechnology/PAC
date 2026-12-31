import {
  batchCounts,
  activeMedia,
  requestedModel,
  videoMode,
  videoTiming,
  kindOfRef,
  maskStyle,
} from "./mediaModels.js";

import { gptDimensions } from "./nativeSize.js";
// Only quote the effective model and mode. A reserve is never a final bill.
export function mediaQuote(d, caps, refCount = d.refs?.length || 0) {
  const video = d.kind === "video";
  const image = caps?.image;
  const forced =
    refCount ||
    requestedModel(d, caps) ||
    d.tool === "router" ||
    (image?.order.length === 1 && image.order[0] === "router");
  if (!video && (d.kind !== "image" || !forced)) return;
  const m = activeMedia(d, caps);
  if (!m) return;
  const mode = video ? videoMode(d, m, refCount) : d.mediaMode;
  const finalizing = mode === "draft-to-video";
  const withAudio = video && (d.audio ?? m.audioDefault);
  const rates = video ? (withAudio && m.audioRates ? m.audioRates : m.usdPerSecond) : m.prices;
  const fixed =
    video && (mode === "video-extend" ? m.extendSeconds : mode === "reference-to-video" ? m.refSeconds : 0);
  let resolution = rates && Object.hasOwn(rates, d.resolution) ? d.resolution : m.defaultResolution;
  if (mode === "video-extend" && fixed) resolution = "720p";
  if (d.draft && m.draft) resolution = "480p";
  const duration = video && videoTiming(d, m, mode).value;
  const auto = duration === "auto";
  const amount = video ? (auto ? m.durations.at(-1) : duration) : batchCounts.includes(d.count) ? d.count : 1;
  if (!Number.isInteger(amount) || amount < 1) return;
  let rate = resolution && rates ? rates[resolution] : video ? undefined : m.usd;
  let upTo = m.upTo || auto;
  let total;
  if (video) {
    const hasVideo =
      (d.refs?.some((id) => kindOfRef(id) === "video") || (finalizing && d.draftHasVideo)) &&
      !!m.inputVideoCap;
    if (hasVideo) {
      upTo = true;
      total = m.videoInputHolds
        ? m.videoInputHolds[resolution] + amount * m.videoOutputRates?.[resolution]
        : rate * (amount + m.inputVideoCap);
    } else total = rate * amount;
  } else {
    if (mode === "upscale" || (maskStyle(d, m) && m.maskHold)) {
      rate = mode === "upscale" ? m.upscaleHold : m.maskHold;
      upTo = true;
      if (mode === "upscale" && !d.resolution) resolution = "2K";
    } else if (m.imageHolds) {
      const small = !d.quality || d.quality === "low";
      const size = gptDimensions(d);
      const [w, h] = size.split("x").map(Number);
      const units = size === "auto" ? 8 : Math.ceil((w * h) / 1048576);
      rate =
        units * m.imageHolds[small ? "lowOutput" : "output"] +
        (refCount + Number(!!maskStyle(d, m))) * m.imageHolds[small ? "lowInput" : "input"];
      upTo = true;
      resolution = size === "auto" ? "自动尺寸" : size.replace("x", "×");
    } else if (refCount && m.editPerImage) {
      rate += m.editPerImage * (refCount - (m.editFromFirst ? 0 : 1));
    }
    total = rate * amount;
  }
  if (!Number.isFinite(total) || total < 0.000001) return;
  if (!video && m.sizes?.length && d.size)
    resolution = /^\d+x\d+$/.test(d.size) ? d.size.replace("x", "×") : d.size;
  const price = total.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
  const specs = [
    d.draft
      ? "草稿"
      : finalizing
        ? "草稿转高清"
        : maskStyle(d, m)
          ? "局部重绘"
          : mode === "upscale"
            ? "高清放大"
            : "",
    resolution,
    video ? (auto ? "最多 " : "") + amount + " 秒" : amount + " 张",
    video && m.audio && !finalizing ? (withAudio ? "带声音" : "无声") : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return { model: video ? m.model : m.id, specs, label: (upTo ? "预留上限 $" : "预计 $") + price };
}
