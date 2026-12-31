import { activeMedia, configured, mediaId, mediaModels, kindOfRef } from "./mediaModels.js";
import { mediaChoices } from "./creative.js";

const key = "pac-art-agent-models";
export const kinds = ["image", "video"];
export function restoreAgentMedia(caps, previous) {
  let prefs;
  if (previous?.revision === caps.revision) prefs = previous.agentMedia;
  if (!prefs) {
    try {
      const value = JSON.parse(sessionStorage.getItem(key));
      if (value?.revision === caps.revision) prefs = value.choices;
    } catch {
      /* Session storage is optional. */
    }
  }
  const result = { auto: prefs?.auto !== false };
  for (const kind of kinds) {
    const available = new Set(mediaModels(caps, kind).map(mediaId));
    const ids = Array.isArray(prefs?.[kind]) ? prefs[kind] : [];
    result[kind] = [...new Set(ids.filter((id) => available.has(id)))];
  }
  return result;
}
export function saveAgentMedia(caps, choices) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ revision: caps.revision, choices }));
  } catch {
    /* Per-window fallback. */
  }
  return { ...caps, agentMedia: choices };
}
export function preferred(caps, kind) {
  const value = caps?.agentMedia;
  return !value?.auto && value?.[kind]?.length ? value[kind] : [];
}
export function routingContext(d, caps) {
  const media = {};
  for (const kind of kinds) {
    const locked = d.mediaPins?.[kind];
    const ids = preferred(caps, kind);
    if (locked) {
      if (!activeMedia({ kind, mediaModel: locked }, caps))
        throw Error("指定的媒体模型已不可用，请移除或重新指定。");
      media[kind] = { required: locked };
    } else if (ids.length) media[kind] = { preferred: ids };
  }
  if (!Object.keys(media).length) return;
  return media;
}

// A pin belongs to the specific turn. Soft preferences are evaluated before
// the user confirms a proposal. No callback is allowed to retry another model.
export function proposalRoute(item, job, caps, tool, refs) {
  const { kind } = item;
  const pinned = job?.mediaPins?.[kind];
  const ids = preferred(caps, kind);
  const hasCatalog = kind === "video" ? Array.isArray(caps?.videoModels) : Array.isArray(caps?.image?.models);
  const options = (id) => {
    const draft = { kind, refs, ...(id && { mediaModel: id }) };
    const choices = mediaChoices(kind, caps, tool, refs.length, draft);
    return { choices, ...(id && { mediaModel: id }) };
  };
  if (pinned) return { ...options(pinned), pinned: true };
  if (!hasCatalog) return options();
  const base = options();
  // An explicitly selected installed image tool is not a Router request.
  if (kind === "image" && !ids.length && !refs.length && !base.choices.model && base.choices.allowed)
    return base;
  const models = mediaModels(caps, kind);
  const available = models.map(mediaId);
  const all = [...new Set([...ids, caps.selection?.[kind], configured(caps, kind), ...available])].filter(
    (id) => available.includes(id),
  );
  const candidates = all.map(options);
  const compatible = candidates.filter((row) => row.choices.allowed);
  const fitRatio = (row) =>
    !item.ratio ||
    row.choices.ratios.includes(item.ratio) ||
    (kind === "video" && refs.length && !row.choices.ratios.length);
  const favorites = compatible.filter((row) => ids.includes(row.mediaModel));
  return (
    favorites.find(fitRatio) ??
    favorites[0] ??
    compatible.find(fitRatio) ??
    compatible[0] ??
    candidates[0] ??
    base
  );
}
export function proposalReferences(m, item, base, caps) {
  const all = [...new Set([...(base ? [base.result] : []), ...(m.refs ?? [])])];
  const images = all.filter((id) => kindOfRef(id) === "image");
  if (item.kind !== "video") return { refs: images, firstOnly: false };
  // Do not silently use a logo or unrelated photo as the last scene.
  const firstOnly = images.length > 1 && !!m.job?.recipe && !m.job?.roles?.includes("end");
  const inputs = caps?.videoModels?.some((m) => m.maxReferenceVideos) ? all : images;
  const refs = firstOnly ? inputs.filter((id) => id === images[0] || kindOfRef(id) !== "image") : inputs;
  return { refs, firstOnly };
}
