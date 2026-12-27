// 链接与单元格值分开。内部链接在文件中按工作表名定位，导入后恢复为新分配的工作表 ID。
import { formatRange, quoteSheetName } from "../shared/formula.js";
import { parseSelectionAddress } from "../shared/addresses.js";
import { externalLink, fromOfficeLocation, linkPosition, localDestination } from "../shared/links.js";
import { EMPTY_REL, REL, relPath, scan } from "./xlsxArchive.js";
import { escapeXml } from "./chartXml.js";

export function officeLink(doc, raw, names) {
  const url = externalLink(raw);
  if (url) return url;
  const ref = linkPosition(raw);
  if (!ref || ref.position.version || ref.position.comment || ref.position.view) return null;
  const dest = localDestination(doc, raw);
  if (!dest) return null;
  if (dest.named && names) {
    const item = dest.named;
    return "#" + (item.scope ? quoteSheetName(names.get(item.scope)) + "!" : "") + item.name;
  }
  const address = formatRange(parseSelectionAddress(dest.range ?? "A1", dest.sheet));
  const sheet = names?.get(dest.sheet.id) ?? dest.sheet.name;
  return "#" + quoteSheetName(sheet) + (names ? "!" : ".") + address;
}

// 批量增加关系，避免每个超链接都重新扫描并复制整个关系文件。
export async function writeCellLinks(zip, path, xml, links) {
  const relFile = relPath(path);
  const rels = await zip.file(relFile)?.async("string") ?? EMPTY_REL;
  const urls = new Map(), external = [], tags = [];
  let last = 0;
  for (const m of rels.matchAll(/\bId="rId(\d+)"/g)) last = Math.max(last, Number(m[1]));
  for (const [cell, link] of links) {
    const ref = '<hyperlink ref="' + escapeXml(cell) + '" ';
    if (link.startsWith("#")) {
      tags.push(ref + 'location="' + escapeXml(link.slice(1)) + '"/>');
    } else {
      if (!urls.has(link)) {
        const id = "rId" + ++last;
        urls.set(link, id);
        external.push('<Relationship Id="' + id + '" Type="' + REL + '/hyperlink" Target="' +
          escapeXml(link) + '" TargetMode="External"/>');
      }
      tags.push(ref + 'r:id="' + urls.get(link) + '"/>');
    }
  }
  if (external.length) zip.file(relFile, rels.replace("</Relationships>", () => external.join("") + "</Relationships>"));
  return xml.replace(/<(?:printOptions|pageMargins|pageSetup|headerFooter|rowBreaks|colBreaks|drawing|legacyDrawing|tableParts)\b|<\/worksheet>/,
    (tag) => "<hyperlinks>" + tags.join("") + "</hyperlinks>" + tag);
}

export async function restoreCellLinks(zip, sheets, sheet, resource) {
  if (!resource?.hyperlinks?.length) return;
  const urls = new Map();
  await scan(zip.file(relPath(resource.path)), (tag, a) => {
    if (tag === "Relationship" && a.TargetMode === "External" && a.Type?.endsWith("/hyperlink") && a.Id && externalLink(a.Target))
      urls.set(a.Id, a.Target);
  }, null, null, 4 * 1024 * 1024);
  for (const { ref, location, rel } of resource.hyperlinks) {
    if (!/^\$?[A-Z]{1,3}\$?[1-9]\d{0,6}(?::\$?[A-Z]{1,3}\$?[1-9]\d{0,6})?$/i.test(ref)) continue;
    const area = parseSelectionAddress(ref, sheet);
    if (!area) continue;
    const cell = formatRange(area).split(":")[0];
    const url = rel && urls.get(rel);
    // 外部关系仅作为可点击的文字保存，不加载其内容。区域超链接只落在首格。
    const link = rel ? url && externalLink(url + (location ? "#" + location : "")) : fromOfficeLocation(sheets, sheet, location);
    if (link) (sheet.styles[cell] ??= {}).link = link;
  }
}
