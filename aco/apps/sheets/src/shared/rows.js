import { isFormulaCell, parseRange, parseRef, refName, shiftFormula } from "./formula.js";

export const MAX_DUPLICATE_ROWS = 10000;

export function movedBounds(from, c0, r0) {
  if (![c0, r0].every((x) => Number.isSafeInteger(x) && x >= 0)) invalid("目标区域位置无效");
  return { c0, r0, c1: c0 + (from.c1 - from.c0), r1: r0 + (from.r1 - from.r0) };
}

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400, code: "bad_request" });
}

// 小选区直接取值，大选区则遍历稀疏映射。回调可以删除当前键，不能往映射里写入新键。
export function eachPresent(map, b, visit) {
  const { c0, c1, r0, r1 } = b;
  if ((c1 - c0 + 1) * (r1 - r0 + 1) <= 4096) {
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const ref = refName(col, row);
      if (map[ref] !== undefined) visit(ref, col, row);
    }
  } else {
    for (const ref of Object.keys(map)) {
      const { col, row } = parseRef(ref);
      if (col >= c0 && col <= c1 && row >= r0 && row <= r1) visit(ref, col, row);
    }
  }
}

// 合并单元格必须按完整且形状相同的记录处理。每一组的合并边界都要对齐。
export function rowStride(sheet, b) {
  let stride = 1;
  const spans = new Map();
  for (const text of sheet.merges) {
    const m = parseRange(text);
    if (m.c0 > b.c1 || m.c1 < b.c0 || m.r0 > b.r1 || m.r1 < b.r0) continue;
    const h = m.r1 - m.r0 + 1;
    if (m.c0 < b.c0 || m.c1 > b.c1 || m.r0 < b.r0 || m.r1 > b.r1 ||
        (m.r0 - b.r0) % h || (spans.size && h !== stride)) {
      invalid("所选区域的合并单元格不一致，请调整范围或取消合并");
    }
    stride = h;
    const key = m.c0 + ":" + m.c1;
    spans.set(key, (spans.get(key) ?? 0) + 1);
  }
  for (const n of spans.values()) {
    if (n * stride !== b.r1 - b.r0 + 1) invalid("所选区域的合并单元格不一致，请调整范围或取消合并");
  }
  return stride;
}

/** 预览和提交共用行号。完全空白的行不参与比较或移动，隐藏行可由调用者排除。 */
export function duplicateRows(sheet, values, b, columns, includeRow) {
  const stride = rowStride(sheet, b);
  const selected = new Set(columns);
  const records = new Map();
  eachPresent(values, b, (ref, col, row) => {
    const raw = values[ref];
    if (raw == null || raw === "") return;
    const first = row - (row - b.r0) % stride;
    let fields = records.get(first);
    if (!fields) records.set(first, fields = []);
    if (selected.has(col)) fields.push([(row - first) * (b.c1 - b.c0 + 1) + col, String(raw).toLowerCase()]);
  });
  const seen = new Set();
  const rows = [];
  const duplicates = [];
  let excluded = 0;
  for (const first of [...records.keys()].sort((x, y) => x - y)) {
    let visible = true;
    for (let i = 0; i < stride; i++) if (!includeRow(first + i)) visible = false;
    if (!visible) {
      excluded += stride;
      continue;
    }
    // 用列号和值组成键。空字段位置和包含分隔符的文本都不会产生歧义。
    const key = JSON.stringify(records.get(first).sort((x, y) => x[0] - y[0]));
    if (seen.has(key)) duplicates.push(first);
    else seen.add(key);
    rows.push(first);
  }
  return { rows, duplicates, stride, excluded };
}

/** 只搬动真实存在的内容。先快照再写入，避免目的行同时也是另一行的源。 */
export function reorderRows(sheet, b, destinations) {
  if (destinations.size === 0) return;
  for (const field of ["cells", "styles", "comments"]) {
    const map = sheet[field];
    const moves = [];
    eachPresent(map, b, (ref, col, row) => {
      const dst = destinations.get(row);
      if (dst === undefined || dst === row) return;
      let value = map[ref];
      if (dst >= 0) {
        if (field === "cells" && isFormulaCell(value, sheet.styles[ref])) value = shiftFormula(value, dst - row, 0);
        moves.push([refName(col, dst), value]);
      }
      delete map[ref];
    });
    for (const [dst, v] of moves) map[dst] = v;
  }
}

/** 删除重复项只移动参与比较的行。不能把可见行压到隐藏行、空行或检测范围之外。 */
export function applyDedupe(sheet, b, rows, duplicates) {
  const stride = rowStride(sheet, b);
  if (!Array.isArray(rows) || !Array.isArray(duplicates) || !duplicates.length ||
      duplicates.length * stride > MAX_DUPLICATE_ROWS) invalid("重复行数量不正确，一次最多删除 10000 行");
  const remove = new Set(duplicates);
  if (remove.size !== duplicates.length || remove.has(rows[0])) invalid("需要保留第一条记录");
  const destinations = new Map();
  let kept = 0, prev = -1;
  for (const src of rows) {
    if (!Number.isInteger(src) || src < b.r0 || src + stride - 1 > b.r1 || (src - b.r0) % stride || src <= prev) {
      invalid("重复行超出选区或顺序不正确");
    }
    const dst = remove.delete(src) ? -1 : rows[kept++];
    if (dst !== src) for (let i = 0; i < stride; i++) destinations.set(src + i, dst < 0 ? -1 : dst + i);
    prev = src;
  }
  if (remove.size) invalid("重复行不在检测范围中");
  reorderRows(sheet, b, destinations);
}
