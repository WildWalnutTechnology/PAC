import { ui } from "./i18n.js";
import { annotate, change, child, countRight, insert, locate, withColor, type Note, type Placement, type Topic } from "./model.ts";
import { same } from "./merge.js";

type Entry = { item: Topic; parent?: Topic; index: number };
export type Selection = ReturnType<typeof selection>;

// Text style and task changes apply to the exact selection. Structural edits
// instead operate on disjoint subtrees in document order, including folded
// descendants. A selected child of a selected parent is never copied twice.
export function selection(branch: Topic, ids: ReadonlySet<string>) {
  const items: Topic[] = [];
  const roots: Entry[] = [];
  const covered = new Set<string>();
  function visit(item: Topic, inside: boolean, parent?: Topic, index = 0) {
    if (ids.has(item.id)) {
      items.push(item);
      if (!inside) roots.push({ item, parent, index });
      inside = true;
    }
    if (inside) covered.add(item.id);
    item.children.forEach((node, i) => visit(node, inside, item, i));
  }
  visit(branch, false);
  const first = roots[0];
  const common: Note = {};
  for (const key of ["bold", "italic", "underline", "done", "size", "color", "highlight", "icon"] as const) {
    const value = items[0]?.pacNote?.[key];
    if (value !== undefined && items.every((item) => item.pacNote?.[key] === value)) Object.assign(common, { [key]: value });
  }
  const movable = !!first?.parent;
  const groupable = movable && roots.length > 1 && roots.every((entry) => entry.parent === first.parent);
  return { branch: branch.id, ids, roots, covered, items, common, movable, groupable };
}

export function formatSelection(root: Topic, selected: Selection, patch: Note) {
  let count = 0;
  function visit(node: Topic): Topic {
    let updated = node;
    if (selected.ids.has(node.id)) {
      count++;
      updated = annotate(node, patch);
    }
    if (!node.children.length) return updated;
    const children = node.children.map(visit);
    return children.every((c, i) => c === node.children[i]) ? updated : { ...updated, children };
  }
  const next = change(root, selected.branch, visit);
  return count === selected.ids.size ? next : root;
}

// Validate the entire cut/delete snapshot, including children that may have
// been added by others while the confirmation or clipboard was open.
function checked(root: Topic, selected: Selection) {
  if (!selected.movable) return;
  const branch = locate(root, selected.branch)?.node;
  if (!branch) return;
  const current = selection(branch, selected.ids);
  if (current.roots.length !== selected.roots.length || !current.roots.every(({ item, parent }, index) => {
    const expected = selected.roots[index];
    return expected.parent?.id === parent?.id && same(item, expected.item);
  })) return;
  return current;
}

function detach(root: Topic, current: Selection) {
  const omit = new Set(current.roots.map((entry) => entry.item.id));
  function visit(node: Topic): Topic {
    if (!node.children.length) return node;
    let right = countRight(node), changed = false;
    const children: Topic[] = [];
    for (const [index, item] of node.children.entries()) {
      if (omit.has(item.id)) {
        changed = true;
        if (node === root && index < countRight(node)) right--;
      } else {
        const next = visit(item);
        changed ||= next !== item;
        children.push(node === root ? withColor(next, index) : next);
      }
    }
    if (!changed) return node;
    return { ...node, children, ...(node === root ? { rightNodeCount: right } : {}) };
  }
  return visit(root);
}

export function removeSelection(root: Topic, selected: Selection) {
  const current = checked(root, selected);
  return current ? detach(root, current) : root;
}

export function moveSelection(root: Topic, selected: Selection, target: string, where: Placement) {
  const current = checked(root, selected);
  if (!current || current.covered.has(target) || (selected.branch === target && where !== "inside")) return root;
  const branch = locate(root, selected.branch)!.node;
  if (!locate(branch, target)) return root;
  const nodes = current.roots.map(({ item, parent, index }) => parent === root ? withColor(item, index) : item);
  const result = insert(detach(root, current), target, nodes, where);
  return same(result, root) ? root : result;
}

export function groupSelection(root: Topic, selected: Selection) {
  const current = checked(root, selected);
  if (!current?.groupable) return;
  const first = current.roots[0];
  const parent = first.parent!;
  const omit = new Set(current.roots.map((entry) => entry.index));
  const ordered = parent === root ? parent.children.map(withColor) : parent.children;
  const added = { ...child(ui("父主题"), current.roots.map((entry) => ordered[entry.index])), pacColor: ordered[first.index].pacColor };
  const children = ordered.flatMap((item, i) => i === first.index ? [added] : omit.has(i) ? [] : [item]);
  const split = countRight(parent);
  const removedRight = current.roots.slice(1).filter((entry) => entry.index < split).length;
  const next = change(root, parent.id, (item) => ({
    ...item, children, ...(parent === root ? { rightNodeCount: split - removedRight } : {}),
  }));
  return { root: next, added };
}
