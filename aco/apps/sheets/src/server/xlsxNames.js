// Excel 名称也能表示常量、相对位置、公式、并集与外部引用。本应用只接受同簿绝对矩形。
import { absoluteRange, ImportedNames } from "./nameArchive.js";
import { nameAddress, validRangeName } from "../shared/namedRanges.js";
import { quoteSheetName } from "../shared/formula.js";
import { escapeXml } from "./chartXml.js";
import { scan } from "./xlsxArchive.js";

function addressOf(text, byName) {
  const ref = text.trim().replace(/^=/, "");
  const split = ref.lastIndexOf("!");
  if (split < 1) return null;
  let name = ref.slice(0, split);
  if (name.startsWith("'") && name.endsWith("'")) name = name.slice(1, -1).replaceAll("''", "'");
  const sheet = byName.get(name.toLowerCase());
  if (!sheet || /[\[\]]/.test(name)) return null;
  return absoluteRange(sheet, ref.slice(split + 1));
}

export async function readNamedRanges(zip, sheets, report = {}) {
  const byName = new Map(sheets.map((s) => [s.name.toLowerCase(), s]));
  const order = [], names = new ImportedNames();
  let entry;
  await scan(zip.file("xl/workbook.xml"), (tag, a) => {
    if (tag === "sheet") order.push(byName.get(a.name?.toLowerCase()));
    if (tag !== "definedName" || !validRangeName(a.name)) return;
    const owner = a.localSheetId == null ? null : order[Number(a.localSheetId)];
    if (a.localSheetId != null && (!/^\d+$/.test(a.localSheetId) || !owner)) return;
    entry = { name: a.name, owner, ref: "", hidden: /^(1|true)$/.test(a.hidden) };
  }, (tag) => {
    if (tag !== "definedName" || !entry) return;
    names.add(entry.name, entry.owner, entry.ref, entry.hidden);
    entry = null;
  }, (v) => { if (entry && entry.ref.length <= 512) entry.ref += v.slice(0, 513); });
  names.restore(sheets, addressOf, report);
}

export function workbookNames(sheets, names) {
  const parts = [];
  const ids = new Map(sheets.map((s, i) => [s.id, i]));
  for (const sheet of sheets) {
    for (const item of sheet.namedRanges ?? []) {
      if (!validRangeName(item.name) || (item.scope && !ids.has(item.scope))) continue;
      const scope = item.scope ? ' localSheetId="' + ids.get(item.scope) + '"' : "";
      const flags = item.hidden ? ' hidden="1"' : "";
      const data = nameAddress(item.range, sheet);
      const ref = data ? quoteSheetName(names.get(sheet.id)) + "!" + data.replace(/[A-Z]+|\d+/g, (v) => "$" + v) : "#REF!";
      parts.push('<definedName name="' + escapeXml(item.name) + '"' + scope + flags + ">" + escapeXml(ref) + "</definedName>");
    }
  }
  return parts;
}
