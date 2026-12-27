// Excel 布尔复选框是样式中的单元格控件。只为标记过的布尔格复制样式，保持普通布尔值和数字公式的语义。
import { formatRange, parseRef } from "../shared/formula.js";
import { uid, validationAt } from "../shared/model.js";
import { MAX_COLS, MAX_ROWS } from "../shared/gridLimits.js";
import { XML } from "./chartXml.js";
import { scan } from "./xlsxArchive.js";

const propertyBag = "http://schemas.microsoft.com/office/spreadsheetml/2022/featurepropertybag";
const styleExtension = "{C7286773-470A-42A8-94C5-96B5CB345126}";
export const featureRelation = "http://schemas.microsoft.com/office/2022/11/relationships/FeaturePropertyBag";

// 读取 Checkbox ← XFControls ← XFComplement ← XFComplements 映射，不能假定第一个样式一定是复选框。
export async function checkboxStyles(zip, path) {
  const styles = new Set();
  if (!path || !zip.file(path)) return styles;
  const bags = [];
  let bag, key, text, mapped = false;
  await scan(zip.file(path), (tag, a) => {
    if (tag === "bag") {
      bag = { type: a.type, ids: new Map(), refs: [] };
      bags.push(bag);
    } else if (tag === "a") mapped = a.k === "MappedFeaturePropertyBags";
    else if (tag === "bagId") { key = a.k; text = ""; }
  }, (tag) => {
    if (tag === "bag") bag = null;
    if (tag === "a") mapped = false;
    if (tag !== "bagId") return;
    if (bag && /^\d+$/.test(text?.trim())) {
      if (mapped) bag.refs.push(Number(text));
      else if (key) bag.ids.set(key, Number(text));
    }
    text = undefined;
  }, (s) => { if (text !== undefined) text += s; }, 4 * 1024 * 1024);
  const marked = new Set();
  for (const mapper of bags) {
    if (mapper.type !== "XFComplements") continue;
    mapper.refs.forEach((link, i) => {
      const complement = bags[link];
      const controls = bags[complement?.ids.get("XFControls")];
      const check = bags[controls?.ids.get("CellControl")];
      if (complement?.type === "XFComplement" && controls?.type === "XFControls" && check?.type === "Checkbox") marked.add(i);
    });
  }
  if (!marked.size) return styles;
  let formats = false, index = -1, ext = false;
  await scan(zip.file("xl/styles.xml"), (tag, a) => {
    if (tag === "cellXfs") formats = true;
    if (!formats) return;
    if (tag === "xf") index++;
    if (tag === "ext") ext = a.uri?.toUpperCase() === styleExtension;
    if (ext && tag === "xfComplement" && /^\d+$/.test(a.i) && marked.has(Number(a.i))) styles.add(index);
  }, (tag) => {
    if (tag === "cellXfs") formats = false;
    if (tag === "ext") ext = false;
  });
  return styles;
}

export function restoreCheckboxes(sheet, refs) {
  if (!refs?.length) return;
  const ranges = [], previous = new Map();
  for (const ref of refs) {
    if (!/^[A-Z]{1,3}[1-9]\d{0,5}$/.test(ref)) continue;
    const { col, row } = parseRef(ref);
    if (row >= MAX_ROWS || col >= MAX_COLS || validationAt(sheet, col, row)) continue;
    const last = previous.get(col);
    if (last && last.r1 === row - 1) last.r1 = row;
    else {
      const b = { c0: col, c1: col, r0: row, r1: row };
      previous.set(col, b);
      ranges.push(b);
    }
  }
  for (const b of ranges) sheet.validations.push({
    id: uid("v"), range: formatRange(b), rule: { kind: "checkbox", valueType: "boolean" },
  });
}

export async function writeCheckboxes(zip, controls) {
  if (!controls.size) return;
  const path = "xl/styles.xml";
  const xml = await zip.file(path).async("string");
  const xfs = xml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/);
  const base = xfs?.[1].match(/<xf\b[^>]*?\/>|<xf\b[^>]*>[\s\S]*?<\/xf>/g);
  if (!base?.length) return;
  const copies = new Map();
  const extension = '<extLst><ext uri="' + styleExtension + '" xmlns:xfpb="' + propertyBag + '"><xfpb:xfComplement i="0"/></ext></extLst>';
  for (const [id, refs] of controls) {
    const file = "xl/worksheets/sheet" + id + ".xml";
    const source = await zip.file(file).async("string");
    const next = source.replace(/<c r="([A-Z]+\d+)"[^>]*>/g, (tag, ref) => {
      if (!refs.has(ref)) return tag;
      const index = Number(/ s="(\d+)"/.exec(tag)?.[1] ?? 0);
      if (!base[index]) return tag;
      if (!copies.has(index)) {
        const style = base[index].replace(/\/>$/, "></xf>").replace("</xf>", extension + "</xf>");
        copies.set(index, { index: base.length + copies.size, style });
      }
      return tag.replace(/ s="\d+"/, "").replace("<c ", '<c s="' + copies.get(index).index + '" ');
    });
    zip.file(file, next);
  }
  if (!copies.size) return;
  const additions = [...copies.values()].map(({ style }) => style).join("");
  zip.file(path, xml.replace(xfs[0], () => '<cellXfs count="' + (base.length + copies.size) + '">' + xfs[1] + additions + "</cellXfs>"));
  const part = "featurePropertyBag/featurePropertyBag.xml";
  zip.file("xl/" + part, XML + '<FeaturePropertyBags xmlns="' + propertyBag + '">' +
    '<bag type="Checkbox"/><bag type="XFControls"><bagId k="CellControl">0</bagId></bag>' +
    '<bag type="XFComplement"><bagId k="XFControls">1</bagId></bag>' +
    '<bag type="XFComplements" extRef="XFComplementsMapperExtRef"><a k="MappedFeaturePropertyBags"><bagId>2</bagId></a></bag>' +
    '</FeaturePropertyBags>');
  const types = "[Content_Types].xml", rels = "xl/_rels/workbook.xml.rels";
  zip.file(types, (await zip.file(types).async("string")).replace("</Types>",
    '<Override PartName="/xl/' + part + '" ContentType="application/vnd.ms-excel.featurepropertybag+xml"/></Types>'));
  zip.file(rels, (await zip.file(rels).async("string")).replace("</Relationships>",
    '<Relationship Id="rIdCellControls" Type="' + featureRelation + '" Target="' + part + '"/></Relationships>'));
}
