import { limits } from "@t3tools/pac-mindmap/attributes";
import { isMindRoot } from "@t3tools/pac-mindmap/edits";
import { same } from "@t3tools/pac-mindmap/merge";
import { badInput, editableTopics, withinBudget } from "@t3tools/pac-mindmap/tree";

// Big boards can exceed the browser's 64 KiB keepalive budget after adding a
// single picture. Send changed topic records and child order separately. A
// patch always addresses ONE map in one exact version of a board.
const ids = (nodes) => nodes.map((node) => node.id);

export function mindPatch(before, children) {
  if (before.length !== children.length) return null;
  let patch = null;
  for (const [i, root] of children.entries()) {
    const old = before[i];
    if (same(root, old)) continue;
    if (patch || !isMindRoot(root) || root.id !== old?.id || root.type !== old.type) return null;
    const previous = editableTopics(old), next = editableTopics(root);
    if (!previous || !next) return null;
    const edits = [];
    for (const [id, node] of next) {
      const { children: kids, ...fields } = node;
      const { children: oldKids, ...oldFields } = previous.get(id) ?? {};
      const order = ids(kids);
      const record = { id };
      if (!oldKids || !same(order, ids(oldKids))) record.order = order;
      if (!same(fields, oldFields)) {
        const note = fields.pacNote;
        if (note?.picture?.src && note.picture.src === oldFields.pacNote?.picture?.src) {
          fields.pacNote = { ...note, picture: { ...note.picture, src: null } };
        }
        record.fields = fields;
      }
      if (record.order || record.fields) edits.push(record);
    }
    patch = { rootId: root.id, edits };
  }
  return patch;
}

// The server calls this inside the board's versioned store transaction.
// Validate the rebuilt tree before committing. No reference can duplicate a
// subtree, form a cycle, or read an image from a different topic or board.
export function applyMindPatch(children, patch) {
  const invalid = () => badInput("无效的导图修改，请刷新画板");
  const root = children.find((node) => isMindRoot(node) && node.id === patch?.rootId);
  const previous = root && editableTopics(root);
  if (!previous || !Array.isArray(patch.edits) || !patch.edits.length || patch.edits.length > limits.nodes) invalid();
  const edits = new Map();
  for (const edit of patch.edits) {
    if (!edit || typeof edit.id !== "string" || !edit.id || edits.has(edit.id)) invalid();
    edits.set(edit.id, edit);
  }
  const seen = new Set();
  function rebuild(id, depth) {
    if (seen.has(id) || depth > limits.depth || seen.size >= limits.nodes) invalid();
    seen.add(id);
    const old = previous.get(id);
    const edit = edits.get(id);
    edits.delete(id);
    const node = { ...(edit?.fields ?? old) };
    if (node.id !== id || node.type !== (depth ? "mind_child" : root.type)) invalid();
    const pic = node.pacNote?.picture;
    if (pic?.src === null) {
      node.pacNote = { ...node.pacNote, picture: { ...pic, src: old?.pacNote?.picture?.src } };
    }
    const order = edit?.order ?? (old && ids(old.children));
    if (!Array.isArray(order)) invalid();
    node.children = order.map((key) => rebuild(key, depth + 1));
    return node;
  }
  const next = rebuild(root.id, 0);
  if (edits.size || !editableTopics(next) || !withinBudget(next)) invalid();
  const result = children.map((item) => item === root ? next : item);
  if (new TextEncoder().encode(JSON.stringify(result)).length > limits.file - 128) badInput("画板过大");
  return result;
}
