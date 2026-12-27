import { parseRange, quoteSheetName } from "./formula.js";
import { MAX_ROWS, MAX_COLS } from "./gridLimits.js";

export function intersects(a, b) {
  return a.c0 <= b.c1 && b.c0 <= a.c1 && a.r0 <= b.r1 && b.r0 <= a.r1;
}

/** 名称框只接受单个选区。扩表前校验整个地址，包括整行、整列的端点。 */
export function parseSelectionAddress(input, sheet) {
  const text = input.trim().toUpperCase();
  const parts = text.split(":");
  if (parts.length > 2) return null;
  let b;
  if (text === "全选") {
    b = { c0: 0, r0: 0, c1: sheet.cols - 1, r1: sheet.rows - 1 };
  } else if (/^\$?[A-Z]{1,3}:\$?[A-Z]{1,3}$/.test(text)) {
    b = { ...parseRange(parts.map((s) => s + "1").join(":")), r1: sheet.rows - 1 };
  } else if (/^\$?[1-9]\d{0,5}:\$?[1-9]\d{0,5}$/.test(text)) {
    b = { ...parseRange(parts.map((s) => "A" + s).join(":")), c1: sheet.cols - 1 };
  } else {
    try {
      b = parseRange(text);
    } catch {
      return null;
    }
  }
  return b.c1 < MAX_COLS && b.r1 < MAX_ROWS ? b : null;
}

/** 引用选项允许引用另一个工作表。引号内的单引号按公式规则转义。 */
export function listSource(doc, sheet, input) {
  if (typeof input !== "string") return null;
  const t = input.trim();
  const bang = t.lastIndexOf("!");
  const prefix = t.slice(0, bang).trim();
  const name = prefix.startsWith("'") && prefix.endsWith("'") ? prefix.slice(1, -1).replaceAll("''", "'") : prefix;
  const target = bang < 0 ? sheet : doc.sheets.find((s) => s.name === name);
  if (!target) return null;
  const address = t.slice(bang + 1).trim();
  if (address === "全选") return null;
  const bounds = parseSelectionAddress(address, target);
  if (!bounds) return null;
  return { target, bounds, source: bang < 0 ? address : quoteSheetName(target.name) + "!" + address };
}
