import { posix } from "node:path";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { zipSync, strToU8 } from "fflate";
import JSZip from "jszip";
import { readParts } from "./pptx.js";

const documentRel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRel = "http://schemas.openxmlformats.org/package/2006/relationships";
const typesNs = "http://schemas.openxmlformats.org/package/2006/content-types";
const xl = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const sheetType = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const all = (node, tag) => [...node.getElementsByTagNameNS("*", tag)];
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const parse = (xml) => new DOMParser().parseFromString(xml, "application/xml");
const serialize = (doc) => new XMLSerializer().serializeToString(doc);
const column = (letters) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
function letters(n) {
  let value = "";
  while (n > 0) {
    n--;
    value = String.fromCharCode(65 + (n % 26)) + value;
    n = Math.floor(n / 26);
  }
  return value;
}

function chartCells(chart) {
  const sheets = new Map();
  for (const ref of [
    ...all(chart, "strRef"),
    ...all(chart, "numRef"),
    ...all(chart, "multiLvlStrRef"),
  ]) {
    if (ref.localName === "multiLvlStrRef" && all(ref, "lvl").length !== 1) return null;
    const formula = all(ref, "f")[0]?.textContent || "";
    // Embedded caches reference simple vertical or horizontal ranges in the chart workbook.
    const match =
      /^(?:'((?:[^']|'')+)'|([^'!]+))!\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?$/.exec(
        formula,
      );
    if (!match) return null;
    const [, quoted, plain, a, top, b = a, bottom = top] = match;
    const name = (quoted || plain).replaceAll("''", "'");
    const left = column(a),
      right = column(b),
      first = Number(top),
      last = Number(bottom);
    if (
      !name ||
      name.length > 31 ||
      /[\\/*?:\[\]]/.test(name) ||
      (left !== right && first !== last) ||
      right < left ||
      last < first ||
      first < 1 ||
      last > 1048576 ||
      right > 16384
    )
      return null;
    const sheet = sheets.get(name) || new Map();
    sheets.set(name, sheet);
    for (const pt of all(ref, "pt")) {
      const offset = Number(pt.getAttribute("idx"));
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > Math.max(right - left, last - first)
      )
        return null;
      const row = first + (left === right ? offset : 0),
        col = left + (left === right ? 0 : offset);
      const value = all(pt, "v")[0]?.textContent ?? "";
      const numeric =
        ref.localName === "numRef" && value.trim() !== "" && Number.isFinite(Number(value));
      if (!sheet.has(row)) sheet.set(row, new Map());
      sheet.get(row).set(col, { value, numeric });
    }
  }
  return sheets.size ? sheets : null;
}

function spreadsheet(sheets) {
  const names = [...sheets.keys()];
  const files = {};
  function part(name, xml) {
    files[name] = strToU8(xml);
  }
  part(
    "[Content_Types].xml",
    `<Types xmlns="${typesNs}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${sheetType}.sheet.main+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${sheetType}.worksheet+xml"/>`).join("")}</Types>`,
  );
  part(
    "_rels/.rels",
    `<Relationships xmlns="${packageRel}"><Relationship Id="rId1" Type="${documentRel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  part(
    "xl/workbook.xml",
    `<workbook xmlns="${xl}" xmlns:r="${documentRel}"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
  );
  part(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="${packageRel}">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${documentRel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`,
  );
  names.forEach((name, i) => {
    const rows = [...sheets.get(name)]
      .sort(([a], [b]) => a - b)
      .map(([row, cols]) => {
        const cells = [...cols]
          .sort(([a], [b]) => a - b)
          .map(([col, { numeric, value }]) => {
            const ref = letters(col) + row;
            return numeric
              ? `<c r="${ref}"><v>${esc(value)}</v></c>`
              : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
          });
        return `<row r="${row}">${cells.join("")}</row>`;
      });
    part(
      `xl/worksheets/sheet${i + 1}.xml`,
      `<worksheet xmlns="${xl}"><sheetData>${rows.join("")}</sheetData></worksheet>`,
    );
  });
  return zipSync(files);
}

// PowerPoint's Edit Data opens an embedded workbook. Some exported charts contain only cached cells.
export async function attachChartWorkbooks(bytes) {
  const parts = readParts(
    bytes,
    (name) =>
      /^ppt\/charts\/(?:chart\d+\.xml|_rels\/chart\d+\.xml\.rels)$/.test(name) ||
      name === "[Content_Types].xml",
  );
  const chartPaths = Object.keys(parts).filter((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n));
  if (!chartPaths.length) return bytes;
  let archive;
  const get = (name) => Buffer.from(parts[name]).toString("utf8");
  for (const path of chartPaths) {
    const chart = parse(get(path));
    if (all(chart, "externalData").length) continue;
    const sheets = chartCells(chart);
    if (!sheets) continue;
    archive ??= await JSZip.loadAsync(bytes);
    const base = posix.basename(path, ".xml");
    let target = `ppt/embeddings/${base}-data.xlsx`;
    for (let n = 2; archive.file(target); n++) target = `ppt/embeddings/${base}-data-${n}.xlsx`;
    archive.file(target, spreadsheet(sheets));
    const relPath = `ppt/charts/_rels/${base}.xml.rels`;
    const rels = parse(parts[relPath] ? get(relPath) : `<Relationships xmlns="${packageRel}"/>`);
    const ids = new Set(all(rels, "Relationship").map((r) => r.getAttribute("Id")));
    let index = 1;
    while (ids.has("rId" + index)) index++;
    const rel = rels.createElementNS(packageRel, "Relationship");
    rel.setAttribute("Id", "rId" + index);
    rel.setAttribute("Type", documentRel + "/package");
    rel.setAttribute("Target", posix.relative("ppt/charts", target));
    rels.documentElement.appendChild(rel);
    const uri = chart.documentElement.namespaceURI;
    const external = chart.createElementNS(uri, "c:externalData");
    external.setAttributeNS(documentRel, "r:id", "rId" + index);
    chart.documentElement.insertBefore(
      external,
      [...chart.documentElement.childNodes].find((n) =>
        ["printSettings", "userShapes", "extLst"].includes(n.localName),
      ) || null,
    );
    archive.file(path, serialize(chart));
    archive.file(relPath, serialize(rels));
  }
  if (!archive) return bytes;
  const types = parse(get("[Content_Types].xml"));
  if (!all(types, "Default").some((el) => el.getAttribute("Extension")?.toLowerCase() === "xlsx")) {
    const entry = types.createElementNS(typesNs, "Default");
    entry.setAttribute("Extension", "xlsx");
    entry.setAttribute("ContentType", sheetType + ".sheet");
    types.documentElement.insertBefore(entry, types.documentElement.firstChild);
    archive.file("[Content_Types].xml", serialize(types));
  }
  return archive.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
