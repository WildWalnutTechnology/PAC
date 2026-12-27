import { ui } from "./i18n.js";
import { cleanNote, validNote, limits, type Note } from "./attributes.js";
import { parseOutline, type Outline } from "./outline.js";
import { remapRelations, topicIndex, validRelations, type Relation } from "./relations.js";
export { cleanNote, limits, type Note };

// 与画板共用 Plait 树。新界面只接管能无损编辑的单棵树，保留其他属性。
import { countRight, descendants, dimensions, editableTopics, layouts, themes, withinBudget } from "./tree.js";
export { countRight, descendants, layouts, themes, withinBudget };
export type Layout = keyof typeof layouts;
export type Placement = "before" | "after" | "inside";
export type Theme = keyof typeof themes;

export interface Topic {
  id: string;
  type: "mindmap" | "mind" | "mind_child";
  data: { topic: { type: "paragraph"; children: [{ text: string }] } };
  children: Topic[];
  layout?: Layout;
  rightNodeCount?: number;
  isRoot?: boolean;
  isCollapsed?: boolean;
  branchShape?: "bight" | "polyline";
  width: number;
  height: number;
  points?: [number, number][];
  pacAutosize?: boolean;
  pacTheme?: Theme;
  pacShape?: "round" | "pill" | "line";
  pacColor?: number;
  pacNote?: Note;
  pacRelations?: Relation[];
  pacView?: "map" | "outline";
}

export function getRoot(data: unknown): Topic | null {
  const board = data as { children?: unknown[]; theme?: { themeColorMode?: unknown } } | null;
  if (board?.theme?.themeColorMode && board.theme.themeColorMode !== "default") return null;
  const items = board?.children;
  if (!Array.isArray(items) || items.length !== 1) return null;
  return editableTopics(items[0]) ? items[0] as Topic : null;
}

export const label = (item: Topic) => item.data.topic.children[0].text;
export const newId = () => globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36);
const paragraph = (text: string): Topic["data"]["topic"] => ({ type: "paragraph", children: [{ text }] });

export function rename(item: Topic, text: string): Topic {
  return {
    ...item,
    data: { ...item.data, topic: { ...item.data.topic, ...paragraph(text) } },
    ...dimensions(text, item.type !== "mind_child"),
  };
}

export function child(text: string, children: Topic[] = []): Topic {
  return rename({
    id: newId(), type: "mind_child", children, data: { topic: paragraph(text) },
    width: 0, height: 0, pacAutosize: true,
  }, text);
}

export function createMindnoteData() {
  const root = asRoot(child(ui("中心主题")), { pacView: "outline" });
  return { children: [root] };
}

export function createMindmapData() {
  const branch = (n: number) => ({
    ...child(ui("分支主题 {0}", n), [child(ui("子主题 1")), child(ui("子主题 2"))]), pacColor: n - 1,
  });
  const root = rename({
    ...child(ui("中心主题")), type: "mindmap", isRoot: true, layout: "standard", points: [[0, 0]],
    children: [branch(1), branch(2), branch(3), branch(4)], rightNodeCount: 2,
  }, ui("中心主题"));
  return { children: [root] };
}

export type Location = { node: Topic; parent?: Topic; index: number; depth: number };
export function locate(root: Topic, id: string, parent?: Topic, index = 0, depth = 0): Location | undefined {
  if (root.id === id) return { node: root, parent, index, depth };
  for (const [i, node] of root.children.entries()) {
    const found = locate(node, id, root, i, depth + 1);
    if (found) return found;
  }
}

// 只复制修改路径。未命中的更新保持原引用，避免写入空的协同操作。
export function change(root: Topic, id: string, update: (node: Topic) => Topic): Topic {
  if (root.id === id) return update(root);
  for (const [i, node] of root.children.entries()) {
    const next = change(node, id, update);
    if (next === node) continue;
    const children = root.children.slice();
    children[i] = next;
    return { ...root, children };
  }
  return root;
}

// 旧画板的分支按位置取色。首次增删时固定已有颜色，避免移动一项导致其余主题全部变色。
export function withColor(item: Topic, index: number): Topic {
  return item.pacColor === undefined ? { ...item, pacColor: index } : item;
}

export function insert(root: Topic, target: string, nodes: Topic[], where: Placement = "inside"): Topic {
  const to = locate(root, target);
  if (!to || !nodes.length) return root;
  const inside = where === "inside" || !to.parent;
  const parent = inside ? to.node : to.parent!;
  const children = parent === root ? parent.children.map(withColor) : parent.children.slice();
  let at = inside ? children.length : to.index + Number(where === "after");
  let right = countRight(parent);
  if (parent === root) {
    const used = new Set(children.map((item) => item.pacColor));
    let color = 0;
    nodes = nodes.map((item) => {
      while (used.has(color)) color++;
      const next = withColor(item, color);
      used.add(next.pacColor);
      return next;
    });
    if (inside && root.layout === "standard") {
      // 多行大纲粘贴到中心主题时，两侧已有分支不动，补到较短的一侧。
      const desiredRight = Math.ceil((children.length + nodes.length) / 2);
      const split = Math.max(0, Math.min(nodes.length, desiredRight - right));
      children.splice(right, 0, ...nodes.slice(0, split));
      right += split;
      nodes = nodes.slice(split);
      at = children.length;
    } else if (root.layout !== "standard" || to.index < right) {
      right += nodes.length;
    }
  }
  children.splice(at, 0, ...nodes);
  return change(root, parent.id, (item) => ({
    ...item, children, isCollapsed: false,
    ...(parent === root ? { rightNodeCount: right } : {}),
  }));
}

export function remove(root: Topic, id: string): Topic {
  const entry = locate(root, id);
  if (!entry?.parent) return root;
  const { index, parent } = entry;
  const right = countRight(parent);
  return change(root, parent.id, (item) => ({
    ...item, children: (parent === root ? item.children.map(withColor) : item.children).filter((c) => c.id !== id),
    ...(parent === root ? { rightNodeCount: right - Number(index < right) } : {}),
  }));
}

export function move(root: Topic, id: string, target: string, where: Placement): Topic {
  const from = locate(root, id);
  if (!from?.parent || !locate(root, target) || locate(from.node, target)) return root;
  if (where === "inside" && from.parent.id === target && from.index === from.parent.children.length - 1) return root;
  const branch = from.parent === root ? withColor(from.node, from.index) : from.node;
  return insert(remove(root, id), target, [branch], where);
}

export function duplicate(item: Topic): Topic {
  const ids = new Map<string, string>();
  function copy(node: Topic): Topic {
    const id = newId();
    ids.set(node.id, id);
    return { ...node, id, children: node.children.map(copy) };
  }
  const clone = copy(item);
  remapRelations([clone], ids);
  return clone;
}

export function outline(item: Topic, depth = 0): string {
  return ["\t".repeat(depth) + label(item).replaceAll("\n", " "), ...item.children.map((n) => outline(n, depth + 1))].join("\n");
}

export function annotate(item: Topic, patch: Note) {
  const note = cleanNote({ ...item.pacNote, ...patch });
  if (JSON.stringify(note) === JSON.stringify(item.pacNote)) return item;
  const next = { ...item };
  if (note) next.pacNote = note;
  else delete next.pacNote;
  return next;
}

export function fromOutline(text: string): Topic[] {
  const build = (item: Outline): Topic => annotate(child(item.text, item.children.map(build)), item);
  return parseOutline(text).map(build);
}

export function asBranch(item: Topic): Topic {
  const node = child(label(item), item.children);
  return { ...annotate(node, item.pacNote ?? {}), id: item.id, isCollapsed: item.isCollapsed, pacColor: item.pacColor,
    ...(item.pacRelations && { pacRelations: item.pacRelations }) };
}

export function asRoot(item: Topic, style: Partial<Topic> = {}): Topic {
  const children = item.children.map(withColor);
  return rename({
    ...item, type: "mindmap", isRoot: true, points: [[0, 0]], layout: "standard",
    rightNodeCount: Math.ceil(children.length / 2), children, ...style,
  }, label(item));
}

export function topicPath(root: Topic, id: string): Topic[] {
  const path: Topic[] = [];
  function visit(node: Topic): boolean {
    path.push(node);
    if (node.id === id || node.children.some(visit)) return true;
    path.pop();
    return false;
  }
  visit(root);
  return path;
}

// Globally collapse to the first level, or expand down to a given depth.
export function foldTo(item: Topic, level: number, depth = 0): Topic {
  const children = item.children.map((n) => foldTo(n, level, depth + 1));
  const collapsed = children.length > 0 && depth >= level;
  if (collapsed === !!item.isCollapsed && children.every((n, i) => n === item.children[i])) return item;
  return { ...item, children, isCollapsed: collapsed };
}

export type SearchScope = "all" | "title" | "description";
export function searchPattern(query: string, sensitive = false) {
  const escaped = query.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return escaped ? new RegExp(escaped, sensitive ? "gu" : "giu") : undefined;
}

export function matching(root: Topic, query: string, hideDone = false, scope: SearchScope = "all", sensitive = false) {
  const pattern = searchPattern(query, sensitive);
  const found: Topic[] = [];
  if (!pattern) return found;
  function visit(item: Topic) {
    if (hideDone && item !== root && item.pacNote?.done) return;
    if ((scope !== "description" && label(item).search(pattern!) >= 0) ||
        (scope !== "title" && (item.pacNote?.description ?? "").search(pattern!) >= 0)) found.push(item);
    item.children.forEach(visit);
  }
  visit(root);
  return found;
}

// 跨导图复制时保留换行、折叠与配色，粘贴到其他应用时仍是纯文本大纲。
// 只导入明确支持的字段，重新分配 ID，不采信剪贴板中的画板对象。
export const branchMime = "application/x-pac-docs-mindmap+json";

export function encodeBranch(value: Topic | Topic[]): string {
  const indices = new Map<string, string>();
  for (const item of Array.isArray(value) ? value : [value]) {
    for (const id of topicIndex(item).keys()) indices.set(id, String(indices.size));
  }
  function encode(node: Topic): unknown {
    const edges = node.pacRelations?.filter((edge) => indices.has(edge.to)).map((edge) => ({ ...edge, to: indices.get(edge.to)! }));
    return { text: label(node), color: node.pacColor, folded: node.isCollapsed, note: node.pacNote,
      ...(edges?.length && { edges }), children: node.children.map(encode) };
  }
  if (Array.isArray(value) && value.length !== 1) return JSON.stringify({ branches: value.map(encode) });
  const item = Array.isArray(value) ? value[0] : value;
  const style = item.isRoot ? {
    layout: item.layout, rightNodeCount: countRight(item), pacTheme: item.pacTheme,
    pacShape: item.pacShape, branchShape: item.branchShape,
  } : undefined;
  return JSON.stringify({ ...(encode(item) as object), style });
}

function decodeCopy(raw: string, text: string) {
  if (!raw || raw.length > limits.file) return null;
  let remaining = limits.nodes;
  const ids = new Map<string, string>();
  function decode(value: unknown, depth: number): Topic {
    const data = value as { text?: unknown; children?: unknown; edges?: Relation[]; color?: number; folded?: boolean; note?: Note } | null;
    if (--remaining < 0 || depth > limits.depth || typeof data?.text !== "string" || data.text.length > limits.title || !validNote(data.note) || !Array.isArray(data.children)) {
      throw new TypeError("Invalid branch");
    }
    const node = child(data.text);
    if (!validRelations(data.edges, String(ids.size))) throw new TypeError("Invalid links");
    if (data.edges?.length) node.pacRelations = data.edges;
    ids.set(String(ids.size), node.id);
    node.children = data.children.map((item) => decode(item, depth + 1));
    if (typeof data.color === "number" && Number.isSafeInteger(data.color) && data.color >= 0) node.pacColor = data.color;
    if (data.folded === true) node.isCollapsed = true;
    return data.note ? annotate(node, data.note) : node;
  }
  try {
    const data = JSON.parse(raw);
    const items: Topic[] = Array.isArray(data.branches) ?
      data.branches.map((node: unknown) => decode(node, 1)) : [decode(data, 0)];
    remapRelations(items, ids);
    if (!items.length || !withinBudget(items.length === 1 ? items[0] : child(ui("中心主题"), items)) ||
        items.map((n) => outline(n)).join("\n") !== text.replaceAll("\r\n", "\n")) return null;
    return { items, style: data.style };
  } catch {
    return null;
  }
}

export function decodeBranches(raw: string, text: string) {
  return decodeCopy(raw, text)?.items;
}

export function decodeBranch(raw: string, text: string, asMap = false): Topic | null {
  const copy = decodeCopy(raw, text);
  if (!copy) return null;
  const { items, style } = copy;
  if (!asMap) return items.length === 1 ? items[0] : null;
  const root = asRoot(items.length === 1 ? items[0] : child(ui("中心主题"), items));
  if (style && typeof style === "object") {
    for (const key of ["layout", "pacTheme", "pacShape", "branchShape"] as const) {
      if (typeof style[key] === "string") Object.assign(root, { [key]: style[key] });
    }
    const n = style.rightNodeCount;
    if (Number.isSafeInteger(n) && n >= 0 && n <= root.children.length) root.rightNodeCount = n;
  }
  return getRoot({ children: [root] });
}
