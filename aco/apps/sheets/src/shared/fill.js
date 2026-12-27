// 填充柄：向下/右/上/左拖动时按飞书规则生成序列。
// 数字等差递增、文本末尾数字递增、日期按日历、星期/月份/季度/天干循环、公式平移引用，其余重复。

import { isFormulaCell, parseRange, refName, shiftFormula } from "./formula.js";
import { EditBudget } from "./editSize.js";
import { checkValidation, literalCell, formatOnly, intersects, MAX_COLS, MAX_ROWS, preserveText, validationAt, withoutReminder } from "./model.js";
import { tileValidations } from "./validationTiles.js";
import { calendarSeries, calendarUnits, dateStyle, periodSeries } from "./fillSeries.js";

const CYCLES = [
  ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"],
  ["周一", "周二", "周三", "周四", "周五", "周六", "周日"],
  ["一月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月", "十一月", "十二月"],
  ["第一季度", "第二季度", "第三季度", "第四季度"],
  ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"],
  ["子", "丑", "寅", "卯", "辰", "巳", "午", "未", "申", "酉", "戌", "亥"],
  ["月曜日", "火曜日", "水曜日", "木曜日", "金曜日", "土曜日", "日曜日"],
  ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
  ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
  ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
];

const mod = (i, n) => ((i % n) + n) % n;

export function calendarRange(sheet, src, hidden = new Set()) {
  let found = false;
  for (let r = src.r0; r <= src.r1; r++) {
    if (hidden.has(r)) continue;
    for (let c = src.c0; c <= src.c1; c++) {
      const ref = refName(c, r);
      if (!Number.isFinite(sheet.cells[ref]) || !dateStyle(sheet.styles[ref])) return false;
      const kind = validationAt(sheet, c, r)?.rule.kind;
      if (kind === "checkbox" || kind === "list") return false;
      found = true;
    }
  }
  return found;
}

export function defaultFillMode(sheet, src) {
  const kind = validationAt(sheet, src.c0, src.r0)?.rule.kind;
  if (kind === "checkbox" || kind === "list") return "copy";
  if (src.r0 !== src.r1 || src.c0 !== src.c1) return "series";
  const ref = refName(src.c0, src.r0);
  return typeof sheet.cells[ref] === "number" && !dateStyle(sheet.styles[ref]) ? "copy" : "series";
}

// 只保留序列的规则。按需生成值，以便大段文本平铺到达编辑上限时立即停止。
function seriesFor(src, mode, forceSeries) {
  const n = src.length;
  const repeat = (i) => src[mod(i, n)].raw;
  if (mode === "copy" || mode === "format") return repeat;
  const raws = src.map((s) => s.raw);
  if (raws.every((v) => Number.isFinite(v))) {
    if (src.every((cell) => dateStyle(cell.style))) {
      const calendar = calendarSeries(raws, mode);
      if (calendar) return calendar;
    }
    const nums = raws;
    if (n === 1) {
      if (!forceSeries && !dateStyle(src[0].style)) return repeat;
      return (i) => nums[0] + i;
    }
    const mx = (n - 1) / 2, my = nums.reduce((a, b) => a + b, 0) / n;
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) {
      num += (i - mx) * (nums[i] - my);
      den += (i - mx) ** 2;
    }
    const slope = num / den;
    return (i) => Math.round((my + slope * (i - mx)) * 1e10) / 1e10;
  }
  if (!raws.every((v) => typeof v === "string" && !v.startsWith("="))) return repeat;
  const text = raws;
  const period = periodSeries(text);
  if (period) return period;
  const cycle = CYCLES.find((list) => text.every((v) => list.includes(v)));
  if (cycle) {
    const start = cycle.indexOf(text[0]);
    let step = n === 1 ? 1 : cycle.indexOf(text[1]) - start;
    if (step > cycle.length / 2) step -= cycle.length;
    if (step < -cycle.length / 2) step += cycle.length;
    const at = (i) => cycle[mod(start + i * step, cycle.length)];
    if (text.every((v, i) => at(i) === v)) return at;
    return repeat;
  }
  // “房间号-001、房间号-003”应当继续为 005、007，逆向拖动也沿用同一间隔。
  const parts = text.map((v) => /^(.*?)(\d+)(\D*)$/.exec(v));
  const first = parts[0];
  if (!first || !parts.every((m) => m && m[1] === first[1] && m[3] === first[3])) return repeat;
  const start = Number(first[2]);
  const step = n === 1 ? 1 : Number(parts[1][2]) - start;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(step) || !parts.every((m, i) => Number(m[2]) === start + i * step)) return repeat;
  const pad = first[2].startsWith("0") ? first[2].length : 0;
  return (i) => first[1] + String(Math.max(0, start + i * step)).padStart(pad, "0") + first[3];
}

/** 目标包含源。筛选隐藏行不写入，也不占序列的步数，公式仍按真实行列号平移。 */
export function computeFill(
  sheet, src, target, mode,
  hidden = new Set(), adjusting = false, { forceSeries = adjusting, resolveRule = (rule) => rule } = {},
) {
  const calendar = Object.hasOwn(calendarUnits, mode);
  if (!calendar && !["copy", "series", "format", "noformat"].includes(mode)) throw new Error("不支持的填充方式");
  if (calendar && !calendarRange(sheet, src, hidden)) throw new Error("按日期填充需要选中日期格式的数值单元格");
  const cells = {};
  const styles = {};
  if (target.r1 >= MAX_ROWS || target.c1 >= MAX_COLS) throw new Error("填充范围超出工作表上限");
  if (sheet.merges.some((range) => intersects(parseRange(range), target))) throw new Error("填充范围内有合并单元格，请先取消合并");
  const vertical = target.r0 !== src.r0 || target.r1 !== src.r1;
  if (target.r0 > src.r0 || target.r1 < src.r1 || target.c0 > src.c0 || target.c1 < src.c1 ||
      (vertical && (target.c0 !== src.c0 || target.c1 !== src.c1 || (target.r0 !== src.r0 && target.r1 !== src.r1))) ||
      (!vertical && target.c0 !== src.c0 && target.c1 !== src.c1))
    throw new Error("目标范围需要包含填充源，且只能向一侧延伸");
  const start = vertical ? src.r0 : src.c0;
  const end = vertical ? src.r1 : src.c1;
  const lo = vertical ? target.r0 : target.c0;
  const hi = vertical ? target.r1 : target.c1;
  const forward = hi > end;
  const source = [], dest = [];
  for (let i = lo; i <= hi; i++) {
    if (vertical && hidden.has(i)) continue;
    (i >= start && i <= end ? source : dest).push(i);
  }
  if (!source.length) throw new Error("填充源中没有可见单元格");
  let rules;
  if (!dest.length) return { cells, styles, rules };
  if (!forward) dest.reverse();
  const first = vertical ? src.c0 : src.r0, last = vertical ? src.c1 : src.r1;
  const budget = new EditBudget("填充");
  const lines = vertical || !hidden.size ? last - first + 1 : last - first + 1 - [...hidden].filter((r) => r >= first && r <= last).length;
  budget.check(lines * dest.length, mode === "format" || mode === "noformat" ? 7 : 15);
  const strict = mode !== "format" && sheet.validations.some(({ rule }) => "strict" in rule && rule.strict);
  for (let fixed = first; fixed <= last; fixed++) {
    if (!vertical && hidden.has(fixed)) continue;
    const line = source.map((i) => {
      const ref = vertical ? refName(fixed, i) : refName(i, fixed);
      const kind = validationAt(sheet, vertical ? fixed : i, vertical ? i : fixed)?.rule.kind;
      return { raw: sheet.cells[ref], style: sheet.styles[ref], choice: kind === "checkbox" || kind === "list" };
    });
    const valueAt = seriesFor(line, line.some((cell) => cell.choice) ? "copy" : mode, forceSeries && mode === "series");
    for (let k = 0; k < dest.length; k++) {
      const i = forward ? source.length + k : -1 - k;
      const idx = mod(i, source.length);
      const { style } = line[idx];
      const delta = dest[k] - source[idx];
      const c = vertical ? fixed : dest[k], r = vertical ? dest[k] : fixed;
      const ref = refName(c, r);
      if (mode !== "format") {
        let v = valueAt(i);
        if (isFormulaCell(v, style)) v = shiftFormula(v, vertical ? delta : 0, vertical ? 0 : delta);
        else if (mode === "noformat" && sheet.styles[ref]?.nf !== "@") v = literalCell(v);
        if (strict && !isFormulaCell(v, mode === "noformat" ? sheet.styles[ref] : style)) {
          const rule = validationAt(sheet, c, r)?.rule;
          if (rule?.strict && !checkValidation(resolveRule(rule), v)) throw new Error(`${ref} 不符合数据验证要求，本次填充未写入`);
        }
        cells[ref] = v ?? null;
      }
      if (mode === "format") styles[ref] = formatOnly(style, sheet.styles[ref]);
      else if (mode !== "noformat") styles[ref] = withoutReminder(style);
      // 右下角更改填充方式时一次写回最终状态。未选中的值或格式必须取自填充前。
      if (adjusting && mode === "format") {
        cells[ref] = sheet.cells[ref] ?? null;
        const next = { ...styles[ref] };
        preserveText(cells[ref], sheet.styles[ref], next);
        styles[ref] = Object.keys(next).length ? next : null;
      }
      if (adjusting && mode === "noformat") {
        const next = { ...withoutReminder(sheet.styles[ref]) };
        delete next.quotePrefix;
        styles[ref] = Object.keys(next).length ? next : null;
      }
      budget.cell(ref, cells[ref], styles[ref]);
    }
  }
  if (sheet.validations.length && (mode === "copy" || mode === "series" || calendar)) {
    if (!forward) dest.reverse();
    const rows = vertical ? dest : Array.from({ length: last - first + 1 }, (_, i) => first + i).filter((r) => !hidden.has(r));
    const from = (i) => source[mod(forward ? i : i - dest.length, source.length)];
    rules = tileValidations(rows, vertical ? first : dest[0], vertical ? last - first + 1 : dest.length,
      vertical ? source.length : rows.length, (x, y) =>
        validationAt(sheet, vertical ? first + x : from(x), vertical ? from(y) : rows[y])?.rule, sheet);
  }
  return { cells, styles, rules };
}
