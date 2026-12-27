import { parseRange, parseRef } from "../shared/formula.js";
import type { Sheet } from "./types";

function mergeAt(sheet: Sheet, key: string) {
  const { col, row } = parseRef(key);
  return sheet.merges.find((range) => {
    const { c0, c1, r0, r1 } = parseRange(range);
    return col >= c0 && col <= c1 && row >= r0 && row <= r1;
  });
}

// 草稿记住开始编辑时的工作表。工作簿按需复制，旧对象不再修改，无需复制整张表。
// 背景、颜色等可以与输入合并。格式、局部文字样式和提醒可能改变输入含义或被新值移除。
export function inputChanged(before: Sheet, sheet: Sheet, key: string, checkMerge = true) {
  if (before === sheet) return false;
  if (before.id !== sheet.id || before.cells[key] !== sheet.cells[key]) return true;
  if (checkMerge && before.merges !== sheet.merges && mergeAt(before, key) !== mergeAt(sheet, key)) return true;
  const a = before.styles[key], b = sheet.styles[key];
  if (a === b) return false;
  return a?.nf !== b?.nf || !!a?.quotePrefix !== !!b?.quotePrefix || a?.img !== b?.img ||
    JSON.stringify(a?.runs) !== JSON.stringify(b?.runs) || JSON.stringify(a?.remind) !== JSON.stringify(b?.remind);
}
