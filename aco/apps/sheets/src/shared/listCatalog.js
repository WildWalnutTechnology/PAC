// 同一工作簿复用下拉设置。引用地址始终指向原工作表，绝不能把 A2:A9 解释为目标表的数据。
import { formatRange, quoteSheetName } from "./formula.js";
import { findName, validRangeName, validationSource } from "./namedRanges.js";
import { listSourceValues } from "./model.js";

const COLORS = ["#bacefd", "#b7edb1", "#fee7cd", "#fbbfbc", "#e2d5fd", "#b1e8fc", "#dee0e3"];

export function listOptions(labels, colors, previous = [], palette = COLORS) {
  const known = new Map(previous.map((o) => [o.value, o.color]));
  return labels.map((value, i) => ({
    value, color: colors?.[i] ?? known.get(value) ?? palette[i % palette.length],
  }));
}

// 旧文件可能省略默认值，属性顺序也不一定相同。颜色和选项顺序均参与比较。
export function listSignature(rule) {
  return JSON.stringify([
    rule.source ?? "", !!rule.multiple, !!rule.strict, !!rule.noColor, !!rule.hideArrow,
    String(rule.help ?? ""), rule.options.map((o) => [o.value, o.color]),
  ]);
}

function resolveList(doc, sheet, rule, read, cache) {
  if (sheet.hidden || rule?.kind !== "list") return null;
  if (!rule.source) return rule;
  const ref = validationSource(doc, sheet, rule.source);
  if (!ref || ref.target.hidden || ref.named?.hidden || ref.scope?.hidden) return null;
  const key = ref.target.id + "!" + formatRange(ref.bounds);
  let labels = cache?.get(key);
  if (!labels) {
    const values = read(ref.target, ref.bounds);
    if (!values) return null;
    labels = listSourceValues(ref.target, values, ref.bounds);
    cache?.set(key, labels);
  }
  const source = ref.named
    ? (ref.scope ? quoteSheetName(ref.scope.name) + "!" : "") + ref.named.name
    : quoteSheetName(ref.target.name) + "!" + ref.source.slice(ref.source.lastIndexOf("!") + 1);
  return { ...rule, source, options: listOptions(labels, null, rule.options) };
}

// 目录内地址与局部名称都已带原工作表前缀，未带前缀的只会是工作簿名称。
export function checkListBinding(doc, target, rule) {
  if (validRangeName(rule.source) && findName(doc.sheets, target.id, rule.source)?.item.scope)
    throw new Error("目标表存在同名局部区域，请复制独立选项或直接选择原区域");
}

export function reuseList(doc, sheet, ruleId, read, asValues = false) {
  const item = sheet.validations.find((v) => v.id === ruleId);
  const rule = resolveList(doc, sheet, item?.rule, read);
  if (!rule) throw new Error("无法读取原下拉列表，请检查工作表、引用与选项");
  const labels = rule.options.map((v) => v.value.trim());
  if (!labels.length || labels.some((v) => !v || v.includes(",")) || new Set(labels).size !== labels.length)
    throw new Error("请先检查原列表，选项不能为空、重复或含英文逗号");
  return {
    kind: "list", options: listOptions(labels, rule.options.map((o) => o.color)),
    multiple: !!rule.multiple, strict: !!rule.strict, noColor: !!rule.noColor, hideArrow: !!rule.hideArrow,
    ...(rule.help ? { help: rule.help } : {}),
    ...(!asValues && rule.source ? { source: rule.source } : {}),
  };
}

export function listCatalog(doc, onlySheet, read) {
  const entries = [], cache = new Map();
  for (const sheet of doc.sheets) {
    if (sheet.hidden || (onlySheet && sheet.id !== onlySheet.id)) continue;
    const byRule = new Map(), keys = new Map();
    for (const { id, range, rule } of sheet.validations) {
      if (!id || rule.kind !== "list") continue;
      const key = keys.get(rule) ?? listSignature(rule);
      keys.set(rule, key);
      const prior = byRule.get(key);
      if (prior) {
        prior.rangeCount++;
        continue;
      }
      const current = resolveList(doc, sheet, rule, read, cache);
      if (!current || !current.options.length) continue;
      const entry = { sheet: sheet.name, sheetId: sheet.id, range, ruleId: id, rangeCount: 1, rule: current };
      byRule.set(key, entry);
      entries.push(entry);
    }
  }
  return entries;
}

export function matchList(entry, term) {
  const query = term.trim().toLowerCase();
  if (!query) return true;
  const contains = (text) => text?.toLowerCase().includes(query);
  return contains(entry.sheet) || contains(entry.range) || contains(entry.rule.help) ||
    contains(entry.rule.source) || entry.rule.options.some((o) => contains(o.value));
}
