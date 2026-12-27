// Cross-links use topic IDs, never branch positions or drawing coordinates.
// Keep their payload separate from the structural tree and from URL hyperlinks.
/** @typedef {{ to: string, label?: string, color?: string, line?: "solid" | "dashed", arrow?: "end" | "both" | "none" }} Relation */
export const maxRelations = 500;
export const relationLabelLength = 80;

export function validRelations(value, source) {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > maxRelations) return false;
  const seen = new Set();
  for (const entry of value) {
    if (!entry || typeof entry.to !== "string" || !entry.to || entry.to.length > 256 ||
        entry.to === source || seen.has(entry.to) ||
        Object.keys(entry).some((key) => !["to", "label", "line", "color", "arrow"].includes(key)) ||
        (entry.label !== undefined && (typeof entry.label !== "string" || entry.label.length > relationLabelLength || /[\r\n]/.test(entry.label))) ||
        (entry.line !== undefined && !["solid", "dashed"].includes(entry.line)) ||
        (entry.arrow !== undefined && !["both", "none", "end"].includes(entry.arrow)) ||
        (entry.color !== undefined && (typeof entry.color !== "string" || !/^#[a-f0-9]{6}$/i.test(entry.color)))) return false;
    seen.add(entry.to);
  }
  return true;
}

/** @returns {Map<string, import("./model.ts").Topic>} */
export function topicIndex(root) {
  const nodes = new Map();
  function walk(node) {
    nodes.set(node.id, node);
    node.children.forEach(walk);
  }
  walk(root);
  return nodes;
}

export function withRelations(item, edges) {
  const next = { ...item };
  if (edges.length) next.pacRelations = edges;
  else delete next.pacRelations;
  return next;
}

// Remove edges to deleted topics only after the entire edit. Moving a subtree
// first detaches and then inserts it, so pruning during detach would lose links.
export function pruneRelations(root) {
  const linked = (node) => !!node.pacRelations?.length || node.children.some(linked);
  if (!linked(root)) return root;
  const nodes = topicIndex(root);
  function visit(item) {
    const children = item.children.map(visit);
    let next = children.every((node, i) => node === item.children[i]) ? item : { ...item, children };
    if (item.pacRelations?.some((edge) => !nodes.has(edge.to))) {
      next = withRelations(next, item.pacRelations.filter((edge) => nodes.has(edge.to)));
    }
    return next;
  }
  return visit(root);
}

export function remapRelations(items, ids) {
  function walk(item) {
    if (item.pacRelations) {
      item.pacRelations = item.pacRelations.flatMap((edge) => {
        const to = ids.get(edge.to);
        return to && to !== item.id ? [{ ...edge, to }] : [];
      });
      if (!item.pacRelations.length) delete item.pacRelations;
    }
    item.children.forEach(walk);
  }
  items.forEach(walk);
}

// For two editors adding links from the same topic, merge by destination.
// An explicit removal beats an unchanged edge, as for other note properties.
export function mergeRelations(base = [], primary = [], other = [], same) {
  const index = (entries) => new Map(entries.map((item) => [item.to, item]));
  const before = index(base), a = index(primary), b = index(other);
  const merged = [];
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const entry = same(before.get(id), a.get(id)) ? b.get(id) : a.get(id);
    if (entry) merged.push(entry);
  }
  return merged;
}
