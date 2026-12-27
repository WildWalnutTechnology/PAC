import * as Y from "yjs";

// The synced document may arrive before Tiptap. Only show a short, contiguous
// prefix we can reproduce faithfully, leaving rich blocks and revisions to the editor.
export function openingBlocks(doc) {
  const blocks = [];
  const root = doc.getXmlFragment("default");
  for (const node of root.slice(0, 16)) {
    if (!(node instanceof Y.XmlElement) || node.getAttribute("suggest")) break;
    const heading = node.nodeName === "heading";
    if (!heading && node.nodeName !== "paragraph") break;
    const level = Number(node.getAttribute("level"));
    if (heading && (!Number.isInteger(level) || level < 1 || level > 6)) break;
    let text = "";
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlText) || child.length > 4096) return blocks;
      for (const part of child.toDelta()) {
        if (typeof part.insert !== "string" || part.attributes) return blocks;
        text += part.insert;
      }
    }
    blocks.push({ tag: heading ? `h${level}` : "p", text });
  }
  return blocks;
}
