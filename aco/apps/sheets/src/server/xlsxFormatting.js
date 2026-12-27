// Excel 普通样式、条件格式和验证规则共用的颜色、比较符和区域换算。
import { formatRange, indexToCol, parseRange, refName } from "../shared/formula.js";
import { MAX_COLS, MAX_ROWS, uid } from "../shared/model.js";
import { ICON_SETS } from "../shared/condition.js";

export const argb = (hex) => `FF${String(hex ?? "#000000").replace("#", "").toUpperCase()}`;
export function hexOf(color) {
  if (!color) return undefined;
  if (color.argb && /^[0-9A-F]{8}$/i.test(color.argb)) return `#${color.argb.slice(2).toLowerCase()}`;
  if (color.theme !== undefined) {
    const theme = ["#ffffff", "#000000", "#e7e6e6", "#44546a", "#4472c4", "#ed7d31", "#a5a5a5", "#ffc000", "#5b9bd5", "#70ad47"];
    return theme[color.theme];
  }
  return undefined;
}

export const pacOperator = new Map([
  ["between", "between"], ["notBetween", "notBetween"], ["equal", "eq"], ["notEqual", "neq"],
  ["greaterThan", "gt"], ["greaterThanOrEqual", "gte"], ["lessThan", "lt"], ["lessThanOrEqual", "lte"],
]);
export const excelOperator = new Map([...pacOperator].map(([excel, name]) => [name, excel]));

export function boundedRange(ref) {
  if (!/^\$?[a-z]{1,3}\$?[1-9]\d{0,6}(?::\$?[a-z]{1,3}\$?[1-9]\d{0,6})?$/i.test(ref)) return null;
  const b = parseRange(ref);
  if (b.c0 >= MAX_COLS || b.r0 >= MAX_ROWS) return null;
  b.c1 = Math.min(MAX_COLS - 1, b.c1);
  b.r1 = Math.min(MAX_ROWS - 1, b.r1);
  return b;
}

export function absolute(b) {
  const a = "$" + indexToCol(b.c0) + "$" + (b.r0 + 1);
  return a + ":$" + indexToCol(b.c1) + "$" + (b.r1 + 1);
}

const iconNames = {
  arrows3: "3Arrows", arrows5: "5Arrows", traffic3: "3TrafficLights1", flags3: "3Flags",
  stars3: "3Stars", signs3: "3Symbols", bars4: "4Rating", circles5: "5Quarters",
};
const nameToIcon = new Map(Object.entries(iconNames).map(([k, v]) => [v, k]));
const quote = (s) => '"' + String(s ?? "").replaceAll('"', '""') + '"';
const unquote = (s) => s.slice(1, -1).replaceAll('""', '"');
const color = (s) => ({ argb: argb(s) });
const fontFlags = [["b", "bold"], ["i", "italic"], ["u", "underline"], ["s", "strike"]];

function conditionalStyle(st = {}) {
  const style = {}, font = {};
  if (st.bg) style.fill = { type: "pattern", pattern: "solid", bgColor: color(st.bg), fgColor: color(st.bg) };
  if (st.fc) font.color = color(st.fc);
  for (const [key, name] of fontFlags) if (st[key]) font[name] = true;
  if (Object.keys(font).length) style.font = font;
  return style;
}

function readStyle(dxf = {}) {
  const st = {};
  const bg = hexOf(dxf.fill?.bgColor) ?? hexOf(dxf.fill?.fgColor);
  const fc = hexOf(dxf.font?.color);
  if (bg) st.bg = bg;
  if (fc) st.fc = fc;
  for (const [key, name] of fontFlags) if (dxf.font?.[name]) st[key] = true;
  return st;
}

function threshold(type, value, fallback) {
  if (!["number", "percent", "percentile"].includes(type) || !Number.isFinite(Number(value))) return fallback;
  return { type: type === "number" ? "num" : type, value: Number(value) };
}

function readThreshold(node) {
  if (!node || !["num", "percent", "percentile"].includes(node.type) || !Number.isFinite(node.value)) return null;
  return { type: node.type === "num" ? "number" : node.type, value: node.value };
}

function duplicateFormula(areas, kind) {
  const b = areas[0];
  const first = refName(b.c0, b.r0);
  const cmp = kind === "duplicate" ? ">1" : "=1";
  const count = areas.map((b) => "COUNTIF(" + absolute(b) + "," + first + ")").join("+");
  return 'AND(' + first + '<>"",' + count + cmp + ")";
}

// 文本使用 FIND，按普通字符匹配带 * 和 ? 的内容。
function textFormula(first, op, a) {
  const text = quote(a);
  if (op === "startsWith") return "LEFT(" + first + ",LEN(" + text + "))=" + text;
  if (op === "endsWith") return "RIGHT(" + first + ",LEN(" + text + "))=" + text;
  if (op === "eq") return first + "=" + text;
  const has = "ISNUMBER(FIND(LOWER(" + text + "),LOWER(" + first + ")))";
  return op === "notContains" ? "NOT(" + has + ")" : has;
}

const last30 = (ref) => "AND(ISNUMBER(" + ref + ")," + ref + ">=TODAY()-29," + ref + "<TODAY()+1)";

function excelRule({ rule: r, style }, areas, translate) {
  const b = areas[0];
  const first = refName(b.c0, b.r0);
  const styled = (type, props) => ({ type, ...props, style: conditionalStyle(style) });
  const formula = (text) => styled("expression", { formulae: [text] });
  switch (r.kind) {
    case "cell": {
      const operator = excelOperator.get(r.op);
      if (!operator) return;
      const args = /between/i.test(r.op) ? [r.a, r.b] : [r.a];
      const formulae = args.map((v) => String(v ?? "").trim() && Number.isFinite(Number(v)) ? String(Number(v)) : quote(v));
      return styled("cellIs", { operator, formulae });
    }
    case "formula": return r.formula ? formula(translate(r.formula).replace(/^=/, "")) : undefined;
    case "text": return formula(textFormula(first, r.op, r.a));
    case "duplicate": case "unique": return formula(duplicateFormula(areas, r.kind));
    case "empty": case "notEmpty": return formula(first + (r.kind === "empty" ? '=""' : '<>""'));
    case "top": return styled("top10", { bottom: !!r.bottom, percent: !!r.percent, rank: Math.max(1, Math.trunc(r.n) || 10) });
    case "average": return styled("aboveAverage", { aboveAverage: !r.below });
    case "date": return r.when === "last30Days" ? formula(last30(first)) : styled("timePeriod", { timePeriod: r.when === "last7" ? "last7Days" : r.when });
    case "colorScale": case "dataBar": {
      const cfvo = [threshold(r.minType, r.minValue, { type: "min" }), threshold(r.maxType, r.maxValue, { type: "max" })];
      if (r.kind === "colorScale") {
        const palette = r.colors?.length >= 2 ? r.colors.slice(0, 3) : ["#f8696b", "#ffeb84", "#63be7b"];
        if (palette.length === 3) cfvo.splice(1, 0, threshold(r.midType, r.midValue, { type: "percent", value: 50 }));
        return { type: "colorScale", cfvo, color: palette.map(color) };
      }
      return {
        type: "dataBar", cfvo, color: color(r.color ?? "#3370ff"), gradient: r.fill !== "solid", showValue: !r.barOnly,
        negativeBarColorSameAsPositive: false, negativeFillColor: color(r.negColor ?? "#f54a45"),
      };
    }
    case "iconSet": {
      const size = ICON_SETS[r.set]?.length ?? 3;
      const cfvo = Array.from({ length: size }, (_, i) => {
        const t = r.thresholds?.[i - 1];
        return threshold(t?.type, t?.value, { type: "percent", value: Math.round(100 * i / size) });
      });
      return { type: "iconSet", iconSet: iconNames[r.set] ?? "3Arrows", cfvo, reverse: !!r.reverse, showValue: !r.iconOnly };
    }
  }
}

export function writeConditionalFormats(sheet, ws, translate) {
  for (const [i, f] of sheet.condFormats.entries()) {
    const areas = String(f.range).split(",").map(boundedRange).filter(Boolean);
    if (!areas.length || !f.rule) continue;
    const rule = excelRule(f, areas, translate);
    if (rule) ws.addConditionalFormatting({ ref: areas.map(formatRange).join(" "), rules: [{ ...rule, priority: i + 1 }] });
  }
}

function readExpression(expr, areas) {
  const b = areas[0];
  const first = refName(b.c0, b.r0);
  if (expr === last30(first)) return { kind: "date", when: "last30Days" };
  if (expr === first + '=""') return { kind: "empty" };
  if (expr === first + '<>""') return { kind: "notEmpty" };
  for (const kind of ["duplicate", "unique"]) if (expr === duplicateFormula(areas, kind)) return { kind };
  const q = expr.match(/"(?:[^"]|"")*"/);
  if (q) {
    const a = unquote(q[0]);
    for (const op of ["contains", "notContains", "startsWith", "endsWith", "eq"]) {
      if (expr === textFormula(first, op, a)) return { kind: "text", op, a };
    }
  }
  return { kind: "formula", formula: "=" + expr };
}

function pacRule(x, areas) {
  const b = areas[0];
  const expr = x.formulae?.[0]?.toString().replace(/^=/, "");
  switch (x.type) {
    case "cellIs": {
      const op = pacOperator.get(x.operator);
      const args = x.formulae ?? [];
      if (!op || args.length !== (/between/i.test(op) ? 2 : 1)) return;
      const values = args.map((v) => {
        if (/^"(?:[^"]|"")*"$/.test(v)) return unquote(v);
        if (Number.isFinite(Number(v))) return Number(v);
      });
      if (values.some((v) => v === undefined)) {
        // 比较目标可以是公式或引用，改写成等价的相对公式。
        const first = refName(b.c0, b.r0);
        const cmp = { gt: ">", gte: ">=", lt: "<", lte: "<=", eq: "=", neq: "<>" };
        const both = "AND(" + first + ">=(" + args[0] + ")," + first + "<=(" + args[1] + "))";
        return { kind: "formula", formula: "=" + (op === "between" ? both : op === "notBetween" ? "NOT(" + both + ")" : first + cmp[op] + "(" + args[0] + ")") };
      }
      return { kind: "cell", op, a: values[0], ...(values.length > 1 && { b: values[1] }) };
    }
    case "duplicateValues": return { kind: "duplicate" };
    case "uniqueValues": return { kind: "unique" };
    case "top10": return { kind: "top", n: x.rank ?? 10, percent: !!x.percent, bottom: !!x.bottom };
    case "aboveAverage": return { kind: "average", below: x.aboveAverage === false };
    case "timePeriod": return { kind: "date", when: x.timePeriod === "last7Days" ? "last7" : x.timePeriod };
    case "containsText":
      if (x.operator === "containsBlanks") return { kind: "empty" };
      if (x.operator === "notContainsBlanks") return { kind: "notEmpty" };
      return expr ? readExpression(expr, areas) : undefined;
    case "expression": case "beginsWith": case "endsWith": case "notContainsText":
      return expr ? readExpression(expr, areas) : undefined;
    case "dataBar": case "colorScale": {
      const r = { kind: x.type };
      const thresholds = x.cfvo ?? [];
      for (const [position, node] of [["min", thresholds[0]], ["max", thresholds.at(-1)], ["mid", thresholds.length === 3 && thresholds[1]]]) {
        const t = readThreshold(node);
        if (!t) continue;
        r[position + "Type"] = t.type;
        r[position + "Value"] = t.value;
      }
      if (x.type === "colorScale") {
        r.colors = (x.color ?? []).map(hexOf);
        if (r.colors.length < 2 || r.colors.some((c) => !c)) return;
      } else {
        r.color = hexOf(x.color) ?? "#3370ff";
        r.fill = x.gradient === false ? "solid" : "gradient";
        if (x.negativeFillColor) r.negColor = hexOf(x.negativeFillColor);
      }
      return r;
    }
    case "iconSet": {
      const set = nameToIcon.get(x.iconSet) ?? (/TrafficLights/.test(x.iconSet) ? "traffic3" : null);
      if (!set) return;
      const thresholds = (x.cfvo ?? []).slice(1).map(readThreshold);
      return { kind: "iconSet", set, reverse: !!x.reverse, iconOnly: x.showValue === false, ...(thresholds.every(Boolean) && { thresholds }) };
    }
  }
}

export function readConditionalFormats(sheet, ws, onlyBars) {
  const rules = [];
  for (const group of ws.conditionalFormattings ?? []) {
    const ranges = (group.ref ?? "").trim().split(/\s+/).map(boundedRange).filter(Boolean);
    if (!ranges.length) continue;
    for (const x of group.rules ?? []) {
      const rule = pacRule(x, ranges);
      if (!rule) continue;
      if (rule.kind === "dataBar" && onlyBars?.has(x.priority)) rule.barOnly = true;
      const style = readStyle(x.style ?? {});
      const format = { id: uid("f"), range: ranges.map(formatRange).join(","), rule, style };
      rules.push({ priority: x.priority ?? Infinity, format });
    }
  }
  sheet.condFormats = rules.sort((a, b) => a.priority - b.priority).map((item) => item.format);
}
