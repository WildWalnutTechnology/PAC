import type { Topic } from "./model.ts";
import { arrange } from "./geometry.js";
export { connector } from "./geometry.js";

export type Box = {
  item: Topic;
  parent?: Box;
  children: Box[];
  index: number;
  position: number;
  depth: number;
  side: 1 | -1;
  color: number;
  collapsed: boolean;
  hidden: number;
  muted: boolean;
  titleY: number;
  lineWidths: number[];
  wrapWidth: number;
  description: string[];
  image?: { width: number; height: number; top: number };
  lines: string[];
  underline: boolean;
  font: number;
  weight: number;
  lineHeight: number;
  width: number;
  height: number;
  x: number;
  y: number;
  span: number;
};
export type Scene = ReturnType<typeof layout>;
type Measure = (text: string, font: number, weight: number) => number;

export function textMeasure(): Measure {
  const context = document.createElement("canvas").getContext("2d")!;
  const family = getComputedStyle(document.body).fontFamily;
  const widths = new Map<string, number>();
  return (text, font, weight) => {
    const key = weight + "/" + font + "/" + text;
    const previous = widths.get(key);
    if (previous !== undefined) return previous;
    context.font = weight + " " + font + "px " + family;
    const width = context.measureText(text).width;
    if (widths.size >= 12000) widths.clear();
    widths.set(key, width);
    return width;
  };
}

export function layout(root: Topic, overrides: ReadonlyMap<string, boolean>, measure: Measure, compact = false, editingId?: string, hideDone = false, fixedEditWidth = false) {
  return arrange(root, overrides, measure, compact, editingId, hideDone, fixedEditWidth);
}

export function outward(scene: Scene, current: Box, key: string) {
  if (scene.vertical) return key === "ArrowDown";
  if (!current.parent && current.item.layout === "standard" && !scene.compact) return key === "ArrowLeft" || key === "ArrowRight";
  return key === (current.side < 0 ? "ArrowLeft" : "ArrowRight");
}

// position is one-based within the visible siblings, including in outline view.
export function visibleSiblings(box: Box | undefined) {
  if (!box?.parent) return;
  const { item, children } = box.parent;
  return { parent: item, prev: children[box.position - 2]?.item, next: children[box.position]?.item };
}

// Follow the branches, even when a wide subtree puts another parent closer
// to the pointer than the actual parent. Within a level the visible traversal
// order is the display order on each side, including across sibling groups.
export function neighbor(scene: Scene, current: Box, key: string) {
  const horizontal = key === "ArrowLeft" || key === "ArrowRight";
  const sign = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
  const alongBranch = horizontal !== scene.vertical;
  if (alongBranch && current.parent && !outward(scene, current, key)) return current.parent;
  if (!alongBranch && current.parent) {
    for (let i = current.index + sign; i >= 0 && i < scene.boxes.length; i += sign) {
      const candidate = scene.boxes[i];
      if (candidate.side !== current.side) break;
      if (candidate.depth === current.depth) return candidate;
    }
    return;
  }
  let best: Box | undefined;
  let score = Infinity;
  for (const candidate of current.children) {
    const dx = candidate.x - current.x, dy = candidate.y - current.y;
    const along = (horizontal ? dx : dy) * sign;
    const cross = Math.abs(horizontal ? dy : dx);
    if (along <= 0) continue;
    const distance = alongBranch ? cross : along;
    if (distance < score) {
      score = distance;
      best = candidate;
    }
  }
  return best;
}

// Preserve the complete layout for search, numbering, keyboard navigation and
// export. Skip DOM outside the screen while panning or editing a large map.
export function visibleScene(scene: Scene, camera: { x: number; y: number; zoom: number },
  size: { width: number; height: number }, pinned?: string) {
  if (scene.boxes.length < 200) return scene;
  // The stage gets its first measurement in a layout effect. Do not build and
  // immediately discard thousands of topic elements before the first paint.
  if (!size.width || !size.height) return { ...scene, boxes: [scene.boxes[0]], edges: [], relations: [] };
  const x = -camera.x / camera.zoom, y = -camera.y / camera.zoom;
  const w = (size.width / 2 + 100) / camera.zoom, h = (size.height / 2 + 100) / camera.zoom;
  const boxes: Box[] = [], edges: Box[] = [];
  for (const box of scene.boxes) {
    const from = box.parent;
    if (!from || box.item.id === pinned ||
        (Math.abs(box.x - x) <= w + box.width / 2 && Math.abs(box.y - y) <= h + box.height / 2)) {
      boxes.push(box);
    }
    // The connector can cross the viewport even when both endpoints are offscreen.
    if (from && Math.min(from.x - from.width / 2, box.x - box.width / 2) <= x + w &&
        Math.max(from.x + from.width / 2, box.x + box.width / 2) >= x - w &&
        Math.min(from.y - from.height / 2, box.y - box.height / 2) <= y + h &&
        Math.max(from.y + from.height / 2, box.y + box.height / 2) >= y - h) edges.push(box);
  }
  const relations = scene.relations.filter(({ bound }) =>
    bound.left <= x + w && bound.right >= x - w && bound.top <= y + h && bound.bottom >= y - h);
  return boxes.length === scene.boxes.length ? scene : { ...scene, boxes, edges, relations };
}
