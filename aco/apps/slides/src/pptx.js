import { posix } from "node:path";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { unzipSync, strFromU8 } from "fflate";
import JSZip from "jszip";
import { failure } from "./library.js";

const root = "ppt/presentation.xml";
const relationships = "ppt/_rels/presentation.xml.rels";
const xmlParts = new Set([root, relationships, "[Content_Types].xml"]);
const children = (element, local) =>
  Array.from(element.getElementsByTagNameNS("*", local));

function xml(text) {
  if (!text || /<!DOCTYPE/i.test(text))
    throw failure(422, "演示文稿中的 XML 无法读取。");
  return new DOMParser({
    onError(level) {
      if (level !== "warning") throw failure(422, "演示文稿中的 XML 不完整。");
    },
  }).parseFromString(text, "application/xml");
}

export function readParts(bytes, keep) {
  let size = 0;
  let entries = 0;
  try {
    return unzipSync(bytes, {
      filter(entry) {
        if (++entries > 30000) throw failure(413, "文稿包含过多文件。");
        if (!keep(entry.name)) return false;
        size += entry.originalSize;
        if (size > 48 * 1024 * 1024 || entry.originalSize > 12 * 1024 * 1024)
          throw failure(413, "文稿的 XML 超出可读取的大小。");
        return true;
      },
    });
  } catch (error) {
    throw error.status
      ? error
      : failure(422, "文件损坏，无法读取 PowerPoint 文稿。");
  }
}

function indexSlides(bytes) {
  const members = new Set();
  const parts = readParts(bytes, (path) => {
    members.add(path);
    return xmlParts.has(path);
  });
  if ([...xmlParts].some((key) => !parts[key]))
    throw failure(422, "文件缺少 PowerPoint 演示文稿结构。");
  const relationshipMap = new Map(
    children(xml(strFromU8(parts[relationships])), "Relationship")
      .filter(
        (r) =>
          /\/slide$/.test(r.getAttribute("Type")) &&
          r.getAttribute("TargetMode") !== "External",
      )
      .map((r) => {
        const target = r.getAttribute("Target") || "";
        const path = target.startsWith("/")
          ? target.slice(1)
          : posix.join("ppt", target);
        return [r.getAttribute("Id"), path];
      }),
  );
  const presentation = xml(strFromU8(parts[root])).documentElement;
  const list = Array.from(presentation.childNodes).find(
    (child) =>
      child.localName === "sldIdLst" &&
      child.namespaceURI === presentation.namespaceURI,
  );
  // PowerPoint section metadata also has sldId elements, with numeric IDs instead of r:id.
  const ordered = Array.from(list?.childNodes ?? [])
    .filter(
      (child) =>
        child.localName === "sldId" &&
        child.namespaceURI === presentation.namespaceURI,
    )
    .map((entry) => {
      const ref = Array.from(entry.attributes).find(
        (attr) =>
          attr.localName === "id" &&
          /relationships$/.test(attr.namespaceURI ?? ""),
      );
      const path = relationshipMap.get(ref?.value);
      if (
        !path ||
        !members.has(path) ||
        !path.startsWith("ppt/") ||
        !/\.xml$/.test(path)
      )
        throw failure(422, "文稿包含无效的幻灯片引用。");
      return path;
    });
  if (ordered.length > 10000) throw failure(413, "文稿的页数超出限制。");
  return ordered;
}

export function validateFile(name, bytes) {
  if (!bytes.length) throw failure(422, "文件为空。");
  if (/\.(ppt|pot|pps)$/i.test(name)) {
    if (!bytes.subarray(0, 8).equals(Buffer.from("d0cf11e0a1b11ae1", "hex")))
      throw failure(422, "无法识别旧版 PowerPoint 文件。");
  } else if (/\.(odp|otp)$/i.test(name)) {
    let content = false;
    const parts = readParts(bytes, (path) => {
      if (path === "content.xml") content = true;
      return path === "mimetype";
    });
    const type = parts.mimetype && strFromU8(parts.mimetype);
    if (
      !content ||
      ![
        "application/vnd.oasis.opendocument.presentation",
        "application/vnd.oasis.opendocument.presentation-template",
      ].includes(type)
    )
      throw failure(422, "无法识别 OpenDocument 演示文稿。");
  } else if (/\.deckcraft$/i.test(name)) {
    let hasDocument = false;
    const parts = readParts(bytes, (path) => {
      if (path === "presentation.json") hasDocument = true;
      return path === "mimetype";
    });
    if (
      !hasDocument ||
      !parts.mimetype ||
      strFromU8(parts.mimetype) !== "application/vnd.storyteller.deckcraft+zip"
    ) {
      throw failure(422, "无法读取此演示文稿格式。");
    }
  } else {
    indexSlides(bytes);
  }
}

function editableSlides(bytes) {
  const paths = indexSlides(bytes);
  const selected = new Set(paths);
  const parts = readParts(bytes, (name) => selected.has(name));
  return paths.map((path) => {
    if (!parts[path]) throw failure(422, "文件缺少一张引用的幻灯片。");
    return { path, page: xml(strFromU8(parts[path])) };
  });
}

const drawingNs = "http://schemas.openxmlformats.org/drawingml/2006/main";
const presentationNs =
  "http://schemas.openxmlformats.org/presentationml/2006/main";
function paragraphs(page) {
  return children(page, "p").filter((p) =>
    /drawingml\/main$|drawingml\/2006\/main$/.test(p.namespaceURI ?? ""),
  );
}
function paragraphText(p) {
  return children(p, "t")
    .map((node) => node.textContent)
    .join("");
}
export function textView(bytes) {
  return editableSlides(bytes).map(({ page }, index) => {
    const fields = paragraphs(page).map(paragraphText);
    const title = children(page, "sp").find((sp) =>
      ["title", "ctrTitle"].includes(
        children(sp, "ph")[0]?.getAttribute("type"),
      ),
    );
    return {
      number: index + 1,
      title:
        (title && paragraphs(title).map(paragraphText).join(" ")) ||
        fields.find((text) => text.trim()) ||
        "",
      fields,
    };
  });
}

function setParagraph(p, value) {
  const runs = children(p, "t");
  if (!runs.length) {
    const doc = p.ownerDocument;
    const run = doc.createElementNS(p.namespaceURI, "a:r");
    const text = doc.createElementNS(p.namespaceURI, "a:t");
    text.textContent = value;
    run.appendChild(text);
    p.insertBefore(run, children(p, "endParaRPr")[0] ?? null);
    return;
  }
  const before = runs.map((t) => t.textContent).join("");
  let start = 0,
    end = 0;
  while (
    start < before.length &&
    start < value.length &&
    before[start] === value[start]
  )
    start++;
  while (
    end < before.length - start &&
    end < value.length - start &&
    before[before.length - 1 - end] === value[value.length - 1 - end]
  )
    end++;
  const stop = before.length - end;
  const replacement = value.slice(start, value.length - end);
  let offset = 0,
    inserted = false;
  for (const run of runs) {
    const text = run.textContent;
    const next = offset + text.length;
    if (!inserted && start <= next) {
      run.textContent =
        text.slice(0, Math.max(0, start - offset)) +
        replacement +
        text.slice(Math.max(0, stop - offset));
      inserted = true;
    } else if (inserted && offset < stop)
      run.textContent = text.slice(stop - offset);
    offset = next;
  }
}

function appendTextBox(page, text, width, height, order) {
  const tree = children(page, "spTree")[0];
  if (!tree) throw failure(422, "此页缺少形状列表。");
  const id =
    children(page, "cNvPr").reduce(
      (max, el) => Math.max(max, Number(el.getAttribute("id")) || 0),
      0,
    ) + 1;
  const pr = page.documentElement.namespaceURI || presentationNs;
  const draw =
    page.documentElement.lookupNamespaceURI("a") ||
    (pr.includes("purl.oclc.org")
      ? "http://purl.oclc.org/ooxml/drawingml/main"
      : drawingNs);
  const shape = xml(
    `<p:sp xmlns:p="${pr}" xmlns:a="${draw}"><p:nvSpPr><p:cNvPr id="${id}" name="文本框 ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round(width * 0.08)}" y="${Math.round(height * (0.12 + 0.12 * (order % 6)))}"/><a:ext cx="${Math.round(width * 0.8)}" cy="${Math.round(height * 0.15)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="2200"/><a:t/></a:r></a:p></p:txBody></p:sp>`,
  ).documentElement;
  children(shape, "t")[0].textContent = text;
  tree.insertBefore(
    page.importNode(shape, true),
    Array.from(tree.childNodes).find((node) => node.localName === "extLst") ??
      null,
  );
}

export async function editParagraphs(bytes, changes) {
  if (!Array.isArray(changes) || changes.length > 5000)
    throw failure(400, "编辑内容无效。");
  const pages = editableSlides(bytes),
    changed = new Set();
  const zip = await JSZip.loadAsync(bytes);
  const size = children(xml(await zip.file(root).async("string")), "sldSz")[0];
  const width = Number(size?.getAttribute("cx")) || 12192000,
    height = Number(size?.getAttribute("cy")) || 6858000;
  const added = new Map();
  for (const item of changes) {
    const { slide, field, text } = item ?? {};
    const entry = Number.isInteger(slide) && pages[slide - 1];
    if (
      !entry ||
      typeof text !== "string" ||
      text.length > 100000 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)
    )
      throw failure(400, "页码或文字无效。");
    if (field === "new") {
      if (!text.trim()) continue;
      const count =
        added.get(slide) ??
        children(entry.page, "sp").filter((sp) =>
          /^文本框 /.test(children(sp, "cNvPr")[0]?.getAttribute("name") ?? ""),
        ).length;
      appendTextBox(entry.page, text, width, height, count);
      added.set(slide, count + 1);
    } else {
      const p = Number.isInteger(field) && paragraphs(entry.page)[field];
      if (!p) throw failure(400, "找不到所选文字段落。");
      if (paragraphText(p) === text) continue;
      setParagraph(p, text);
    }
    changed.add(entry);
  }
  if (!changed.size) return bytes;
  for (const { page, path } of changed)
    zip.file(path, new XMLSerializer().serializeToString(page));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

export function outline(bytes) {
  return editableSlides(bytes).map(({ page }, index) => ({
    slide: index + 1,
    text: children(page, "p")
      .map((p) =>
        children(p, "t")
          .map((t) => t.textContent)
          .join(""),
      )
      .filter(Boolean),
  }));
}

// Matches may cross differently formatted runs. Keep text before/after the match in its own run.
function replaceParagraph(nodes, search, replacement) {
  const starts = [];
  let text = "";
  for (const node of nodes) {
    starts.push(text.length);
    text += node.textContent;
  }
  const offsets = [];
  for (
    let at = text.indexOf(search);
    at !== -1;
    at = text.indexOf(search, at + search.length)
  )
    offsets.push(at);
  let endNode = nodes.length - 1;
  for (const start of offsets.reverse()) {
    const end = start + search.length;
    while (endNode > 0 && starts[endNode] >= end) endNode--;
    let first = endNode;
    while (first > 0 && starts[first] > start) first--;
    const prefix = nodes[first].textContent.slice(0, start - starts[first]);
    const suffix = nodes[endNode].textContent.slice(end - starts[endNode]);
    if (first === endNode)
      nodes[first].textContent = prefix + replacement + suffix;
    else {
      nodes[first].textContent = prefix + replacement;
      for (let i = first + 1; i < endNode; i++) nodes[i].textContent = "";
      nodes[endNode].textContent = suffix;
    }
    endNode = first;
  }
  return offsets.length;
}

export async function replaceText(bytes, search, replacement, slide) {
  if (
    typeof search !== "string" ||
    !search ||
    typeof replacement !== "string" ||
    search.length > 4096 ||
    replacement.length > 16384
  )
    throw failure(400, "请指定查找文字和替换文字。");
  const pages = editableSlides(bytes);
  if (
    slide !== undefined &&
    (!Number.isInteger(slide) || slide < 1 || slide > pages.length)
  )
    throw failure(400, "幻灯片页码无效。");
  const archive = await JSZip.loadAsync(bytes);
  let count = 0;
  pages.forEach(({ page, path }, index) => {
    if (slide !== undefined && index + 1 !== slide) return;
    let onPage = 0;
    for (const paragraph of children(page, "p"))
      onPage += replaceParagraph(children(paragraph, "t"), search, replacement);
    if (onPage) archive.file(path, new XMLSerializer().serializeToString(page));
    count += onPage;
  });
  return {
    count,
    bytes: count
      ? await archive.generateAsync({
          type: "nodebuffer",
          compression: "DEFLATE",
        })
      : bytes,
  };
}
