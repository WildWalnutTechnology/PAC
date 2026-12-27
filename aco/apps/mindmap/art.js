import { connector } from "./geometry.js";
import { themes } from "./tree.js";

// Use the host's React.createElement, both in the live SVG and with react-dom/server for offline exports.
// The interactive hit areas, resize handles, comment pins and the current selection live outside this layer.
export function drawScene(h, scene, dark) {
  const root = scene.boxes[0].item;
  const palette = themes[root.pacTheme ?? "colorful"].colors;
  const accent = (index) => palette[index % palette.length] ?? palette[0];
  const paper = dark ? "#1a1a1a" : "#ffffff";
  const ink = dark ? "#edf0f5" : "#232936";
  const relations = scene.relations ?? [];
  const connections = relations.map(({ edge, from, d, start, end, x, y, width, shown }) => {
    const color = edge.color ?? (dark ? "#9aaeff" : "#586fc0");
    return h("g", { key: JSON.stringify([from, edge.to]), fill: "none", stroke: color,
      strokeLinecap: "round", strokeLinejoin: "round", strokeWidth: 1.7, "data-relation": "" },
      edge.label && h("title", null, edge.label),
      h("path", { d, strokeDasharray: edge.line === "solid" ? undefined : "5 4" }),
      edge.arrow !== "none" && h("path", { d: end }),
      edge.arrow === "both" && h("path", { d: start }),
      shown && h("g", { transform: "translate(" + x + " " + y + ")" },
        h("rect", { x: -width / 2, y: -11, width, height: 22, rx: 6, strokeWidth: 1, strokeOpacity: .5, fill: paper }),
        h("text", { textAnchor: "middle", y: 4, fill: ink, stroke: "none", fontSize: 12, fontWeight: 400 }, shown)));
  });
  const branches = h("g", { fill: "none", strokeLinecap: "round", strokeLinejoin: "round" },
    (scene.edges ?? scene.boxes).map((box) => box.parent && h("path", {
      key: box.item.id, d: connector(box, scene.vertical, root.branchShape === "polyline"),
      stroke: accent(box.color), strokeWidth: box.depth === 1 ? 2.7 : 1.7, strokeOpacity: dark ? 1 : .85,
    })));
  const nodes = scene.boxes.map((box) => {
    const { item, width, height, lines, lineHeight, depth, underline } = box;
    const note = item.pacNote;
    const color = box.muted ? dark ? "#626875" : "#929ba9" : accent(box.color);
    const contentY = -height / 2 + box.titleY;
    const textColor = box.muted ? depth === 0 ? "#ffffff" : dark ? "#acb1bc" : "#747d8f" :
      note?.color ?? (note?.highlight ? "#232936" : depth === 0 ? "#ffffff" : ink);
    const decoration = [note?.underline && "underline", note?.done && "line-through"].filter(Boolean).join(" ");
    const rx = root.pacShape === "pill" ? Math.min(height / 2, 26) : depth === 0 ? 10 : 7;
    const shape = { x: -width / 2, y: -height / 2, width, height, rx };
    const background = depth === 0 ? h("rect", { ...shape, fill: color }) : underline ?
      h("path", { d: "M" + (-width / 2) + " " + height / 2 + "h" + width, stroke: color, strokeWidth: 1.7, strokeOpacity: .85 }) :
      h("g", null, h("rect", { ...shape, fill: paper }), h("rect", {
        ...shape, fill: color, fillOpacity: depth === 1 ? dark ? .25 : .12 : .04,
        stroke: color, strokeWidth: 1.2, strokeOpacity: depth === 1 ? .65 : .45,
      }));
    const highlight = note?.highlight && !box.muted && box.lineWidths.map((w, i) => h("rect", {
      key: i, x: -w / 2 - 2, width: w + 4, height: lineHeight - 2, y: contentY + i * lineHeight + 1, rx: 2, fill: note.highlight,
    }));
    const title = h("text", {
      textAnchor: "middle", fill: textColor, textDecoration: decoration || undefined, fontStyle: note?.italic ? "italic" : undefined,
      fontSize: box.font, fontWeight: box.weight, xmlSpace: "preserve",
    }, lines.map((line, i) => h("tspan", { key: i, x: 0, y: contentY + (i + .5) * lineHeight + box.font * .36 }, line)));
    const link = note?.link && h("a", { href: note.link, target: "_blank", rel: "noreferrer", tabIndex: -1 },
      h("title", null, note.link),
      h("path", {
        transform: `translate(${width / 2 - 21} ${contentY + lineHeight / 2 - 7})`, fill: "none",
        stroke: depth ? color : "#fff", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round",
        d: "M6 3H3a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V9 M6 9l7-7 M8 2h5v5",
      }));
    const description = !!box.description.length && h("text", {
      textAnchor: "middle", fill: depth === 0 ? "#fff" : ink, opacity: depth === 0 ? .9 : .7,
      fontSize: 12, fontWeight: 400, xmlSpace: "preserve",
    }, box.description.map((line, i) => h("tspan", { key: i, x: 0, y: contentY + lineHeight * lines.length + 17 * (i + 1) }, line)));
    const image = box.image && note?.picture && h("image", {
      href: note.picture.src, x: -box.image.width / 2, y: -height / 2 + box.image.top,
      width: box.image.width, height: box.image.height, opacity: box.muted ? .6 : 1,
    });
    return h("g", { key: item.id, transform: `translate(${box.x} ${box.y})` },
      underline && !!relations.length && h("rect", { ...shape, fill: paper }),
      background, highlight, title, link, description, image);
  });
  return h("g", null, branches, connections, nodes);
}
