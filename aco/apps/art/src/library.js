import { validVector } from "../public/referenceData.js";
import { randomUUID } from "node:crypto";
import { ProjectedStore } from "@t3tools/pac-app-sdk";
import { isAsset, isId, problem, requireValue } from "./projects.js";
import {
  accepts,
  categories,
  categoryOf,
  isAttachment,
  isKitLink,
  maxFiles,
  maxSections,
  sectionNames,
} from "../public/kitData.js";

function kitData(kit) {
  requireValue(
    kit && typeof kit.category === "string" && Object.hasOwn(categories, kit.category),
    "素材分类无效。",
  );
  requireValue(Array.isArray(kit.sections) && kit.sections.length <= maxSections, "每套素材最多 12 个分组。");
  let count = 0;
  const sections = kit.sections.map((group) => {
    requireValue(
      group && typeof group.type === "string" && Object.hasOwn(sectionNames, group.type),
      "分组类型无效。",
    );
    const { type, title, items } = group;
    requireValue(typeof title === "string" && title.trim() && title.length <= 48, "分组名称需在 48 字以内。");
    requireValue(Array.isArray(items));
    count += items.length;
    requireValue(count <= maxFiles, "每套素材最多 40 项。");
    requireValue((type !== "color" && type !== "logo") || items.length === 0);
    const entries = items.map((entry) => {
      requireValue(
        entry && typeof entry.name === "string" && entry.name.trim() && entry.name.length <= 120,
        "素材名称需在 120 字以内。",
      );
      const { url, asset, vector } = entry;
      if (vector !== undefined) requireValue(validVector(vector, asset), "请检查矢量素材。");
      const name = entry.name.trim();
      if (type === "font") {
        requireValue(asset === undefined && url === undefined);
        return { name };
      }
      if (url !== undefined) {
        requireValue(type === "reference" && asset === undefined && isKitLink(url), "请使用有效的网页链接。");
        return { name, url };
      }
      requireValue((isAsset(asset) || isAttachment(asset)) && accepts(type, asset), "素材与分组不匹配。");
      return { name, asset, ...(vector && { vector }) };
    });
    return { type, title: title.trim(), items: entries };
  });
  for (const key of ["logo", "color"]) {
    requireValue(sections.filter((s) => s.type === key).length <= 1, "标志和配色只能各有一组。");
  }
  return { category: kit.category, sections };
}

function record(data) {
  const { type, title, prompt, kind = "chat", palette = [], logo, logoVector, kit } = data;
  requireValue(type === "brand" || type === "skill");
  requireValue(kit === undefined || type === "brand");
  const details = kit === undefined ? undefined : kitData(kit);
  requireValue(typeof title === "string" && title.trim() && title.length <= 70, "名称需在 70 字以内。");
  requireValue(
    typeof prompt === "string" && (details || prompt.trim()) && prompt.length <= 3500,
    "请输入 3500 字以内的创作要求。",
  );
  requireValue(["chat", "image", "video"].includes(kind));
  if (type === "brand") {
    requireValue(
      Array.isArray(palette) &&
        palette.length <= 6 &&
        palette.every((c) => typeof c === "string" && /^#[\da-f]{6}$/i.test(c)),
      "请检查品牌颜色。",
    );
    if (logoVector !== undefined) requireValue(validVector(logoVector, logo), "请检查矢量标志。");
    if (logo !== undefined) requireValue(isAsset(logo) && !/\.(mp4|webm|mov)$/.test(logo));
  }
  return {
    type,
    title: title.trim(),
    prompt: prompt.trim(),
    ...(type === "skill"
      ? { kind }
      : {
          palette,
          ...(logo && { logo }),
          ...(logoVector && { logoVector }),
          ...(details && { kit: details }),
        }),
  };
}

export async function libraryAt(dir, hub) {
  const store = await new ProjectedStore(dir, ({ updatedBy: _author, ...card }) => card).init();
  const notify = (id) => hub.publish("all", "library", { id });
  return {
    list: async () => (await store.listProjected()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    async save(id, data, visitor) {
      requireValue(data && typeof data === "object" && !Array.isArray(data));
      const key = id ?? randomUUID();
      const version = id ? data.version : 0;
      requireValue(isId(key) && Number.isInteger(version) && (!id || version > 0));
      const item = record(data);
      const saved = await store.write(
        key,
        version,
        (existing) => {
          if (existing && existing.type !== item.type) throw problem(400, "资料类型不能更换。");
          // Older editors only send the original brand fields.
          if (existing?.type === "brand") {
            if (existing.kit && !item.kit) item.kit = existing.kit;
            if (existing.logoVector && item.logo === existing.logo && !item.logoVector)
              item.logoVector = existing.logoVector;
            requireValue(categoryOf(item) === categoryOf(existing), "素材分类不能更换。");
          }
          return { id: key, ...item };
        },
        { updatedBy: visitor },
      );
      notify(key);
      return saved;
    },
    async remove(id, version) {
      requireValue(isId(id) && Number.isSafeInteger(version) && version > 0);
      await store.remove(id, version);
      notify(id);
    },
  };
}
