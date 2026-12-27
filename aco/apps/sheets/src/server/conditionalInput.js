// MCP 只传递条件格式属性。不要把单元格的附件、提醒、超链接等当成条件样式。
import { CF_PRESET_STYLES, ICON_SETS } from "../shared/condition.js";
import { relativeDates } from "../shared/filter.js";
import { conditionExpressionError } from "../shared/formula.js";

const endpoints = ["minType", "minValue", "maxType", "maxValue"];
const fields = {
  cell: ["op", "a", "b"], text: ["op", "a"],
  duplicate: [], unique: [], empty: [], notEmpty: [],
  top: ["n", "bottom", "percent"], average: ["below"], date: ["when"], formula: ["formula"],
  colorScale: ["colors", "midType", "midValue", ...endpoints],
  iconSet: ["set", "thresholds", "reverse", "iconOnly"],
  dataBar: ["color", "negColor", "fill", "barOnly", ...endpoints],
};
const flags = ["b", "i", "u", "s"];
const styleKeys = ["bg", "fc", ...flags];
const dateOptions = ["last7", ...Object.keys(relativeDates)];
const thresholdTypes = ["number", "percent", "percentile"];
const graphic = ["colorScale", "iconSet", "dataBar"];
const check = (ok, message) => { if (!ok) throw new Error(message); };
const isColor = (v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
const isObject = (v) => v && typeof v === "object" && !Array.isArray(v);
const isText = (v) => typeof v === "string" && !!v.trim() && v.length <= 8192;
const isNumber = (v) => Number.isFinite(v) || (isText(v) && Number.isFinite(Number(v)));

export const ruleSchema = {
  type: "object",
  description: "cell 使用 op (gt/gte/lt/lte/eq/neq/between/notBetween) 和 a，区间另需 b。text 使用 op (contains/notContains/startsWith/endsWith/eq) 和 a。top 传 n、bottom、percent，average 可传 below。公式以首个区域左上角为起点。色阶和数据条可设 minType、minValue、maxType、maxValue，三色色阶可另设 midType、midValue。阈值类型为 auto、number、percent 或 percentile。",
  properties: {
    kind: { type: "string", enum: Object.keys(fields) },
    op: { type: "string" }, a: { type: ["string", "number"] }, b: { type: ["string", "number"] },
    n: { type: "integer", minimum: 1 }, bottom: { type: "boolean" }, percent: { type: "boolean" },
    when: { type: "string", enum: dateOptions }, below: { type: "boolean" },
    formula: { type: "string", description: "如 =$B2>5，不能调用外部数据" },
    colors: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 3 },
    set: { type: "string", enum: Object.keys(ICON_SETS) }, iconOnly: { type: "boolean" }, reverse: { type: "boolean" },
    thresholds: { type: "array", description: "按从低到高的顺序指定，数量为图标个数减一", items: {
      type: "object", properties: { type: { type: "string", enum: thresholdTypes }, value: { type: "number" } }, required: ["type", "value"],
    } },
    color: { type: "string" }, negColor: { type: "string" }, fill: { type: "string", enum: ["solid", "gradient"] }, barOnly: { type: "boolean" },
    ...Object.fromEntries(["min", "mid", "max"].flatMap((key) => [
      [key + "Type", { type: "string", enum: ["auto", ...thresholdTypes] }], [key + "Value", { type: "number" }],
    ])),
  },
  required: ["kind"],
};
export const styleSchema = {
  type: "object", additionalProperties: false, description: "命中后显示的文字颜色 fc、背景色 bg（#rrggbb）、加粗 b、斜体 i、下划线 u、删除线 s。省略时使用浅红填充深红文字。色阶、图标、数据条在 rule 中设置。",
  properties: Object.fromEntries(styleKeys.map((key) => [key, { type: flags.includes(key) ? "boolean" : "string" }])),
};

function threshold(type, value, allowAuto) {
  if (allowAuto && (type === undefined || type === "auto")) {
    check(value === undefined, "自动阈值无需提供数值");
    return;
  }
  check(thresholdTypes.includes(type) && Number.isFinite(value), "请填写完整的阈值类型和数值");
  if (type !== "number") check(value >= 0 && value <= 100, "百分比及百分位数应在 0 至 100 之间");
}
function ordered(points) {
  const previous = new Map();
  for (const { type, value } of points) {
    if (value == null) continue;
    check(!previous.has(type) || previous.get(type) <= value, "同种类型的阈值必须从低到高排列");
    previous.set(type, value);
  }
}

export function checkRule(rule, style) {
  check(isObject(rule) && typeof rule.kind === "string" && Object.hasOwn(fields, rule.kind), "请指定有效的条件格式类型");
  const kind = rule.kind;
  for (const [key, value] of Object.entries(rule)) {
    check(key === "kind" || fields[kind].includes(key), "该规则不支持参数 " + key);
    if (ruleSchema.properties[key].type === "boolean") check(typeof value === "boolean", key + " 应为布尔值");
  }
  if (kind === "cell") {
    const between = ["between", "notBetween"].includes(rule.op);
    const equality = ["eq", "neq"].includes(rule.op);
    check(equality || between || ["gt", "gte", "lt", "lte"].includes(rule.op), "请指定有效的比较方式");
    check(isNumber(rule.a) || (equality && isText(rule.a)), "请指定比较值 a");
    check(between ? isNumber(rule.b) : rule.b === undefined, "区间比较需要两个数值，其他比较只需 a");
  } else if (kind === "text") {
    check(["eq", "contains", "notContains", "startsWith", "endsWith"].includes(rule.op) && isText(rule.a), "请指定文字比较方式和内容");
  } else if (kind === "date") {
    check(dateOptions.includes(rule.when), "请指定日期范围");
    if (rule.when === "last7Days") rule = { ...rule, when: "last7" };
  } else if (kind === "top") {
    const max = rule.percent ? 100 : 100000000;
    check(Number.isSafeInteger(rule.n) && rule.n >= 1 && rule.n <= max, "排名应为正整数，百分比不能超过 100");
  } else if (kind === "formula") {
    check(isText(rule.formula), "请指定条件格式公式");
    const problem = conditionExpressionError(rule.formula.trim());
    check(!problem, problem);
    const formula = rule.formula.trim();
    rule = { kind, formula: formula.startsWith("=") ? formula : "=" + formula };
  } else if (kind === "iconSet") {
    const set = rule.set === undefined ? "arrows3" : rule.set;
    check(typeof set === "string" && Object.hasOwn(ICON_SETS, set), "请选择图标集");
    if (rule.thresholds !== undefined) {
      check(Array.isArray(rule.thresholds) && rule.thresholds.length === ICON_SETS[set].length - 1, "阈值个数应为图标数减一");
      for (const t of rule.thresholds) {
        check(isObject(t) && Object.keys(t).length === 2, "请指定图标阈值");
        threshold(t.type, t.value, false);
      }
      ordered(rule.thresholds);
    }
  } else if (kind === "dataBar" || kind === "colorScale") {
    if (kind === "dataBar") {
      for (const key of ["color", "negColor"]) check(rule[key] === undefined || isColor(rule[key]), "数据条颜色应为 #rrggbb");
      check(rule.fill === undefined || ["solid", "gradient"].includes(rule.fill), "数据条可使用 solid 或 gradient 填充");
    } else {
      check(Array.isArray(rule.colors) && [2, 3].includes(rule.colors.length) && rule.colors.every(isColor), "请提供两种或三种 #rrggbb 色阶颜色");
      if (rule.colors.length === 2) check(rule.midType === undefined && rule.midValue === undefined, "两色色阶不支持中间阈值");
    }
    const points = ["min", "mid", "max"].map((key) => ({ type: rule[key + "Type"], value: rule[key + "Value"] }));
    for (const p of points) threshold(p.type, p.value, true);
    ordered(points);
  }
  const chart = graphic.includes(kind);
  if (style === undefined) style = chart ? {} : CF_PRESET_STYLES[0].style;
  check(isObject(style) && (!!Object.keys(style).length !== chart), chart ? "请在规则内指定图标、数据条或色阶" : "请指定命中样式");
  for (const [key, value] of Object.entries(style))
    check(styleKeys.includes(key) && (flags.includes(key) ? typeof value === "boolean" : isColor(value)), "请检查条件格式样式 " + key);
  return { rule, style };
}

function select(obj, keys) {
  return Object.fromEntries(keys.filter((k) => ["number", "string", "boolean"].includes(typeof obj?.[k])).map((k) => [k, obj[k]]));
}
export function conditionStyle(style) {
  if (!style) return;
  const result = select(style, styleKeys);
  if (style.bar) result.bar = select(style.bar, ["from", "to", "color", "solid", "only"]);
  if (style.icon) result.icon = select(style.icon, ["set", "idx", "only"]);
  return Object.keys(result).length ? result : undefined;
}
export function conditionInfo(f, priority) {
  const source = f.rule;
  if (!source || !Object.hasOwn(fields, source.kind)) return;
  const rule = select(source, ["kind", ...fields[source.kind]]);
  if (Array.isArray(source.colors)) rule.colors = source.colors.filter(isColor).slice(0, 3);
  if (Array.isArray(source.thresholds)) rule.thresholds = source.thresholds.slice(0, 4).map((t) => select(t, ["type", "value"]));
  return { id: f.id, range: f.range, priority, rule, style: select(f.style, styleKeys) };
}
