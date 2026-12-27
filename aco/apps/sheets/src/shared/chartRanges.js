import { parseSelectionAddress } from "./addresses.js";
import { dataBounds, formatRange } from "./formula.js";

export const MAX_CHART_RANGES = 128;

// 多块数据可以跳过任意行或列，但不能在矩阵中间留下没有选中的单元格。
// 只在矩形边界检查覆盖关系，避免面对整列选区时扫描一亿个坐标。
function aligned(blocks) {
  const edges = new Set(blocks.flatMap((b) => [b.r0, b.r1 + 1]));
  const cols = [...blocks].sort((a, b) => a.c0 - b.c0);
  let expected;
  for (const r of edges) {
    const spans = [];
    for (const b of cols) {
      if (r < b.r0 || r > b.r1) continue;
      const last = spans.at(-1);
      if (last && b.c0 <= last[1] + 1) last[1] = Math.max(last[1], b.c1);
      else spans.push([b.c0, b.c1]);
    }
    if (!spans.length) continue;
    const key = JSON.stringify(spans);
    if (expected && key !== expected) return false;
    expected = key;
  }
  return true;
}

export function chartRanges(range, sheet) {
  if (!range || typeof range !== "string" || range.length > 8192) return null;
  const parts = range.split(/[,，]/);
  if (parts.length > MAX_CHART_RANGES) return null;
  const blocks = [];
  for (const part of parts) {
    const address = part.trim();
    if (!address || address === "全选") return null;
    const b = parseSelectionAddress(address, sheet);
    if (!b) return null;
    blocks.push(b);
  }
  return aligned(blocks) ? blocks : null;
}

export function normalizeChartRange(range, sheet) {
  return chartRanges(range, sheet)?.map(formatRange).join(",") ?? "";
}

export function chartSourceRange(values) {
  const bounds = dataBounds(values);
  return bounds ? formatRange(bounds) : "";
}

export const RANGE_HINT = "请使用来源工作表中的有效范围，多块数据需对齐行或列";

// 保持框选顺序。相邻或重叠区域只遍历一次，行列交叉选择也不会读到选区外的值。
export function* chartSpans(blocks, axis) {
  const spans = [];
  for (const block of blocks) {
    let start = block[axis + "0"];
    const end = block[axis + "1"];
    if (spans.some(([a, b]) => start >= a && end <= b)) continue;
    for (const [lo, hi] of spans) {
      if (start > end || lo > end) break;
      if (start < lo) yield [start, lo - 1];
      start = Math.max(start, hi + 1);
    }
    if (start <= end) yield [start, end];
    spans.push([block[axis + "0"], end]);
    spans.sort(([a], [b]) => a - b);
  }
}


export function* indices(blocks, axis, hidden) {
  for (const [a, b] of chartSpans(blocks, axis)) {
    for (let i = a; i <= b; i++) if (!hidden?.has(i)) yield i;
  }
}
