import { ui } from "./i18n.js";
import { limits } from "./attributes.js";
import { countRight, withinBudget } from "./tree.js";
import { mergeRelations, pruneRelations, validRelations } from "./relations.js";

// Rebuilding a tree can change the insertion order of keys. An order-only
// difference must not trigger another write (or an extra undo step).
export function same(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}
const prefer = (base, local, remote) => same(base, local) ? remote : local;

function indexTree(root) {
  const entries = new Map();
  function visit(node, parent, side) {
    if (!node?.id || entries.has(node.id) || !Array.isArray(node.children)) return false;
    entries.set(node.id, { node, parent, side, order: node.children.map((n) => n.id) });
    return node.children.every((n, i) => visit(n, node.id, node === root && i < countRight(root)));
  }
  return visit(root, null, false) ? entries : null;
}

function mergeFields(base, local, remote) {
  const keys = new Set([...Object.keys(local), ...Object.keys(remote)]);
  const fields = [];
  for (const key of keys) {
    const value = prefer(base?.[key], local[key], remote[key]);
    if (value !== undefined) fields.push([key, value]);
  }
  return Object.fromEntries(fields);
}

/**
 * @typedef {{ rootId: string, id: string, text: string, description?: string,
 *   references?: import("./attributes.js").Reference[], link?: string }} RecoveredText
 * @typedef {{ drafts: RecoveredText[], losingSide: "local" | "remote" }} Recovery
 */
const title = (item) => item?.data?.topic?.children?.[0]?.text;

// Never write competing text into shared data. Keep the losing editor's
// version in a private recovery queue. Only supported plain titles participate.
function resolveText(rootId, base, local, remote, fields, note, recovery) {
  const primary = recovery.losingSide === "local" ? remote : local;
  const losing = primary === remote ? local : remote;
  const competing = (initial, a, b) => a !== b && a !== initial && b !== initial;
  if (![base, local, remote].every((n) => n?.data?.topic?.children?.length === 1 && typeof title(n) === "string")) return;
  const changed = competing(title(base), title(local), title(remote));
  const description = competing(base.pacNote?.description, local.pacNote?.description, remote.pacNote?.description);
  const link = competing(base.pacNote?.link, local.pacNote?.link, remote.pacNote?.link);
  if (!changed && !description && !link) return;
  if (changed) {
    fields.data = primary.data;
    for (const key of ["width", "height"]) if (primary[key] != null) fields[key] = primary[key];
    if (primary.pacNote?.references) note.references = primary.pacNote.references;
    else delete note.references;
  }
  if (description) {
    if (primary.pacNote?.description) note.description = primary.pacNote.description;
    else delete note.description;
  }
  if (link) {
    if (primary.pacNote?.link) note.link = primary.pacNote.link;
    else delete note.link;
  }
  if (changed || (description && losing.pacNote?.description) || (link && losing.pacNote?.link)) {
    recovery.drafts.push({
      rootId, id: losing.id, text: title(losing),
      ...(losing.pacNote?.description && { description: losing.pacNote.description }),
      ...(losing.pacNote?.references && { references: losing.pacNote.references }),
      ...(losing.pacNote?.link && { link: losing.pacNote.link }),
    });
  }
}

function mergeNode(base, local, remote, rootId, recovery) {
  const { children: _a, pacNote: noteA, ...a } = local;
  const { children: _b, pacNote: noteB, ...b } = remote;
  const merged = mergeFields(base, a, b);
  const note = mergeFields(base.pacNote, noteA ?? {}, noteB ?? {});
  if ((base.pacRelations || local.pacRelations || remote.pacRelations) &&
      [base, local, remote].every((node) => validRelations(node.pacRelations, node.id))) {
    const edges = mergeRelations(base.pacRelations, local.pacRelations, remote.pacRelations, same);
    if (edges.length) merged.pacRelations = edges;
    else delete merged.pacRelations;
  }
  if (recovery) resolveText(rootId, base, local, remote, merged, note, recovery);
  if (Object.keys(note).length) merged.pacNote = note;
  return merged;
}

// Retain the side that reordered existing siblings, then insert the other side's additions
// next to their nearest surviving neighbour. Two competing reorders keep the local order.
function orderChildren(children, base = [], local = [], remote = []) {
  const ids = new Set(children);
  const old = new Set(base);
  const reordered = (order) => {
    const present = new Set(order);
    return !same(order.filter((id) => old.has(id) && ids.has(id)), base.filter((id) => present.has(id) && ids.has(id)));
  };
  const [primary, secondary] = !reordered(local) && reordered(remote) ? [remote, local] : [local, remote];
  const anchors = new Set(primary.filter((id) => ids.delete(id)));
  const after = new Map();
  let previous = null;
  for (const id of secondary) {
    if (anchors.has(id)) previous = id;
    else if (ids.delete(id)) {
      if (!after.has(previous)) after.set(previous, []);
      after.get(previous).push(id);
    }
  }
  const sorted = after.get(null) ?? [];
  for (const id of anchors) sorted.push(id, ...(after.get(id) ?? []));
  return sorted.concat([...ids]);
}

/** Merge by stable topic id, including moves. Never mutate snapshots.
 * @param {Recovery} [recovery]
 */
export function mergeMind(base, local, remote, history = [], recovery) {
  const before = indexTree(base), mine = indexTree(local), theirs = indexTree(remote);
  if (!before || !mine || !theirs) return local;
  // An earlier replay may have carried the same new id into two forks. The
  // common root predates that node. Its first known value is the field-level
  // base, e.g. when one tab has already renamed a newly inserted placeholder.
  if (history.length) {
    const additions = new Set([...mine.keys()].filter((id) => !before.has(id) && theirs.has(id)));
    for (const snapshot of history) {
      if (!additions.size) break;
      if (snapshot === base || snapshot === local || snapshot === remote || snapshot.id !== base.id) continue;
      const seen = indexTree(snapshot);
      for (const id of additions) {
        if (!seen?.has(id)) continue;
        before.set(id, seen.get(id));
        additions.delete(id);
      }
    }
  }
  const nodes = new Map();
  const retained = new Set();
  for (const [id, m] of mine) {
    const b = before.get(id), t = theirs.get(id);
    if (!b) nodes.set(id, m);
    else if (!t) {
      if (retained.has(m.parent) || b.parent !== m.parent || !same(m.node, b.node)) {
        retained.add(id);
        nodes.set(id, m);
      }
    } else nodes.set(id, {
      node: mergeNode(b.node, m.node, t.node, base.id, recovery),
      parent: prefer(b.parent, m.parent, t.parent),
      side: prefer(b.side, m.side, t.side),
    });
  }
  for (const [id, t] of theirs) if (!before.has(id) && !mine.has(id)) nodes.set(id, t);

  // A move can target a parent deleted on the other side. Restore the
  // surviving topic's local placement, or lift a new remote branch to its
  // nearest surviving ancestor. Do this before resolving cycles.
  for (const [id, entry] of nodes) {
    if (id === local.id || nodes.has(entry.parent)) continue;
    const tree = mine.has(id) ? mine : theirs;
    let place = tree.get(id);
    while (place.parent && !nodes.has(place.parent)) place = tree.get(place.parent);
    nodes.set(id, { node: entry.node, parent: place.parent ?? local.id, side: place.side });
  }

  // Independent moves can form a cycle (A under B, B under A). Keep the
  // local path for the affected nodes without dropping unrelated edits.
  const grouped = new Map();
  const checked = new Set();
  for (const id of nodes.keys()) {
    let cursor = id;
    const path = new Set();
    while (nodes.has(cursor) && !checked.has(cursor)) {
      if (path.has(cursor)) {
        for (const item of path) {
          let current = item;
          while (mine.has(current) && nodes.has(current) && !checked.has(current)) {
            const { parent, side } = mine.get(current);
            nodes.set(current, { node: nodes.get(current).node, parent, side });
            checked.add(current);
            current = parent;
          }
        }
        break;
      }
      path.add(cursor);
      cursor = nodes.get(cursor).parent;
    }
    for (const item of path) checked.add(item);
  }
  for (const [id, entry] of nodes) {
    if (id === local.id || !nodes.has(entry.parent)) continue;
    const list = grouped.get(entry.parent) ?? [];
    list.push(id);
    grouped.set(entry.parent, list);
  }
  function rebuild(id, depth = 0) {
    if (depth > limits.depth) throw new Error(ui("合并后导图层级过多，请调整分支后重试"));
    const entry = nodes.get(id);
    const ids = orderChildren(grouped.get(id) ?? [], before.get(id)?.order, mine.get(id)?.order, theirs.get(id)?.order);
    const result = { ...entry.node, children: ids.map((key) => rebuild(key, depth + 1)) };
    if (id === local.id) {
      if (result.layout === "standard") {
        const right = ids.filter((key) => nodes.get(key).side);
        const left = ids.filter((key) => !nodes.get(key).side);
        const byId = new Map(result.children.map((child) => [child.id, child]));
        result.children = right.concat(left).map((key) => byId.get(key));
        result.rightNodeCount = right.length;
      } else if (result.rightNodeCount != null) result.rightNodeCount = ids.length;
    }
    return result;
  }
  const merged = rebuild(local.id);
  if (!withinBudget(merged)) throw new Error(ui("合并后导图过大，已保留本地修改，请减少层级或图片后重试"));
  return pruneRelations(merged);
}
