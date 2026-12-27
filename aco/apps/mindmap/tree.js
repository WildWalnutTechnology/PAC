import { ui } from "./i18n.js";
import { cleanNote, icons, limits, safeLink, validNote, validPicture } from "./attributes.js";
import { parseOutline } from "./outline.js";
import { maxRelations, validRelations } from "./relations.js";

export const layouts = { standard: "左右分布", right: "向右展开", left: "向左展开", downward: "向下展开" };
export const themes = {
  colorful: { name: "缤纷", colors: ["#3478f6", "#00a98f", "#8b64e8", "#f18b32", "#dc5587", "#249ebc"] },
  ocean: { name: "海洋", colors: ["#2666cb", "#159daf", "#497ee5", "#17a48e"] },
  forest: { name: "青苔", colors: ["#138271", "#71a23a", "#269fa4", "#c29639"] },
  dusk: { name: "暮色", colors: ["#7454cd", "#dd658d", "#9b65d9", "#e98156"] },
  ink: { name: "墨色", colors: ["#445269", "#68788e", "#54627c", "#7a8596"] },
};

// Reuse this check on both sides of a compact save. Rich Plait nodes must
// remain in the native board instead of being flattened by the note editor.
export function editableTopics(root) {
  const nodes = new Map();
  let edges = 0;
  function plain(node, depth) {
    if (!node || typeof node !== "object" || depth > limits.depth || nodes.size >= limits.nodes) return false;
    const topic = node.data?.topic;
    if (
      !validNote(node.pacNote) || !validRelations(node.pacRelations, node.id) ||
      (edges += node.pacRelations?.length ?? 0) > maxRelations || !node.id || typeof node.id !== "string" || nodes.has(node.id) ||
      (depth ? node.type !== "mind_child" || node.layout : !["mindmap", "mind"].includes(node.type)) ||
      (node.layout !== undefined && !Object.hasOwn(layouts, node.layout)) ||
      (node.branchShape !== undefined && !["bight", "polyline"].includes(node.branchShape)) ||
      (node.pacShape !== undefined && !["round", "pill", "line"].includes(node.pacShape)) ||
      (node.pacView !== undefined && !["map", "outline"].includes(node.pacView)) ||
      (node.pacTheme !== undefined && !Object.hasOwn(themes, node.pacTheme)) ||
      !Array.isArray(node.children) || topic?.type !== "paragraph" ||
      !Array.isArray(topic.children) || topic.children.length !== 1 ||
      typeof topic.children[0]?.text !== "string" || topic.children[0].text.length > limits.title ||
      Object.keys(topic.children[0]).length !== 1 ||
      Object.keys(node.data).some((key) => key !== "topic") ||
      Object.keys(topic).some((key) => key !== "children" && key !== "type") ||
      (node.pacColor !== undefined && (!Number.isSafeInteger(node.pacColor) || node.pacColor < 0)) ||
      ["fill", "shape", "strokeColor", "strokeWidth", "strokeStyle", "branchColor", "branchWidth", "start", "end", "manualWidth"].some((key) => key in node)
    ) return false;
    nodes.set(node.id, node);
    return node.children.every((child) => plain(child, depth + 1));
  }
  return plain(root, 0) ? nodes : null;
}

export function countRight(root) {
  const count = root.rightNodeCount;
  return typeof count === "number" && Number.isInteger(count) && count >= 0 && count <= root.children.length
    ? count : Math.ceil(root.children.length / 2);
}

/** @returns {number} */
export function descendants(item) {
  return item.children.reduce((count, n) => count + 1 + descendants(n), 0);
}

export function withinBudget(root) {
  let remaining = limits.nodes;
  let edges = maxRelations;
  let images = limits.pictures;
  function check(item, depth) {
    if (!item || typeof item !== "object") return false;
    if (!validRelations(item.pacRelations, item.id) || (edges -= item.pacRelations?.length ?? 0) < 0) return false;
    images -= item.pacNote?.picture?.src?.length ?? 0;
    return --remaining >= 0 && images >= 0 && depth <= limits.depth && Array.isArray(item.children) &&
      item.children.every((c) => check(c, depth + 1));
  }
  if (!check(root, 0)) return false;
  // Leave space for the host's save envelope. Large text-only outlines must
  // fit the same transport as an image-heavy note.
  const max = limits.file - 8192;
  const json = JSON.stringify(root);
  return json.length <= max / 3 || (json.length <= max && new TextEncoder().encode(json).length <= max);
}

export function badInput(message) {
  throw Object.assign(new Error(ui(message)), { status: 400, code: "bad_request" });
}

// The interactive editor can clear a field. Explicit API input must not silently turn an invalid value into a deletion.
export function patchNote(current, patch) {
  if (patch === null) return;
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) badInput("note 需要主题属性对象");
  for (const [key, value] of Object.entries(patch)) {
    if (!["description", "link", "icon", "picture", "size", "color", "highlight", "bold", "italic", "underline", "done"].includes(key)) {
      badInput("未知的主题属性 " + key);
    }
    if (value == null) continue;
    if (key === "description" && typeof value === "string" && value.length <= limits.description) continue;
    if (key === "link" && (value === "" || safeLink(value))) continue;
    if (key === "icon" && icons.includes(value)) continue;
    if (key === "picture" && validPicture(value)) continue;
    if (key === "size" && Number.isInteger(value) && value >= 10 && value <= 48) continue;
    if ((key === "color" || key === "highlight") && typeof value === "string" && /^#[a-f0-9]{6}$/i.test(value)) continue;
    if (["bold", "italic", "underline", "done"].includes(key) && typeof value === "boolean") continue;
    badInput("无效的主题属性 " + key);
  }
  return cleanNote({ ...current, ...patch });
}

export function parseTree(text) {
  let children;
  try { children = parseOutline(text); }
  catch (error) { badInput(error.message); }
  if (!children.length) badInput("没有找到可导入的主题");
  if (children.length === 1 && /^\s*#\s+/.test(text)) return children[0];
  const firstTitle = /^#{1,6}\s+([^\n]+)/m.exec(text);
  return { text: firstTitle?.[1].trim() || "思维导图", children };
}

export function dimensions(text, root) {
  const font = root ? 18 : 14;
  const lines = text.split("\n");
  const width = lines.reduce((max, line) => {
    let w = 0;
    for (const ch of line) w += ch.codePointAt(0) > 255 ? font : font * .62;
    return Math.max(max, w);
  }, 0);
  return {
    width: Math.ceil(Math.min(280, width)) + (root ? 40 : 28),
    height: (root ? 47 : 30) + (lines.length - 1) * Math.ceil(font * 1.5),
  };
}

/** Plain Plait nodes for Markdown and MCP, usable by both hosts without the drawing UI. */
export function buildNode(raw, options = {}, depth = 0) {
  const { id = () => globalThis.crypto.randomUUID(), childrenOnly = false } = options;
  if (depth > limits.depth) badInput("导图超过 80 层");
  const node = typeof raw === "string" ? { text: raw } : raw;
  if (!node || (node.children != null && !Array.isArray(node.children))) badInput("无效的主题结构");
  const root = !depth && !childrenOnly;
  const text = String(node.text ?? (root ? "中心主题" : ""));
  if (text.length > limits.title) badInput("单个主题最多 4096 个字符");
  const note = patchNote(undefined, {
    ...(node.done != null ? { done: node.done } : {}),
    ...(node.description != null ? { description: node.description } : {}),
    ...node.note,
  });
  const children = (node.children ?? []).map((c) => buildNode(c, options, depth + 1));
  const result = {
    id: id(), type: root ? "mindmap" : "mind_child", data: { topic: { type: "paragraph", children: [{ text }] } },
    children, ...dimensions(text, root), pacAutosize: true,
  };
  if (note) result.pacNote = note;
  if (node.folded === true) result.isCollapsed = true;
  if (Number.isSafeInteger(node.branch) && node.branch >= 0) result.pacColor = node.branch;
  if (!root) {
    if (node.shape != null) result.shape = node.shape;
    if (node.fill != null) result.fill = node.fill;
  } else {
    const { layout = "standard", x = 0, y = 0, theme, view, line, shape } = options;
    if (typeof layout !== "string" || !Object.hasOwn(layouts, layout)) badInput("不支持的导图布局");
    if (![x, y].every(Number.isFinite)) badInput("需要有效的主题坐标");
    Object.assign(result, {
      layout, isRoot: true, points: [[x, y]],
      rightNodeCount: layout === "standard" ? Math.ceil(children.length / 2) : children.length,
    });
    if (theme != null) {
      if (typeof theme !== "string" || !Object.hasOwn(themes, theme)) badInput("不支持的导图配色");
      result.pacTheme = theme;
    }
    for (const [value, key, choices] of [
      [view, "pacView", ["map", "outline"]], [line, "branchShape", ["bight", "polyline"]], [shape, "pacShape", ["round", "pill", "line"]],
    ]) {
      if (value == null) continue;
      if (!choices.includes(value)) badInput("无效的导图样式 " + key);
      result[key] = value;
    }
  }
  if (!depth && !withinBudget(result)) badInput("导图过大，请减少主题数量、层级或图片");
  return result;
}
