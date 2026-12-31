import { mediaId, mediaModels, requestedModel, videoMode } from "./mediaModels.js";

export const cameraMoves = [
  "环绕主体运镜",
  "固定镜头",
  "手持镜头",
  "拉远缩放",
  "推进",
  "跟随拍摄",
  "向右摇摄",
  "向左摇摄",
  "向上摇摄",
  "向下摇摄",
  "环绕拍摄",
];
export function withCamera(d, text) {
  if (d.kind !== "video" || d.draftJob || !cameraMoves.includes(d.cameraMove)) return text;
  const prompt = "镜头运动采用" + d.cameraMove + "。\n" + text;
  if (prompt.length > 4000) throw Error("加入运镜后超过 4000 字，请缩短描述。");
  return prompt;
}

const switches = [
  "audio",
  "promptExpansion",
  "draft",
  "thinking",
  "multiShots",
  "watermark",
  "returnLastFrame",
];
const enums = {
  cameraMove: cameraMoves,
  tool: ["codex", "antigravity", "router"],
  quality: ["auto", "low", "medium", "high"],
  background: ["auto", "opaque", "transparent"],
  format: ["jpeg", "png", "webp", "mp4", "mov"],
  maskStyle: ["mask", "markup", "none"],
  speed: ["default", "flash"],
  taskType: ["auto", "reference"],
  thinkingLevel: ["minimal", "medium", "high"],
};
const sizes = [
  "auto",
  "square_hd",
  "square",
  "portrait_4_3",
  "portrait_16_9",
  "landscape_4_3",
  "landscape_16_9",
];
function valid(field, value) {
  if (switches.includes(field)) return typeof value === "boolean";
  if (Object.hasOwn(enums, field)) return enums[field].includes(value);
  if (field === "seed") return Number.isInteger(value) && value >= 0 && value <= 2147483647;
  if (field === "negativePrompt") return typeof value === "string" && value.length <= 2000;
  if (field === "resolution")
    return typeof value === "string" && /^(?:\d+(?:\.\d+)?K|\d{3,4}p|4k)$/.test(value) && value.length <= 10;
  if (field === "size")
    return typeof value === "string" && (sizes.includes(value) || /^\d{1,5}x\d{1,5}$/.test(value));
  if (field === "duration") return value === "auto" || (Number.isInteger(value) && value >= 1 && value <= 45);
  return false;
}
export function validGenerationSettings(settings) {
  return (
    settings !== null &&
    typeof settings === "object" &&
    !Array.isArray(settings) &&
    Object.entries(settings).every(([field, value]) => valid(field, value))
  );
}

// Only public, reusable values go into a shared document. In particular keep
// transport references, masks, upstream receipts and the revision out of it.
export function generationSettings(data) {
  return Object.fromEntries(Object.entries(data).filter(([field, value]) => valid(field, value)));
}
export function generationInfo(d, data, quote) {
  return {
    ...(data.model && { mediaModel: data.model }),
    ...(data.mode && { mediaMode: data.mode }),
    ...(data.ratio && { ratio: data.ratio }),
    settings: generationSettings({
      ...data,
      maskStyle: d.maskStyle,
      cameraMove: d.kind === "video" ? d.cameraMove : undefined,
    }),
    ...(d.skipProjectBrand && { skipProjectBrand: true }),
    ...(quote && { quote: { label: quote.label, specs: quote.specs } }),
  };
}
export function reuseMedia(m, caps) {
  const j = m.job;
  const fields = generationSettings(j.settings ?? {});
  const previous = mediaModels(caps, j.kind).some((row) => mediaId(row) === m.agent) ? m.agent : undefined;
  const model = j.mediaModel ?? previous;
  return {
    kind: j.kind,
    prompt: j.prompt,
    refs: [...(m.refs ?? [])],
    ...fields,
    ...(fields.duration !== undefined && { duration: String(fields.duration) }),
    ...(j.ratio && { ratio: j.ratio }),
    ...(j.output && { output: j.output }),
    ...(j.patch && { patch: j.patch }),
    ...(j.skipProjectBrand && { skipProjectBrand: true }),
    ...(model ? { mediaModel: model } : fields.tool ? { mediaModel: "" } : {}),
    ...(j.mediaMode === "reference-to-video" && { frameInput: "references" }),
    ...(["upscale", "video-to-video", "video-extend"].includes(j.mediaMode) && {
      mediaMode: j.mediaMode,
    }),
  };
}
export function pinnedDraft(d, caps) {
  const chosen = requestedModel(d, caps);
  return chosen === undefined ? d : { ...d, mediaModel: chosen };
}
export function generationMode(m) {
  if (m.job.mediaMode) return m.job.mediaMode;
  if (m.job.kind === "image")
    return m.job.patch ? "masked-editing" : m.refs?.length ? "image-to-image" : "text-to-image";
  return videoMode({ refs: m.refs ?? [] }, { modes: ["first-last-frame"] });
}

export function validPins(pins) {
  return (
    pins &&
    typeof pins === "object" &&
    !Array.isArray(pins) &&
    Object.entries(pins).every(
      ([kind, id]) =>
        ["image", "video"].includes(kind) && typeof id === "string" && /^[a-z0-9.-]{1,100}$/.test(id),
    )
  );
}
