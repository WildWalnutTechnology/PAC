import { buildNode, editableTopics, parseTree } from "@t3tools/pac-mindmap/tree";
import { cleanNote } from "@t3tools/pac-mindmap/attributes";
import { topicText } from "@t3tools/pac-mindmap/edits";
import { randomUUID } from "./random.js";

export { topicText };

// Only the portable text form creates new ids. The regular :::board payload retains all ids and Plait data.
export function parseMindnote(body, kind, options) {
  const outline = parseTree(body);
  const style = { id: randomUUID, view: kind === "mindnote" ? "outline" : "map" };
  for (const [, key, value] of options.matchAll(/\b(layout|theme|shape|line|view)="([a-z]+)"/g)) style[key] = value;
  return { mode: "mindmap", height: 460, data: { children: [buildNode(outline, style)] } };
}

export function mindRoot(attrs) {
  const nodes = attrs?.data?.children;
  if (attrs?.mode !== "mindmap" || !Array.isArray(nodes) || nodes.length !== 1) return null;
  const root = nodes[0];
  if (!["mindmap", "mind"].includes(root?.type)) return null;
  // Existing board blocks include free drawings and legacy rich-text topics. Leave those intact.
  function valid(node, depth) {
    return depth <= 100 && typeof node?.id === "string" && Array.isArray(node.data?.topic?.children) &&
      Array.isArray(node.children) && node.children.every((child) => valid(child, depth + 1));
  }
  return valid(root, 0) ? root : null;
}

// Index the plain title and description of a topic together. The index must
// neither retain pictures nor return matches spanning two unrelated topics.
export function indexedTopics(node) {
  const root = mindRoot(node.attrs);
  if (!root) return;
  const entries = [];
  const interactive = (!node.attrs.data.theme?.themeColorMode || node.attrs.data.theme.themeColorMode === "default") && editableTopics(root);
  function add(item) {
    const title = topicText(item);
    const note = cleanNote(item.pacNote);
    const links = [];
    for (const ref of note?.references ?? []) {
      if (ref.kind === "doc" && title.includes("@" + ref.label)) links.push(ref.id);
    }
    entries.push({
      ...(interactive && /^[\w-]{1,128}$/.test(item.id) ? { topicId: item.id } : {}),
      text: note?.description ? title + "\n" + note.description : title,
      links,
    });
    item.children.forEach(add);
  }
  add(root);
  if (interactive) return entries;
  // Rich Plait boards are still opened at their original block.
  return [{ text: entries.map((entry) => entry.text).join("\n"), links: entries.flatMap((entry) => entry.links) }];
}

// A boardBlock stores its drawing in one Yjs value. Keep a short ancestry of edit
// ids so an editor can tell a concurrent branch from a later edit or an undo.
// Only ids travel with the drawing. The local editor holds the merge bases.
export function mindLineage(data) {
  const ids = data?.pacMindEdits;
  return Array.isArray(ids) && ids.length && ids.length <= 16 &&
    ids.every((id) => typeof id === "string" && id.length <= 128)
    ? ids : [data?.children?.[0]?.id];
}

export function withMindEdit(data, root) {
  return { ...data, children: [root], pacMindEdits: [randomUUID(), ...mindLineage(data).slice(0, 15)] };
}
