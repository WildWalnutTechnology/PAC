import { ui } from "./i18n.js";
import type { Reference } from "./attributes.js";
import { annotate, change, child, insert, label, locate, remove, rename, type Topic } from "./model.ts";
import { same } from "./merge.js";

export type Add = "child" | "sibling" | "parent" | "before";
export type Finish = "cancel" | "save" | "indent" | "outdent" | "blur" | "previous" | "next" | "removeEmpty" | Add | { split: number };
export type Draft = {
  id: string; initial: string; text: string; caret?: number; fresh?: boolean; fixedEditWidth?: boolean;
  initialRefs?: Reference[]; references?: Reference[]; initialLink?: string; pastedLink?: { text: string; url: string };
};
export type Result = { root: Topic; added?: Topic; caret?: number };

export function addTopic(root: Topic, branchId: string, item: Topic, kind: Add, tail?: Topic): Result {
  if (kind === "parent" && item.id === branchId) return { root };
  const added = tail ?? child(kind === "parent" ? ui("父主题") : item.id === root.id ? ui("分支主题") : ui("子主题"));
  if (kind === "parent") {
    return { added, root: change(root, item.id, (node) => ({ ...added, pacColor: node.pacColor, children: [node] })) };
  }
  const inside = item.id === branchId || kind === "child";
  const first = tail && inside && item.children[0];
  const next = first ? insert(root, first.id, [added], "before")
    : insert(root, item.id, [added], inside ? "inside" : kind === "before" ? "before" : "after");
  return { root: next, added, caret: tail ? 0 : undefined };
}

// Compute the title change and the structural edit on one fresh host snapshot.
// Undefined signals a concurrent edit to the same content. A split retains the
// original id, children, pictures, task state and discussion on the first half.
export function commitDraft(root: Topic, branchId: string, draft: Draft, action: Finish): Result | undefined {
  const node = locate(root, draft.id)?.node;
  if (!node) return;
  if (action === "removeEmpty") {
    if (draft.fresh && !draft.text && node.id !== branchId && !node.children.length &&
        !node.pacNote && label(node) === draft.initial) return { root: remove(root, node.id) };
    return;
  }

  const split = typeof action === "object" ? action.split : draft.text.length;
  const left = draft.text.slice(0, split).trim();
  const right = draft.text.slice(split).trim();
  const text = left && right ? left : draft.text.trim();
  const pasted = draft.pastedLink;
  const link = pasted && text.includes(pasted.text) ? pasted.url : undefined;
  const matching = (refs: Reference[] | undefined, part: string) => refs?.filter((ref) => part.includes("@" + ref.label));
  const refs = matching(draft.references, text);
  const changedRefs = !same(refs, draft.initialRefs);
  const note = node.pacNote ?? {};
  let next = root;
  if (text && (text !== draft.initial || changedRefs || link)) {
    if ((label(node) !== draft.initial && (label(node) !== text || !!right)) ||
        (changedRefs && !same(draft.initialRefs, note.references)) ||
        (link && draft.initialLink !== note.link && link !== note.link)) return;
    const renamed = label(node) === text ? node : rename(node, text);
    const updated = annotate(renamed, {
      references: changedRefs ? refs : matching(note.references, text), ...(link && { link }),
    });
    if (updated !== node) next = change(root, node.id, () => updated);
  }
  if (left && right) {
    const { size, color, highlight, bold, italic, underline } = note;
    const tail = annotate(child(right), {
      size, color, highlight, bold, italic, underline, references: matching(draft.references, right),
      ...(pasted && right.includes(pasted.text) && { link: pasted.url }),
    });
    return addTopic(next, branchId, node, "sibling", tail);
  }
  if (typeof action === "object") action = right && node.id !== branchId ? "before" : "sibling";
  if (action === "sibling" || action === "child" || action === "parent" || action === "before") {
    return addTopic(next, branchId, node, action);
  }
  return { root: next };
}
