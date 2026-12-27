// 跨表引用（IMPORTRANGE）：找出公式里引用的其他表格，按 "工作表!A1:B9" 取它们的计算结果。
// 服务端和浏览器共用；取文档的方式由调用方提供（服务端读存储，浏览器走接口）。

import { evaluateWorkbook, importRangeCalls, importRangeId as importId, isError, isFormulaCell, parseRef, refName } from "./formula.js";
import { listSource, parseSelectionAddress } from "./addresses.js";
import { namedSource, validRangeName } from "./namedRanges.js";
import { MAX_COLS, MAX_ROWS } from "./gridLimits.js";
export { importId };

// 与 SEQUENCE 等数组函数保持相同的单次输出上限，超限时不截断或返回部分数据。
export const MAX_IMPORT_CELLS = 1_000_000;
export const IMPORT_NOT_MODIFIED = Symbol("import-not-modified");

// 只引用展开区域的一部分时，源单元格可能在左上方。尚未返回的网络表无法预知行列数。
export function networkTouches(origin, area, value) {
  const { col, row, direct } = origin;
  if (col > area.c1 || row > area.r1) return false;
  if (col >= area.c0 && row >= area.r0) return true;
  if (!direct) return false;
  if (!Array.isArray(value)) return true;
  return row + value.length > area.r0 && value.some((line) => col + line.length > area.c0);
}

/** 工作簿里所有跨表引用：[{ sheet, cell, id, range }] */
export function importRefs(doc) {
  const out = [];
  for (const s of doc.sheets ?? [])
    for (const [cell, raw] of Object.entries(s.cells ?? {})) {
      if (!isFormulaCell(raw, s.styles?.[cell]) || !/IMPORTRANGE/i.test(raw)) continue;
      for (const { args, direct } of importRangeCalls(raw)) {
        if (args.length !== 2 || typeof args[0] !== "string" || typeof args[1] !== "string") continue;
        out.push({ sheet: s.id, sheetName: s.name, cell, id: importId(args[0]), range: args[1].trim(), direct });
      }
    }
  return out;
}

// 引用尚未返回或被拒绝时，公式锚点仍在，但它展开的其他格子暂时为空。
// 只使用部分展开结果的透视表和下拉列表也要等待，不能把这片空白保存为新结果。
export function importsReady(sheet, area, values, cache) {
  return importRefs({ sheets: [sheet] }).every(({ cell, id, range, direct }) => {
    const { col, row } = parseRef(cell);
    if (col > area.c1 || row > area.r1) return true;
    if (col < area.c0 || row < area.r0) {
      if (!direct) return true;
      const address = range.slice(range.lastIndexOf("!") + 1).trim();
      const source = resolveImportRange(cache?.get(id), range)?.bounds ??
        parseSelectionAddress(address, { rows: MAX_ROWS, cols: MAX_COLS });
      // 名称跟随源簿中的定义。尚未读到定义时无法判断结果边界，不能把空白写回。
      if (!source) return !validRangeName(address);
      if (col + source.c1 - source.c0 < area.c0 || row + source.r1 - source.r0 < area.r0) return true;
    }
    return (!cache || !!cache.get(id)) && !isError(values[cell]);
  });
}

/** 裸地址仍按首张表读取。裸名称只查全簿，局部名称须写出作用域，避免移动工作表时取错值。 */
export function resolveImportRange(entry, rangeText) {
  if (!entry?.sheets?.length) return null;
  const direct = listSource(entry, entry.sheets[0], rangeText);
  return direct ? { ...direct, named: undefined } : namedSource(entry, null, rangeText);
}

/** 某个工作簿算好的值 → 按范围或名称取二维数组 */
export function readImported(entry, rangeText) {
  const source = resolveImportRange(entry, rangeText);
  if (!source) return null;
  const { target: sheet, bounds: b } = source;
  if ((b.r1 - b.r0 + 1) * (b.c1 - b.c0 + 1) > MAX_IMPORT_CELLS) return null;
  const vals = entry.values[sheet.name] ?? {};
  const out = [];
  for (let r = b.r0; r <= b.r1; r++) {
    const row = [];
    for (let c = b.c0; c <= b.c1; c++) row.push(vals[refName(c, r)] ?? null);
    out.push(row);
  }
  return out;
}

/**
 * 准备好 evaluateWorkbook 的 opts.importRange。load(id, version?) 可返回文档、null 或 IMPORT_NOT_MODIFIED。
 * 只对不含公式的源表传入上一版版本号，含易变函数或嵌套引用的源表必须重新计算。
 * 最多 5 层嵌套（与飞书一致）。cache: Map(id -> { sheets, values })
 * @param {Map<string, {literal: boolean, version: number} | null> | null} [previous]
 */
export async function prepareImports(doc, load, cache = new Map(), depth = 0, previous = null) {
  if (depth >= 5) return { importRange: (id, range) => readImported(cache.get(importId(id)), range) };
  for (const ref of importRefs(doc)) {
    if (cache.has(ref.id) || ref.id === doc.id || !/^[a-zA-Z0-9_-]{1,128}$/.test(ref.id)) continue;
    cache.set(ref.id, null);
    const prior = previous?.get(ref.id);
    const other = await load(ref.id, prior?.literal ? prior.version : undefined).catch(() => null);
    if (other === IMPORT_NOT_MODIFIED && prior?.literal) {
      cache.set(ref.id, prior);
      continue;
    }
    if (!Array.isArray(other?.sheets) || !other.sheets.length || other.deletedAt) continue;
    const opts = await prepareImports(other, load, cache, depth + 1, previous);
    const { values, spills } = evaluateWorkbook(other.sheets, opts);
    const merged = {};
    for (const s of other.sheets) merged[s.name] = { ...(spills[s.name] ?? {}), ...(values[s.name] ?? {}) };
    const literal = !!previous && other.sheets.every((s) =>
      !Object.entries(s.cells ?? {}).some(([cell, v]) => isFormulaCell(v, s.styles?.[cell])),
    );
    cache.set(ref.id, {
      sheets: other.sheets.map(({ id, name, rows, cols, namedRanges }) => ({
        id, name, rows, cols, ...(namedRanges?.length && { namedRanges }),
      })),
      values: merged, title: other.title, version: other.version, literal,
    });
  }
  return { importRange: (id, range) => readImported(cache.get(importId(id)), range) };
}
