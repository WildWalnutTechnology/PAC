// 筛选后相邻的可见行会合并成一段。隔行可见时可能产生五万段，不能逐段反复扫描整张表。
import { parseRange } from "./formula.js";

/** 返回按行升序、行之间互不重叠的矩形。多选区域可以乱序，原顺序仍决定规则优先级。 */
export function rowBands(areas) {
  if (areas.every((b, i) => !i || b.r0 > areas[i - 1].r1)) return areas;
  const bands = [];
  for (const rect of [...areas].sort((a, b) => a.r0 - b.r0 || a.c0 - b.c0)) {
    const last = bands.at(-1);
    if (!last || rect.r0 > last.r1) {
      bands.push(rect);
    } else if (last.r0 === rect.r0 && last.r1 === rect.r1 && last.c1 < rect.c0) {
      // 交替列粘贴（例如 A、C 两列复选框）共享同一段行，分列处理，不把中间的 B 列算进去。
      const spans = last.spans ?? [last];
      spans.push(rect);
      bands[bands.length - 1] = { ...last, c1: rect.c1, spans };
    } else return null;
  }
  return bands;
}

function firstBand(bands, row) {
  let lo = 0, hi = bands.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bands[mid].r1 < row) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 对整组区域重复查询时，候选行段只需定位一次，仍以第一块原始区域作为公式锚点。 */
export function areaTest(areas) {
  const bands = areas.length > 8 && rowBands(areas);
  if (bands) return (col, row) => {
    const b = bands[firstBand(bands, row)];
    return !!b && b.r0 <= row && b.c0 <= col && col <= b.c1 &&
      (!b.spans || b.spans.some((s) => s.c0 <= col && col <= s.c1));
  };
  return (col, row) => areas.some((b) => b.c0 <= col && col <= b.c1 && b.r0 <= row && row <= b.r1);
}

export function coveredByBand(b, bands) {
  const candidate = bands[firstBand(bands, b.r0)];
  return !!candidate && candidate.r0 <= b.r0 && candidate.r1 >= b.r1 && candidate.c0 <= b.c0 && candidate.c1 >= b.c1 &&
    (!candidate.spans || candidate.spans.some((s) => s.c0 <= b.c0 && s.c1 >= b.c1));
}

/** 上方已经输出的行不可能再遇到其他切口。仅继续处理下方尚未访问的部分。 */
export function subtractBands(b, bands) {
  const parts = [];
  let top = b.r0;
  for (let i = firstBand(bands, top); i < bands.length && bands[i].r0 <= b.r1; i++) {
    const cut = bands[i];
    if (cut.c1 < b.c0 || cut.c0 > b.c1) continue;
    const r0 = Math.max(top, cut.r0), r1 = Math.min(b.r1, cut.r1);
    let left = b.c0;
    for (const span of cut.spans ?? [cut]) {
      if (span.c1 < left || span.c0 > b.c1) continue;
      if (left === b.c0 && top < r0) parts.push({ ...b, r0: top, r1: r0 - 1 });
      if (left < span.c0) parts.push({ c0: left, c1: span.c0 - 1, r0, r1 });
      left = span.c1 + 1;
    }
    if (left === b.c0) continue;
    if (left <= b.c1) parts.push({ c0: left, c1: b.c1, r0, r1 });
    top = r1 + 1;
  }
  if (top <= b.r1) parts.push(top === b.r0 ? b : { ...b, r0: top });
  return parts;
}

// 按规则数组缓存解析结果。增删、移位和撤销会换数组或改变长度；原地修改同一区域的选项
// 不影响边界，索引只记序号，读取时使用数组里最新的规则。
const cache = new WeakMap();
const BLOCK = 64;

function indexOfRanges(items) {
  const blocks = new Map(), broad = [];
  for (let i = 0; i < items.length; i++) {
    const b = parseRange(items[i].range);
    const entry = { ...b, i };
    const first = Math.floor(b.r0 / BLOCK), last = Math.floor(b.r1 / BLOCK);
    if (items.length <= 16 || last - first > 3) {
      broad.push(entry);
    } else {
      for (let j = first; j <= last; j++) {
        if (!blocks.has(j)) blocks.set(j, []);
        blocks.get(j).push(entry);
      }
    }
  }
  const index = { size: items.length, blocks, broad };
  cache.set(items, index);
  return index;
}

function lastContaining(entries, col, row, best) {
  for (let i = (entries?.length ?? 0) - 1; i >= 0; i--) {
    const b = entries[i];
    if (b.i <= best) break;
    if (col >= b.c0 && col <= b.c1 && row >= b.r0 && row <= b.r1) return b.i;
  }
  return best;
}

export function validationAt(sheet, col, row) {
  const items = sheet.validations;
  if (!items.length) return null;
  let index = cache.get(items);
  if (index?.size !== items.length) index = indexOfRanges(items);
  const local = lastContaining(index.blocks.get(Math.floor(row / BLOCK)), col, row, -1);
  const i = lastContaining(index.broad, col, row, local);
  return i < 0 ? null : items[i];
}
