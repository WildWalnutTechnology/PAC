// OpenFormula 用方括号包住引用、分号分隔参数。只转换双引号外的语法。
import { formulaTokens, indexToCol, quoteSheetName } from "../shared/formula.js";
import { MAX_COLS, MAX_ROWS } from "../shared/gridLimits.js";

function syntax(s, transform) {
  return s.split(/("(?:[^"]|"")*")/g).map((part, i) => i % 2 ? part : transform(part)).join("");
}

// 跨文件、三维区域或无法安全解释的公式回落到文档内的缓存值。
export function readFormula(value) {
  if (!/^(?:(?:of|oooc):)?=/.test(value)) return;
  let unsupported = false;
  const formula = syntax(value.slice(value.indexOf("=") + 1), (part) => part
    .replace(/\bCOM\.MICROSOFT\./gi, "")
    .replace(/;/g, ",").replace(/\|/g, ";")
    .replace(/\[([^\]]*)\]/g, (_, token) => {
      const refs = token.split(":");
      let sheet;
      const cells = refs.map((piece) => {
        const m = /^\$?(?:'((?:[^']|'')+)'|([^.'#$:]+))?\.(\$?[a-zA-Z]{1,3}\$?\d{1,7})$/.exec(piece);
        if (!m) { unsupported = true; return ""; }
        const name = m[1]?.replaceAll("''", "'") ?? m[2];
        if (sheet && name && name !== sheet) unsupported = true;
        sheet ??= name;
        return m[3];
      });
      if (cells.length > 2) unsupported = true;
      return (sheet ? quoteSheetName(sheet) + "!" : "") + cells.join(":");
    })
    .replace(/\$?'((?:[^']|'')+)'\.([\p{L}_][\p{L}\p{M}\p{N}_.]*)/gu,
      (_, sheet, name) => quoteSheetName(sheet.replaceAll("''", "'")) + "!" + name));
  if (!unsupported && formula) return "=" + formula;
}

export function writeFormula(formula) {
  const convert = (s) => syntax(s, (p) => p.replace(/;/g, "|").replace(/,/g, ";"));
  let output = "of:=", cursor = 1;
  for (const token of formulaTokens(formula)) {
    if (token.type === "name" && token.sheet != null) {
      output += convert(formula.slice(cursor, token.start)) + "'" + token.sheet.replaceAll("'", "''") + "'." +
        token.text.slice(token.sheetText.length);
      cursor = token.end;
      continue;
    }
    if (token.type !== "ref") continue;
    output += convert(formula.slice(cursor, token.start));
    const sheet = token.sheet === null ? "" : "$'" + token.sheet.replaceAll("'", "''") + "'";
    const parts = token.text.slice(token.text.lastIndexOf("!") + 1).split(":");
    // 有界引用也能在不同工作表大小的软件中打开。
    if (parts.length === 2 && parts.every((p) => /^\$?[A-Za-z]+$/.test(p))) {
      parts[0] += "$1";
      parts[1] += "$" + MAX_ROWS;
    } else if (parts.length === 2 && parts.every((p) => /^\$?\d+$/.test(p))) {
      parts[0] = "$A" + parts[0];
      parts[1] = "$" + indexToCol(MAX_COLS - 1) + parts[1];
    }
    output += "[" + sheet + "." + parts.join(":.") + "]";
    cursor = token.end;
  }
  return output + convert(formula.slice(cursor));
}
