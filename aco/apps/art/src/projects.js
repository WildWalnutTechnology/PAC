import { isAudioAsset } from "../public/assetTypes.js";
import { fontIds } from "../public/fontFamilies.js";
import { validShapeStyle } from "../public/shape.js";
import {
  layerHistoryList,
  historyList,
  historyPage,
  nextHistory,
  publicProject,
  publicConflict,
} from "./canvasHistory.js";
import { validTypeFace } from "../public/typeFace.js";
import { referenceList, validVector } from "../public/referenceData.js";
import { validGenerationSettings, validPins } from "../public/generationData.js";
import { validOutput } from "../public/output.js";
import { randomUUID } from "node:crypto";
import { ProjectedStore } from "@t3tools/pac-app-sdk";
import {
  MAX_COMMENTS,
  MAX_PAGES,
  MAX_POSTS,
  POST_LENGTH,
  initPages,
  pendingJob,
} from "../public/pageData.js";

export function problem(status, message, code = "invalid_argument") {
  return Object.assign(new Error(message), { status, code });
}
export function requireValue(valid, message = "请检查项目内容。") {
  if (!valid) throw problem(400, message);
}
export const isId = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
export const isAsset = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}\.(png|webp|jpg|gif|mp4|webm|mov)$/.test(value);
const short = (value, length) => typeof value === "string" && value.length <= length;
const finite = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const color = (value) => typeof value === "string" && /^#[a-f0-9]{6}$/i.test(value);
const kinds = ["text", "rect", "ellipse", "image", "video", "path", "frame", "line"];
const unique = (rows) => new Set(rows.map((row) => row.id)).size === rows.length;

function validateNode(n) {
  requireValue(n && isId(n.id) && kinds.includes(n.kind), "图层的名称或类型无效。");
  requireValue(
    finite(n.x, -1e6, 1e6) && finite(n.y, -1e6, 1e6) && finite(n.w, 1, 32768) && finite(n.h, 1, 32768),
    "图层尺寸或位置无效。",
  );
  if (n.kind === "image" || n.kind === "video")
    requireValue(
      isAsset(n.asset) && /\.(webm|mp4|mov)$/.test(n.asset) === (n.kind === "video"),
      "素材类型不匹配。",
    );
  if (n.vector !== undefined)
    requireValue(n.kind === "image" && validVector(n.vector, n.asset), "请检查矢量图层。");
  if (n.autoWidth !== undefined)
    requireValue(n.kind === "text" && typeof n.autoWidth === "boolean", "请检查文本框宽度。");
  if (n.typeFace !== undefined)
    requireValue(n.kind === "text" && validTypeFace(n.typeFace), "请检查文字的字体。");
  if (n.kind === "text") requireValue(short(n.text, 8000), "文字不能超过 8000 字。");
  if (n.kind === "path")
    requireValue(
      Array.isArray(n.points) &&
        n.points.length >= 2 &&
        n.points.length <= 8192 &&
        n.points.every((p) => Array.isArray(p) && p.length === 2 && p.every((v) => finite(v, 0, 1))),
      "笔画无效。",
    );
  if (n.crop)
    requireValue(
      n.kind === "image" &&
        Array.isArray(n.crop) &&
        n.crop.length === 4 &&
        n.crop.every((v) => finite(v, 0, 1)) &&
        n.crop[2] > 0 &&
        n.crop[3] > 0 &&
        n.crop[0] + n.crop[2] <= 1.000001 &&
        n.crop[1] + n.crop[3] <= 1.000001,
      "裁切区域无效。",
    );
  requireValue(
    (n.name === undefined || short(n.name, 160)) &&
      (n.group === undefined || isId(n.group)) &&
      (n.boardOf === undefined || isId(n.boardOf)) &&
      (n.prototypeOf === undefined || isId(n.prototypeOf)) &&
      (n.reportOf === undefined || isId(n.reportOf)) &&
      (n.prototypePage === undefined ||
        (Number.isInteger(n.prototypePage) && n.prototypePage >= 1 && n.prototypePage <= 16)) &&
      validShapeStyle(n) &&
      (n.color === undefined || color(n.color)) &&
      (n.fill === undefined || color(n.fill)) &&
      (n.fontSize === undefined || finite(n.fontSize, 4, 1600)) &&
      (n.stroke === undefined || finite(n.stroke, 0, 150)) &&
      (n.radius === undefined || finite(n.radius, 0, 16384)) &&
      (n.angle === undefined || finite(n.angle, -360, 360)) &&
      (n.opacity === undefined || finite(n.opacity, 0, 1)) &&
      (n.font === undefined || fontIds.includes(n.font)) &&
      (n.align === undefined || ["left", "center", "right"].includes(n.align)) &&
      (n.prompt === undefined || short(n.prompt, 4000)),
    "图层样式无效。",
  );
  for (const key of ["bold", "italic", "locked", "hidden", "flipX", "flipY"]) {
    if (n[key] !== undefined) requireValue(typeof n[key] === "boolean");
  }
}

function validateMessage(m) {
  requireValue(m && isId(m.id) && ["user", "assistant"].includes(m.role) && short(m.text, 16000));
  if (m.pageId !== undefined) requireValue(isId(m.pageId));
  if (m.job?.mediaPins !== undefined)
    requireValue(m.job.kind === "chat" && validPins(m.job.mediaPins), "指定模型无效。");
  if (m.job?.mediaModel !== undefined)
    requireValue(
      ["image", "video"].includes(m.job.kind) &&
        typeof m.job.mediaModel === "string" &&
        /^[a-z0-9.-]{1,100}$/.test(m.job.mediaModel),
    );
  if (m.job?.mediaMode !== undefined)
    requireValue(
      [
        "upscale",
        "reference-to-video",
        "video-to-video",
        "video-extend",
        "draft-to-video",
        "first-last-frame",
        "image-to-video",
        "text-to-video",
      ].includes(m.job.mediaMode),
    );
  const multi = ["reference-to-video", "video-to-video", "video-extend"].includes(m.job?.mediaMode);
  const limit =
    m.role === "user"
      ? 70
      : m.job?.kind === "video"
        ? multi
          ? 70
          : 2
        : m.job?.kind === "image"
          ? m.job.mediaModel
            ? 16
            : 3
          : 10;
  if (m.refs)
    requireValue(
      Array.isArray(m.refs) &&
        m.refs.length <= limit &&
        m.refs.every(
          (x) => isAsset(x) || ((m.role === "user" || m.job?.kind === "video") && isAudioAsset(x)),
        ),
    );
  if (m.agent) requireValue(short(m.agent, 200));
  if (m.skill !== undefined) requireValue(short(m.skill, 100));
  if (m.shared !== undefined) requireValue(m.job?.kind === "chat" && typeof m.shared === "boolean");
  if (m.job?.startedAt !== undefined) requireValue(finite(m.job.startedAt, 0, Number.MAX_SAFE_INTEGER));
  if (m.job?.endedAt !== undefined) requireValue(finite(m.job.endedAt, 0, Number.MAX_SAFE_INTEGER));
  if (m.job?.source !== undefined)
    requireValue(isId(m.job.source) && Number.isInteger(m.job.index) && m.job.index >= 0 && m.job.index < 4);
  if (m.job?.placement !== undefined) {
    const place = m.job.placement;
    requireValue(
      place &&
        ["image", "video"].includes(m.job.kind) &&
        finite(place.x, -1e6, 1e6) &&
        finite(place.y, -1e6, 1e6) &&
        finite(place.w, 1, 8192) &&
        finite(place.h, 1, 8192) &&
        Object.keys(place).length === 4,
      "生成位置无效。",
    );
  }
  if (m.job?.output !== undefined)
    requireValue(m.job.kind === "image" && !m.job.patch && validOutput(m.job.output), "输出参数无效。");
  if (m.job?.instanceId !== undefined) requireValue(m.job.kind === "chat" && short(m.job.instanceId, 256));
  if (m.job?.authoring !== undefined)
    requireValue(m.job.kind === "chat" && ["plus", "film"].includes(m.job.authoring));
  if (m.job?.deckPages !== undefined)
    requireValue(
      m.job.kind === "chat" &&
        Array.isArray(m.job.deckPages) &&
        m.job.deckPages.length <= 16 &&
        m.job.deckPages.every(isId),
    );
  if (m.job?.ratio !== undefined) requireValue(short(m.job.ratio, 10));
  if (m.job?.stage !== undefined)
    requireValue(
      m.job.kind === "chat" &&
        [
          "create",
          "directions",
          "inspiration",
          "continue",
          "validate",
          "lock",
          "handoff",
          "revise",
          "prototype",
        ].includes(m.job.stage),
    );
  if (m.job?.guide !== undefined) requireValue(m.job.kind === "chat" && short(m.job.guide, 1000));
  if (m.job?.endOnly !== undefined) requireValue(m.job.kind === "chat" && typeof m.job.endOnly === "boolean");
  if (m.job?.roles !== undefined)
    requireValue(
      m.job.kind === "chat" &&
        Array.isArray(m.job.roles) &&
        m.job.roles.length === m.refs?.length &&
        m.job.roles.every((s) => ["start", "end", "image", "video"].includes(s)),
    );
  if (m.job?.recipe !== undefined) requireValue(isId(m.job.recipe));
  if (m.job?.variant !== undefined)
    requireValue(
      m.job.kind === "chat" &&
        !!m.job.recipe &&
        Number.isInteger(m.job.variant) &&
        m.job.variant >= 0 &&
        m.job.variant < 100,
    );
  if (m.job?.originalTitle !== undefined) requireValue(short(m.job.originalTitle, 120));
  if (m.conversation !== undefined) requireValue(isId(m.conversation));
  if (m.result) requireValue(isAsset(m.result));
  if (m.original !== undefined)
    requireValue(m.job?.kind === "image" && isAsset(m.original) && /\.(webp|png|jpg|gif)$/.test(m.original));
  if (m.lastFrame !== undefined)
    requireValue(
      m.job?.kind === "video" &&
        m.job.settings?.returnLastFrame === true &&
        isAsset(m.lastFrame) &&
        /\.(webp|png|jpg|gif)$/.test(m.lastFrame),
    );
  if (m.job?.canFinalize !== undefined)
    requireValue(
      m.job.kind === "video" && m.job.settings?.draft === true && typeof m.job.canFinalize === "boolean",
    );
  if (m.job?.draftOf !== undefined)
    requireValue(m.job.kind === "video" && m.job.mediaMode === "draft-to-video" && isId(m.job.draftOf));
  if (m.job?.settings !== undefined)
    requireValue(["image", "video"].includes(m.job.kind) && validGenerationSettings(m.job.settings));
  if (m.job?.quote !== undefined)
    requireValue(
      ["image", "video"].includes(m.job.kind) &&
        m.job.quote &&
        short(m.job.quote.label, 80) &&
        short(m.job.quote.specs, 140) &&
        Object.keys(m.job.quote).length === 2,
    );
  if (m.job?.skipProjectBrand !== undefined) requireValue(typeof m.job.skipProjectBrand === "boolean");
  if (m.job) {
    const { id, kind, state, prompt, error, patch } = m.job;
    if (m.job.targets)
      requireValue(
        kind === "chat" &&
          Array.isArray(m.job.targets) &&
          m.job.targets.length <= 6 &&
          m.job.targets.every(isId),
      );
    if (patch)
      requireValue(
        kind === "image" &&
          m.refs?.length === 1 &&
          ["x", "y", "w", "h"].every((key) => finite(patch[key], 0, 1)) &&
          (patch.shape === undefined || (isAsset(patch.shape) && patch.shape.endsWith(".png"))) &&
          patch.w > 0 &&
          patch.h > 0 &&
          patch.x + patch.w <= 1.00001 &&
          patch.y + patch.h <= 1.00001,
      );
    requireValue(
      ["chat", "image", "video"].includes(kind) &&
        ["submitting", "pending", "completed", "failed", "stopped", "paused"].includes(state) &&
        (state !== "pending" || id) &&
        (!id || (typeof id === "string" && /^pac-(media|plan)-[\w-]{1,64}$/.test(id))) &&
        short(prompt, 4000) &&
        (!error || short(error, 500)),
      "生成任务无效。",
    );
  }
}

function validateCanvas(nodes, background) {
  requireValue(background === "auto" || color(background));
  requireValue(Array.isArray(nodes) && nodes.length <= 600, "每页最多 600 个图层。");
  nodes.forEach(validateNode);
  requireValue(unique(nodes), "图层编号冲突。");
}

function validateComments(comments = []) {
  requireValue(Array.isArray(comments) && comments.length <= MAX_COMMENTS, "每页最多 240 条评论。");
  for (const c of comments) {
    requireValue(c && isId(c.id) && finite(c.x, -1e6, 1e6) && finite(c.y, -1e6, 1e6));
    requireValue(
      typeof c.resolved === "boolean" &&
        Array.isArray(c.posts) &&
        c.posts.length > 0 &&
        c.posts.length <= MAX_POSTS,
    );
    for (const post of c.posts) {
      requireValue(post && isId(post.id) && short(post.text, POST_LENGTH) && post.text.trim());
      requireValue(Number.isSafeInteger(post.at) && post.at >= 0 && post.at <= 8640000000000000);
    }
    requireValue(unique(c.posts));
  }
  requireValue(unique(comments));
  return comments;
}

export function validateProject(input) {
  const { title, nodes, messages = [], archived = false, starred = false, background = "auto" } = input;
  requireValue(short(title, 120) && title.trim(), "请输入 1 到 120 字的项目名称。");
  requireValue(typeof archived === "boolean" && typeof starred === "boolean");
  validateCanvas(nodes, background);
  // Keep the active canvas at the project root for old, single-page tools and documents.
  const { pageId = "main", pages = [{ id: "main", title: "页面 1" }] } = input;
  requireValue(
    isId(pageId) && Array.isArray(pages) && pages.length > 0 && pages.length <= MAX_PAGES,
    "项目需要 1 到 32 个页面。",
  );
  const rows = pages.map((p) => {
    requireValue(p && isId(p.id) && short(p.title, 120) && p.title.trim(), "请检查页面名称。");
    const row = { id: p.id, title: p.title.trim(), comments: validateComments(p.comments) };
    if (p.id === pageId) {
      requireValue(p.nodes === undefined && p.background === undefined, "当前页图层重复。");
      return row;
    }
    validateCanvas(p.nodes, p.background);
    return { ...row, nodes: p.nodes, background: p.background };
  });
  requireValue(unique(rows) && rows.some((p) => p.id === pageId), "页面编号无效。");
  requireValue(Array.isArray(messages) && messages.length <= 500, "请新建项目继续创作。");
  messages.forEach(validateMessage);
  requireValue(unique(messages), "消息编号冲突。");
  for (const m of messages) {
    if (m.pageId && pendingJob(m))
      requireValue(
        rows.some((p) => p.id === m.pageId),
        "该页面仍有生成任务。",
      );
  }
  let references;
  try {
    references = referenceList(input.references);
  } catch (error) {
    throw problem(400, error.message);
  }
  const brand = input.projectBrand;
  if (brand != null) {
    requireValue(
      isId(brand.id) &&
        Number.isSafeInteger(brand.version) &&
        brand.version > 0 &&
        short(brand.title, 70) &&
        brand.title.trim() &&
        short(brand.guide, 4000) &&
        brand.guide.trim() &&
        (brand.logo === undefined || (isAsset(brand.logo) && !/\.(mov|webm|mp4)$/.test(brand.logo))),
      "请检查项目的品牌要求和标志。",
    );
  }
  const content = {
    ...(brand && {
      projectBrand: {
        id: brand.id,
        title: brand.title,
        version: brand.version,
        guide: brand.guide,
        ...(brand.logo && { logo: brand.logo }),
      },
    }),
    references,
    title: title.trim(),
    nodes,
    messages,
    archived,
    starred,
    background,
    pageId,
    pages: rows,
  };
  requireValue(Buffer.byteLength(JSON.stringify(content)) <= 3 * 1024 * 1024, "项目过大，请拆分画布。");
  return content;
}

export function canvasFor(doc, pageId = doc.pageId ?? "main") {
  requireValue(isId(pageId));
  if (pageId === (doc.pageId ?? "main")) return doc;
  const page = doc.pages?.find((p) => p.id === pageId);
  if (!page) throw problem(404, "找不到这个页面。", "not_found");
  return page;
}

export async function projectsAt(dir, hub) {
  const store = await new ProjectedStore(
    dir,
    ({ id, title, archived, starred, nodes, pages = [], version, updatedAt }) => ({
      id,
      title,
      archived,
      starred,
      version,
      updatedAt,
      count: nodes.length + pages.reduce((total, p) => total + (p.nodes?.length ?? 0), 0),
      cover: [nodes, ...pages.map((p) => p.nodes)]
        .map((list) => list?.findLast((n) => n.kind === "image" && !n.hidden)?.asset)
        .find(Boolean),
    }),
  ).init();

  async function read(id) {
    requireValue(isId(id));
    const doc = await store.read(id);
    if (!doc) throw problem(404, "找不到这个项目。", "not_found");
    return initPages(publicProject(doc));
  }
  async function history(id, pageId, version, layerId = null) {
    requireValue(isId(id) && isId(pageId) && (layerId === null || isId(layerId)));
    const doc = await store.read(id);
    if (!doc) throw problem(404, "找不到这个项目。", "not_found");
    const active = canvasFor(doc, pageId);
    const current = layerId ? active.nodes.find((n) => n.id === layerId) : null;
    if (layerId && !current) throw problem(404, "找不到这个图层。", "not_found");
    if (version === null)
      return {
        version: doc.version,
        entries: current ? await layerHistoryList(doc, pageId, current) : historyList(doc, pageId),
      };
    requireValue(Number.isSafeInteger(version) && version > 0);
    const page = historyPage(doc, pageId, version);
    if (!page) throw problem(404, "此版本已不在历史记录中。", "not_found");
    validateCanvas(page.nodes, page.background);
    if (current) {
      const layer = page.nodes.find((n) => n.id === current.id && n.kind === current.kind);
      if (!layer) throw problem(404, "此版本没有该图层。", "not_found");
      return { nodes: [layer], background: page.background };
    }
    return page;
  }
  const list = async () =>
    (await store.listProjected()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  async function save(id, version, update, visitor) {
    requireValue(isId(id) && Number.isSafeInteger(version) && version >= 0, "请提供项目版本。");
    const doc = await store
      .write(
        id,
        version,
        (prev) => {
          const next = validateProject(update(prev));
          const history = nextHistory(prev, next);
          return { id, ...next, ...(history.length ? { _artHistory: history } : {}) };
        },
        { updatedBy: visitor },
      )
      .catch(publicConflict);
    hub.publish("all", "changed", { id, version: doc.version });
    return publicProject(doc);
  }
  const create = (data, visitor) =>
    save(
      randomUUID(),
      0,
      () => ({
        title: "未命名项目",
        nodes: [],
        ...data,
      }),
      visitor,
    );
  const replace = (id, version, data, visitor) => {
    requireValue(version > 0);
    return save(
      id,
      version,
      (doc) => ({
        references: doc.references,
        projectBrand: doc.projectBrand,
        ...data,
        ...(data.pages === undefined ? { pageId: doc.pageId, pages: doc.pages } : {}),
      }),
      visitor,
    );
  };
  const edit = ({ id, expectedVersion, pageId, title, upsert = [], remove = [] }, visitor) => {
    requireValue(expectedVersion > 0 && Array.isArray(upsert) && Array.isArray(remove));
    upsert.forEach(validateNode);
    requireValue(unique(upsert) && remove.every(isId));
    return save(
      id,
      expectedVersion,
      (doc) => {
        const page = canvasFor(doc, pageId);
        const updates = new Map(upsert.map((n) => [n.id, n]));
        const nodes = page.nodes
          .filter((n) => !remove.includes(n.id))
          .map((n) => {
            const replacement = updates.get(n.id);
            updates.delete(n.id);
            return replacement ?? n;
          });
        // Leave the previous page intact for the version snapshot.
        const next = { ...doc, title: title ?? doc.title },
          newNodes = [...nodes, ...updates.values()];
        if (page === doc) next.nodes = newNodes;
        else next.pages = doc.pages.map((row) => (row === page ? { ...row, nodes: newNodes } : row));
        return next;
      },
      visitor,
    );
  };
  const remove = async (id, version) => {
    requireValue(isId(id) && Number.isSafeInteger(version) && version > 0);
    await store.remove(id, version).catch(publicConflict);
    hub.publish("all", "changed", { id, removed: true });
  };
  return { list, read, history, create, replace, edit, remove };
}
