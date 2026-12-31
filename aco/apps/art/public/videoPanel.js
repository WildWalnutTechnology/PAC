import { button, esc, icon } from "./common.js";
import {
  defaultVideoRatio,
  acceptsReference,
  compatibleReferences,
  kindOfRef,
  videoMode,
  videoTiming,
  videoRatios,
} from "./mediaModels.js";

const has = (m, mode) => m.modes.includes(mode);
export function videoGroup(d, m) {
  if (d.mediaMode === "video-to-video" || d.mediaMode === "video-extend") return d.mediaMode;
  if (d.frameInput) return d.frameInput;
  if (d.tailOnly) return "frames";
  const mode = videoMode(d, m);
  if (mode === "video-extend") return mode;
  if (
    mode === "reference-to-video" ||
    (!d.refs.length && m.maxReferenceImages && has(m, "reference-to-video"))
  )
    return "references";
  return "frames";
}
function selecting(d, group) {
  const next = { ...d };
  delete next.mediaMode;
  delete next.frameInput;
  if (group === "references" || group === "frames") next.frameInput = group;
  else next.mediaMode = group;
  return next;
}
export function chooseGroup(d, caps, group) {
  if (!["references", "frames", "video-to-video", "video-extend"].includes(group)) return false;
  const next = selecting(d, group);
  if ((d.tailOnly && group !== "frames") || !compatibleReferences(next, caps)) return false;
  if (group !== "references") {
    delete d.speed;
    delete d.taskType;
  }
  for (const k of ["mediaMode", "frameInput"]) delete d[k];
  if (next.frameInput) d.frameInput = next.frameInput;
  if (next.mediaMode) d.mediaMode = next.mediaMode;
  return true;
}
export function frameIndices(d) {
  return d.refs.map((id, i) => (kindOfRef(id) === "image" ? i : -1)).filter((i) => i !== -1);
}
export function videoAttachments(d, caps, m, items) {
  const group = videoGroup(d, m);
  const next = selecting(d, group);
  const types = {
    audio: ["AudioLines", "音频", "wav"],
    image: ["Image", "图片", "png"],
    video: ["Video", "视频", "mp4"],
    start: ["ImagePlus", "首帧", "png"],
    end: ["ImagePlus", "尾帧", "png"],
  };
  const slot = (key) => {
    const [glyph, title, ext] = types[key];
    if (!acceptsReference(next, caps, "ref." + ext)) return "";
    return button(
      "attach",
      glyph,
      title,
      "dock-reference",
      true,
      'data-ref-type="' + key + '" data-ref-group="' + group + '"',
    );
  };
  if (group !== "frames") return items.join("") + slot("video") + slot("image") + slot("audio");
  const indices = frameIndices(d);
  const frameSlots = has(m, "first-last-frame");
  const first = d.tailOnly ? slot("start") : items[indices[0]] || slot("start");
  const last = d.tailOnly ? items[indices[0]] : items[indices[1]] || (frameSlots ? slot("end") : "");
  const swap =
    frameSlots && indices.length === 2
      ? button("swap-frames", "ArrowLeftRight", "交换首尾帧", "swap-frames")
      : "";
  return (
    first +
    swap +
    (last || "") +
    items.filter((_, i) => !indices.includes(i) || indices.indexOf(i) > 1).join("") +
    slot("audio")
  );
}
export function videoLibrary() {
  return (
    '<div class="video-library"><span>将常用人物、商品存入素材库，无需重复上传</span>' +
    button("video-library", "Upload", "上传", "", true) +
    "</div>"
  );
}
export function durationsFor(opts) {
  return [...(opts.auto ? ["auto"] : []), ...opts.durations.map(String)];
}
export function timeTitle(value) {
  return value === "auto" ? "自动" : value + "s";
}
function availableGroups(m) {
  return [
    has(m, "reference-to-video") && [
      "references",
      m.maxReferenceVideos ? (m.maxReferenceImages ? "参考图/视频" : "参考视频") : "参考图",
    ],
    has(m, "video-to-video") && ["video-to-video", "视频编辑"],
    has(m, "image-to-video") && ["frames", has(m, "first-last-frame") ? "首尾帧" : "首帧"],
    has(m, "video-extend") && ["video-extend", "续写"],
  ].filter(Boolean);
}
export function videoSummary(d, m) {
  if (!m) return "视频设置";
  const mode = videoMode(d, m);
  const group = availableGroups(m).find(([k]) => k === videoGroup(d, m))?.[1];
  const fixed = mode === "video-extend" ? m.extendSeconds : mode === "reference-to-video" ? m.refSeconds : 0;
  const ratios = videoRatios(
    m,
    mode,
    d.refs.some((id) => kindOfRef(id) === "video"),
  );
  const ratio = ratios.includes(d.ratio) ? d.ratio : defaultVideoRatio(m, mode, d.refs);
  const time = videoTiming(d, m, mode).value;
  const resolution =
    mode === "video-extend" && fixed ? "720p" : d.draft ? "480p" : d.resolution || m.defaultResolution;
  return [group, ratio === "adaptive" ? "智能匹配" : ratio, time && timeTitle(time), resolution]
    .filter(Boolean)
    .join(" · ");
}
export function videoSettings(d, opts, advanced) {
  const m = opts.model;
  const current = videoGroup(d, m);
  const groups = availableGroups(m);
  const method = groups.length
    ? '<h3>生成方式</h3><div class="video-methods" role="group" aria-label="生成方式">' +
      groups
        .map(
          ([k, label]) =>
            '<button data-video-group="' +
            k +
            '" aria-pressed="' +
            (current === k) +
            '">' +
            label +
            "</button>",
        )
        .join("") +
      "</div>"
    : "";
  const ratios = opts.ratios;
  const automatic = "adaptive";
  const checked = ratios.includes(d.ratio) ? d.ratio : defaultVideoRatio(m, opts.mode, d.refs);
  const sizes = [
    ...(ratios.includes("adaptive") ? [automatic] : []),
    ...["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", ...ratios].filter(
      (r, i, all) => r !== automatic && all.indexOf(r) === i && ratios.includes(r),
    ),
  ];
  const shape = (ratio) => {
    const [w, h] = ratio.split(":").map(Number);
    return w && h
      ? '<i style="width:' + (16 * w) / Math.max(w, h) + "px;height:" + (16 * h) / Math.max(w, h) + 'px"></i>'
      : icon("Scan", 16);
  };
  const pick = (k, v, pressed, body) =>
    '<button data-option="' +
    k +
    '" data-value="' +
    esc(v) +
    '" aria-pressed="' +
    pressed +
    '">' +
    body +
    "</button>";
  const aspects = ratios.length
    ? '<h3>宽高比</h3><div class="generation-choices video-aspects">' +
      sizes
        .map((r) => pick("ratio", r, checked === r, shape(r) + (r === automatic ? "智能匹配" : esc(r))))
        .join("") +
      "</div>"
    : "";
  const times = durationsFor(opts);
  const selected = String(videoTiming(d, m, opts.mode).value);
  const duration = times.length
    ? '<h3 class="video-line"><span>时长</span><output for="video-time">' +
      timeTitle(selected) +
      "</output></h3>" +
      (times.length > 1
        ? '<input id="video-time" data-video-time type="range" aria-label="视频时长" aria-valuetext="' +
          timeTitle(selected) +
          '" min="0" max="' +
          (times.length - 1) +
          '" step="1" value="' +
          times.indexOf(selected) +
          '">'
        : "")
    : "";
  const res = opts.resolutions;
  const resolution = res.length
    ? '<h3>分辨率</h3><div class="generation-choices video-resolutions">' +
      res
        .map((r) =>
          pick(
            "resolution",
            r,
            (res.includes(d.resolution)
              ? d.resolution
              : res.includes(m.defaultResolution)
                ? m.defaultResolution
                : res[0]) === r,
            esc(r === "4k" ? "4K" : r),
          ),
        )
        .join("") +
      "</div>"
    : "";
  const audio = m.audio
    ? '<h3 class="video-line"><span>音频</span><button role="switch" data-video-audio aria-label="生成声音" aria-checked="' +
      !!(d.audio ?? m.audioDefault) +
      '"><i></i></button></h3>'
    : "";
  const limit =
    opts.ratios.length === 0
      ? '<small class="native-note">' +
        (opts.mode === "video-to-video" || opts.mode === "video-extend"
          ? "比例和构图跟随视频素材。"
          : "宽高比跟随首帧。") +
        "</small>"
      : "";
  return method + aspects + limit + duration + resolution + audio + advanced;
}
