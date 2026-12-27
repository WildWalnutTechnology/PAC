import { ui } from "./i18n.js";
import { cleanNote, limits } from "./attributes.js";
import { mapStyle } from "./serialize.js";
import { topicIndex, validRelations } from "./relations.js";

export const structures = {
  standard: "org.xmind.ui.map.unbalanced", right: "org.xmind.ui.logic.right",
  left: "org.xmind.ui.logic.left", downward: "org.xmind.ui.org-chart.down",
};
export const extension = "org.pac.mindmap.display";
export const markers = {
  "⭐": "star-red", "💡": "symbol-idea", "🔥": "symbol-fire", "🎯": "symbol-target",
  "⚠️": "symbol-important", "❓": "symbol-question", "✅": "symbol-right",
  "❤️": "symbol-heart", "⛔": "symbol-stop", "1️⃣": "priority-1", "2️⃣": "priority-2",
  "3️⃣": "priority-3", "4️⃣": "priority-4",
};

const utf8 = new TextEncoder();
const encode = (obj) => utf8.encode(JSON.stringify(obj));
const label = (item) => (item.data?.topic?.children ?? []).map((c) => c.text ?? "").join("");

// Modern XMind archive. Native fields remain useful in other editors even if
// they discard our optional display extension. Omit private references.
export function toXMind(root, zipSync) {
  const id = () => Array.from(crypto.getRandomValues(new Uint8Array(13)), (b) => b.toString(16).padStart(2, "0")).join("");
  const ids = new Map(Array.from(topicIndex(root).keys(), (key) => [key, id()]));
  const sheetId = id();
  const files = {};
  const images = new Map();
  const relationships = [];
  function resource(pic) {
    if (!images.has(pic.src)) {
      const [type, content] = pic.src.split(",");
      const path = "resources/" + id() + "." + type.slice(11, -7).replace("jpeg", "jpg");
      files[path] = Uint8Array.from(atob(content), (c) => c.charCodeAt(0));
      images.set(pic.src, "xap:" + path);
    }
    return { src: images.get(pic.src), width: pic.width, height: pic.height, align: "top" };
  }
  function topic(item) {
    const note = cleanNote(item.pacNote) ?? {};
    const data = { id: ids.get(item.id), class: "topic", title: label(item) };
    if (item === root) data.structureClass = structures[root.layout] ?? structures.standard;
    if (item.isCollapsed) data.branch = "folded";
    if (note.description) data.notes = { plain: { content: note.description } };
    if (note.link) data.href = note.link;
    if (note.picture) data.image = resource(note.picture);
    const marks = [];
    if (note.done) marks.push({ markerId: "task-done" });
    if (markers[note.icon]) marks.push({ markerId: markers[note.icon] });
    if (marks.length) data.markers = marks;
    const properties = {};
    if (note.bold) properties["fo:font-weight"] = "bold";
    if (note.italic) properties["fo:font-style"] = "italic";
    if (note.underline) properties["fo:text-decoration"] = "underline";
    if (note.size) properties["fo:font-size"] = note.size + "pt";
    if (note.color) properties["fo:color"] = note.color;
    if (note.highlight) properties["svg:fill"] = note.highlight;
    if (Object.keys(properties).length) data.style = { id: id(), type: "topic", properties };
    const content = JSON.stringify({
      ...(item === root ? mapStyle(root) : {}), icon: note.icon, branch: item.pacColor,
    });
    if (content !== "{}") data.extensions = [{ provider: extension, content }];
    if (item.pacRelations && validRelations(item.pacRelations, item.id)) {
      for (const edge of item.pacRelations) {
        if (!ids.has(edge.to)) continue;
        const props = {
          "line-pattern": edge.line === "solid" ? "solid" : "dash",
          "arrow-begin-class": edge.arrow === "both" ? "org.xmind.arrowShape.normal" : "org.xmind.arrowShape.none",
          "arrow-end-class": edge.arrow === "none" ? "org.xmind.arrowShape.none" : "org.xmind.arrowShape.normal",
        };
        if (edge.color) props["line-color"] = edge.color;
        relationships.push({
          id: id(), class: "relationship", end1Id: data.id, end2Id: ids.get(edge.to), title: edge.label ?? "",
          style: { id: id(), type: "relationship", properties: props },
        });
      }
    }
    if (item.children.length) data.children = { attached: item.children.map(topic) };
    return data;
  }
  const sheet = { id: sheetId, class: "sheet", title: label(root) || ui("思维导图"), rootTopic: topic(root), relationships };
  files["content.json"] = encode([sheet]);
  files["metadata.json"] = encode({ creator: { name: "PAC" }, activeSheetId: sheetId });
  files["manifest.json"] = encode({ "file-entries": Object.fromEntries(Object.keys(files).map((key) => [key, {}])) });
  const bytes = zipSync(files, { level: 6 });
  if (bytes.length > limits.file) throw new Error(ui("文件超过 5 MB，请聚焦较小的分支后再导出"));
  return bytes;
}
