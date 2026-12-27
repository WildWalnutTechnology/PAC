// 普通粘贴和填充只向未设置规则的格子复制验证。显式选择“仅粘贴数据验证”才替换或清除原规则。
import { formatRange } from "./formula.js";
import { validationAt } from "./model.js";
/** @typedef {{ rule: unknown, ranges: string[] }} RuleChange */

/**
 * @param {number[]} rows
 * @param {(x: number, y: number) => unknown} source
 * @param {object} [destination]
 * @returns {RuleChange[]}
 */
export function tileValidations(rows, start, width, period, source, destination, replace = false) {
  const groups = new Map();
  const runs = new Map();
  const last = new Map();
  const preserve = !replace && destination?.validations.length;
  for (const [index, r] of rows.entries()) {
    const i = index % period;
    let row = runs.get(i);
    if (!row) {
      row = [];
      // 只有目标规则与行无关时才复用同一行。整列平铺单个下拉框仍只生成一个矩形。
      if (!preserve && period < rows.length) runs.set(i, row);
      for (let j = 0; j < width; j++) {
        const rule = source(j, i);
        const c = start + j;
        if (!replace && (!rule || (preserve && validationAt(destination, c, r)))) continue;
        const prev = row.at(-1);
        if (prev && prev.rule === rule && prev.c1 === c - 1) prev.c1++;
        else row.push({ rule, c0: c, c1: c });
      }
    }
    for (const { rule, c0, c1 } of row) {
      const prev = last.get(c0);
      if (prev && prev.rule === rule && prev.rect.c1 === c1 && prev.rect.r1 === r - 1) {
        prev.rect.r1 = r;
        continue;
      }
      const rect = { c0, c1, r0: r, r1: r };
      last.set(c0, { rect, rule });
      const areas = groups.get(rule) ?? [];
      areas.push(rect);
      groups.set(rule, areas);
    }
  }
  return Array.from(groups, ([rule, areas]) => ({ rule, ranges: areas.map((b) => formatRange(b)) }));
}
