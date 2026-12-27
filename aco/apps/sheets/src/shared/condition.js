// 条件格式：按规则算出每个单元格额外叠加的样式。规则在列表里越靠前优先级越高
// （与飞书「条件格式」面板一致，可拖动调整顺序）。
//
// rule.kind:
//   cell     { op: gt|gte|lt|lte|eq|neq|between|notBetween, a, b }
//   text     { op: contains|notContains|startsWith|endsWith|eq, a }
//   empty / notEmpty
//   duplicate / unique
//   top      { n, percent?, bottom? }
//   average  { below? }
//   date     { when: today|yesterday|tomorrow|last7|thisWeek|thisMonth|lastMonth|nextMonth }
//   colorScale { colors: [min, (mid), max] }
//   dataBar  { color }
// style: { fc, bg, b, i, u, s }

import { parseRef, refName, shiftFormula } from "./formula.js";
import { conditionAreas } from "./model.js";
import { relativeDates, relativeRange } from "./filter.js";
import { areaTest } from "./rangeIndex.js";

// 只有色阶、数据条和统计规则需要查看整段数据。大范围按实际有值的格子扫描，
// 普通选区直接迭代坐标，避免为一个小范围扫描整张工作表。
function visitValues(values, areas, read, visit) {
  if (areas.reduce((n, b) => n + (b.c1 - b.c0 + 1) * (b.r1 - b.r0 + 1), 0) <= 4096) {
    for (const b of areas) for (let r = b.r0; r <= b.r1; r++) for (let c = b.c0; c <= b.c1; c++) {
      const v = read(refName(c, r));
      if (v != null && v !== "") visit(v);
    }
  } else {
    const contains = areaTest(areas);
    for (const ref in values) {
      if (!/^[A-Z]{1,3}[1-9]\d*$/.test(ref)) continue;
      const { col, row } = parseRef(ref);
      if (!contains(col, row)) continue;
      const value = read(ref);
      if (value != null && value !== "") visit(value);
    }
  }
}

function statistics(values, bounds, read) {
  const nums = [];
  let min = Infinity, max = -Infinity, sum = 0, sorted = false;
  visitValues(values, bounds, read, (v) => {
    if (typeof v !== "number" || !Number.isFinite(v)) return;
    min = Math.min(min, v);
    max = Math.max(max, v);
    sum += v;
    nums.push(v);
  });
  const at = (i) => {
    if (!sorted) {
      nums.sort((a, b) => a - b);
      sorted = true;
    }
    return nums[i];
  };
  const threshold = (type, value, fallback) => {
    const v = Number(value);
    if (!Number.isFinite(v) || !type || type === "auto") return fallback;
    if (type === "number") return v;
    if (type === "percent") return min + ((max - min) * v) / 100;
    const k = (Math.max(0, Math.min(100, v)) / 100) * (nums.length - 1);
    const lo = Math.floor(k);
    return at(lo) + (at(Math.ceil(k)) - at(lo)) * (k - lo);
  };
  return { min, max, sum, count: nums.length, at, threshold };
}

const DAY = 86400000;
const EPOCH = Date.UTC(1899, 11, 30);

function todaySerial(now = new Date()) {
  if (typeof now === "number") return Math.floor(now);
  return Math.floor((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - EPOCH) / DAY);
}

function hex(c) {
  const m = /^#?([0-9a-f]{6})$/i.exec(c ?? "");
  const n = m ? parseInt(m[1], 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mix(a, b, t) {
  const x = hex(a);
  const y = hex(b);
  const v = x.map((p, i) => Math.round(p + (y[i] - p) * t));
  return `#${v.map((p) => p.toString(16).padStart(2, "0")).join("")}`;
}

// 预先编译每条规则，仅在网格、打印或导出读取某格时组合样式。这样空白格、
// 整列公式和大选区都不必展开成几十万条记录。
function compile(f, b, sheet, now, stats, counts, evaluate) {
  const rule = f.rule ?? {};
  const style = f.style ?? {};
  const match = (test) => (v) => test(v) ? style : undefined;
  switch (rule.kind) {
    case "cell": {
      const a = Number(rule.a), z = Number(rule.b);
      return match((v) => {
        if (v === null || v === "") return false;
        if (typeof v !== "number") {
          if (rule.op === "eq") return String(v) === String(rule.a);
          if (rule.op === "neq") return String(v) !== String(rule.a);
          return false;
        }
        switch (rule.op) {
          case "gt": return v > a;
          case "gte": return v >= a;
          case "lt": return v < a;
          case "lte": return v <= a;
          case "eq": return v === a;
          case "neq": return v !== a;
          case "between": return v >= Math.min(a, z) && v <= Math.max(a, z);
          case "notBetween": return !(v >= Math.min(a, z) && v <= Math.max(a, z));
          default: return false;
        }
      });
    }
    case "text": {
      const a = String(rule.a ?? "").toLowerCase();
      return match((v) => {
        if (v === null || v === "") return rule.op === "notContains";
        const s = String(v).toLowerCase();
        switch (rule.op) {
          case "contains": return s.includes(a);
          case "notContains": return !s.includes(a);
          case "startsWith": return s.startsWith(a);
          case "endsWith": return s.endsWith(a);
          case "eq": return s === a;
          default: return false;
        }
      });
    }
    case "empty": return match((v) => v === null || v === "");
    case "notEmpty": return match((v) => !(v === null || v === ""));
    case "duplicate":
    case "unique": {
      const freq = counts();
      return match((v) => {
        if (v === null || v === "") return false;
        const n = freq.get(String(v).toLowerCase()) ?? 0;
        return rule.kind === "duplicate" ? n > 1 : n === 1;
      });
    }
    case "top": {
      const { count, at } = stats();
      if (!count) return;
      const n = Math.max(1, Number(rule.n) || 10);
      const rank = Math.min(count, Math.max(1, Math.floor(rule.percent ? count * n / 100 : n)));
      const edge = at(rule.bottom ? rank - 1 : count - rank);
      return match((v) => typeof v === "number" && (rule.bottom ? v <= edge : v >= edge));
    }
    case "average": {
      const { sum, count } = stats();
      const avg = sum / (count || 1);
      return match((v) => typeof v === "number" && (rule.below ? v < avg : v > avg));
    }
    case "date": {
      const op = rule.when === "last7" ? "last7Days" : rule.when;
      if (!Object.hasOwn(relativeDates, op)) return;
      const [start, end] = relativeRange(op, todaySerial(now));
      return match((v) => typeof v === "number" && v >= start && v < end + 1);
    }
    case "formula": {
      if (!rule.formula || !evaluate) return;
      const formula = rule.formula.startsWith("=") ? rule.formula : "=" + rule.formula;
      return (_v, c, r) => {
        try {
          const translated = shiftFormula(formula, r - b.r0, c - b.c0);
          return evaluate(sheet.name, translated, c, r) ? style : undefined;
        } catch {
          return undefined;
        }
      };
    }
    case "colorScale": {
      const stat = stats();
      if (!stat.count) return;
      const min = stat.threshold(rule.minType, rule.minValue, stat.min);
      const max = stat.threshold(rule.maxType, rule.maxValue, stat.max);
      const mid = stat.threshold(rule.midType, rule.midValue, (min + max) / 2);
      const palette = rule.colors?.length >= 2 ? rule.colors : ["#f8696b", "#ffeb84", "#63be7b"];
      return (v) => {
        if (typeof v !== "number") return;
        const ratio = (x, y) => x === y ? 0.5 : clamp((v - x) / (y - x));
        if (palette.length < 3) return { bg: mix(palette[0], palette[1], ratio(min, max)) };
        if (v === mid) return { bg: palette[1] };
        return { bg: v < mid ? mix(palette[0], palette[1], ratio(min, mid)) : mix(palette[1], palette[2], ratio(mid, max)) };
      };
    }
    case "iconSet": {
      const stat = stats();
      if (!stat.count) return;
      const size = ICON_SETS[rule.set ?? "arrows3"]?.length ?? 3;
      const th = rule.thresholds?.length === size - 1 ? rule.thresholds : Array.from({ length: size - 1 }, (_, i) => ({ type: "percent", value: Math.round(((i + 1) * 100) / size) }));
      const cuts = th.map((t) => stat.threshold(t.type, t.value, 0));
      return (v) => {
        if (typeof v !== "number") return;
        let idx = 0;
        for (const cut of cuts) if (v >= cut) idx++;
        if (rule.reverse) idx = size - 1 - idx;
        return { icon: { set: rule.set ?? "arrows3", idx, only: !!rule.iconOnly } };
      };
    }
    case "dataBar": {
      const stat = stats();
      if (!stat.count) return;
      const max = stat.threshold(rule.maxType, rule.maxValue, Math.max(0, stat.max));
      const min = stat.threshold(rule.minType, rule.minValue, Math.min(0, stat.min));
      const span = max - min || 1;
      const from = clamp((Math.max(min, 0) - min) / span);
      return (v) => {
        if (typeof v !== "number") return;
        return { bar: { from, to: clamp((v - min) / span), color: v < 0 ? rule.negColor ?? "#f54a45" : rule.color ?? "#3370ff", solid: rule.fill === "solid", only: !!rule.barOnly } };
      };
    }
  }
}

const clamp = (x) => Math.max(0, Math.min(1, x));

/** @param {((sheet: string, formula: string, col: number, row: number) => boolean) | undefined} [evaluate] */
export function createCondStyleLookup(sheet, values, evaluate, now = new Date(), read = (ref) => values[ref]) {
  if (!sheet.condFormats?.length) return () => undefined;
  const stats = new Map(), counts = new Map();
  const formats = [];
  // 低优先级先写入，优先级高的只覆盖自己设置的属性。
  for (const f of [...sheet.condFormats].reverse()) {
    let areas;
    try {
      areas = conditionAreas(f.range);
    } catch {
      continue;
    }
    const getStats = () => {
      if (!stats.has(f.range)) stats.set(f.range, statistics(values, areas, read));
      return stats.get(f.range);
    };
    const getCounts = () => {
      if (!counts.has(f.range)) {
        const freq = new Map();
        visitValues(values, areas, read, (v) => {
          const key = String(v).toLowerCase();
          freq.set(key, (freq.get(key) ?? 0) + 1);
        });
        counts.set(f.range, freq);
      }
      return counts.get(f.range);
    };
    const apply = compile(f, areas[0], sheet, now, getStats, getCounts, evaluate);
    if (apply) formats.push({ contains: areaTest(areas), apply });
  }
  const cache = new Map();
  return (ref) => {
    if (cache.has(ref)) return cache.get(ref);
    const { col, row } = parseRef(ref);
    let result;
    for (const { contains, apply } of formats) {
      if (!contains(col, row)) continue;
      const extra = apply(read(ref) ?? null, col, row);
      if (extra) result = { ...result, ...extra };
    }
    if (cache.size >= 4096) cache.clear();
    cache.set(ref, result);
    return result;
  };
}

// 只合并颜色相关的规则，数据条、图标和标记不作为单元格的底色。
export function hasColorRules(sheet) {
  return !!sheet.condFormats?.some(colorRule);
}

function colorRule(f) {
  return f.rule?.kind === "colorScale" || f.style?.bg || f.style?.fc;
}

export function colorLookup(sheet, values, evaluate, now = new Date(), read = undefined) {
  const rules = (sheet.condFormats ?? []).filter(colorRule);
  if (!rules.length) return (ref) => sheet.styles?.[ref];
  const lookup = createCondStyleLookup({ ...sheet, condFormats: rules }, values, evaluate, now, read);
  return (ref) => {
    const base = sheet.styles?.[ref];
    const extra = lookup(ref);
    return extra ? { bg: extra.bg ?? base?.bg, fc: extra.fc ?? base?.fc } : base;
  };
}

export const CF_PRESET_STYLES = [
  { label: "浅红填充深红文本", style: { bg: "#fde2e2", fc: "#c02020" } },
  { label: "黄填充深黄文本", style: { bg: "#fff5c2", fc: "#8f6100" } },
  { label: "绿填充深绿文本", style: { bg: "#d9f5d6", fc: "#1d7a1d" } },
  { label: "蓝填充深蓝文本", style: { bg: "#e1eaff", fc: "#245bdb" } },
  { label: "红色文本", style: { fc: "#f54a45" } },
  { label: "加粗红色文本", style: { fc: "#f54a45", b: true } },
];


/** 图标集（从「差」到「好」） */
export const ICON_SETS = {
  arrows3: ["↓", "→", "↑"],
  arrows5: ["↓", "↘", "→", "↗", "↑"],
  traffic3: ["●r", "●y", "●g"],
  flags3: ["⚑r", "⚑y", "⚑g"],
  stars3: ["☆", "⯪", "★"],
  signs3: ["✖", "!", "✔"],
  bars4: ["▁", "▃", "▅", "▇"],
  circles5: ["○", "◔", "◑", "◕", "●"],
};

// 网格、规则面板、打印和图片导出共用同一组颜色。
export function conditionIcon(set, index, blue = "#3370ff") {
  const glyph = ICON_SETS[set]?.[index] ?? "";
  const palette = ["#f54a45", "#ffc60a", "#34c724"];
  let color = blue;
  if (set === "arrows3") color = ["#f54a45", "#8f959e", "#2ea121"][index];
  else if (set === "arrows5") color = ["#f54a45", "#ff8800", "#8f959e", "#2ea121", "#2ea121"][index];
  else if (set === "stars3") color = "#ffc60a";
  else if (["traffic3", "flags3", "signs3"].includes(set)) color = palette[index];
  return { glyph: glyph.replace(/[ryg]$/, ""), color };
}
