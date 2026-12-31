import { isAudio } from "./assetTypes.js";
// The host owns the model inventory. A draft may override the model picked
// in this tab, but nothing here writes account-wide media settings.
export const batchCounts = Array.from({ length: 10 }, (_, i) => i + 1);
export function mediaModels(caps, kind) {
  if (kind === "video") return caps?.videoModels ?? (caps?.video ? [caps.video] : []);
  return caps?.image?.models ?? (caps?.image?.router ? [caps.image.router] : []);
}
export const mediaId = (row) => row?.model ?? row?.id;
export function configured(caps, kind) {
  return kind === "video" ? caps?.video?.model : caps?.image?.model;
}
export function requestedModel(d, caps) {
  return d.mediaModel ?? caps?.selection?.[d.kind];
}
export function activeMedia(d, caps) {
  const id = requestedModel(d, caps);
  if (id) return mediaModels(caps, d.kind).find((m) => mediaId(m) === id);
  return d.kind === "video" ? caps?.video : caps?.image?.router;
}
export const kindOfRef = (id) => (/\.(mp4|mov|webm)$/i.test(id) ? "video" : isAudio(id) ? "audio" : "image");

export const imageModes = { "text-to-image": "文生图", "image-to-image": "图生图", upscale: "高清放大" };
export const videoModes = {
  "text-to-video": "文生视频",
  "image-to-video": "首帧",
  "first-last-frame": "首尾帧",
  "reference-to-video": "多素材参考",
  "video-to-video": "视频编辑",
  "video-extend": "视频延长",
  "draft-to-video": "草稿转高清",
};
export const qualityNames = { low: "低", medium: "中", high: "高", auto: "自动" };
export const sizeNames = {
  square_hd: "方形高清",
  square: "方形",
  portrait_4_3: "竖版 3:4",
  portrait_16_9: "竖版 9:16",
  landscape_4_3: "横版 4:3",
  landscape_16_9: "横版 16:9",
};
export const backgroundNames = { auto: "自动", transparent: "透明", opaque: "不透明" };
export function modelName(id) {
  if (!id) return "";
  if (id === "gemini-nano-banana-3") return "Nano Banana 3";
  return id
    .replace(/^gemini-([0-9.]+)-(.*)-image$/, "Gemini $1 $2 Image")
    .replace(/^wan([0-9.]+)-/, "Wan $1 ")
    .replace(/^gpt-image-/, "GPT Image ")
    .replace(/^happywan/, "HappyWan")
    .replace(/^qwen-image-/, "Qwen Image ")
    .replace(/-/g, " ")
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}
const amounts = (s) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 }).format(s);
export function summaryOf(m) {
  if (m.model) {
    const times = m.durations?.length
      ? (m.durations[0] === m.durations.at(-1) ? m.durations[0] : m.durations[0] + "–" + m.durations.at(-1)) +
        " 秒"
      : "";
    const rates = Object.values(m.usdPerSecond ?? {});
    return [
      m.resolutions?.at(-1)?.toUpperCase(),
      times,
      m.modes?.includes("video-extend")
        ? "续写"
        : m.modes?.includes("reference-to-video")
          ? "多素材参考"
          : m.modes?.includes("first-last-frame")
            ? "首尾帧"
            : "",
      rates.length ? (m.upTo ? "预留 " : "") + "$" + amounts(Math.min(...rates)) + "/秒起" : "",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  const sizes = Object.keys(m.prices ?? {});
  const min = sizes.length ? Math.min(...Object.values(m.prices)) : m.usd;
  return [
    sizes.at(-1) || (m.qualities?.length ? "自定义像素" : ""),
    m.maxReferences ? "最多 " + m.maxReferences + " 张参考" : "文生图",
    min > 0 ? (m.upTo ? "预留 " : "") + "$" + amounts(min) + "/张" + (sizes.length > 1 ? "起" : "") : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function videoMode(d, row, n = d.refs?.length ?? 0) {
  if (d.mediaMode) return d.mediaMode;
  if (d.frameInput === "references" && n) return "reference-to-video";
  if (d.frameInput === "frames") {
    const count =
      n - (row?.model === "wan2.6-video" ? d.refs?.filter((id) => kindOfRef(id) === "audio").length || 0 : 0);
    return ["text-to-video", "image-to-video", "first-last-frame"][count];
  }
  if (d.refs?.some((id) => kindOfRef(id) === "video"))
    return row?.modes?.includes("reference-to-video") ? "reference-to-video" : "video-extend";
  const audios = d.refs?.filter((id) => kindOfRef(id) === "audio").length ?? 0;
  if (audios) {
    if (row?.model === "wan2.6-video") n -= audios;
    else return "reference-to-video";
  }
  return n > 2 || (n === 2 && !row?.modes?.includes("first-last-frame") && row?.maxReferenceImages >= 2)
    ? "reference-to-video"
    : ["text-to-video", "image-to-video", "first-last-frame"][n];
}
// The Router allows a clip driven by its reference alone only for specific
// models. A text-only request still requires a prompt on every model.
export function optionalPrompt(d, caps) {
  if (d.kind === "chat" || d.tailOnly) return false;
  const m = activeMedia(d, caps);
  if (d.kind === "image")
    return d.mediaMode === "upscale" && d.refs.length === 1 && !!m?.modes?.includes("upscale");
  if (d.draftJob && d.mediaMode === "draft-to-video") return !!m?.draft;
  if (!m?.optionalReferencePrompt || !d.refs.length || !compatibleReferences(d, caps)) return false;
  const mode = videoMode(d, m);
  if (mode === "video-to-video" || mode === "video-extend")
    return d.refs.some((id) => kindOfRef(id) === "video");
  return mode !== "text-to-video";
}
// Keep the slider, estimate and request in agreement after changing inputs.
// Some modes prescribe a single value even when a model offers many lengths.
export function videoTiming(d, m, mode = videoMode(d, m)) {
  const fixed = mode === "video-extend" ? m.extendSeconds : mode === "reference-to-video" ? m.refSeconds : 0;
  const autoOnly = mode === "video-to-video" && m.model.startsWith("seedance-");
  const auto = !fixed && !!m.auto;
  const durations = autoOnly
    ? []
    : fixed
      ? [fixed]
      : mode === "reference-to-video" && m.refDurations
        ? m.refDurations
        : (m.durations ?? []);
  const chosen = mode === "draft-to-video" ? d.draftDuration : d.duration;
  const autoByDefault = autoOnly || (mode === "video-to-video" && m.model.startsWith("happywan"));
  const value = durations.includes(Number(chosen))
    ? Number(chosen)
    : auto && (chosen === "auto" || autoByDefault)
      ? "auto"
      : durations.includes(m.defaultDuration)
        ? m.defaultDuration
        : durations[0];
  return { durations, auto, value };
}
export function videoRatios(m, mode, hasVideo = false) {
  const frame = ["image-to-video", "first-last-frame"].includes(mode);
  const edit = mode === "video-extend" || mode === "video-to-video";
  if (
    frame ||
    (m.model === "veo-3.1-fast" && mode === "video-extend") ||
    (m.model === "muse-video-2" && (edit || hasVideo))
  )
    return m.frameRatios ?? [];
  if (m.model?.startsWith("seedance-") && edit) return [];
  return m.ratios ?? [];
}
export function defaultVideoRatio(m, mode, refs = []) {
  if (!m) return "";
  const frame = ["image-to-video", "first-last-frame"].includes(mode);
  const multi = ["reference-to-video", "video-extend", "video-to-video"].includes(mode);
  if ((frame || multi) && m.ratios?.includes("adaptive")) return "adaptive";
  if (frame && m.model === "wan2.6-video") return "adaptive";
  if (m.model === "muse-video-2" && (frame || refs.some((id) => kindOfRef(id) === "video")))
    return "adaptive";
  return m.model === "wan3.0-video" ? "1:1" : "16:9";
}
export function modelLimit(d, caps) {
  if (d.kind === "chat") return 10;
  if (!caps) return d.kind === "video" ? 2 : 3;
  const m = activeMedia(d, caps);
  if (!m) return 0;
  if (d.kind === "image" && !caps?.image?.models) return Math.min(3, m.maxReferences ?? 0);
  if (d.kind === "image") return d.mediaMode === "upscale" ? 1 : (m.maxReferences ?? 0);
  const multi = (m.maxReferenceImages ?? 0) + (m.maxReferenceVideos ?? 0) + (m.maxReferenceAudios ?? 0);
  if (d.frameInput === "frames" && !d.mediaMode)
    return (m.modes.includes("first-last-frame") ? 2 : 1) + Number(m.model === "wan2.6-video");
  if (
    d.frameInput === "references" ||
    ["reference-to-video", "video-extend", "video-to-video"].includes(d.mediaMode)
  ) {
    if (m.model === "wan2.6-video") return m.maxReferenceVideos;
    return d.mediaMode === "video-extend" && m.model === "muse-video-2"
      ? multi - m.maxReferenceVideos + 1
      : multi;
  }
  if (!d.mediaMode && multi) return Math.max(multi, m.modes.includes("first-last-frame") ? 2 : 1);
  return m.modes.includes("first-last-frame") ? 2 : m.modes.includes("image-to-video") ? 1 : 0;
}
export const modelFields = [
  "resolution",
  "duration",
  "mediaMode",
  "frameInput",
  "tailOnly",
  "quality",
  "size",
  "audio",
  "background",
  "format",
  "negativePrompt",
  "seed",
  "promptExpansion",
  "maskStyle",
  "thinkingLevel",
  "multiShots",
  "speed",
  "draft",
  "thinking",
  "watermark",
  "returnLastFrame",
  "taskType",
];
export function resetModelOptions(d) {
  for (const key of modelFields) delete d[key];
  d.duration = "";
  d.resolution = "";
}
// A tail frame alone must stay a tail frame after a switch, including @ overrides.
export function changeModel(d, caps, id) {
  const target = activeMedia({ ...d, mediaModel: id }, caps);
  if (mediaId(activeMedia(d, caps)) === mediaId(target)) return;
  const { tailOnly, frameInput, mediaMode, audio, duration, resolution } = d;
  resetModelOptions(d);
  if (d.ratio && !target?.ratios?.includes(d.ratio) && !target?.frameRatios?.includes(d.ratio)) d.ratio = "";
  if (d.kind !== "video" || !target) return;
  if (tailOnly) d.tailOnly = true;
  if (target.audio && typeof audio === "boolean") d.audio = audio;
  if (
    ["reference-to-video", "video-to-video", "video-extend"].includes(mediaMode) &&
    target.modes.includes(mediaMode)
  )
    d.mediaMode = mediaMode;
  if (frameInput === "references" && target.modes.includes("reference-to-video")) d.frameInput = frameInput;
  const images = d.refs.filter((id) => kindOfRef(id) === "image").length;
  if (
    frameInput === "frames" &&
    target.modes.includes("image-to-video") &&
    (target.modes.includes("first-last-frame") || images <= 1)
  )
    d.frameInput = frameInput;
  if (
    !d.mediaMode &&
    !d.frameInput &&
    images > 1 &&
    images === d.refs.length &&
    !target.modes.includes("first-last-frame") &&
    target.maxReferenceImages >= images
  )
    d.frameInput = "references";
  const mode = videoMode(d, target);
  const timing = videoTiming(d, target, mode);
  if (timing.durations.includes(Number(duration)) || (duration === "auto" && timing.auto))
    d.duration = String(duration);
  if (target.resolutions?.includes(resolution) && !(mode === "video-extend" && target.extendSeconds))
    d.resolution = resolution;
}
export function canSwitchTo(d, caps, id) {
  const next = { ...d };
  changeModel(next, caps, id);
  next.mediaModel = id;
  const model = activeMedia(next, caps);
  if (d.tailOnly && !model?.modes?.includes("first-last-frame")) return false;
  return compatibleReferences(next, caps);
}
const choiceKey = "pac-art-tab-models";
export function restoreSelection(caps, previous) {
  try {
    const saved = previous?.selection
      ? { revision: previous.revision, models: previous.selection }
      : JSON.parse(sessionStorage.getItem(choiceKey));
    if (saved?.revision !== caps.revision || !saved?.models) return;
    const result = {};
    for (const kind of ["image", "video"]) {
      const id = saved.models[kind];
      if (id && mediaModels(caps, kind).some((m) => mediaId(m) === id)) result[kind] = id;
    }
    return result;
  } catch {
    return undefined;
  }
}
export function useModel(state, kind, id, tool = "") {
  const { draft: d, caps } = state;
  if (id && !mediaModels(caps, kind).some((row) => mediaId(row) === id))
    throw Error("该模型已不可用，请刷新设置。");
  state.caps = { ...caps, selection: { ...caps.selection, [kind]: id } };
  try {
    sessionStorage.setItem(
      choiceKey,
      JSON.stringify({ revision: caps.revision, models: state.caps.selection }),
    );
  } catch {
    /* Session storage can be unavailable in embedded views. */
  }
  if (kind === "image" && d.kind !== "video") d.tool = tool;
  if (kind === d.kind) {
    changeModel(d, caps, id);
    delete d.beforeModel;
    d.mediaModel = id;
  }
}

// Check a prospective set as a whole. The first video may change an automatic
// first-frame draft into a multi-reference job, with different per-type limits.
export function compatibleReferences(d, caps) {
  const types = d.refs.map(kindOfRef);
  if (!types.length) return true;
  if (d.kind === "chat") return !types.includes("audio") && types.length <= 10;
  if (d.kind === "image") return types.every((t) => t === "image") && types.length <= modelLimit(d, caps);
  const model = activeMedia(d, caps);
  const images = types.filter((v) => v === "image").length;
  const audios = types.filter((v) => v === "audio").length;
  const videos = types.length - images - audios;
  if (!model) return images === types.length && images <= 2;
  const mode = videoMode(d, model);
  if (!model.modes.includes(mode)) return false;
  if (d.frameInput === "frames" && videos) return false;
  if (["image-to-video", "first-last-frame", "text-to-video"].includes(mode))
    return !videos && (!audios || (audios === 1 && model.model === "wan2.6-video")) && images <= 2;
  const maxVideos =
    mode === "video-extend" && model.model === "muse-video-2" ? 1 : (model.maxReferenceVideos ?? 0);
  return (
    images <= (model.maxReferenceImages ?? 0) &&
    audios <= (model.maxReferenceAudios ?? 0) &&
    videos <= maxVideos &&
    !(audios && model.model === "wan2.6-video")
  );
}
export function acceptsReference(d, caps, id) {
  return compatibleReferences({ ...d, refs: [...d.refs, id] }, caps);
}
export function refDescription(refs) {
  const kinds = refs.map(kindOfRef);
  return [
    ["image", " 张参考图"],
    ["video", " 段视频"],
    ["audio", " 段音频"],
  ]
    .map(([k, text]) => {
      const n = kinds.filter((s) => s === k).length;
      return n ? n + text : "";
    })
    .filter(Boolean)
    .join("、");
}

export function maskStyle(d, m) {
  if (!d.patch || !m?.mask || d.maskStyle === "none") return "";
  return d.maskStyle === "markup" && m.markup ? "markup" : "mask";
}

export function modelKeywords(m) {
  const id = mediaId(m),
    names = m.model ? videoModes : imageModes;
  const aliases = [
    [/^wan/, "万相 通义万相"],
    [/^qwen/, "千问 通义千问"],
    [/^seedance/, "即梦 豆包 视频"],
    [/^seedream/, "即梦 豆包 生图"],
    [/^gemini|^veo/, "谷歌 Google"],
    [/^gpt-image/, "OpenAI GPT生图"],
  ];
  return [
    aliases.find(([match]) => match.test(id))?.[1],
    id === "gemini-nano-banana-3" && "香蕉",
    ...(m.modes ?? []).flatMap((v) => [v, names[v]]),
    m.modes?.includes("image-to-video") && "图生视频",
    m.modes?.includes("video-extend") && "续写 延长视频 续拍",
    m.modes?.includes("first-last-frame") && "尾帧",
    m.maxReferenceImages && "多图参考 参考图",
    m.maxReferenceVideos && "参考视频 视频参考",
    m.maxReferenceAudios && "参考音频 音频参考",
    m.audio && "生成声音 音频",
    m.draft && "草稿",
    m.mask && "局部重绘 蒙版",
    m.markup && "标注",
    m.backgrounds?.includes("transparent") && "透明背景",
    m.qualities && "自定义尺寸 2K 4K",
    m.sizes && "自定义尺寸",
    m.negativePrompt && "负面提示词",
    m.returnLastFrame && "返回尾帧",
    ...Object.keys(m.prices ?? {}),
    ...(m.resolutions ?? []),
    ...(m.ratios ?? []),
    ...(m.formats ?? []),
  ]
    .filter(Boolean)
    .join(" ");
}
