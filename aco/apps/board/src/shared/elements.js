// Pure builders for Plait elements (pac.board). Field names mirror what
// @plait/draw and @plait/mind produce in the browser:
//   geometry:  {id,type:'geometry',shape,angle:0,opacity:1,text?,points:[p1,p2],autoSize?}
//   text is a Slate paragraph: {children:[{text}], type:'paragraph', align?}
//   arrow-line:{id,type:'arrow-line',shape,points:[p1,p2],source:{boundId?,connection?,marker},target:{...},texts:[{text,position}],opacity:1}
//   mindmap:   {id,type:'mindmap',isRoot:true,layout:'right',data:{topic:<paragraph>},children:[mind_child...],points:[[x,y]]}
// Elements created on the server carry `pacAutosize: true`; the client
// re-measures them with Plait's own text sizing on load and drops the flag.

import { buildNode, themes } from "@t3tools/pac-mindmap/tree";
import { cleanNote } from "@t3tools/pac-mindmap/attributes";
import { arrange } from "@t3tools/pac-mindmap/geometry";

export const DEFAULT_FONT_SIZE = 14;
export const ROOT_FONT_SIZE = 18;
const CHAR_WIDTH = 0.62; // latin ~0.6em, CJK 1em — handled by estTextWidth
const LINE_HEIGHT = 1.5;

export function id() {
  return globalThis.crypto.randomUUID().slice(0, 8);
}

export function paragraph(text, props = {}) {
  return { children: [{ text: String(text ?? ""), ...props }], type: "paragraph" };
}

// How much of the shape's bounding box Plait gives the text rect
// (widthRatio in @plait/draw's per-shape getTextRectangle):
// diamond/parallelogram/triangle 1/2, ellipse/hexagon 3/4, others 1.
export const SHAPE_TEXT_RATIO = {
  diamond: 0.5, decision: 0.5,
  parallelogram: 0.5, manualInput: 0.5,
  triangle: 0.5, merge: 0.67,
  ellipse: 0.75, connector: 0.75,
  hexagon: 0.75,
};

/** width/height a shape needs so its text rect fits the text. */
export function fitSizeForShape(shape, text, fontSize = DEFAULT_FONT_SIZE) {
  const ratio = SHAPE_TEXT_RATIO[shape] ?? 1;
  const tw = estTextWidth(text, fontSize) + 8 + 8; // rectangleAndText*2 + stroke slack
  const th = estTextHeight(text, fontSize).height + 8 + 8;
  if (shape === "triangle" || shape === "merge") {
    // Plait puts triangle text in the lower 3/5 of the rect
    return { width: Math.ceil(tw / 0.5), height: Math.ceil((th * 5) / 3) };
  }
  return { width: Math.ceil(tw / ratio), height: Math.ceil(th / (ratio === 1 ? 1 : ratio)) };
}

/** Rough width of one line of text in px (CJK counts as ~1em). */
export function estTextWidth(text, fontSize = DEFAULT_FONT_SIZE) {
  let w = 0;
  for (const ch of String(text ?? "")) {
    w += /[⺀-鿿豈-﫿＀-￯　-〿]/.test(ch) ? fontSize : fontSize * CHAR_WIDTH;
  }
  return Math.ceil(w);
}

export function estTextHeight(text, fontSize = DEFAULT_FONT_SIZE, maxWidth = Infinity) {
  const width = estTextWidth(text, fontSize);
  const lines = maxWidth === Infinity ? 1 : Math.max(1, Math.ceil(width / Math.max(maxWidth, 1)));
  return { lines, width, height: Math.ceil(lines * fontSize * LINE_HEIGHT) };
}

export const SHAPES = new Set([
  "rectangle", "roundRectangle", "ellipse", "diamond", "parallelogram",
  "triangle", "leftArrow", "rightArrow", "trapezoid", "cross", "star",
  "pentagon", "hexagon", "octagon", "pentagonArrow", "processArrow",
  "twoWayArrow", "comment", "roundComment", "cloud",
  "text",
  // flowchart
  "process", "decision", "data", "connector", "terminal", "manualInput",
  "preparation", "manualLoop", "merge", "delay", "storedData", "or",
  "summingJunction", "predefinedProcess", "offPage", "document",
  "multiDocument", "database", "hardDisk", "internalStorage",
  "noteCurlyRight", "noteCurlyLeft", "noteSquare", "display",
]);

export const GEOMETRY_WITHOUT_TEXT = new Set([
  "leftArrow", "rightArrow", "trapezoid", "cross", "star", "pentagon",
  "hexagon", "octagon", "pentagonArrow", "processArrow", "twoWayArrow",
  "comment", "roundComment", "cloud",
  "manualInput", "preparation", "manualLoop", "merge", "delay",
  "summingJunction", "offPage", "multiDocument", "hardDisk",
  "internalStorage", "noteCurlyRight", "noteCurlyLeft", "noteSquare",
]);

export function makeGeometry({ shape = "rectangle", x = 0, y = 0, width, height, text, fill, stroke, strokeWidth, fontSize, autosize = true }) {
  if (!SHAPES.has(shape)) {
    throw Object.assign(new Error(`不支持的形状：${shape}`), { status: 400, code: "bad_request" });
  }
  const fs = fontSize ?? DEFAULT_FONT_SIZE;
  let w = width, h = height;
  if ((w == null || h == null) && text) {
    const fit = fitSizeForShape(shape, text, fs);
    w = w ?? Math.max(80, fit.width);
    h = h ?? Math.max(40, fit.height);
  }
  w = w ?? 80;
  h = h ?? 60;
  const el = {
    id: id(),
    type: "geometry",
    shape,
    angle: 0,
    opacity: 1,
    points: [[x, y], [x + w, y + h]],
  };
  if (shape === "text") {
    el.autoSize = true;
    el.text = paragraph(text ?? "");
  } else if (text != null && text !== "" && !GEOMETRY_WITHOUT_TEXT.has(shape)) {
    el.text = { ...paragraph(text), align: "center" };
  }
  if (stroke != null) el.strokeColor = stroke;
  if (fill != null) el.fill = fill;
  if (strokeWidth != null) el.strokeWidth = strokeWidth;
  if (autosize) el.pacAutosize = true;
  return el;
}

export const ARROW_SHAPES = new Set(["straight", "elbow", "curve"]);
export const ARROW_MARKERS = new Set(["arrow", "none", "open-triangle", "solid-triangle", "sharp-arrow", "one-side-up", "one-side-down", "hollow-triangle", "single-slash"]);

/** rect of an element's bounding box: geometry [p1,p2]; mind root point + est size */
export function elementRect(el) {
  if (el.points && el.points.length >= 2) {
    const [a, b] = el.points;
    return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), width: Math.abs(b[0] - a[0]), height: Math.abs(b[1] - a[1]) };
  }
  if (el.points && el.points.length === 1) {
    const w = el.width ?? estTextWidth(el.data?.topic?.children?.[0]?.text ?? "", ROOT_FONT_SIZE) + 32;
    const h = el.height ?? 34;
    return { x: el.points[0][0], y: el.points[0][1], width: w, height: h };
  }
  return { x: 0, y: 0, width: 0, height: 0 };
}

/** connection [rx, ry] is 0..1 over the bound element rect. */
export function connectionPoint(el, connection = [0.5, 0.5]) {
  const r = elementRect(el);
  return [r.x + r.width * connection[0], r.y + r.height * connection[1]];
}

export function makeArrowLine({ shape = "elbow", from, to, text, stroke, strokeWidth, sourceMarker = "none", targetMarker = "arrow" }) {
  // from/to: {element?, point?, connection?} — at least a point or element+connection
  if (!ARROW_SHAPES.has(shape)) throw Object.assign(new Error(`不支持的线条：${shape}`), { status: 400, code: "bad_request" });
  if (!ARROW_MARKERS.has(sourceMarker) || !ARROW_MARKERS.has(targetMarker))
    throw Object.assign(new Error(`不支持的箭头：${sourceMarker}/${targetMarker}`), { status: 400, code: "bad_request" });
  const endpoint = (e, marker) => {
    if (e.element) {
      const conn = e.connection ?? [0.5, 0.5];
      return { handle: { boundId: e.element.id, connection: conn, marker }, point: connectionPoint(e.element, conn) };
    }
    return { handle: { marker }, point: e.point ?? [0, 0] };
  };
  const s = endpoint(from, sourceMarker);
  const t = endpoint(to, targetMarker);
  const el = {
    id: id(),
    type: "arrow-line",
    shape,
    points: [s.point, t.point],
    source: s.handle,
    target: t.handle,
    texts: [],
    opacity: 1,
  };
  if (text) el.texts = [{ text: paragraph(text), position: 0.5 }];
  if (stroke != null) el.strokeColor = stroke;
  if (strokeWidth != null) el.strokeWidth = strokeWidth;
  return el;
}

/** Bind an arrow to both shapes at sensible edges given their relative position. */
export function bindArrowBetween(sourceEl, targetEl, { shape = "elbow", text, stroke, strokeWidth, direction } = {}) {
  const s = elementRect(sourceEl), t = elementRect(targetEl);
  let conn;
  if (direction === "TB" || (direction == null && Math.abs(t.y - s.y) >= Math.abs(t.x - s.x))) {
    conn = t.y >= s.y ? [[0.5, 1], [0.5, 0]] : [[0.5, 0], [0.5, 1]];
  } else {
    conn = t.x >= s.x ? [[1, 0.5], [0, 0.5]] : [[0, 0.5], [1, 0.5]];
  }
  return makeArrowLine({
    shape, text, stroke, strokeWidth,
    from: { element: sourceEl, connection: conn[0] },
    to: { element: targetEl, connection: conn[1] },
  });
}

// ------------------------------------------------------------------ mindmap

export function mindChild(text, children = []) {
  return { ...buildNode({ text }, { id, childrenOnly: true }), children };
}

export function outlineToMindChildren(outline) {
  return (outline ?? []).map((item) => buildNode(item, { id, childrenOnly: true }));
}

/** root {text, children[]} → one Plait mindmap element */
export function makeMindMap({ root, layout = "right", ...options }) {
  return buildNode(root ?? {}, { ...options, id, layout });
}

// ------------------------------------------------------------------ placement

/** Use the editor geometry for server export and placement. Plait points locate the root, not the whole tree. */
export function mindScene(element) {
  // Free drawing files can have rich text and custom Plait properties. Never forward raw links or URLs to SVG.
  function normalize(item, depth) {
    if (depth > 100) throw new Error("思维导图层级过多");
    return {
      ...item, pacNote: cleanNote(item.pacNote),
      pacTheme: Object.hasOwn(themes, item.pacTheme) ? item.pacTheme : "colorful",
      pacColor: Number.isSafeInteger(item.pacColor) && item.pacColor >= 0 ? item.pacColor : undefined,
      children: Array.isArray(item.children) ? item.children.map((n) => normalize(n, depth + 1)) : [],
    };
  }
  const scene = arrange(normalize(element, 0), new Map(), estTextWidth);
  const [px, py] = element.points?.[0] ?? [0, 0];
  const dx = Number(px) + scene.boxes[0].width / 2, dy = Number(py) + scene.boxes[0].height / 2;
  const bounds = { x: dx + scene.left, y: dy + scene.top, width: scene.width, height: scene.height };
  return { scene, bounds, dx, dy };
}

export function mindTreeExtent(el) {
  return mindScene(el).bounds;
}

const isMind = (el) => el && (el.type === "mind" || el.type === "mindmap");

/** Bounding box over all elements on a board (null when empty). */
export function contentBounds(children) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, any = false;
  for (const el of children ?? []) {
    if (!el) continue;
    const r = isMind(el) ? mindTreeExtent(el) : elementRect(el);
    if (!r || (r.width === 0 && r.height === 0 && !el.points?.length)) continue;
    any = true;
    minX = Math.min(minX, r.x); minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width); maxY = Math.max(maxY, r.y + r.height);
  }
  return any ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : null;
}

/** Default drop point for new content: right of the current bbox + 80px gap, top-aligned. Empty board → origin. */
export function nextPlacement(children) {
  const b = contentBounds(children);
  if (!b) return { x: 0, y: 0 };
  return { x: Math.round(b.x + b.width + 80), y: Math.round(b.y) };
}

/** Shift every element's points by (dx, dy) in place. */
export function translateElements(elements, dx, dy) {
  for (const el of elements) {
    if (el?.points) el.points = el.points.map((p) => [p[0] + dx, p[1] + dy]);
  }
  return elements;
}

// ------------------------------------------------------------------ flow

const PORTS = {
  down: [0.5, 1], up: [0.5, 0], right: [1, 0.5], left: [0, 0.5],
};
const PORT_VEC = { down: [0, 1], up: [0, -1], right: [1, 0], left: [-1, 0] };

function centerOf(el) {
  const r = elementRect(el);
  return [r.x + r.width / 2, r.y + r.height / 2];
}

/** Which port of `el` faces `other` best. axis: "TB" prefers vertical, "LR" horizontal. */
function facingPort(el, other, axis) {
  const [ex, ey] = centerOf(el), [ox, oy] = centerOf(other);
  const dx = ox - ex, dy = oy - ey;
  const cands = axis === "TB" ? ["down", "up", "right", "left"] : ["right", "left", "down", "up"];
  let best = cands[0], bestScore = -Infinity;
  for (const c of cands) {
    const [vx, vy] = PORT_VEC[c];
    const score = vx * dx + vy * dy;
    if (score > bestScore) { best = c; bestScore = score; }
  }
  return best;
}

/** back-edge port: out the side of `el` pointing away from `other`, defaulting right. */
function sidePort(el, other) {
  const [ex] = centerOf(el), [ox] = centerOf(other);
  return ox >= ex ? "right" : "left";
}

/**
 * Assign distinct source/target connection ports to a set of arrows.
 * edgesMeta: [{line, source, target}] with Plait elements.
 */
function assignPorts(edgeMetas, axis) {
  const bySource = new Map(), byTarget = new Map();
  for (const m of edgeMetas) {
    if (!bySource.has(m.source.id)) bySource.set(m.source.id, []);
    if (!byTarget.has(m.target.id)) byTarget.set(m.target.id, []);
    bySource.get(m.source.id).push(m);
    byTarget.get(m.target.id).push(m);
  }
  for (const m of edgeMetas) {
    const { source, target } = m;
    const sourceLayerBack = centerOf(target)[1] <= centerOf(source)[1] - 1;
    if (axis === "TB" && sourceLayerBack) {
      // back edge: out the side of the source, into the side of the target
      const sp = sidePort(source, target);
      m.sourcePort = sp;
      m.targetPort = sidePort(target, source);
      continue;
    }
    m.sourcePort = facingPort(source, target, axis);
    m.targetPort = facingPort(target, source, axis === "TB" ? "TB" : "LR");
  }
  // fan out: a node with several outgoing/incoming edges uses distinct ports
  const disperse = (metas, key, getEl, getOther) => {
    const used = new Set();
    // order by direction so the most-aligned edge keeps its first-choice port
    for (const m of metas) {
      const el = getEl(m), other = getOther(m);
      if (!used.has(m[key])) { used.add(m[key]); continue; }
      const [ex, ey] = centerOf(el), [ox, oy] = centerOf(other);
      const dx = ox - ex, dy = oy - ey;
      const cands = Object.keys(PORTS).sort((a, b) => {
        const sa = PORT_VEC[a][0] * dx + PORT_VEC[a][1] * dy;
        const sb = PORT_VEC[b][0] * dx + PORT_VEC[b][1] * dy;
        return sb - sa;
      });
      for (const c of cands) {
        if (!used.has(c)) { m[key] = c; used.add(c); break; }
      }
    }
  };
  for (const metas of bySource.values()) disperse(metas, "sourcePort", (m) => m.source, (m) => m.target);
  for (const metas of byTarget.values()) disperse(metas, "targetPort", (m) => m.target, (m) => m.source);
  for (const m of edgeMetas) {
    m.line.source.connection = PORTS[m.sourcePort];
    m.line.target.connection = PORTS[m.targetPort];
    // re-derive endpoint points from the bound rects
    m.line.points = [
      connectionPoint(m.source, PORTS[m.sourcePort]),
      connectionPoint(m.target, PORTS[m.targetPort]),
    ];
  }
}

/** Layered layout: edges define layers; direction TB (top-down) or LR. */
export function layoutFlow({ nodes, edges, direction = "TB", x = 0, y = 0 }) {
  const H_GAP = 56, V_GAP = 72;
  const keys = nodes.map((n) => n.key);
  const keySet = new Set(keys);
  const indeg = new Map(keys.map((k) => [k, 0]));
  const out = new Map(keys.map((k) => [k, []]));
  const inputs = new Map(keys.map((k) => [k, []]));
  for (const e of edges) {
    if (!keySet.has(e.from) || !keySet.has(e.to)) {
      throw Object.assign(new Error(`flow.add：连线引用了不存在的节点 ${e.from}→${e.to}`), { status: 400, code: "bad_request" });
    }
    indeg.set(e.to, indeg.get(e.to) + 1);
    out.get(e.from).push(e.to);
    inputs.get(e.to).push(e.from);
  }
  // BFS layering (longest path from roots); cycles fall back to insertion order.
  const layer = new Map(keys.map((k) => [k, 0]));
  const queue = keys.filter((k) => indeg.get(k) === 0);
  const seen = new Set(queue);
  const order = [...queue];
  for (let i = 0; i < order.length; i++) {
    for (const nxt of out.get(order[i]) ?? []) {
      layer.set(nxt, Math.max(layer.get(nxt), layer.get(order[i]) + 1));
      if (!seen.has(nxt)) { seen.add(nxt); order.push(nxt); }
    }
  }
  for (const k of keys) if (!seen.has(k)) { seen.add(k); order.push(k); }

  const els = new Map();
  for (const n of nodes) {
    els.set(n.key, makeGeometry({
      shape: n.shape ?? "roundRectangle",
      x: 0, y: 0,
      text: n.text,
      fill: n.fill, stroke: n.stroke, strokeWidth: n.strokeWidth,
      width: n.width, height: n.height,
    }));
  }

  const layers = new Map();
  for (const k of keys) {
    const l = layer.get(k);
    if (!layers.has(l)) layers.set(l, []);
    layers.get(l).push(k);
  }
  const sortedLayers = [...layers.entries()].sort((a, b) => a[0] - b[0]);

  const main = (el) => (direction === "TB" ? elementRect(el).width : elementRect(el).height);
  const cross = (el) => (direction === "TB" ? elementRect(el).height : elementRect(el).width);

  // order each layer's members by their parents' position so families stay together
  const posIndex = new Map();
  for (const [, members] of sortedLayers) {
    members.sort((a, b) => {
      const pa = (inputs.get(a) ?? []).map((p) => posIndex.get(p) ?? -1);
      const pb = (inputs.get(b) ?? []).map((p) => posIndex.get(p) ?? -1);
      const sa = pa.length ? Math.min(...pa) : -1;
      const sb = pb.length ? Math.min(...pb) : -1;
      if (sa !== sb) return sa - sb;
      return keys.indexOf(a) - keys.indexOf(b);
    });
    members.forEach((k, i) => posIndex.set(k, i));
  }

  // every layer centred around the widest layer's centre
  const layerWidth = (members) =>
    members.reduce((s, k) => s + main(els.get(k)), 0) + H_GAP * Math.max(0, members.length - 1);
  const maxW = Math.max(...sortedLayers.map(([, m]) => layerWidth(m)));
  const centre = (direction === "TB" ? x : y) + maxW / 2;

  let cursor = direction === "TB" ? y : x;
  const prevLayerCentres = new Map(); // key -> cross-axis centre
  for (const [, members] of sortedLayers) {
    const totalW = layerWidth(members);
    let crossPos = centre - totalW / 2;
    // spread each family symmetrically under its parents' mean centre
    const families = new Map();
    for (const k of members) {
      const ps = (inputs.get(k) ?? []).filter((p) => prevLayerCentres.has(p));
      const fam = ps.length ? Math.min(...ps.map((p) => members.indexOf(k))) : -1;
      const key = ps.length ? ps.slice().sort().join("+") : `solo-${k}`;
      if (!families.has(key)) families.set(key, { keys: [], parents: ps });
      families.get(key).keys.push(k);
    }
    let thickness = 0;
    for (const k of members) {
      const el = els.get(k);
      const r = elementRect(el);
      const pts = direction === "TB"
        ? [[crossPos, cursor], [crossPos + r.width, cursor + r.height]]
        : [[cursor, crossPos], [cursor + r.width, crossPos + r.height]];
      el.points = pts;
      prevLayerCentres.set(k, crossPos + main(el) / 2);
      crossPos += main(el) + H_GAP;
      thickness = Math.max(thickness, cross(el));
    }
    // shift each family so it sits centred under its parents
    const memberShift = new Map();
    for (const fam of families.values()) {
      if (!fam.parents.length) continue;
      const parentCentre = fam.parents.reduce((s, p) => s + prevLayerCentres.get(p), 0) / fam.parents.length;
      const famCentres = fam.keys.map((k) => prevLayerCentres.get(k));
      const famCentre = (Math.min(...famCentres) + Math.max(...famCentres)) / 2;
      memberShift.set(fam.keys[0], parentCentre - famCentre); // same shift for whole family
      for (const k of fam.keys) memberShift.set(k, parentCentre - famCentre);
    }
    if (memberShift.size) {
      // apply family shifts left→right, clamped to keep GAP between neighbours
      let leftEdge = -Infinity;
      for (const k of members) {
        const el = els.get(k);
        const r = elementRect(el);
        const shift = memberShift.get(k) ?? 0;
        const famShift = shift;
        let nx = (direction === "TB" ? r.x : r.y) + famShift;
        if (nx < leftEdge + H_GAP && leftEdge !== -Infinity) nx = leftEdge + H_GAP;
        const delta = nx - (direction === "TB" ? r.x : r.y);
        if (direction === "TB") el.points = [[nx, r.y], [nx + r.width, r.y + r.height]];
        else el.points = [[r.x, nx], [r.x + r.width, nx + r.height]];
        leftEdge = nx + main(el);
        prevLayerCentres.set(k, nx + main(el) / 2);
      }
    }
    cursor += thickness + V_GAP;
  }

  const edgeMetas = edges.map((e) => {
    const source = els.get(e.from), target = els.get(e.to);
    const line = bindArrowBetween(source, target, {
      shape: e.style ?? "elbow", text: e.text, stroke: e.stroke, direction,
    });
    return { line, source, target };
  });
  assignPorts(edgeMetas, direction);

  const keyMap = {};
  for (const [k, el] of els) keyMap[k] = el.id;
  return { elements: [...els.values(), ...edgeMetas.map((m) => m.line)], keyMap };
}
