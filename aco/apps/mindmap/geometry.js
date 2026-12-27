import { countRight, descendants } from "./tree.js";
import { routeLinks } from "./routeLinks.js";

const label = (item) => (item.data?.topic?.children ?? []).map((c) => c.text ?? "").join("");

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const words = new Intl.Segmenter(undefined, { granularity: "word" });
/** @param {(text: string) => number} measure @returns {string[]} */
export function wrap(text, max, measure) {
  const lines = [];
  for (const paragraph of text.split("\n")) {
    if (measure(paragraph) <= max) {
      lines.push(paragraph);
      continue;
    }
    let line = "";
    const append = (part) => {
      if (line && measure(line + part) > max) {
        lines.push(line.trimEnd());
        line = "";
      }
      if (line || part.trim()) line += part;
    };
    for (const { segment } of words.segment(paragraph)) {
      if (measure(segment) <= max) append(segment);
      else for (const unit of graphemes.segment(segment)) append(unit.segment);
    }
    if (line || !paragraph.trim()) lines.push(line.trimEnd());
  }
  return lines;
}

// 用真实字体度量文字。先求每棵子树占用的跨度，再沿主轴摆放；节点坐标始终是中心点。
/** @param {string | undefined} [editingId] */
export function arrange(root, overrides, measure, compact = false, editingId = undefined, hideDone = false, fixedEditWidth = false) {
  const vertical = !compact && root.layout === "downward";
  /** @type {import("./layout.ts").Box[]} */
  const boxes = [];
  /** @type {Map<string, import("./layout.ts").Box>} */
  const byId = new Map();
  const right = countRight(root);
  const gap = (depth) => compact ? (depth ? 9 : 16) : vertical ? 24 : depth === 0 ? 40 : 16;
  const span = (items, depth) =>
    items.reduce((sum, n) => sum + n.span, 0) + Math.max(0, items.length - 1) * gap(depth);

  function build(item, index, parent) {
    const depth = parent ? parent.depth + 1 : 0;
    const note = item.pacNote;
    const editing = editingId === item.id;
    const font = note?.size ?? (compact ? (depth === 0 ? 15 : depth === 1 ? 14 : 13) : depth === 0 ? 18 : depth === 1 ? 15 : 14);
    const weight = note?.bold ? 700 : depth === 0 ? 600 : depth === 1 ? 500 : 400;
    const lineHeight = font + 7;
    const getWidth = (text) => measure(text, font, weight);
    const maxWidth = compact ? 118 : depth ? 210 : 254;
    const hasReferences = !editing && note?.references?.some((ref) => ref.kind === "doc");
    const prefix = note?.icon && !editing ? note.icon + " " : "";
    const wrapped = wrap(prefix + label(item), maxWidth, getWidth);
    // 输入时隐藏附属内容，确保输入框和光标都在屏幕内。
    const lines = editing ? wrapped.slice(0, 6) : wrapped;
    const lineWidths = lines.map(getWidth);
    const underline = !vertical && depth > 0 && (root.pacShape === "line" || (!root.pacShape && depth > 1));
    const pad = compact ? (underline ? 10 : 18) : depth === 0 ? 40 : underline ? 20 : 30;
    const padY = compact ? (underline ? 6 : 14) : depth === 0 ? 25 : underline ? 11 : 18;
    const descWidth = (line) => measure(line, 12, 400);
    const description = !editing && note?.description ? wrap(note.description, maxWidth, descWidth) : [];
    const picture = !editing && note?.picture;
    const imageWidth = picture ? Math.min(picture.width, compact ? 156 : 640) : 0;
    const width = Math.max(!compact && depth === 0 ? 120 : 54, Math.ceil(Math.max(
      imageWidth, editing && fixedEditWidth ? maxWidth : 0, ...lineWidths, ...description.map(descWidth),
    )) + pad + (note?.link && !editing ? 26 : 0) + (hasReferences ? 36 : 0));
    const titleY = padY / 2;
    const body = lines.length * lineHeight + (description.length ? 4 + description.length * 17 : 0);
    const image = picture ? { width: imageWidth, height: Math.round(imageWidth / picture.width * picture.height), top: titleY + body + 6 } : undefined;
    const height = padY + body + (image ? image.height + 6 : 0);
    const left = root.layout === "left" || (!compact && root.layout === "standard" && index >= right);
    const side = depth > 1 ? parent.side : left ? -1 : 1;
    const collapsed = item.children.length > 0 && (overrides.get(item.id) ?? !!item.isCollapsed);
    const box = {
      item, parent, children: [], index: boxes.length, position: parent ? parent.children.length + 1 : 1,
      depth, side, lines, underline, font, weight, lineHeight, width, height, collapsed,
      titleY, lineWidths, description, image, wrapWidth: maxWidth, hidden: collapsed ? descendants(item) : 0,
      muted: !!(parent?.muted || note?.done),
      color: item.pacColor ?? (depth > 1 ? parent.color : index), x: 0, y: 0, span: 0,
    };
    boxes.push(box);
    byId.set(item.id, box);
    if (!collapsed) item.children.forEach((c, i) => {
      if (!hideDone || !c.pacNote?.done) box.children.push(build(c, i, box));
    });
    box.span = Math.max(vertical ? width : height, span(box.children, depth));
    return box;
  }

  function place(parent, children) {
    let cursor = (vertical ? parent.x : parent.y) - span(children, parent.depth) / 2;
    for (const box of children) {
      const center = cursor + box.span / 2;
      if (vertical) {
        box.x = center;
        box.y = parent.y + (parent.height + box.height) / 2 + 56;
      } else {
        box.x = parent.x + box.side * ((parent.width + box.width) / 2 + (compact ? 32 : parent.depth ? 50 : 72));
        box.y = center;
      }
      cursor += box.span + gap(parent.depth);
      place(box, box.children);
    }
  }

  const center = build(root, 0);
  place(center, center.children.filter((c) => c.side === 1));
  place(center, center.children.filter((c) => c.side === -1));
  let left = Infinity, top = Infinity, rightEdge = -Infinity, bottom = -Infinity;
  for (const box of boxes) {
    left = Math.min(left, box.x - box.width / 2);
    rightEdge = Math.max(rightEdge, box.x + box.width / 2);
    top = Math.min(top, box.y - box.height / 2);
    bottom = Math.max(bottom, box.y + box.height / 2);
  }
  const relations = routeLinks(boxes, byId, vertical, measure);
  for (const { bound } of relations) {
    left = Math.min(left, bound.left);
    top = Math.min(top, bound.top);
    rightEdge = Math.max(rightEdge, bound.right);
    bottom = Math.max(bottom, bound.bottom);
  }
  return { boxes, byId, vertical, compact, relations, left, top, width: rightEdge - left, height: bottom - top };
}

export function connector(box, vertical, elbow) {
  const from = box.parent;
  const x = vertical ? from.x : from.x + box.side * from.width / 2;
  const y = from.y + (vertical || from.underline ? from.height / 2 : 0);
  const endX = vertical ? box.x : box.x - box.side * box.width / 2;
  const endY = box.y + (vertical ? -box.height / 2 : box.underline ? box.height / 2 : 0);
  const start = "M " + x + " " + y;
  const mid = vertical ? (y + endY) / 2 : (x + endX) / 2;
  if (!elbow) {
    const handles = vertical ? [x, mid, endX, mid] : [mid, y, mid, endY];
    return start + " C " + [...handles, endX, endY].join(" ");
  }
  const d = vertical ? endX - x : endY - y;
  const radius = Math.min(8, Math.abs(d) / 2);
  const r = radius * Math.sign(d);
  const dx = radius * box.side;
  return start + (vertical
    ? " V" + (mid - radius) + " q0 " + radius + " " + r + " " + radius + " H" + (endX - r) + " q" + r + " 0 " + r + " " + radius + " V" + endY
    : " H" + (mid - dx) + " q" + dx + " 0 " + dx + " " + r + " V" + (endY - r) + " q0 " + r + " " + dx + " " + r + " H" + endX);
}
