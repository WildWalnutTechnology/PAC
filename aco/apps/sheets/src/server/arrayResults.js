// XLSX 的动态数组和 ODS 的矩阵公式都以左上角为起点、其余格子保存计算值。
import { createHash } from "node:crypto";
import { evaluateWorkbook, isFormulaCell, refName } from "../shared/formula.js";
import { literalCell } from "../shared/model.js";
import { boundedRange } from "./xlsxFormatting.js";

export function arrayResults(sheets, opts = {}) {
  const ends = new Map();
  const result = evaluateWorkbook(sheets, {
    ...opts,
    onSpill(id, ref, end) {
      if (!ends.has(id)) ends.set(id, new Map());
      ends.get(id).set(ref, end);
      opts.onSpill?.(id, ref, end);
    },
  });
  return { ...result, ends };
}

// ODS 的计算值可能来自时间、随机数或其间接引用。只判断上次写出的矩阵是否仍然原样，
// 不用这个摘要判断文件来源或授予权限。第三方只保留标准字段时，逐格核对重算结果。
export function matrixDigest(anchor, end, formula, entries) {
  const hash = createHash("sha256").update(JSON.stringify([anchor, end, formula]));
  for (const [key, raw] of entries) hash.update(JSON.stringify([key, raw]));
  return hash.digest("base64url");
}

function compatibleResults(item, results, verifyValues, literals) {
  if (!verifyValues && !literals?.size) return true;
  const { sheet, anchor, end, saved, digest } = item;
  for (const [key, raw] of saved) {
    if (!verifyValues && !literals.has(sheet.id + "/" + key)) continue;
    const value = results?.[key];
    if (value !== raw && literalCell(value) !== raw)
      return !!digest && digest === matrixDigest(anchor, end, sheet.cells[anchor], saved);
  }
  return true;
}

// 只核对明确声明了起止位置的区域。真正的公式、链接和富文本始终会阻挡展开。
// Excel 文件也可能只写了 0 占位，沿用已有的范围校验。ODS 还会核对结果。
export function restoreArrays(sheets, arrays, { verifyValues = false, literals } = {}) {
  if (!arrays.length) return;
  let budget = 1_000_000;
  let pending = [];
  for (const { sheet, anchor, range, digest } of arrays) {
    const bounds = boundedRange(range);
    if (!bounds || !isFormulaCell(sheet.cells[anchor], sheet.styles[anchor])) continue;
    const { c0, c1, r0, r1 } = bounds;
    const end = refName(c1, r1);
    if (anchor === end || anchor !== refName(c0, r0) || range.replaceAll("$", "").toUpperCase() !== anchor + ":" + end) continue;
    const size = (c1 - c0 + 1) * (r1 - r0 + 1);
    if (size > budget) continue;
    budget -= size;
    const saved = new Map();
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const key = refName(c, r);
      const raw = sheet.cells[key], style = sheet.styles[key];
      if (key === anchor || raw === undefined || style?.link || style?.runs) continue;
      if (isFormulaCell(raw, style) && !literals?.has(sheet.id + "/" + key)) continue;
      saved.set(key, raw);
      delete sheet.cells[key];
    }
    if (saved.size) pending.push({ sheet, anchor, end, saved, digest });
  }
  // 无效矩阵的原值可能被其他矩阵引用。回填后再确认一次，若仍有连锁变化则保留原值。
  const restore = ({ sheet, saved }) => {
    for (const [key, raw] of saved) sheet.cells[key] = raw;
  };
  for (let pass = 0; pass < 2 && pending.length; pass++) {
    const { ends, spills } = arrayResults(sheets);
    const valid = [];
    for (const item of pending) {
      const { sheet, anchor, end } = item;
      if (ends.get(sheet.id)?.get(anchor) === end &&
          compatibleResults(item, spills[sheet.name], verifyValues, literals)) valid.push(item);
      else restore(item);
    }
    if (valid.length === pending.length) return;
    pending = valid;
  }
  for (const item of pending) restore(item);
}
