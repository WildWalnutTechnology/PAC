// These stable ids are already present in saved Open Design projects.
const defaults = { image: "gpt-image-2.6-flare", video: "happywan" };
const aliases = { image: "pac-router", video: "pac-router-video" };
const sizes = new Map([
  ["1:1", "1024x1024"],
  ["16:9", "1344x768"],
  ["9:16", "768x1344"],
  ["4:3", "1152x864"],
  ["3:4", "864x1152"],
]);
const supported = {
  image: ["text-to-image", "image-to-image", "upscale"],
  video: [
    "text-to-video",
    "image-to-video",
    "reference-to-video",
    "first-last-frame",
    "video-to-video",
    "video-extend",
    "draft-to-video",
  ],
};
const sizeModel = (id) => /^gpt-image-2\.6-(flare|sunburst)$/.test(id);

function describe(row) {
  const { id, kind, specs = {} } = row;
  const video = kind === "video";
  const primary = id === defaults[kind];
  const modes = supported[kind].filter(
    (m) =>
      (!specs.modes || specs.modes.includes(m)) &&
      (m !== "draft-to-video" || (id === "seedance-2.5" && specs.modes?.includes(m))) &&
      (!["video-to-video", "video-extend"].includes(m) || specs.maxReferenceVideos) &&
      (m !== "reference-to-video" ||
        specs.maxReferenceImages ||
        specs.maxReferenceVideos ||
        specs.maxReferenceAudios),
  );
  if (!modes.length) return;
  const resolutions = Object.keys((video ? row.usdPerSecond : specs.prices) ?? {}).filter((r) =>
    /^\d+(?:\.\d+)?[pKk]$/.test(r),
  );
  const durations = video
    ? (specs.durations ?? [3, 5, 8, 10, 15, 30]).filter(
        (v) => Number.isInteger(v) && v > 0 && v <= 45,
      )
    : [];
  const ratios = sizeModel(id)
    ? [...sizes.keys()]
    : (specs.ratios ?? [...sizes.keys()]).filter((ratio) =>
        /^(?:\d{1,2}:\d{1,2}|adaptive)$/.test(ratio),
      );
  const limit = Math.min(
    video ? 50 : 16,
    specs.maxReferenceImages ?? (video ? 0 : primary ? 16 : 1),
  );
  const videoLimit = video ? Math.min(10, specs.maxReferenceVideos ?? 0) : 0;
  const audioLimit = video ? Math.min(10, specs.maxReferenceAudios ?? 0) : 0;
  const sound = video && !["muse-video-2", "wan2.6-video"].includes(id);
  const hint = video ? resolutions.join(" / ") : "PAC Router";
  return {
    id: primary ? aliases[kind] : "pac-router/" + id,
    provider: "pac-router",
    label: primary
      ? video
        ? "PAC Router · HappyWan"
        : "PAC Router · GPT Image 2.6 Flare"
      : "PAC Router · " + id,
    hint: hint || "PAC Router",
    caps: modes
      .filter((mode) => /^(text|image)-to-/.test(mode))
      .map((mode) => mode[0] + "2" + kind[0]),
    pac: {
      id,
      modes,
      resolutions,
      durations,
      ratios,
      limit,
      videoLimit,
      audioLimit,
      sound,
      draft: modes.includes("draft-to-video"),
    },
  };
}

// Never copy arbitrary provider metadata into the client bundle or the
// command channel. A paused model disappears without changing its saved id.
export function designModels(data) {
  const catalog = { image: [], video: [] };
  for (const row of data) {
    if (
      !row ||
      (row.kind !== "image" && row.kind !== "video") ||
      row.available === false ||
      typeof row.id !== "string" ||
      !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(row.id)
    )
      continue;
    const model = describe(row);
    const list = catalog[row.kind];
    if (!model || list.some((item) => item.id === model.id)) continue;
    if (model.id === aliases[row.kind]) list.unshift(model);
    else list.push(model);
  }
  for (const models of Object.values(catalog)) {
    if (models.length) models[0].default = true;
  }
  return catalog;
}

// The browser and the daemon must agree on endpoint-specific fixed values.
// This function is also embedded verbatim in the pinned client bundle.
export function mediaProfile(model, mode, imageCount = 0, videoCount = 0, audioCount = 0) {
  const { id, modes, durations, resolutions } = model;
  const inferred =
    mode ||
    (videoCount
      ? modes.includes("video-to-video")
        ? "video-to-video"
        : modes.includes("video-extend")
          ? "video-extend"
          : "reference-to-video"
      : audioCount && id !== "wan2.6-video"
        ? "reference-to-video"
        : !imageCount
          ? "text-to-video"
          : imageCount === 1
            ? "image-to-video"
            : modes.includes("reference-to-video")
              ? "reference-to-video"
              : "first-last-frame");
  if (inferred === "draft-to-video")
    return {
      inferred,
      times: [],
      sizes: resolutions.filter((size) => size === "1080p" || size === "4k"),
      derivedTime: true,
      derivedAspect: true,
      fixedExtend: false,
    };
  const fixedExtend = inferred === "video-extend" && id === "veo-3.1-fast";
  const ref = inferred === "reference-to-video";
  const times = fixedExtend
    ? [7]
    : ref && id === "veo-3.1"
      ? [8]
      : ref && id === "wan2.6-video"
        ? durations.filter((n) => n <= 10)
        : durations;
  const sizes = fixedExtend
    ? ["720p"]
    : resolutions.filter((s) => mode !== "upscale" || s !== "1K");
  const seed = id.startsWith("seedance-");
  const derivedTime = seed && inferred === "video-to-video";
  const derivedAspect =
    (seed &&
      ["image-to-video", "first-last-frame", "video-to-video", "video-extend"].includes(
        inferred,
      )) ||
    (id === "wan2.6-video" && inferred === "image-to-video");
  return { inferred, times, sizes, derivedTime, derivedAspect, fixedExtend };
}

export function mediaPayload(input, catalog, images, videos = [], audios = []) {
  const video = input.op === "video";
  const kind = video ? "video" : "image";
  const selected = input.model ?? aliases[kind];
  const model = catalog[kind].find((entry) => entry.id === selected)?.pac;
  if (!model) throw Error("PAC Router media model unavailable");
  const { id, modes, ratios, limit } = model;
  const { prompt, aspect = video ? "16:9" : "1:1" } = input;
  if (
    typeof prompt !== "string" ||
    prompt.trim().length < 2 ||
    prompt.length > 4000 ||
    !ratios.includes(aspect)
  )
    throw Error("Invalid media prompt or aspect");
  const count = images.length;
  const {
    inferred,
    times,
    sizes: allowedSizes,
    derivedAspect,
    derivedTime,
    fixedExtend,
  } = mediaProfile(model, input.mode, count, videos.length, audios.length);
  const mode = input.mode || (video ? inferred : count ? "image-to-image" : "text-to-image");
  if (mode === "draft-to-video") {
    // The Router owns draft metadata and checks the account and expiry.
    // Never substitute a new generation for a missing or expired draft.
    const resolution = input.resolution || "1080p";
    if (
      !model.draft ||
      typeof input.draftId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,160}$/.test(input.draftId) ||
      !allowedSizes.includes(resolution) ||
      count ||
      videos.length ||
      audios.length ||
      input.audio !== undefined ||
      input.draft !== undefined
    )
      throw Error("Invalid Seedance draft or final resolution");
    return { model: id, mode, draft_task_id: input.draftId, resolution };
  }
  if (
    input.draftId !== undefined ||
    (input.draft !== undefined &&
      (!model.draft ||
        typeof input.draft !== "boolean" ||
        (input.draft && input.resolution !== "480p")))
  )
    throw Error("Seedance drafts require 480p");
  const edit = mode === "video-to-video" || mode === "video-extend";
  const reference = mode === "reference-to-video";
  const wanAudio = id === "wan2.6-video" && (mode === "text-to-video" || mode === "image-to-video");
  if (
    !modes.includes(mode) ||
    (mode.startsWith("text-") && count !== 0) ||
    (mode === "image-to-video" && count !== 1) ||
    (mode === "first-last-frame" && count !== 2) ||
    (mode === "upscale" && count !== 1) ||
    (mode === "image-to-image" && (!count || count > limit)) ||
    ((edit || reference) && count > limit) ||
    (videos.length && !edit && !reference) ||
    (audios.length && !edit && !reference && !wanAudio) ||
    (edit && !videos.length) ||
    (reference && !count && !videos.length && !audios.length) ||
    (reference && id === "wan2.6-video" && (!videos.length || audios.length)) ||
    (mode === "video-extend" && id === "muse-video-2" && videos.length !== 1) ||
    videos.length > model.videoLimit ||
    audios.length > model.audioLimit ||
    (input.audio !== undefined && (!model.sound || typeof input.audio !== "boolean"))
  )
    throw Error("Unsupported PAC Router media inputs");
  const resolution =
    input.resolution ||
    (allowedSizes.find((r) => r === (video ? "720p" : "1K")) ?? allowedSizes[0]);
  if (resolution && !allowedSizes.includes(resolution)) throw Error("Invalid media resolution");
  if (!video) {
    if (mode === "upscale") {
      if (!["2K", "4K", "8K"].includes(resolution)) throw Error("Invalid upscale resolution");
      return { model: id, mode, resolution, reference_image_urls: images };
    }
    return {
      model: id,
      prompt,
      ...(sizeModel(id)
        ? { size: sizes.get(aspect), output_format: "png" }
        : { aspect_ratio: aspect, ...(resolution && { resolution }) }),
      ...(count && { mode, reference_image_urls: images }),
    };
  }
  const duration = input.length ?? (times.includes(5) ? 5 : times[0]);
  if (!derivedTime && !times.includes(duration)) throw Error("Invalid video duration");
  const frames = mode === "first-last-frame" || mode === "image-to-video";
  const fixedLength = (reference && id === "veo-3.1") || fixedExtend;
  return {
    model: id,
    mode,
    prompt,
    ...(resolution && { resolution }),
    ...(!derivedAspect && { aspect_ratio: aspect }),
    ...(!fixedLength && !derivedTime && { duration }),
    ...(input.audio !== undefined && { audio: input.audio }),
    ...(input.draft && { draft: true }),
    ...(frames && { first_frame_url: images[0] }),
    ...(mode === "first-last-frame" && { last_frame_url: images[1] }),
    ...((edit || reference) && count && { reference_image_urls: images }),
    ...(videos.length && { reference_video_urls: videos }),
    ...(audios.length && { reference_audio_urls: audios }),
  };
}
