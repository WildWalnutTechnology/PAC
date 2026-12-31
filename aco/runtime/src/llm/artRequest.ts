import type { ArtImageModel, ArtRender, ArtVideoModel } from "@t3tools/pac-contracts";
import { PacHttpError, isRecord } from "../util.ts";
import { artModelId } from "./artModels.ts";
import { ratioFields } from "./images.ts";

const invalid = (message: string) => new PacHttpError(400, "invalid_argument", message);
const fields = new Set([
  "kind",
  "prompt",
  "revision",
  "tool",
  "ratio",
  "resolution",
  "duration",
  "references",
  "model",
  "mode",
  "audio",
  "quality",
  "size",
  "background",
  "format",
  "negativePrompt",
  "seed",
  "promptExpansion",
  "mask",
  "markup",
  "thinkingLevel",
  "thinking",
  "multiShots",
  "speed",
  "draft",
  "draftJob",
  "watermark",
  "returnLastFrame",
  "taskType",
]);

export function validateArt(input: unknown): ArtRender {
  if (!isRecord(input) || Object.keys(input).some((key) => !fields.has(key)))
    throw invalid("请求中包含不支持的参数。");
  const { kind, prompt, revision, tool, model, references = [], duration, seed } = input;
  if (
    (kind !== "image" && kind !== "video") ||
    typeof prompt !== "string" ||
    (!prompt.trim() &&
      !(kind === "video"
        ? (Array.isArray(references) && references.length) || input.mode === "draft-to-video"
        : input.mode === "upscale")) ||
    prompt.length > 4000 ||
    typeof revision !== "string" ||
    (tool !== undefined &&
      (kind !== "image" ||
        !["codex", "antigravity", "router"].includes(String(tool)) ||
        typeof tool !== "string")) ||
    (model !== undefined && (!artModelId(model) || (tool !== undefined && tool !== "router"))) ||
    ["ratio", "resolution", "mode", "quality", "size", "background", "format"].some(
      (k) =>
        input[k] !== undefined &&
        (typeof input[k] !== "string" || !input[k] || input[k].length > 64),
    ) ||
    (duration !== undefined &&
      (kind !== "video" || (duration !== "auto" && !Number.isInteger(duration)))) ||
    (input.audio !== undefined && (kind !== "video" || typeof input.audio !== "boolean")) ||
    (input.promptExpansion !== undefined && typeof input.promptExpansion !== "boolean") ||
    (input.taskType !== undefined &&
      (kind !== "video" ||
        typeof input.taskType !== "string" ||
        !["auto", "reference"].includes(input.taskType))) ||
    ["draft", "watermark", "thinking", "multiShots", "returnLastFrame"].some(
      (k) => input[k] !== undefined && (kind !== "video" || typeof input[k] !== "boolean"),
    ) ||
    (input.speed !== undefined && (kind !== "video" || typeof input.speed !== "string")) ||
    (input.thinkingLevel !== undefined &&
      (kind !== "image" || typeof input.thinkingLevel !== "string")) ||
    (input.draftJob !== undefined &&
      (kind !== "video" ||
        input.mode !== "draft-to-video" ||
        typeof input.draftJob !== "string" ||
        !/^pac-media-[\w-]{1,64}$/.test(input.draftJob))) ||
    (input.markup !== undefined && typeof input.markup !== "string") ||
    (input.mask !== undefined && typeof input.mask !== "string") ||
    (input.negativePrompt !== undefined &&
      (typeof input.negativePrompt !== "string" || input.negativePrompt.length > 2000)) ||
    (seed !== undefined &&
      (typeof seed !== "number" || !Number.isInteger(seed) || seed < 0 || seed > 2147483647)) ||
    (kind === "video" &&
      ["size", "quality", "background", "mask", "markup"].some((k) => input[k] !== undefined)) ||
    !Array.isArray(references) ||
    references.length > (kind === "image" ? 16 : 70) ||
    references.some((r) => typeof r !== "string")
  )
    throw invalid("请检查描述、参考素材和生成参数。");
  return { ...input, kind, prompt: prompt.trim(), revision, references } as ArtRender;
}

export function requiresRouter(input: ArtRender) {
  return (
    !!input.references?.length ||
    [
      "model",
      "mode",
      "resolution",
      "quality",
      "size",
      "background",
      "format",
      "negativePrompt",
      "seed",
      "promptExpansion",
      "mask",
      "markup",
      "thinkingLevel",
    ].some((k) => Object.hasOwn(input, k))
  );
}

function extras(input: ArtRender, model: ArtVideoModel | ArtImageModel) {
  if (
    (input.seed !== undefined &&
      !model.seed &&
      !(input.kind === "image" && input.mask && "maskHold" in model && model.maskHold)) ||
    (input.negativePrompt !== undefined && !model.negativePrompt)
  )
    throw invalid("当前模型不支持此高级参数。");
  return {
    ...(input.seed !== undefined && { seed: input.seed }),
    ...(input.negativePrompt !== undefined && { negative_prompt: input.negativePrompt }),
  };
}
function validSize(size: string, gpt: boolean) {
  if (!/^\d{1,5}x\d{1,5}$/.test(size)) return false;
  const [w = 0, h = 0] = size.split("x").map(Number);
  const pixels = w * h;
  return (
    w > 0 &&
    h > 0 &&
    w % 16 === 0 &&
    h % 16 === 0 &&
    Math.max(w, h) <= (gpt ? 3840 : 14142) &&
    Math.max(w, h) <= Math.min(w, h) * (gpt ? 3 : 4) &&
    pixels >= (gpt ? 655360 : 262144) &&
    pixels <= (gpt ? 8294400 : 4608000)
  );
}

export function imageParams(input: ArtRender, image: ArtImageModel) {
  const {
    prompt,
    ratio,
    resolution,
    references = [],
    mode,
    format,
    size,
    background,
    quality,
    mask,
    markup,
    thinkingLevel,
  } = input;
  const count = references.length;
  if (mode === "upscale") {
    if (
      !image.modes?.includes("upscale") ||
      count !== 1 ||
      (resolution && !["2K", "4K", "8K"].includes(resolution)) ||
      (format && !["png", "jpeg", "webp"].includes(format)) ||
      [
        "ratio",
        "mask",
        "markup",
        "thinkingLevel",
        "background",
        "size",
        "quality",
        "negativePrompt",
        "seed",
        "promptExpansion",
      ].some((k) => Object.hasOwn(input, k))
    )
      throw invalid("请用一张图片和可用的放大尺寸。");
    return {
      prompt,
      mode,
      resolution: resolution ?? "2K",
      ...(format && { output_format: format }),
    };
  }
  const gpt = !!image.qualities?.length;
  if (
    (mode && mode !== (count ? "image-to-image" : "text-to-image")) ||
    count > image.maxReferences ||
    (ratio && !image.ratios.includes(ratio)) ||
    (resolution && !Object.hasOwn(image.prices, resolution)) ||
    (quality && !image.qualities?.includes(quality)) ||
    (background && !image.backgrounds?.includes(background)) ||
    (format &&
      !image.formats?.includes(format) &&
      !(mask && image.maskHold && ["jpeg", "png", "webp"].includes(format))) ||
    (size &&
      (ratio ||
        (!image.sizes?.includes(size) &&
          !(gpt && size === "auto") &&
          !((gpt || image.sizes?.length) && validSize(size, gpt))))) ||
    (input.promptExpansion !== undefined && !image.promptExpansion) ||
    (markup !== undefined && (!count || !markup || !image.markup || mask !== undefined)) ||
    (thinkingLevel !== undefined &&
      !(mask && image.maskHold ? ["minimal", "medium", "high"] : image.thinkingLevels)?.includes(
        thinkingLevel,
      )) ||
    (mask !== undefined &&
      (!mask ||
        !count ||
        (!gpt &&
          (!image.maskHold ||
            prompt.length < 3 ||
            (resolution && !["1K", "2K"].includes(resolution)))))) ||
    (gpt && prompt.length < 2) ||
    (background === "transparent" &&
      ((gpt && format === "jpeg") || (mask && image.maskHold && format && format !== "png")))
  )
    throw invalid("当前图片模型不支持此模式、尺寸、质量或参考图数量。");
  return {
    prompt,
    ...extras(input, image),
    ...(ratio && ratioFields(image.id, ratio)),
    ...(resolution && { resolution }),
    ...(size && { size }),
    ...(quality && { quality }),
    ...(background && { background }),
    ...(format && { output_format: format }),
    ...(input.promptExpansion !== undefined && { enable_prompt_expansion: input.promptExpansion }),
    ...(thinkingLevel && { thinking_level: thinkingLevel }),
    ...(count && { mode: "image-to-image" }),
  };
}

export function videoParams(input: ArtRender, video: ArtVideoModel, videos = 0, audios = 0) {
  const { prompt, ratio, resolution, references = [], duration, audio } = input;
  const images = references.length - videos - audios;
  const mode = input.mode || ["text-to-video", "image-to-video", "first-last-frame"][images];
  const { format, thinking, multiShots, speed, watermark, promptExpansion, draft, draftJob } =
    input;
  if (format !== undefined && !video.formats?.includes(format))
    throw invalid("当前视频模型不支持此输出格式。");
  if (mode === "draft-to-video") {
    if (
      !draftJob ||
      !video.draft ||
      !video.modes.includes(mode) ||
      references.length ||
      !resolution ||
      !["1080p", "4k"].includes(resolution) ||
      !video.resolutions.includes(resolution) ||
      [
        "draft",
        "ratio",
        "duration",
        "audio",
        "seed",
        "negativePrompt",
        "promptExpansion",
        "multiShots",
        "thinking",
        "speed",
        "watermark",
        "returnLastFrame",
        "taskType",
      ].some((k) => Object.hasOwn(input, k))
    )
      throw invalid("请选择可用的 Seedance 草稿和高清分辨率。");
    return { mode, resolution, ...(format && { output_format: format }) };
  }
  const refs = mode === "reference-to-video";
  const extend = mode === "video-extend";
  const edit = mode === "video-to-video";
  const multi = refs || extend || edit;
  const durationList =
    refs && video.refSeconds
      ? [video.refSeconds]
      : refs && video.refDurations
        ? video.refDurations
        : extend && video.extendSeconds
          ? [video.extendSeconds]
          : video.durations;
  const autoOnly = edit && video.model.startsWith("seedance-");
  const useFrameRatio =
    (!multi && images > 0) ||
    (extend && video.model === "veo-3.1-fast") ||
    (video.model === "muse-video-2" && (edit || extend || videos > 0));
  // Keep the implicit default route compatible with legacy ACO frame requests.
  const ratios = useFrameRatio && input.model ? (video.frameRatios ?? []) : video.ratios;
  if (
    !mode ||
    !video.modes.includes(mode) ||
    (!prompt && (!video.optionalReferencePrompt || mode === "text-to-video")) ||
    (draft !== undefined &&
      (!video.draft || (draft && (resolution ?? video.defaultResolution) !== "480p"))) ||
    (thinking !== undefined && !video.thinking) ||
    (multiShots !== undefined && !video.multiShots) ||
    (promptExpansion !== undefined && !video.promptExpansion) ||
    (watermark !== undefined && !video.watermark) ||
    (input.returnLastFrame !== undefined && !video.returnLastFrame) ||
    (input.taskType !== undefined && (!refs || !video.taskTypes?.includes(input.taskType))) ||
    (speed !== undefined && (!refs || !video.speeds?.includes(speed))) ||
    (!multi &&
      (mode !== ["text-to-video", "image-to-video", "first-last-frame"][images] ||
        videos ||
        (audios && (video.model !== "wan2.6-video" || audios > 1)))) ||
    (multi &&
      (!references.length ||
        images > (video.maxReferenceImages ?? 0) ||
        videos > (video.maxReferenceVideos ?? 0) ||
        audios > (video.maxReferenceAudios ?? 0))) ||
    ((edit || extend) && !videos) ||
    (extend && ["veo-3.1-fast", "muse-video-2"].includes(video.model) && videos !== 1) ||
    (refs && video.model === "wan2.6-video" && (!videos || audios)) ||
    (refs && video.model === "veo-3.1" && input.negativePrompt !== undefined) ||
    (ratio &&
      (!ratios.includes(ratio) ||
        (!input.model && !multi && images > 0) ||
        ((edit || extend) && video.model.startsWith("seedance-") && ratio !== "adaptive"))) ||
    (duration !== undefined &&
      (duration === "auto" ? !video.auto : autoOnly || !durationList.includes(duration))) ||
    (resolution &&
      (!video.resolutions.includes(resolution) ||
        (extend && video.extendSeconds && resolution !== "720p"))) ||
    (audio !== undefined && !video.audio)
  )
    throw invalid("当前视频模型不支持此参考素材、模式、比例、时长或分辨率。");
  return {
    ...(prompt && { prompt }),
    mode,
    ...extras(input, video),
    ...(resolution && { resolution }),
    ...(ratio && { aspect_ratio: ratio }),
    ...(duration && { duration }),
    ...(audio !== undefined && { generate_audio: audio }),
    ...(format && { output_format: format }),
    ...(draft === true && { draft: true }),
    ...(thinking !== undefined && { enable_thinking: thinking }),
    ...(multiShots !== undefined && { multi_shots: multiShots }),
    ...(watermark !== undefined && { watermark }),
    ...(input.returnLastFrame !== undefined && { return_last_frame: input.returnLastFrame }),
    ...(input.taskType !== undefined && { task_type: input.taskType }),
    ...(promptExpansion !== undefined && { enable_prompt_expansion: promptExpansion }),
    ...(speed && { speed }),
  };
}
