// [MS-XLSX] Named Sheet Views。每张表一个可选部件，视图和共享筛选分别保存。
// 查看者当前使用哪个视图只存在于客户端，不导出账号、会话信息或 PAC 内部标识。
import { randomUUID } from "node:crypto";
import { escapeXml as xml } from "./chartXml.js";
import { addPart, linkPart, scan } from "./xlsxArchive.js";
import { colorStyle, criterionAttr, filterColumns, filterReader, nodeXml, readColor } from "./xlsxFilters.js";
import { boundedRange } from "./xlsxFormatting.js";

const ns = "http://schemas.microsoft.com/office/spreadsheetml/2019/namedsheetviews";
const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.microsoft.com/office/2019/04/relationships/namedSheetView";
const mime = "application/vnd.ms-excel.namedsheetviews+xml";
const pac = "urn:pac:sheets:filter-view:1";
const guid = () => "{" + randomUUID().toUpperCase() + "}";
const standard = (content) => content.replace(/^<(\w+)/, '<$1 xmlns="' + main + '"');

export function exportViews(sheet, values, evaluate) {
  return sheet.filterViews.map((view) => ({
    name: view.name, range: view.range, columns: filterColumns(sheet, view, values, evaluate),
  }));
}

export async function writeViews(zip, id, host, views) {
  const path = "xl/namedSheetViews/namedSheetView" + id + ".xml";
  const indices = new Map();
  const data = views.map(({ name, range, columns }) => {
    if (!indices.has(range)) indices.set(range, guid());
    const fields = columns.map(({ id, node, original }) => {
      const dxf = node.color ? "<dxf>" + standard(colorStyle(node.color.kind, node.color.value)) + "</dxf>" : "";
      return '<columnFilter colId="' + id + '" id="' + guid() + '"' + criterionAttr(node, original) + ">" +
        dxf + '<filter colId="' + id + '">' + standard(nodeXml(node)) + "</filter></columnFilter>";
    });
    return '<namedSheetView id="' + guid() + '" name="' + xml(name) + '"><nsvFilter filterId="' + indices.get(range) +
      '" ref="' + xml(range) + '">' + fields.join("") + "</nsvFilter></namedSheetView>";
  });
  await addPart(zip, path, mime, '<namedSheetViews xmlns="' + ns + '" xmlns:pac="' + pac +
    '" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="pac">' +
    data.join("") + "</namedSheetViews>");
  const parent = "xl/worksheets/sheet" + id + ".xml";
  await linkPart(zip, parent, rel, path);
  // 同一区域沿用同一 AutoFilter 标识。单独创建的视图不能隐式启用共享筛选。
  return host.replace(/<autoFilter ref="([^"]+)"/, (tag, ref) => {
    const uid = indices.get(ref);
    return uid ? tag + ' xmlns:xr="http://schemas.microsoft.com/office/spreadsheetml/2014/revision" xr:uid="' + uid + '"' : tag;
  });
}

export async function readViews(zip, path) {
  const views = [];
  let name, valid, extra, reader, style, inStyle, inColumn;
  try {
    await scan(zip.file(path), (tag, a) => {
      if (tag === "namedSheetViews") {
        valid = Object.entries(a).some(([k, v]) => k.startsWith("xmlns") && v === ns);
        extra = a["xmlns:pac"] === pac;
      }
      if (!valid || views.length >= 256) return;
      if (tag === "namedSheetView") name = a.name?.trim().slice(0, 255);
      if (tag === "nsvFilter" && name && !reader && a.tableId == null && boundedRange(a.ref)) {
        reader = filterReader(true);
        reader.open("autoFilter", a, false);
      }
      if (!reader) return;
      if (tag === "columnFilter") {
        inColumn = true;
        style = null;
        reader.open("filterColumn", a, extra);
      }
      if (!inColumn) return;
      if (tag === "dxf") { style = {}; inStyle = true; }
      if (inStyle) readColor(style, tag, a);
      else reader.open(tag, a, false);
    }, (tag) => {
      if (tag === "dxf") inStyle = false;
      if (tag === "columnFilter" && reader) {
        reader.close("filterColumn");
        const column = reader.result()?.columns.at(-1);
        if (column?.dxf && style) column.inline = style;
        inColumn = false;
      }
      if (tag === "nsvFilter" && reader) {
        const data = reader.result();
        if (data && name) views.push({ name, ...data });
        reader = null;
      }
      if (tag === "namedSheetView") name = null;
    }, null, 16 * 1024 * 1024);
  } catch { return []; } // 非必需的视图受损时保留原始单元格。
  return views;
}
