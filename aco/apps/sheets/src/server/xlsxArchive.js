import { posix } from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";
import JSZip from "jszip";
import { SaxesParser } from "saxes";
import { XML, escapeXml } from "./chartXml.js";

// 只读压缩包内的 XML，不解压到磁盘，也不跟随指向外部文件的关系。
export async function scan(entry, open, close, text, limit = 128 * 1024 * 1024) {
  if (!entry) return;
  const parser = new SaxesParser({ position: false });
  parser.on("opentag", ({ name, attributes }) => open(name.split(":").at(-1), attributes));
  if (close) parser.on("closetag", ({ name }) => close(name.split(":").at(-1)));
  if (text) {
    parser.on("text", text);
    parser.on("cdata", text);
  }
  // 写出时也走同一解析逻辑，识别本次导出的图表设置，供再次导入时核对。
  if (typeof entry === "string") {
    parser.write(entry).close();
    return;
  }
  let size = 0;
  const decoder = new StringDecoder("utf8");
  await pipeline(entry.nodeStream(), new Writable({
    write(chunk, encoding, done) {
      try {
        size += chunk.length;
        if (size > limit) throw new Error("Excel 部件过大");
        parser.write(decoder.write(chunk));
        done();
      } catch (error) {
        done(error);
      }
    },
  }));
  parser.write(decoder.end()).close();
}

// ExcelJS 4.4 依赖字面上的 xdr 前缀，遇到使用默认命名空间的工作簿时会在读取单元格前报错。
// 保留原始绘图部件，按关系单独解析。仅从交给 ExcelJS 的内存副本中剥离这些部件。
export async function workbookParts(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  if (!zip.file("xl/workbook.xml") || !zip.file(/^xl\/worksheets\/[^/]+\.xml$/).length) {
    throw new RangeError("文件中没有可读取的 Excel 工作表，请检查文件格式或另存为 .xlsx");
  }
  const parts = new Map();
  for (const entry of zip.file(/^xl\/(?:drawings\/(?:_rels\/)?[^/]+\.(?:xml(?:\.rels)?|vml)|charts\/[^/]+\.xml|media\/[^/]+|(?:comments\/)?comments?\d+\.xml)$/i)) {
    parts.set(entry.name, entry);
    zip.remove(entry.name);
  }
  // 批注的路径有 xl/comments1.xml、xl/comments/comment1.xml 等形式。
  // ExcelJS 只识别其中一种。保留原始关系，单独解析批注文本和作者。
  for (const entry of zip.file(/^xl\/worksheets\/_rels\/[^/]+\.xml\.rels$/)) {
    const links = [];
    let changed = false;
    await scan(entry, (tag, a) => {
      if (tag !== "Relationship") return;
      if (/\/(comments|vmlDrawing|drawing)$/.test(a.Type)) { changed = true; return; }
      const attrs = ["Id", "Type", "Target", "TargetMode"].filter((k) => a[k] !== undefined);
      links.push("<Relationship " + attrs.map((k) => k + '="' + escapeXml(a[k]) + '"').join(" ") + "/>");
    }, null, null, 4 * 1024 * 1024);
    if (changed) {
      parts.set(entry.name, entry);
      zip.file(entry.name, XML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + links.join("") + "</Relationships>");
    }
  }
  // 命名区域由 readRanges 按引用读取。ExcelJS 会逐格展开每个名称，整列筛选会误分配数百万个对象。
  const book = zip.file("xl/workbook.xml");
  if (book._data.uncompressedSize > 16 * 1024 * 1024) throw new Error("Excel 部件过大");
  const metadata = await book.async("string");
  const trimmed = metadata.replace(/<(?:[\w.-]+:)?definedNames\b[^>]*>[\s\S]*?<\/(?:[\w.-]+:)?definedNames\s*>/g, "");
  if (trimmed !== metadata) zip.file(book.name, trimmed);
  const cells = parts.size || trimmed !== metadata ? await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }) : buffer;
  if (trimmed !== metadata) zip.file(book.name, metadata);
  return { zip, cells, get: (name) => name ? parts.get(name) ?? zip.file(name) : null };
}

// 每一跳只允许预期的包内目标，无论使用相对路径还是以 /xl 开头的绝对路径。
export async function partLinks(parts, parent) {
  const rels = relPath(parent);
  const links = new Map();
  await scan(parts.get ? parts.get(rels) : parts.file(rels), (tag, a) => {
    if (tag !== "Relationship" || (a.TargetMode && a.TargetMode !== "Internal") || !a.Id || !a.Target || !a.Type) return;
    const path = posix.resolve("/", posix.dirname(parent), a.Target).slice(1);
    const kind = a.Type.split("/").at(-1);
    const metadata = parent === "xl/workbook.xml" && (
      (kind === "sheetMetadata" && /^xl\/metadata\.xml$/i.test(path)) ||
      (kind === "cellImage" && /^xl\/cellimages\.xml$/i.test(path)) ||
      (["rdRichValue", "rdRichValueStructure", "richValueRel"].includes(kind) && /^xl\/richData\/[^/]+\.xml$/i.test(path))
    );
    const worksheet = /^xl\/worksheets\/[^/]+\.xml$/.test(parent);
    const extra = (worksheet && kind === "namedSheetView" && /^xl\/namedSheetViews\/[^/]+\.xml$/i.test(path)) ||
      (worksheet && kind === "pivotTable" && /^xl\/pivotTables\/[^/]+\.xml$/i.test(path)) ||
      ((parent === "xl/workbook.xml" || /^xl\/pivotTables\/[^/]+\.xml$/i.test(parent)) &&
        kind === "pivotCacheDefinition" && /^xl\/pivotCache\/[^/]+\.xml$/i.test(path));
    if (extra || metadata || (kind === "drawing" && /^xl\/drawings\/[^/]+\.xml$/.test(path)) ||
        (kind === "comments" && /^xl\/(?:comments\/)?comments?\d+\.xml$/.test(path)) ||
        (kind === "chart" && /^xl\/charts\/[^/]+\.xml$/.test(path)) ||
        (kind === "image" && /^xl\/media\/[^/]+\.(?:png|jpe?g|gif)$/i.test(path))) {
      links.set(a.Id, { path, kind });
    }
  }, null, null, 4 * 1024 * 1024);
  return links;
}

export const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const EMPTY_REL = XML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
export const relPath = (parent) => posix.join(posix.dirname(parent), "_rels", posix.basename(parent) + ".rels");

export function relationship(rels, type, target) {
  let last = 0;
  for (const m of rels.matchAll(/\bId="rId(\d+)"/g)) last = Math.max(last, Number(m[1]));
  const id = "rId" + (last + 1);
  const url = type.startsWith("http://") ? type : REL + "/" + type;
  const link = '<Relationship Id="' + id + '" Type="' + escapeXml(url) + '" Target="' + escapeXml(target) + '"/>';
  return { id, xml: rels.replace("</Relationships>", () => link + "</Relationships>") };
}

// 写入内部部件和关系时保留 ExcelJS 已生成的媒体、批注等链接及其编号。
export async function linkPart(zip, parent, type, path) {
  const file = relPath(parent);
  const rels = await zip.file(file)?.async("string") ?? EMPTY_REL;
  const link = relationship(rels, type, posix.relative(posix.dirname(parent), path));
  zip.file(file, link.xml);
  return link.id;
}

export async function addPart(zip, path, type, content) {
  const types = "[Content_Types].xml";
  const manifest = await zip.file(types).async("string");
  const line = '<Override PartName="/' + path + '" ContentType="' + type + '"/>';
  zip.file(types, manifest.replace("</Types>", () => line + "</Types>"));
  zip.file(path, XML + content);
}
