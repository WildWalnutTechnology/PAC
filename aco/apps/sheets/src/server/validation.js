// Agent 与界面共用区域解析和验证逻辑。引用选项按本次读取的工作簿计算，不能依赖已打开的客户端刷新缓存。
import { evaluateWorkbook, formatRange, isFormulaCell, parseRange, parseRef } from "../shared/formula.js";
import { parseInput } from "../shared/format.js";
import { validationSource } from "../shared/namedRanges.js";
import { checkValidation, intersects, listSourceValues, sheetById, validationAreas, validationAt } from "../shared/model.js";
import { checkListBinding, listCatalog, listOptions as options, matchList, reuseList } from "../shared/listCatalog.js";
import { checkProtection } from "../shared/protection.js";
import { allows } from "../shared/permissions.js";

const kinds = ["list", "checkbox", "number", "date", "textLength", "none"];
const ops = ["valid", "between", "notBetween", "eq", "neq", "gt", "gte", "lt", "lte"];

export const validationSchema = {
  kind: { type: "string", enum: kinds },
  reuse: {
    type: "object", description: "复用 dropdown.list 中已有的下拉列表，需 expectedVersion。asValues=true 仅复制当前选项，默认保留引用。",
    properties: { sheet: { type: "string" }, ruleId: { type: "string" }, asValues: { type: "boolean" } },
    required: ["sheet", "ruleId"], additionalProperties: false,
  },
  options: { type: "array", items: { type: "string" } },
  colors: { type: "array", items: { type: "string" }, description: "按选项顺序提供 #RRGGBB 颜色" },
  source: { type: "string", description: "列表选项来源，例如 字典!A2:A30 或区域名称，与 options 二选一" },
  multiple: { type: "boolean" }, hideArrow: { type: "boolean" }, noColor: { type: "boolean" },
  op: { type: "string", enum: ops },
  a: { type: ["number", "string"] }, b: { type: ["number", "string"] },
  strict: { type: "boolean" }, integer: { type: "boolean" }, picker: { type: "boolean" },
  help: { type: "string", description: "选中单元格时显示的提示" },
  includeHeader: { type: "boolean", description: "整列设置时包含第一行，默认跳过" },
};

function sourceValues(resolved, calculated) {
  const { target, bounds } = resolved;
  const { spills, values } = calculated;
  const data = spills[target.name] ? { ...spills[target.name], ...values[target.name] } : values[target.name];
  return listSourceValues(target, data, bounds);
}

// 仅在原规则引用单元格时计算一次工作簿。返回每张工作表的完整结果（含溢出格）。
export function valuesReader(doc) {
  let calculated;
  const cache = new Map();
  return (sheet) => {
    if (!cache.has(sheet.id)) {
      const { values, spills } = calculated ??= evaluateWorkbook(doc.sheets);
      cache.set(sheet.id, { ...spills[sheet.name], ...values[sheet.name] });
    }
    return cache.get(sheet.id);
  };
}

export function dropdownPage(doc, args, visitor) {
  if (!allows(doc, visitor, "copy")) throw new Error("当前账号不能复用下拉列表");
  const { offset = 0, limit = 30, query = "" } = args;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      typeof query !== "string" || query.length > 500) throw new Error("请检查搜索词和分页参数");
  const entries = listCatalog(doc, args.sheet === undefined ? null : sheetById(doc, args.sheet), valuesReader(doc));
  const results = entries.filter((e) => matchList(e, query));
  const lists = results.slice(offset, offset + limit).map(({ rule, ...location }) => ({
    ...location, multiple: !!rule.multiple, strict: !!rule.strict, source: rule.source,
    help: rule.help?.slice(0, 200), optionCount: rule.options.length,
    options: rule.options.slice(0, 8).map((o) => ({ value: o.value.slice(0, 160), color: o.color })),
  }));
  const next = offset + lists.length;
  return { workbook: doc.id, version: doc.version, total: results.length, lists, nextOffset: next < results.length ? next : null };
}

export function validationEdit(doc, sheet, args, visitor) {
  if (!kinds.includes(args.kind)) throw new Error("数据验证类型不正确，移除时请指定 none");
  const areas = validationAreas(sheet, args.range, args.includeHeader === true);
  const change = { type: "validation", sheet: sheet.id, ranges: areas.map((b) => formatRange(b)), rule: null };
  if (args.reuse !== undefined) {
    if (!allows(doc, visitor, "copy")) throw new Error("当前账号不能复用下拉列表");
    const from = args.reuse;
    if (args.kind !== "list" || !from || typeof from.sheet !== "string" || typeof from.ruleId !== "string" ||
        (from.asValues !== undefined && typeof from.asValues !== "boolean") ||
        Object.keys(from).some((k) => !["sheet", "ruleId", "asValues"].includes(k)) ||
        Object.keys(validationSchema).some((k) => !["kind", "reuse", "includeHeader"].includes(k) && args[k] !== undefined))
      throw new Error("复用下拉列表请单独指定 reuse 中的 sheet、ruleId 和可选的 asValues");
    const rule = reuseList(doc, sheetById(doc, from.sheet), from.ruleId, valuesReader(doc), from.asValues);
    checkListBinding(doc, sheet, rule);
    const source = rule.source && validationSource(doc, sheet, rule.source);
    if (source && source.target.id === sheet.id && areas.some((b) => intersects(b, source.bounds)))
      throw new Error("引用范围和应用范围不能交叉");
    const edit = { ...change, rule };
    checkProtection(doc, sheet, edit, visitor);
    return edit;
  }
  if (args.kind === "none") return change;
  const rule = { kind: args.kind, strict: !!args.strict };
  if (typeof args.help === "string" && args.help.trim()) rule.help = args.help.trim();
  if (args.kind === "list") {
    let labels;
    if (args.source !== undefined) {
      if (args.options !== undefined) throw new Error("请选择引用范围或自定义选项中的一种");
      const resolved = validationSource(doc, sheet, args.source);
      if (!resolved) throw new Error("请输入正确的引用范围");
      if (resolved.target.id === sheet.id && areas.some((b) => intersects(b, resolved.bounds))) throw new Error("引用范围和应用范围不能交叉");
      rule.source = resolved.source;
      labels = sourceValues(resolved, evaluateWorkbook(doc.sheets));
    } else {
      if (!Array.isArray(args.options) || args.options.some((v) => typeof v !== "string")) throw new Error("请提供下拉列表选项");
      labels = args.options.map((v) => v.trim());
    }
    if (!labels.length || labels.some((s) => !s || s.includes(",")) || new Set(labels).size !== labels.length)
      throw new Error("选项不能为空、重复或含英文逗号");
    if (args.colors && (!Array.isArray(args.colors) || args.colors.some((s) => typeof s !== "string" || !/^#[0-9a-f]{6}$/i.test(s))))
      throw new Error("选项颜色请使用 #RRGGBB");
    Object.assign(rule, { options: options(labels, args.colors), multiple: !!args.multiple, noColor: !!args.noColor, hideArrow: !!args.hideArrow });
  } else if (args.kind !== "checkbox") {
    const threshold = (x) => {
      const value = typeof x === "string" && x.trim() ? parseInput(x).value : x;
      if (!Number.isFinite(value) || (args.kind === "textLength" && (!Number.isInteger(value) || value < 0))) throw new Error("请填写正确的条件值");
      return args.kind === "date" ? Math.floor(value) : value;
    };
    rule.op = args.op ?? (args.a === undefined ? "valid" : "between");
    if (!ops.includes(rule.op) || (args.kind === "textLength" && rule.op === "valid")) throw new Error("请指定验证条件");
    if (rule.op !== "valid") rule.a = threshold(args.a);
    if (rule.op === "between" || rule.op === "notBetween") rule.b = threshold(args.b);
    if (args.kind === "number") rule.integer = !!args.integer;
    if (args.kind === "date") rule.picker = args.picker !== false;
  }
  return { ...change, rule };
}

export function currentRules(doc, sheet, calculated) {
  const cached = new Map();
  return (rule) => {
    if (rule.kind !== "list" || !rule.source) return rule;
    if (!cached.has(rule)) {
      const source = validationSource(doc, sheet, rule.source);
      const labels = source ? sourceValues(source, calculated ??= evaluateWorkbook(doc.sheets)) : [];
      cached.set(rule, { ...rule, options: options(labels, null, rule.options) });
    }
    return cached.get(rule);
  };
}

/** 仅返回与请求范围相交的部分，保持后设规则覆盖前者的顺序。 */
export function validationsIn(doc, sheet, b, calculated) {
  const current = currentRules(doc, sheet, calculated);
  const result = [];
  for (const { range, rule } of sheet.validations) {
    const v = parseRange(range);
    if (!intersects(v, b)) continue;
    const clipped = { c0: Math.max(b.c0, v.c0), r0: Math.max(b.r0, v.r0), c1: Math.min(b.c1, v.c1), r1: Math.min(b.r1, v.r1) };
    result.push({ range: formatRange(clipped), rule: current(rule) });
  }
  return result;
}

export function validateInputs(doc, sheet, cells, styles) {
  if (!sheet.validations.some((v) => v.rule.strict)) return;
  const current = currentRules(doc, sheet);
  for (const [ref, value] of Object.entries(cells)) {
    const { col, row } = parseRef(ref);
    const rule = validationAt(sheet, col, row)?.rule;
    if (!rule?.strict || isFormulaCell(value, { nf: styles[ref]?.nf ?? sheet.styles[ref]?.nf })) continue;
    if (!checkValidation(current(rule), value)) {
      throw Object.assign(new Error(`${ref} 不符合数据验证要求，本次写入已取消`), { code: "validation_failed" });
    }
  }
}
