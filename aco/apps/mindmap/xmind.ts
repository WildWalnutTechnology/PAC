import { listSeparator, ui } from "./i18n.js";
import { annotate, asRoot, child, limits, withinBudget, type Topic } from "./model.ts";
import { safeLink, validPicture, type Picture } from "./attributes.js";
import { checkLengths, decodeText, displayStyle, elementText, named, parseXml, type ImportSheet } from "./portable.ts";
import { maxRelations, topicIndex, validRelations, type Relation } from "./relations.js";
import { extension, markers, structures } from "./xmind-output.js";

type Unzip = typeof import("fflate").unzipSync;
type Fields = Record<string, unknown>;
type ReadImage = (file: File) => Promise<Picture>;
const contentLimit = 10 * 1024 * 1024;
const invalid = () => new Error(ui("无法读取 XMind 文件，请检查文件是否损坏或加密"));
const str = (value: unknown) => typeof value === "string" ? value : "";
function fields(value: unknown): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Fields;
}
const props = (value: unknown) => fields(value ?? {});
function list(value: unknown): Fields[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw invalid();
  return value.map(fields);
}

// Filter before inflation. Neither file names nor embedded hyperlinks are
// resolved on disk or over the network, including for legacy archives.
function unpack(bytes: Uint8Array, unzip: Unzip) {
  if (bytes.length > limits.file) throw new Error(ui("文件超过 5 MB"));
  if (bytes.length < 22) throw invalid();
  let total = 0, entries = 0;
  const sizes = new Map<string, number>();
  let exceeded = false;
  try {
    const files = unzip(bytes, { filter({ name, originalSize, size, compression }) {
      if (++entries > 4096) { exceeded = true; throw invalid(); }
      if (!["content.json", "content.xml"].includes(name) && !/^resources\/[\w.-]{1,240}$/i.test(name)) return false;
      if (sizes.has(name) || !Number.isSafeInteger(originalSize) || !Number.isSafeInteger(size) ||
          size < 0 || originalSize < 0 || size > bytes.length || (!compression && size !== originalSize)) throw invalid();
      if (originalSize > contentLimit || (total += originalSize) > 16 * 1024 * 1024) {
        exceeded = true;
        throw invalid();
      }
      sizes.set(name, originalSize);
      return true;
    } });
    for (const [name, size] of sizes) if (files[name]?.length !== size) throw invalid();
    const source = files["content.json"] ?? files["content.xml"];
    if (!source) throw invalid();
    return { files, source, modern: !!files["content.json"] };
  } catch {
    if (exceeded) throw new Error(ui("XMind 文件展开后过大，请减少工作表或图片"));
    throw invalid();
  }
}

function legacySheets(text: string, parser: DOMParser): Fields[] {
  const doc = parseXml(text, parser, "XMind", contentLimit);
  if (doc.localName !== "xmap-content") throw invalid();
  let remaining = limits.nodes;
  function topic(el: Element | undefined, depth: number): Fields {
    if (!el) throw invalid();
    if (--remaining < 0 || depth > limits.depth) throw new Error(ui("导图超过 10,000 个主题或 80 层"));
    const children: Record<string, Fields[]> = {};
    for (const group of named(named(el, "children")[0], "topics")) {
      const type = group.getAttribute("type") ?? "attached";
      if (!["attached", "detached", "summary"].includes(type)) throw invalid();
      (children[type] ??= []).push(...named(group, "topic").map((child) => topic(child, depth + 1)));
    }
    const img = named(el, "img")[0];
    const attr = (key: string) => img?.getAttribute("xhtml:" + key) ?? img?.getAttribute("svg:" + key) ?? img?.getAttribute(key);
    return {
      id: el.getAttribute("id"), title: elementText(el, "title"), children,
      structureClass: el.getAttribute("structure-class"), branch: el.getAttribute("branch"),
      href: el.getAttribute("xlink:href") ?? el.getAttribute("href"),
      notes: { plain: { content: elementText(named(el, "notes")[0], "plain") } },
      markers: named(named(el, "marker-refs")[0], "marker-ref").map((m) => ({ markerId: m.getAttribute("marker-id") })),
      labels: named(named(el, "labels")[0], "label").map((l) => l.textContent),
      image: img && { src: attr("src"), width: attr("width"), height: attr("height") },
    };
  }
  return named(doc, "sheet").map((sheet) => ({
    title: elementText(sheet, "title"), rootTopic: topic(named(sheet, "topic")[0], 0),
    relationships: named(named(sheet, "relationships")[0], "relationship").map((edge) => ({
      end1Id: edge.getAttribute("end1"), end2Id: edge.getAttribute("end2"), title: elementText(edge, "title"),
    })),
  }));
}

function pictureReader(files: Record<string, Uint8Array>, decode?: ReadImage) {
  const cache = new Map<string, Picture>();
  let remaining = limits.pictures;
  return async function picture(raw: unknown): Promise<Picture | undefined> {
    const img = fields(raw);
    const path = str(img.src).replace(/^xap:\/?/, "");
    if (!/^resources\/[\w.-]{1,240}$/i.test(path) || !files[path]) return;
    let pic = cache.get(path);
    if (!pic) {
      const data = files[path];
      const header = String.fromCharCode(...data.subarray(0, 12));
      const mime = header.startsWith("\x89PNG\r\n\x1a\n") ? "image/png" : header.startsWith("\xff\xd8\xff") ? "image/jpeg"
        : /^GIF8[79]a/.test(header) ? "image/gif" : header.startsWith("RIFF") && header.slice(8) === "WEBP" ? "image/webp" : "";
      if (!mime) return;
      if (decode) {
        pic = await decode(new File([data.slice()], path.slice(10), { type: mime }));
      } else {
        let str = "";
        for (let i = 0; i < data.length; i += 8192) str += String.fromCharCode(...data.subarray(i, i + 8192));
        pic = { src: "data:" + mime + ";base64," + btoa(str), width: 160, height: 100 };
      }
      cache.set(path, pic);
    }
    const size = (v: unknown) => typeof v === "number" ? Math.round(v) : Number.parseInt(str(v), 10);
    const scaled = { src: pic.src, width: size(img.width), height: size(img.height) };
    if (validPicture(scaled)) pic = scaled;
    if (!validPicture(pic) || (remaining -= pic.src.length) < 0) throw new Error(ui("导图图片过大，请减少或压缩图片"));
    return pic;
  };
}

function relationships(entries: Fields[], root: Topic, ids: Map<string, string>, warnings: Set<string>) {
  if (entries.length > maxRelations) throw new Error(ui("一张导图最多支持 {0} 条关联线", maxRelations));
  const nodes = topicIndex(root);
  for (const edge of entries) {
    let from = nodes.get(ids.get(str(edge.end1Id)) ?? "");
    let to = nodes.get(ids.get(str(edge.end2Id)) ?? "");
    if (!from || !to || from === to) { warnings.add(ui("未添加缺少端点或指向自身的关联线")); continue; }
    const style = props(props(edge.style).properties);
    const start = str(style["arrow-begin-class"]);
    const end = str(style["arrow-end-class"]);
    const left = !!start && !/(^|\.)none$/.test(start);
    const right = !/(^|\.)none$/.test(end);
    if (left && !right) [from, to] = [to, from];
    const label = str(edge.title).replace(/[\r\n]+/g, " ");
    const color = str(style["line-color"]);
    const data: Relation = {
      to: to.id, ...(label && { label }), ...(/^#[\da-f]{6}$/i.test(color) && { color }),
      ...(style["line-pattern"] === "solid" && { line: "solid" }),
      ...(left && right ? { arrow: "both" } : !left && !right ? { arrow: "none" } : {}),
    };
    const edges = [...from.pacRelations ?? [], data];
    if (!validRelations(edges, from.id)) throw new Error(ui("包含重复的关联线或过长的关联说明"));
    from.pacRelations = edges;
  }
}

export async function fromXMind(bytes: Uint8Array, unzip: Unzip, decode?: ReadImage, parser?: DOMParser): Promise<ImportSheet[]> {
  const { files, source, modern } = unpack(bytes, unzip);
  let sheets: Fields[], warning: string | undefined;
  if (modern) {
    try { sheets = list(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(source))); } catch { throw invalid(); }
  } else {
    const decoded = decodeText(source, true);
    warning = decoded.warning;
    sheets = legacySheets(decoded.text, parser ?? new DOMParser());
  }
  if (!sheets.length || sheets.length > 100) throw new Error(ui("XMind 文件需包含 1 至 100 张工作表"));
  const readPicture = pictureReader(files, decode);
  const results: ImportSheet[] = [];
  let remaining = limits.nodes;
  for (const sheet of sheets) {
    const warnings = new Set<string>(warning ? [warning] : []);
    const ids = new Map<string, string>();
    async function build(raw: Fields, depth: number): Promise<Topic> {
      if (--remaining < 0 || depth > limits.depth) throw new Error(ui("文件超过 10,000 个主题或 80 层"));
      const title = str(raw.title) || (raw.title === "" ? "" : ui("未命名主题"));
      const plain = str(props(props(raw.notes).plain).content);
      const labels = Array.isArray(raw.labels) ? raw.labels.map(str).filter(Boolean) : [];
      const description = [plain, ...(labels.length ? [ui("标签：{0}", labels.join(listSeparator))] : [])].filter(Boolean).join("\n");
      checkLengths(title, description);
      const href = str(raw.href);
      const link = safeLink(href);
      if (href && !link) warnings.add(ui("已忽略非网页链接或附件"));
      if (raw.boundaries || raw.summaries || raw.titleSpans) warnings.add(ui("外框、概要或局部文字格式将简化"));
      const children = props(raw.children);
      const nested = list(children.attached);
      for (const key of ["detached", "summary"]) {
        const extra = list(children[key]);
        if (extra.length) warnings.add(ui("自由主题和概要主题将作为普通分支导入"));
        nested.push(...extra);
      }
      if (Object.keys(children).some((key) => !["attached", "detached", "summary"].includes(key))) throw invalid();
      const style = props(props(raw.style).properties);
      const marks = list(raw.markers).map((e) => str(e.markerId));
      const saved = list(raw.extensions).find((e) => e.provider === extension);
      let meta: Fields = {};
      if (saved && str(saved.content)) {
        try { meta = fields(JSON.parse(str(saved.content))); } catch { throw invalid(); }
      }
      const icon = str(meta.icon) || Object.entries(markers).find(([, key]) => marks.includes(key))?.[0];
      const picture = raw.image ? await readPicture(raw.image) : undefined;
      if (raw.image && !picture) warnings.add(ui("已跳过外链、缺失或不支持的图片"));
      const kids: Topic[] = [];
      for (const node of nested) kids.push(await build(node, depth + 1));
      const item = annotate(child(title, kids), {
        description, link, picture, icon, done: marks.includes("task-done"), bold: style["fo:font-weight"] === "bold",
        italic: style["fo:font-style"] === "italic", underline: style["fo:text-decoration"] === "underline",
        color: str(style["fo:color"]), highlight: str(style["svg:fill"]), size: Number.parseInt(str(style["fo:font-size"]), 10),
      });
      if (raw.branch === "folded") item.isCollapsed = true;
      if (typeof meta.branch === "number" && Number.isSafeInteger(meta.branch) && meta.branch >= 0) item.pacColor = meta.branch;
      const key = str(raw.id);
      if (key) {
        if (ids.has(key) || key.length > 256) throw new Error(ui("XMind 主题标识过长或重复"));
        ids.set(key, item.id);
      }
      if (depth) return item;
      const structure = str(raw.structureClass);
      const layout = (Object.keys(structures) as Array<keyof typeof structures>).find((key) => structures[key] === structure);
      if (structure && !layout && !structure.startsWith("org.xmind.ui.map.")) warnings.add(ui("当前布局将转为左右分布"));
      return asRoot(item, { layout: layout ?? "standard", ...displayStyle(meta, kids.length) });
    }
    const root = await build(fields(sheet.rootTopic), 0);
    relationships(list(sheet.relationships), root, ids, warnings);
    if (!withinBudget(root)) throw new Error(ui("导图过大，请减少文字或图片"));
    results.push({ name: str(sheet.title) || ui("工作表 {0}", (results.length + 1)), root, warnings: [...warnings] });
  }
  return results;
}
