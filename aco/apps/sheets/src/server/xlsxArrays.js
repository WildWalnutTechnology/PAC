// Excel 将动态数组保存为锚点公式、一个声明的范围和其他格的缓存值。
// ExcelJS 能写数组公式，但没有写动态数组的元数据，也不会区分结果格和手填数据。
import { formulaTokens } from "../shared/formula.js";
import { XML } from "./chartXml.js";

const dynamic = new Set((
  "ANCHORARRAY BYCOL BYROW CHOOSECOLS CHOOSEROWS DROP EXPAND FILTER HSTACK LAMBDA MAKEARRAY MAP RANDARRAY REDUCE " +
  "SCAN SEQUENCE SINGLE SORT SORTBY TAKE TEXTSPLIT TOCOL TOROW UNIQUE VSTACK WRAPCOLS WRAPROWS XLOOKUP"
).split(" "));
const future = new Set((
  "CONCAT IFNA IFS ISFORMULA ISOMITTED LET MAXIFS MINIFS NUMBERVALUE SWITCH TEXTAFTER TEXTBEFORE TEXTJOIN XMATCH"
).split(" "));

/** Rewrite function and variable names without touching quoted text or sheet references. */
function mapFormula(formula, exporting, rename) {
  if (typeof formula !== "string" || formula[0] !== "=") return formula;
  const tokens = formulaTokens(formula.slice(1), 1).filter((t) => t.type !== "ws");
  const scopes = [], bound = new Map();
  let out = "", start = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (exporting && t.type === "ref" && t.kind === "cell" && tokens[i + 1]?.type === "spill") {
      out += formula.slice(start, t.start) + "_xlfn.ANCHORARRAY(" + t.text + ")";
      start = tokens[++i].end;
      continue;
    }
    if (!exporting && t.type === "func" && t.v === "ANCHORARRAY" && tokens[i + 1]?.type === "(" &&
        tokens[i + 2]?.kind === "cell" && tokens[i + 3]?.type === ")") {
      out += formula.slice(start, t.start) + tokens[i + 2].text + "#";
      i += 3;
      start = tokens[i].end;
      continue;
    }
    if (t.type === "(") scopes.push(tokens[i - 1]?.v === "LAMBDA" ? [] : null);
    if (t.type === ")") {
      for (const name of scopes.pop() ?? []) bound.set(name, bound.get(name) - 1);
    }
    if (t.type !== "name" && t.type !== "func") continue;
    const lambda = scopes.at(-1);
    if (lambda && t.type === "name" && tokens[i + 1]?.type === "," && ["(", ","].includes(tokens[i - 1]?.type)) {
      lambda.push(t.v);
      bound.set(t.v, (bound.get(t.v) ?? 0) + 1);
    }
    const next = rename(t.v, t.text, t.type, bound.get(t.v) > 0);
    if (next == null || next === t.text) continue;
    out += formula.slice(start, t.start) + next;
    start = t.end;
  }
  return out + formula.slice(start);
}

export function importedFormula(raw) {
  if (!/_xl(?:fn|ws|pm)\./i.test(raw)) return raw;
  return mapFormula(raw, false, (name, text, type, parameter) => {
    if (parameter && /^_xlpm\.[a-z_]/i.test(text) && !/^_xlpm\.(?:[a-z]{1,3}\d+|true|false)$/i.test(text)) return text.slice(6);
    if (type === "func" && (dynamic.has(name) || future.has(name))) return name;
  });
}

export function exportedFormula(raw, anchor, end) {
  let array = !!end;
  const formula = mapFormula(raw, true, (name, text, type, parameter) => {
    if (parameter) return /^_xlpm\./i.test(text) ? text : "_xlpm." + text;
    if (type !== "func") return;
    if (dynamic.has(name)) array = true;
    else if (!future.has(name)) return;
    return (name === "FILTER" || name === "SORT" ? "_xlfn._xlws." : "_xlfn.") + name;
  }).slice(1);
  return array ? { formula, shareType: "array", ref: end ? anchor + ":" + end : anchor } : { formula };
}

// XLDAPR 的索引为 1，同一工作簿中的所有动态数组可以共享该元数据记录。
export async function writeArrayMetadata(zip) {
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/sheetMetadata";
  for (const [file, tag, item] of [
    ["[Content_Types].xml", "Types", '<Override PartName="/xl/metadata.xml" ContentType="' + type + '"/>'],
    ["xl/_rels/workbook.xml.rels", "Relationships", '<Relationship Id="rIdDynamicArray" Type="' + rel + '" Target="metadata.xml"/>'],
  ]) {
    const xml = await zip.file(file).async("string");
    zip.file(file, xml.replace("</" + tag + ">", item + "</" + tag + ">"));
  }
  zip.file("xl/metadata.xml", XML +
    '<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray">' +
    '<metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes>' +
    '<futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata>' +
    '<cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>');
}
