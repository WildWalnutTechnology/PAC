import type { ArtImageModel, ArtVideoModel } from "@t3tools/pac-contracts";
import { isRecord } from "../util.ts";
import { describeImage } from "./images.ts";

export const artModelId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9.-]{1,100}$/.test(value);

const enabled = (row: Record<string, unknown>) =>
  row.available === undefined || row.available === true;
const count = (n: unknown, max = 50) =>
  typeof n === "number" && Number.isInteger(n) && n > 0 ? Math.min(n, max) : 0;
const validTime = (d: unknown): d is number =>
  typeof d === "number" && Number.isInteger(d) && d > 0 && d <= 45;
const values = (source: unknown, allowed: string[]) =>
  Array.isArray(source) ? allowed.filter((v) => source.includes(v)) : [];
const rates = (source: unknown, keys = /^(?:\d{3,4}p|4k)$/) =>
  Object.fromEntries(
    Object.entries(isRecord(source) ? source : {}).filter(
      (entry): entry is [string, number] =>
        keys.test(entry[0]) &&
        typeof entry[1] === "number" &&
        Number.isFinite(entry[1]) &&
        entry[1] > 0,
    ),
  );
const formats = ["jpeg", "png", "webp"];
const videoModes = [
  "text-to-video",
  "image-to-video",
  "first-last-frame",
  "reference-to-video",
  "video-to-video",
  "video-extend",
  "draft-to-video",
];
const imageModes = ["text-to-image", "image-to-image", "upscale"];

// Return public controls only. Never forward supplier routes or an arbitrary
// model row to the app. Old hosts can keep consuming just router and video.
export function artImage(row: Record<string, unknown>): ArtImageModel | undefined {
  const image = describeImage(row);
  if (!image || !enabled(row)) return;
  const { id } = image;
  const spec = isRecord(row.specs) ? row.specs : {};
  const modes = values(spec.modes ?? ["text-to-image"], imageModes);
  const sizes = values(spec.sizes, [
    "square_hd",
    "square",
    "portrait_4_3",
    "portrait_16_9",
    "landscape_4_3",
    "landscape_16_9",
  ]);
  const qualities = values(spec.qualities, ["low", "medium", "high", "auto"]);
  const prices = rates(image.prices, /^\d+(?:\.\d+)?K$/i);
  const defaultResolution =
    image.defaultResolution && Object.hasOwn(prices, image.defaultResolution)
      ? image.defaultResolution
      : (Object.keys(prices)[0] ?? null);
  const controls = /^(wan2\.7-image|qwen-image-2\.1-)/.test(id);
  const gpt = id.startsWith("gpt-image-");
  const jpeg = /^(gemini-(?:2\.5|3-pro|3\.1)|seedream-5\.)/.test(id);
  const hasBackground = gpt || id === "seedream-5.5" || id === "gemini-nano-banana-3";
  return {
    ...image,
    modes,
    prices,
    defaultResolution,
    maxReferences: modes.includes("image-to-image") ? count(spec.maxReferenceImages, 16) : 0,
    ...(sizes.length && { sizes }),
    ...(gpt && { mask: true, markup: true }),
    ...(id === "gemini-nano-banana-3" && { mask: true }),
    ...(id === "gemini-3.1-flash-image" && { thinkingLevels: ["minimal", "high"] }),
    ...(qualities.length && {
      qualities,
      imageHolds: rates(spec.imageHolds, /^(lowInput|lowOutput|input|output)$/),
    }),
    ...(typeof spec.editPerImage === "number" &&
      spec.editPerImage > 0 &&
      typeof spec.editFromFirst === "boolean" && {
        editPerImage: spec.editPerImage,
        editFromFirst: spec.editFromFirst,
      }),
    ...(typeof spec.upscaleHold === "number" &&
      spec.upscaleHold > 0 && { upscaleHold: spec.upscaleHold }),
    ...(typeof spec.maskHold === "number" && spec.maskHold > 0 && { maskHold: spec.maskHold }),
    ...(gpt || sizes.length ? { formats } : jpeg ? { formats: ["jpeg", "png"] } : {}),
    ...(hasBackground && { backgrounds: ["auto", "transparent", "opaque"] }),
    ...(controls && { negativePrompt: true, promptExpansion: true }),
    ...((controls || id === "seedream-4.0") && { seed: true }),
  };
}

export function artVideo(row: Record<string, unknown>): ArtVideoModel | undefined {
  if (row.kind !== "video" || !artModelId(row.id) || !enabled(row)) return;
  const model = row.id;
  const s = isRecord(row.specs) ? row.specs : {};
  const modes = values(s.modes ?? ["text-to-video"], videoModes);
  if (!modes.length) return;
  const usdPerSecond = rates(row.usdPerSecond);
  const durations = Array.isArray(s.durations) ? s.durations.filter(validTime) : [];
  const resolutions = Object.keys(usdPerSecond);
  const audioRates = rates(s.audioRates);
  const audio =
    !!Object.keys(audioRates).length || /^(seedance-|happywan|wan3\.0-video)/.test(model);
  const negativePrompt = model.startsWith("veo-") || model === "wan2.6-video";
  const ratios = Array.isArray(s.ratios)
    ? s.ratios.filter(
        (v): v is string => typeof v === "string" && /^(?:\d{1,2}:\d{1,2}|adaptive)$/.test(v),
      )
    : [];
  const frameRatios =
    model.startsWith("veo-") || model === "muse-video-2"
      ? ["adaptive", ...ratios.filter((r) => r !== "adaptive")]
      : model.startsWith("happywan") || model === "wan3.0-video"
        ? ratios
        : [];
  return {
    model,
    modes,
    durations,
    resolutions,
    usdPerSecond,
    ratios,
    ...(frameRatios.length && { frameRatios }),
    ...(["wan3.0-video", "seedance-2.5", "seedance-2.5-flash"].includes(model) && {
      optionalReferencePrompt: true,
    }),
    ...(typeof s.defaultResolution === "string" &&
      resolutions.includes(s.defaultResolution) && { defaultResolution: s.defaultResolution }),
    ...(validTime(s.defaultDuration) &&
      durations.includes(s.defaultDuration) && { defaultDuration: s.defaultDuration }),
    upTo: s.tokens !== undefined,
    ...(s.auto === true && { auto: true }),
    ...(audio && { audio: true, audioDefault: /^(happywan|wan3\.0-video)/.test(model) }),
    ...(Object.keys(audioRates).length && { audioRates }),
    ...(validTime(s.refSeconds) && { refSeconds: s.refSeconds }),
    ...(validTime(s.extendSeconds) && { extendSeconds: s.extendSeconds }),
    ...(Array.isArray(s.refDurations) && { refDurations: s.refDurations.filter(validTime) }),
    ...(validTime(s.inputVideoCap) && { inputVideoCap: s.inputVideoCap }),
    ...(s.videoInputHolds && isRecord(s.videoInputHolds)
      ? { videoInputHolds: rates(s.videoInputHolds), videoOutputRates: rates(s.videoOutputRates) }
      : {}),
    maxReferenceImages: count(s.maxReferenceImages),
    maxReferenceVideos: count(s.maxReferenceVideos, 10),
    maxReferenceAudios: count(s.maxReferenceAudios, 10),
    ...(negativePrompt && { negativePrompt: true }),
    ...(model === "seedance-2.5" &&
      modes.includes("draft-to-video") &&
      resolutions.includes("480p") && { draft: true }),
    ...(model === "wan2.6-video" && {
      promptExpansion: true,
      multiShots: true,
      speeds: ["default", "flash"],
    }),
    ...(model === "wan3.0-video" && { thinking: true }),
    ...(/^(seedance-|happywan)/.test(model) && { formats: ["mp4", "mov"] }),
    ...(/^(seedance-|happywan)/.test(model) &&
      modes.includes("reference-to-video") && { taskTypes: ["auto", "reference"] }),
    ...(model.startsWith("happywan") && { watermark: true, returnLastFrame: true }),
    ...((negativePrompt || model === "wan3.0-video") && { seed: true }),
  };
}
