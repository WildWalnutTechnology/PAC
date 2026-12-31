import { createHash, randomUUID } from "node:crypto";
import { VersionedStore, VersionConflictError } from "@t3tools/pac-app-sdk";
import { isAsset, isId, problem, requireValue } from "./projects.js";

// A publication is a separate, explicitly picked snapshot. Never serialize
// the editor document, raw prompts, project links or other pages to readers.
function author(visitor) {
  if (visitor?.kind !== "user" || !visitor.id) throw problem(403, "请先登录 PAC。", "forbidden");
  return createHash("sha256")
    .update(JSON.stringify(["art-work", visitor.id]))
    .digest("hex");
}
const missing = () => problem(404, "该作品已撤回或你没有查看权限。", "not_found");
const conflict = () => problem(409, "作品或画布内容已更新，请重新打开后再操作。", "conflict");
const pixel = (n) => Number.isInteger(n) && n >= 1 && n <= 32768;
const video = (s) => /\.(mov|webm|mp4)$/.test(s);
const accessible = (doc, owner) => doc && (owner === doc.owner || doc.visibility === "workspace");
function projectWork(doc, owner) {
  const { id, title, description, highlights, cover, remix, visibility, version, updatedAt } = doc;
  const mine = owner === doc.owner;
  return {
    id,
    title,
    description,
    highlights,
    cover,
    remix,
    visibility,
    version,
    updatedAt,
    mine,
    ...(mine && { project: doc.project, page: doc.page, sourceVersion: doc.sourceVersion }),
  };
}

export async function worksAt(dir, projects, assets) {
  const store = await new VersionedStore(dir).init();

  async function get(id, visitor) {
    if (!isId(id)) throw missing();
    const owner = author(visitor);
    const work = await store.read(id);
    if (!accessible(work, owner)) throw missing();
    const doc = await projects.read(work.project).catch(() => null);
    if (!doc || doc.archived) throw missing();
    return projectWork(work, owner);
  }

  async function list(visitor, project) {
    const owner = author(visitor);
    const available = new Set((await projects.list()).filter((p) => !p.archived).map((p) => p.id));
    return (await store.list())
      .filter(
        (w) =>
          accessible(w, owner) &&
          available.has(w.project) &&
          (!project || (w.owner === owner && w.project === project)),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((w) => projectWork(w, owner));
  }

  async function save(id, data, visitor) {
    const owner = author(visitor);
    requireValue(
      data &&
        isId(data.project) &&
        isId(data.page) &&
        (id ? isId(id) && Number.isSafeInteger(data.version) && data.version > 0 : data.version === 0),
      "作品信息无效。",
    );
    if (id && (await store.read(id))?.owner !== owner) throw missing();
    const doc = await projects.read(data.project);
    if (doc.archived || data.sourceVersion !== doc.version) throw conflict();
    requireValue(
      doc.pages.some((p) => p.id === data.page),
      "请选择现有页面。",
    );
    const { title, description, visibility, remix, highlights, cover } = data;
    requireValue(
      typeof title === "string" &&
        title.trim() &&
        title.length <= 20 &&
        typeof description === "string" &&
        description.length <= 50,
      "标题最多 20 字，描述最多 50 字。",
    );
    requireValue(
      ["private", "workspace"].includes(visibility) && typeof remix === "boolean",
      "请选择作品权限。",
    );
    requireValue(
      Array.isArray(highlights) &&
        highlights.length >= 1 &&
        highlights.length <= 12 &&
        Number.isInteger(cover) &&
        cover >= 0 &&
        cover < highlights.length,
      "请选择封面和 1 到 12 个亮点。",
    );
    const approved = [];
    for (const h of highlights) {
      requireValue(
        h && isAsset(h.asset) && pixel(h.w) && pixel(h.h) && (await assets.has(h.asset)),
        "亮点素材不可用。",
      );
      approved.push({ asset: h.asset, w: h.w, h: h.h });
    }
    const key = id || randomUUID();
    try {
      const work = await store.write(key, data.version, (prev) => {
        if (prev && (prev.owner !== owner || prev.project !== doc.id)) throw missing();
        return {
          id: key,
          owner,
          project: doc.id,
          page: data.page,
          sourceVersion: doc.version,
          title: title.trim(),
          description: description.trim(),
          visibility,
          remix,
          cover,
          highlights: approved,
        };
      });
      return projectWork(work, owner);
    } catch (error) {
      if (error instanceof VersionConflictError) throw conflict();
      throw error;
    }
  }

  async function withdraw(id, version, visitor) {
    const owner = author(visitor);
    requireValue(isId(id) && Number.isSafeInteger(version) && version > 0);
    if ((await store.read(id))?.owner !== owner) throw missing();
    try {
      await store.remove(id, version);
    } catch (error) {
      if (error instanceof VersionConflictError) throw conflict();
      throw error;
    }
  }

  async function remix(id, version, visitor) {
    const work = await get(id, visitor);
    if (!work.remix) throw problem(403, "作者没有开放二次创作。", "forbidden");
    if (work.version !== version) throw conflict();
    let x = 0;
    const nodes = work.highlights.map(({ asset, w, h }, index) => {
      const item = {
        id: randomUUID(),
        kind: video(asset) ? "video" : "image",
        x,
        y: 0,
        w,
        h,
        asset,
        name: "亮点 " + (index + 1),
      };
      x += w + 48;
      return item;
    });
    return projects.create({ title: work.title + " · 二次创作", nodes }, visitor);
  }
  return { list, get, save, withdraw, remix };
}
