import { cleanNote } from "./attributes.js";
import { countRight } from "./tree.js";
import { validRelations } from "./relations.js";

const label = (item) => (item.data?.topic?.children ?? []).map((c) => c.text ?? "").join("");

const xml = (text) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
  .replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;");

export function toFreeMind(root) {
  let seq = 0;
  const ids = new Map(), targets = new Map();
  function index(item) {
    const id = "ID_" + (++seq);
    ids.set(item, id);
    targets.set(item.id, id);
    item.children.forEach(index);
  }
  index(root);
  function node(item, side) {
    const note = cleanNote(item.pacNote) ?? {};
    let attrs = ' ID="' + ids.get(item) + '" TEXT="' + xml(label(item)) + '"';
    if (side) attrs += ' POSITION="' + side + '"';
    if (item.isCollapsed) attrs += ' FOLDED="true"';
    if (note.color) attrs += ' COLOR="' + xml(note.color) + '"';
    if (note.highlight) attrs += ' BACKGROUND_COLOR="' + xml(note.highlight) + '"';
    if (note.link) attrs += ' LINK="' + xml(note.link) + '"';
    const fields = [];
    if (note.bold || note.italic || note.size) fields.push('<font NAME="SansSerif" SIZE="' + (note.size ?? 14) + '"'
      + (note.bold ? ' BOLD="true"' : "") + (note.italic ? ' ITALIC="true"' : "") + '/>');
    if (note.done) fields.push('<icon BUILTIN="button_ok"/>');
    if (item.pacRelations && validRelations(item.pacRelations, item.id)) {
      for (const edge of item.pacRelations) {
        const to = targets.get(edge.to);
        if (!to) continue;
        fields.push('<arrowlink DESTINATION="' + to + '" STARTARROW="' + (edge.arrow === "both" ? "Default" : "None") +
          '" ENDARROW="' + (edge.arrow === "none" ? "None" : "Default") + '"' +
          (edge.color ? ' COLOR="' + edge.color + '"' : "") +
          (edge.label ? ' MIDDLE_LABEL="' + xml(edge.label) + '"' : "") +
          ' LINE_STYLE="' + (edge.line === "solid" ? "SOLID" : "DASHES") + '"/>');
      }
    }
    if (note.description) fields.push('<richcontent TYPE="NOTE"><html><head></head><body><p>' +
      note.description.split("\n").map(xml).join("<br/>") + '</p></body></html></richcontent>');
    // Keep portable properties in native FreeMind elements. Additional styling stays in one hidden attribute.
    const extra = {
      ...(item === root ? { layout: root.layout, shape: root.pacShape, theme: root.pacTheme, line: root.branchShape } : {}),
      branch: item.pacColor, underline: note.underline, icon: note.icon, picture: note.picture,
      autoSize: !note.size && (note.bold || note.italic) ? true : undefined,
    };
    const packed = JSON.stringify(extra);
    if (packed !== "{}") fields.push('<attribute NAME="PAC" VALUE="' + xml(packed) + '"/>');
    item.children.forEach((n, i) => {
      const left = root.layout === "left" || (root.layout === "standard" && i >= countRight(root));
      fields.push(node(n, item === root ? (left ? "left" : "right") : undefined));
    });
    return "<node" + attrs + ">\n" + fields.join("\n") + "\n</node>";
  }
  return '<map version="1.0.1">\n<attribute_registry SHOW_ATTRIBUTES="hide"/>\n' + node(root) + "\n</map>\n";
}

export function toMarkdown(root) {
  function lines(item, depth) {
    const pad = "  ".repeat(Math.max(0, depth - 1));
    const text = (item.pacNote?.done ? "[x] " : "") + label(item).replaceAll("\n", " ");
    const result = [(depth ? pad + "- " : "# ") + text];
    if (item.pacNote?.description) {
      result.push(...item.pacNote.description.split("\n").map((line) => pad + "  > " + line));
    }
    return [...result, ...item.children.map((n) => lines(n, depth + 1))].join("\n");
  }
  return lines(root, 0) + "\n";
}

// Use document-local identifiers. A file can only point to topics in this
// export (important for exporting a focused branch of a larger map).
export function mapStyle(root) {
  return {
    layout: root.layout, right: countRight(root), theme: root.pacTheme,
    shape: root.pacShape, line: root.branchShape,
  };
}

export function toOPML(root) {
  const ids = new Map();
  function index(item) {
    ids.set(item.id, String(ids.size + 1));
    item.children.forEach(index);
  }
  index(root);
  function outline(item, depth) {
    const note = cleanNote(item.pacNote) ?? {};
    const args = { text: label(item), pacId: ids.get(item.id) };
    if (note.description) args._note = note.description;
    if (note.done) args._status = "checked";
    if (note.link) Object.assign(args, { type: "link", url: note.link });
    if (item.isCollapsed) args._collapsed = "true";
    const meta = {
      ...(item === root ? mapStyle(root) : {}), branch: item.pacColor, picture: note.picture,
      icon: note.icon, bold: note.bold, italic: note.italic, underline: note.underline,
      color: note.color, highlight: note.highlight, size: note.size,
    };
    const packed = JSON.stringify(meta);
    if (packed !== "{}") args.pacStyle = packed;
    if (item.pacRelations?.length && validRelations(item.pacRelations, item.id)) {
      const edges = item.pacRelations.filter((e) => ids.has(e.to)).map((e) => ({ ...e, to: ids.get(e.to) }));
      if (edges.length) args.pacRelations = JSON.stringify(edges);
    }
    const attributes = Object.entries(args).map(([k, v]) => ' ' + k + '="' + xml(v) + '"').join("");
    const pad = "  ".repeat(depth);
    const start = pad + "<outline" + attributes;
    if (!item.children.length) return start + "/>";
    return start + ">\n" + item.children.map((n) => outline(n, depth + 1)).join("\n") + "\n" + pad + "</outline>";
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n  <head><title>' + xml(label(root)) +
    '</title></head>\n  <body>\n' + outline(root, 2) + '\n  </body>\n</opml>\n';
}
