import { ui } from "./i18n.js";
import { annotate, asRoot, child, fromOutline, layouts, limits, themes, withinBudget, type Note, type Topic } from "./model.ts";
import { safeLink, validPicture } from "./attributes.js";
import { checkLengths, displayStyle, elementText, named, parseXml } from "./portable.ts";
import { maxRelations, remapRelations, topicIndex, validRelations, type Relation } from "./relations.js";

export { toFreeMind, toMarkdown, toOPML } from "./serialize.js";
export { decodeText } from "./portable.ts";

function richText(el?: Element) {
  if (!el) return "";
  const body = el.getElementsByTagName("body")[0] ?? el;
  const lines: string[] = [];
  function read(n: Node, depth: number) {
    if (depth > 80) throw new Error(ui("富文本嵌套过深"));
    if (n.nodeType === 3) { lines.push(n.textContent ?? ""); return; }
    const tag = n.nodeName.toLowerCase();
    if (["script", "style", "head", "img"].includes(tag)) return;
    if (tag === "br") lines.push("\n");
    for (const part of n.childNodes) read(part, depth + 1);
    if (["p", "div", "li"].includes(tag)) lines.push("\n");
  }
  read(body, 0);
  return lines.join("").trim();
}

export function fromFreeMind(source: string, parser = new DOMParser()): Topic {
  const map = parseXml(source, parser, "FreeMind");
  if (map.localName !== "map" || named(map, "node").length !== 1) {
    throw new Error(ui("无效的 FreeMind 文件，需要一个中心主题"));
  }
  let remaining = limits.nodes;
  const ids = new Map<string, string | null>();
  const connections: { from: string; element: Element }[] = [];
  function register(item: Topic, el: Element) {
    const id = el.getAttribute("ID");
    if (id) ids.set(id, ids.has(id) ? null : item.id);
    for (const element of named(el, "arrowlink")) {
      if (connections.length >= maxRelations) throw new Error(ui("一张导图最多支持 {0} 条关联线", maxRelations));
      connections.push({ from: item.id, element });
    }
    return item;
  }
  function build(el: Element, depth: number): Topic {
    if (--remaining < 0 || depth > limits.depth) throw new Error(ui("导图超过 10,000 个主题或 80 层"));
    const rich = (kind: string) => richText(named(el, "richcontent").find((e) => e.getAttribute("TYPE") === kind));
    const title = el.getAttribute("TEXT") || rich("NODE") || ui("未命名主题");
    const description = rich("NOTE");
    checkLengths(title, description);
    const font = named(el, "font")[0];
    const extra = named(el, "attribute").find((e) => e.getAttribute("NAME") === "PAC")?.getAttribute("VALUE");
    const meta = extra ? JSON.parse(extra) : {};
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw new Error(ui("无效的主题属性"));
    if (meta.picture != null && !validPicture(meta.picture)) throw new Error(ui("图片格式无效或超过大小限制"));
    const note: Note = {
      bold: font?.getAttribute("BOLD") === "true", italic: font?.getAttribute("ITALIC") === "true",
      size: meta.autoSize ? undefined : Number(font?.getAttribute("SIZE")),
      done: named(el, "icon").some((i) => i.getAttribute("BUILTIN") === "button_ok"),
      color: el.getAttribute("COLOR") ?? undefined, highlight: el.getAttribute("BACKGROUND_COLOR") ?? undefined,
      description, link: safeLink(el.getAttribute("LINK")), underline: meta.underline, icon: meta.icon, picture: meta.picture,
    };
    const nested = named(el, "node");
    const kids = nested.map((c) => build(c, depth + 1));
    let item = annotate(child(title, kids), note);
    if (el.getAttribute("FOLDED") === "true") item.isCollapsed = true;
    if (Number.isSafeInteger(meta.branch) && meta.branch >= 0) item.pacColor = meta.branch;
    if (depth) return register(item, el);
    const left: Topic[] = [], right: Topic[] = [];
    nested.forEach((c, i) => (c.getAttribute("POSITION") === "left" ? left : right).push(kids[i]));
    const layout = typeof meta.layout === "string" && Object.hasOwn(layouts, meta.layout)
      ? meta.layout : left.length ? right.length ? "standard" : "left" : "right";
    if (layout === "standard") item = { ...item, children: [...right, ...left] };
    item = asRoot(item, { layout, rightNodeCount: layout === "standard" ? right.length : kids.length });
    if (typeof meta.theme === "string" && Object.hasOwn(themes, meta.theme)) item.pacTheme = meta.theme;
    if (["line", "round", "pill"].includes(meta.shape)) item.pacShape = meta.shape;
    if (["bight", "polyline"].includes(meta.line)) item.branchShape = meta.line;
    return register(item, el);
  }
  const root = build(named(map, "node")[0], 0);
  // Resolve on the final tree. asRoot may replace first-level nodes when
  // assigning branch colors, and destinations may be forward references.
  const nodes = topicIndex(root);
  for (const { from, element } of connections) {
    const item = nodes.get(from)!;
    const dest = nodes.get(ids.get(element.getAttribute("DESTINATION") ?? "") ?? "");
    if (!dest || dest === item) throw new Error(ui("关联线的目标主题丢失或重复，请检查文件"));
    const start = (element.getAttribute("STARTARROW") || "none").toLowerCase() !== "none";
    const end = (element.getAttribute("ENDARROW") || "default").toLowerCase() !== "none";
    const source = start && !end ? dest : item;
    const label = element.getAttribute("MIDDLE_LABEL");
    const color = element.getAttribute("COLOR");
    const edge: Relation = {
      to: source === dest ? item.id : dest.id,
      ...(label && { label }),
      ...(color && /^#[a-f0-9]{6}$/i.test(color) && { color }),
      ...(element.getAttribute("LINE_STYLE") === "SOLID" && { line: "solid" }),
      ...(start && end ? { arrow: "both" } : !start && !end ? { arrow: "none" } : {}),
    };
    const edges = [...source.pacRelations ?? [], edge];
    if (!validRelations(edges, source.id)) throw new Error(ui("包含重复的关联线或过长的关联说明"));
    source.pacRelations = edges;
  }
  if (!withinBudget(root)) throw new Error(ui("导图过大，请减少文字或图片"));
  return root;
}

export function fromOPML(source: string, parser = new DOMParser(), fallback = ui("思维导图")): Topic {
  const doc = parseXml(source, parser, "OPML");
  const bodies = named(doc, "body");
  const rows = named(bodies[0], "outline");
  if (doc.localName !== "opml" || bodies.length !== 1 || !rows.length) throw new Error(ui("无效的 OPML 文件，没有找到大纲"));
  const ids = new Map<string, string>();
  const targets = new Set<string>();
  let remaining = limits.nodes, edges = maxRelations;
  function build(el: Element, depth: number): Topic {
    if (--remaining < 0 || depth > limits.depth) throw new Error(ui("导图超过 10,000 个主题或 80 层"));
    const attr = (key: string) => el.getAttribute(key);
    const title = attr("text") ?? attr("title") ?? ui("未命名主题");
    const description = attr("_note") ?? attr("note") ?? attr("description") ?? "";
    checkLengths(title, description);
    const meta = JSON.parse(attr("pacStyle") ?? "{}");
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw new Error(ui("无效的主题属性"));
    if (meta.picture != null && !validPicture(meta.picture)) throw new Error(ui("图片格式无效或超过大小限制"));
    const kids = named(el, "outline").map((el) => build(el, depth + 1));
    const item = annotate(child(title, kids), {
      description, done: /^(checked|done|complete|true|1)$/i.test(attr("_status") ?? attr("_complete") ?? ""),
      link: safeLink(attr("url") ?? attr("htmlUrl") ?? attr("xmlUrl")),
      bold: meta.bold, italic: meta.italic, underline: meta.underline, size: meta.size,
      color: meta.color, highlight: meta.highlight, picture: meta.picture, icon: meta.icon,
    });
    if (attr("_collapsed") === "true") item.isCollapsed = true;
    if (Number.isSafeInteger(meta.branch) && meta.branch >= 0) item.pacColor = meta.branch;
    const key = attr("pacId");
    if (key) {
      if (key.length > 256 || ids.has(key)) throw new Error(ui("OPML 主题标识过长或重复"));
      ids.set(key, item.id);
    }
    if (el.hasAttribute("pacRelations")) {
      const links: Relation[] = JSON.parse(attr("pacRelations")!);
      if (!validRelations(links, key) || (edges -= links.length) < 0) throw new Error(ui("无效的 OPML 关联线"));
      item.pacRelations = links;
      links.forEach((e) => targets.add(e.to));
    }
    return depth ? item : asRoot(item, displayStyle(meta, kids.length));
  }
  const name = elementText(named(doc, "head")[0], "title").trim() || fallback || ui("思维导图");
  if (rows.length > 1) checkLengths(name, "");
  const root = rows.length === 1 ? build(rows[0], 0) : asRoot(child(name, rows.map((el) => build(el, 1))));
  if (Array.from(targets).some((key) => !ids.has(key))) throw new Error(ui("OPML 关联线的目标主题丢失"));
  remapRelations([root], ids);
  if (!withinBudget(root)) throw new Error(ui("导图过大，请减少文字或图片"));
  return root;
}

export function importText(text: string, name: string): Topic {
  if (/\.mm$/i.test(name)) return fromFreeMind(text);
  if (/\.opml$/i.test(name)) return fromOPML(text, new DOMParser(), name.replace(/\.[^.]+$/, ""));
  const items = fromOutline(text);
  if (!items.length) throw new Error(ui("没有找到可导入的主题"));
  const root = asRoot(items.length === 1 ? items[0] : child(name.replace(/\.[^.]+$/, "") || ui("思维导图"), items));
  if (!withinBudget(root)) throw new Error(ui("大纲超过 10,000 个主题或 80 层"));
  return root;
}
