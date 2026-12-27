import { maxRelations, validRelations } from "./relations.js";

const unit = 128;
const tile = (x) => Math.floor(x / unit);
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// A sparse lookup keeps placement local even when the map has thousands of topics.
function obstacles(boxes) {
  const tiles = new Map();
  const key = (x, y) => x + "," + y;
  function add(rect) {
    for (let x = tile(rect.left); x <= tile(rect.right); x++) {
      for (let y = tile(rect.top); y <= tile(rect.bottom); y++) {
        const id = key(x, y);
        if (!tiles.has(id)) tiles.set(id, []);
        tiles.get(id).push(rect);
      }
    }
  }
  for (const { x, y, width, height } of boxes) {
    add({ left: x - width / 2 - 4, right: x + width / 2 + 4, top: y - height / 2 - 4, bottom: y + height / 2 + 4 });
  }
  function overlaps([cx, cy], half = 0, rise = 0) {
    for (let x = tile(cx - half); x <= tile(cx + half); x++) {
      for (let y = tile(cy - rise); y <= tile(cy + rise); y++) {
        if (tiles.get(key(x, y))?.some((r) => r.left <= cx + half && r.right >= cx - half &&
            r.top <= cy + rise && r.bottom >= cy - rise)) return true;
      }
    }
    return false;
  }
  return { add, overlaps };
}

function point([a, b, c, d], t) {
  const u = 1 - t;
  const coord = (k) => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * d[k];
  return [coord(0), coord(1)];
}

function arrow([x, y], [cx, cy]) {
  const size = Math.max(.01, Math.hypot(cx - x, cy - y));
  const dx = (cx - x) / size, dy = (cy - y) / size;
  return "M" + [x + 8 * dx - 4 * dy, y + 8 * dy + 4 * dx] + "L" + [x, y] + " " + [x + 8 * dx + 4 * dy, y + 8 * dy - 4 * dx];
}

function paths(a, b, vertical) {
  const result = [];
  for (const swap of [vertical, !vertical]) {
    const flip = (box) => swap ? { x: box.y, y: box.x, width: box.height } : box;
    const left = flip(a), right = flip(b);
    const dx = right.x - left.x, dy = right.y - left.y;
    const start = (x, y) => swap ? [y, x] : [x, y];
    const port = (box, side) => box.x + side * (box.width / 2 + 5);
    const sign = dx < 0 ? -1 : 1;
    const x1 = port(left, sign), x2 = port(right, -sign);
    if ((x2 - x1) * sign >= 40) {
      const mid = (x1 + x2) / 2;
      for (const offset of [0, 60, -60]) {
        result.push([start(x1, left.y), start(mid, left.y + offset), start(mid, right.y + offset), start(x2, right.y)]);
      }
    }
    if (Math.abs(dy) < 20) continue;
    const side = left.x + right.x >= 0 ? 1 : -1;
    for (const dir of [side, -side]) {
      const from = port(left, dir), to = port(right, dir);
      const outer = dir === 1 ? Math.max(from, to) : Math.min(from, to);
      const bend = 48 + Math.min(85, Math.abs(dy) * .24);
      for (const extra of [0, 96]) {
        const x = outer + dir * (bend + extra);
        result.push([start(from, left.y), start(x, left.y), start(x, right.y), start(to, right.y)]);
      }
    }
  }
  return result;
}

function route(from, to, vertical, label, measure, occupied) {
  let shown = label;
  if (measure(label, 12, 400) > 164) {
    let prefix = "";
    for (const { segment } of segmenter.segment(label)) {
      if (measure(prefix + segment + "…", 12, 400) > 164) break;
      prefix += segment;
    }
    shown = prefix + "…";
  }
  const width = shown ? Math.ceil(measure(shown, 12, 400)) + 16 : 0;
  let best;
  for (const points of paths(from, to, vertical)) {
    let cost = 0;
    for (let i = 1; i < 4; i++) cost += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    for (let i = 1; i < 16; i++) if (occupied.overlaps(point(points, i / 16))) cost += 280;
    for (const t of width ? [.5, .36, .64, .22, .78] : [.5]) {
      const [x, y] = point(points, t);
      const score = cost + Math.abs(.5 - t) * 300 + (width && occupied.overlaps([x, y], width / 2 + 4, 14) ? 1e6 : 0);
      if (!best || score < best.score) best = { points, x, y, score };
    }
  }
  if (!best) return;
  const { x, y, points } = best;
  const [a, b, c, d] = points;
  const bound = { left: x - width / 2, right: x + width / 2, top: y - 11, bottom: y + 11 };
  if (width) occupied.add({ ...bound });
  for (let k = 0; k <= 16; k++) {
    const [px, py] = point(points, k / 16);
    bound.left = Math.min(bound.left, px - 6);
    bound.right = Math.max(bound.right, px + 6);
    bound.top = Math.min(bound.top, py - 6);
    bound.bottom = Math.max(bound.bottom, py + 6);
  }
  return { d: "M" + a + "C" + b + " " + c + " " + d, start: arrow(a, b), end: arrow(d, c), x, y, width, shown, bound };
}

/** @param {import("./layout.ts").Box[]} boxes */
export function routeLinks(boxes, byId, vertical, measure) {
  let occupied;
  const links = [];
  for (const from of boxes) {
    if (!from.item.pacRelations || !validRelations(from.item.pacRelations, from.item.id)) continue;
    for (const edge of from.item.pacRelations) {
      const to = byId.get(edge.to);
      if (!to) continue;
      occupied ??= obstacles(boxes);
      const arc = route(from, to, vertical, edge.label ?? "", measure, occupied);
      if (arc) links.push({ ...arc, edge, from: from.item.id });
      if (links.length >= maxRelations) return links;
    }
  }
  return links;
}
