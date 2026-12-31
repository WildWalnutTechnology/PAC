import { pivotSubtotal } from "./pivotLabels.js";

// 旧工作簿的多级列标题占一行，升级时不能移动已有公式引用的结果格。
export function pivotHeaderRows(pivot) {
  const count = pivot.cols?.length ?? 0;
  return 1 + (pivot.display?.stacked || pivot.display?.colSubtotal ? count : Math.min(count, 1));
}

// 值字段横排时一组多列，竖排时一组多行且行标题后增加指标名称。取数、定位和交互共用这些偏移。
export function pivotOffsets(pivot) {
  const n = pivot.values?.length ?? 0;
  const vertical = !!pivot.display?.valuesOnRows && n > 1;
  const first = Math.max(1, (pivot.rows?.length ?? 0) + Number(vertical));
  const below = pivot.cols?.length === 1 && (vertical || (n === 1 && pivot.display?.columnLabelsBelow));
  return { first, vertical, rowStep: vertical ? n : 1, colStep: vertical ? 1 : n, colHeader: below ? 1 : 0 };
}

// 按完整值字段块读取列标题，保留分组标签本身的斜线。总计由位置判定。
export function pivotColumns(pivot, width, at) {
  const columns = [];
  const { first, colStep: step, colHeader } = pivotOffsets(pivot);
  if (!step) return columns;
  const levels = pivotHeaderRows(pivot) - 1;
  let prev = [];
  for (let c = first; c < width; c += step) {
    if (!levels || (pivot.display?.colTotal !== false && c + step === width)) {
      columns.push({ c, key: [], subtotal: false });
      break;
    }
    const labels = Array.from({ length: levels }, (_, i) => String(at(c, i + colHeader) ?? ""));
    const last = labels.findLastIndex(Boolean);
    const subtotal = !!pivot.display?.colSubtotal && last >= 0 && last + 1 < levels &&
      labels[last] === pivotSubtotal(pivot.locale, prev[last]);
    if (subtotal) columns.push({ c, key: prev.slice(0, last + 1), subtotal });
    else {
      prev = labels.map((s, i) => s || prev[i] || "");
      columns.push({ c, key: prev, subtotal });
    }
  }
  return columns;
}
