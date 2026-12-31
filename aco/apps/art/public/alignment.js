// Coordinates are always in document units. The pointer tolerance is screen
// space so the drag feels the same at 25% and 200%.
function nearest(box, targets, axis, size, delta, tolerance) {
  let hit = null;
  for (const target of targets) {
    for (const a of [0, 1, 0.5]) {
      const point = box[axis] + delta + a * box[size];
      // Match edges to either edge, and centres to centres.
      for (const b of a === 0.5 ? [0.5] : [0, 1]) {
        const line = target[axis] + b * target[size];
        const diff = line - point;
        if (Math.abs(diff) > tolerance || (hit && Math.abs(diff) > Math.abs(hit.diff) + 1e-7)) continue;
        if (hit && Math.abs(hit.diff - diff) < 1e-7 && Math.abs(hit.line - line) < 1e-7)
          hit.others.push(target);
        else if (!hit || Math.abs(diff) < Math.abs(hit.diff) - 1e-7) hit = { diff, line, others: [target] };
      }
    }
  }
  return hit;
}

export function snapMove(box, targets, dx, dy, zoom, constrain = false) {
  const lockX = constrain && Math.abs(dy) > Math.abs(dx);
  const lockY = constrain && !lockX;
  const vertical = lockX ? null : nearest(box, targets, "x", "w", dx, 5 / zoom);
  const horizontal = lockY ? null : nearest(box, targets, "y", "h", dy, 5 / zoom);
  const x = lockX ? 0 : dx + (vertical?.diff ?? 0);
  const y = lockY ? 0 : dy + (horizontal?.diff ?? 0);
  const guides = [];
  function guide(hit, axis, size, delta) {
    if (!hit) return;
    const start = box[axis] + delta;
    const from = Math.min(start, ...hit.others.map((t) => t[axis]));
    const to = Math.max(start + box[size], ...hit.others.map((t) => t[axis] + t[size]));
    guides.push({ axis, line: hit.line, from, to });
  }
  guide(vertical, "y", "h", y);
  guide(horizontal, "x", "w", x);
  return { x, y, guides };
}

// A frame carries its contents. A group counts as one object next to
// other objects, but can still be arranged internally on its own.
export function arrangeBlocks(nodes, picked, measure, contained) {
  const selected = picked.filter((n) => !n.locked && !n.hidden);
  const selectedSet = new Set(selected);
  const frames = selected.filter((n) => n.kind === "frame").sort((a, b) => b.w * b.h - a.w * a.h);
  const buckets = new Map();
  const singleGroup = selected.every((n) => n.group === selected[0].group);
  const add = (key, n) => {
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(n);
  };
  for (const n of nodes) {
    if (n.locked) continue;
    const parent = frames.find(
      (f) => n !== f && (n.kind !== "frame" || f.w * f.h > n.w * n.h) && contained(f, n),
    );
    if (parent) add(parent, n);
    else if (selectedSet.has(n)) add(singleGroup || !n.group || n.kind === "frame" ? n : n.group, n);
  }
  return [...buckets].map(([key, items]) => {
    const frame = key.kind === "frame" ? key : null;
    return { items, box: measure(frame ? [frame] : items.filter((item) => !item.hidden)) };
  });
}

export function arrange(blocks, action) {
  if (blocks.length < 2) return;
  const vertical = ["align-y", "align-top", "align-bottom", "space-y"].includes(action);
  const axis = vertical ? "y" : "x",
    size = vertical ? "h" : "w";
  const start = Math.min(...blocks.map((b) => b.box[axis]));
  const end = Math.max(...blocks.map((b) => b.box[axis] + b.box[size]));
  const shift = ({ items, box }, to) => {
    const diff = to - box[axis];
    for (const node of items) node[axis] += diff;
  };
  if (action.startsWith("space-")) {
    if (blocks.length < 3) return;
    const sorted = blocks.slice().sort((a, b) => a.box[axis] - b.box[axis]);
    const last = sorted.at(-1).box;
    const gap =
      (last[axis] + last[size] - start - sorted.reduce((sum, { box }) => sum + box[size], 0)) /
      (sorted.length - 1);
    let cursor = start;
    for (const block of sorted) {
      shift(block, cursor);
      cursor += block.box[size] + gap;
    }
    return;
  }
  for (const block of blocks) {
    const limit = end - block.box[size];
    const target = ["align-top", "align-left"].includes(action)
      ? start
      : ["align-bottom", "align-right"].includes(action)
        ? limit
        : (start + limit) / 2;
    shift(block, target);
  }
}
