import { posix } from "node:path";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import JSZip from "jszip";
import { readParts, validateFile } from "./pptx.js";
import { failure } from "./library.js";

const presentationType =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml";
const vba = /vba(project|data)|digital.signature/i;
const parse = (bytes) =>
  new DOMParser().parseFromString(Buffer.from(bytes).toString("utf8"), "application/xml");
const write = (doc) => new XMLSerializer().serializeToString(doc);
const elements = (node, name) => [...node.getElementsByTagNameNS("*", name)];

const ownerPart = (rels) =>
  rels === "_rels/.rels" ? "" : rels.replace(/(^|\/)\_rels\//, "$1").replace(/\.rels$/, "");
const resolvePart = (owner, target) =>
  target.startsWith("/") ? target.slice(1) : posix.join(posix.dirname(owner), target);

// Make a standard PPTX working copy. The source package, including any signed VBA
// project, stays byte-for-byte intact in the library and can be downloaded separately.
export async function editableOfficeCopy(name, bytes) {
  if (!/\.(pptm|potm|ppsm)$/i.test(name)) throw failure(400, "请选择含宏的 PowerPoint 文稿。");
  validateFile(name, bytes);
  const parts = readParts(
    bytes,
    (path) => path === "[Content_Types].xml" || path.endsWith(".rels"),
  );
  const types = parse(parts["[Content_Types].xml"]);
  const drop = new Set();
  const dropExtensions = new Set();
  const archive = await JSZip.loadAsync(bytes);
  const paths = Object.keys(archive.files);
  for (const entry of elements(types, "Default")) {
    if (vba.test(entry.getAttribute("ContentType"))) {
      dropExtensions.add(entry.getAttribute("Extension").toLowerCase());
      entry.parentNode.removeChild(entry);
    }
  }
  const overrides = elements(types, "Override");
  const overridesByPath = new Map(
    overrides.map((entry) => [entry.getAttribute("PartName").slice(1), entry]),
  );
  const main = overridesByPath.get("ppt/presentation.xml");
  if (!main) throw failure(422, "无法识别文稿的主部件。");
  main.setAttribute("ContentType", presentationType);
  for (const path of paths) {
    const override = overridesByPath.get(path);
    if (
      path.startsWith("_xmlsignatures/") ||
      /(^|\/)vbaProject[^/]*\.bin$/i.test(path) ||
      (override
        ? vba.test(override.getAttribute("ContentType"))
        : dropExtensions.has(posix.extname(path).slice(1).toLowerCase()))
    )
      drop.add(path);
  }
  const relationships = Object.entries(parts)
    .filter(([path]) => path.endsWith(".rels"))
    .map(([path, data]) => ({ path, doc: parse(data), owner: ownerPart(path) }));
  for (const { doc, owner } of relationships) {
    for (const r of elements(doc, "Relationship")) {
      if (vba.test(r.getAttribute("Type")) && r.getAttribute("TargetMode") !== "External")
        drop.add(resolvePart(owner, r.getAttribute("Target")));
    }
  }
  for (const { path, owner, doc } of relationships) {
    if (drop.has(owner)) {
      drop.add(path);
      continue;
    }
    let changed = false;
    for (const r of elements(doc, "Relationship")) {
      if (
        vba.test(r.getAttribute("Type")) ||
        (r.getAttribute("TargetMode") !== "External" &&
          drop.has(resolvePart(owner, r.getAttribute("Target"))))
      ) {
        r.parentNode.removeChild(r);
        changed = true;
      }
    }
    if (changed) archive.file(path, write(doc));
  }
  for (const path of drop) {
    archive.remove(path);
    const entry = overridesByPath.get(path);
    if (entry) entry.parentNode.removeChild(entry);
  }
  archive.file("[Content_Types].xml", write(types));
  return archive.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
