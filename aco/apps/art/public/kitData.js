import { isAudio, isAudioAsset } from "./assetTypes.js";
import { modelLimit, compatibleReferences, activeMedia } from "./mediaModels.js";
// Brand records predating kits keep their existing logo and palette fields.
export const categories = {
  brand: {
    name: "品牌套件",
    title: "未命名",
    guide: "设计指南",
    hint: "描述你的品牌设计指南…",
    sections: ["logo", "color", "font", "reference"],
  },
  character: {
    name: "角色",
    title: "未命名角色",
    guide: "角色描述",
    hint: "描述角色的外貌、性格和服装…",
    sections: ["image", "audio", "video"],
  },
  product: {
    name: "产品",
    title: "未命名产品",
    guide: "产品描述",
    hint: "描述产品的外观、材质和卖点…",
    sections: ["image", "video", "reference"],
  },
  custom: {
    name: "自定义",
    title: "未命名素材",
    guide: "素材描述",
    hint: "描述这组素材的用途和风格…",
    sections: ["reference"],
  },
};
export const sectionNames = {
  logo: "Logo",
  color: "Color",
  font: "Font",
  image: "Images",
  audio: "Audio",
  video: "Video",
  reference: "Reference",
};
export const maxSections = 12;
export const maxFiles = 40;
export const categoryOf = (item) => item.kit?.category ?? "brand";
export function section(type, category) {
  const title =
    type === "image" && category === "character"
      ? "Character Images"
      : type === "image" && category === "product"
        ? "Product Images"
        : sectionNames[type];
  return { type, title, items: [] };
}
export function newKit(category) {
  const { title, sections } = categories[category];
  return {
    title,
    type: "brand",
    prompt: "",
    palette: [],
    kit: { category, sections: sections.map((type) => section(type, category)) },
  };
}
export function kitMedia(item, includeAudio = false) {
  const media = new Map();
  if (item.logo)
    media.set(item.logo, {
      asset: item.logo,
      name: item.title + " Logo",
      ...(item.logoVector && { vector: item.logoVector }),
    });
  for (const group of item.kit?.sections ?? []) {
    for (const entry of group.items) {
      if (
        (/\.(png|webp|jpg|gif|mp4|webm|mov)$/.test(entry.asset) ||
          (includeAudio && isAudioAsset(entry.asset))) &&
        !media.has(entry.asset)
      )
        media.set(entry.asset, entry);
    }
  }
  return [...media.values()];
}
export const activeBrand = (doc, draft) => (!draft.skipProjectBrand ? (doc?.projectBrand ?? null) : null);
export function projectLogo(doc, draft) {
  const logo = activeBrand(doc, draft)?.logo;
  return logo &&
    draft.kind === "image" &&
    !draft.patch &&
    draft.mediaMode !== "upscale" &&
    !draft.refs.includes(logo)
    ? logo
    : null;
}
export function referenceCount(doc, draft) {
  return draft.refs.length + (projectLogo(doc, draft) ? 1 : 0);
}
export function referenceCapacity(draft, doc, caps) {
  const { patch } = draft;
  return patch ? 0 : Math.max(0, modelLimit(draft, caps) - referenceCount(doc, draft));
}
export function canUseKitFiles(draft, doc, caps, additions) {
  const extra = [...new Set(additions.filter((id) => !draft.refs.includes(id)))];
  if (!extra.length) return true;
  const next = { ...draft, refs: [...draft.refs, ...extra] };
  return (
    !draft.patch && referenceCount(doc, next) <= modelLimit(next, caps) && compatibleReferences(next, caps)
  );
}
export function kitReferences(item, draft, doc, caps) {
  const logo = projectLogo(doc, draft);
  const includeAudio = draft.kind === "video" && !!activeMedia(draft, caps)?.maxReferenceAudios;
  return kitMedia(item, includeAudio).filter(
    (entry) => entry.asset !== logo && !draft.refs.includes(entry.asset),
  );
}
export function needsKitPicker(item, draft, doc, caps) {
  if (item?.type !== "brand") return false;
  const context = categoryOf(item) === "brand" ? null : doc;
  const extra = kitReferences(item, draft, context, caps).map((entry) => entry.asset);
  // Never include an audio file implicitly. The user must select it for this request.
  return extra.some(isAudio) || !canUseKitFiles(draft, context, caps, extra);
}
export function kitGuide(item) {
  const title = categoryOf(item) === "brand" ? "品牌" : categories[categoryOf(item)].name;
  const fonts =
    item.kit?.sections.filter((s) => s.type === "font").flatMap((s) => s.items.map((i) => i.name)) ?? [];
  return [
    title + "「" + item.title + "」",
    item.prompt,
    item.palette.length && "配色 " + item.palette.join("、"),
    fonts.length && "字体 " + fonts.join("、"),
  ]
    .filter(Boolean)
    .join("\n");
}
export const isAttachment = (id) =>
  isAudioAsset(id) || (typeof id === "string" && /^[a-f0-9]{64}\.pdf$/.test(id));
export function isKitLink(raw) {
  if (typeof raw !== "string" || raw.length > 1024 || !/^https?:\/\//i.test(raw)) return false;
  try {
    const url = new URL(raw);
    return !url.username && !url.password && !/[\s\\]/.test(raw);
  } catch {
    return false;
  }
}
// A canvas drop carries one explicit value. Keep prompts, section metadata and
// other files in the kit, including when an older brand only has a logo.
export function kitReference(item, group, index) {
  if (!group || !Number.isInteger(index) || index < 0) return null;
  if (group.type === "color") {
    const value = item.palette[index];
    return /^#[a-f\d]{6}$/i.test(value) ? { source: "asset", type: "color", title: value, value } : null;
  }
  const file =
    group.type === "logo" && index === 0
      ? { name: item.title + " Logo", asset: item.logo, vector: item.logoVector }
      : group.items[index];
  if (!file?.name) return null;
  const { asset, url, name: title } = file;
  if (group.type === "font") return { source: "asset", type: "font", title, value: title };
  if (group.type === "reference" && isKitLink(url)) return { source: "asset", type: "link", title, url };
  if (typeof asset !== "string" || !accepts(group.type, asset)) return null;
  if (isAttachment(asset))
    return { source: "asset", type: asset.endsWith(".pdf") ? "document" : "audio", title, asset };
  if (!/^[a-f0-9]{64}\.(png|jpg|webp|gif|mp4|webm|mov)$/.test(asset)) return null;
  return {
    source: "asset",
    type: /\.(mp4|webm|mov)$/.test(asset) ? "video" : "image",
    title,
    asset,
    ...(file.vector && { vector: file.vector }),
  };
}
export function accepts(type, id) {
  if (type === "reference") return true;
  if (type === "audio") return isAudio(id);
  if (type === "video") return /\.(mp4|webm|mov)$/.test(id);
  return (type === "logo" || type === "image") && /\.(png|jpg|webp|gif)$/.test(id);
}
export function availableFiles(type, files, library) {
  const names = new Map();
  for (const item of library) {
    if (item.logo && !names.has(item.logo)) names.set(item.logo, item.title + " Logo");
    for (const group of item.kit?.sections ?? []) {
      for (const file of group.items) {
        if (file.asset && !names.has(file.asset)) names.set(file.asset, file.name);
      }
    }
  }
  return files
    .filter(({ id }) => accepts(type, id))
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
    .map(({ id }) => {
      const name = names.get(id) ?? id.split(".").at(-1).toUpperCase() + " · " + id.slice(0, 6);
      return { asset: id, name };
    });
}
