import { ui } from "./i18n";
import { parseRange, parseRef } from "../shared/formula.js";
import type { Value } from "./types";

export type FormulaIssue = {
  code: string;
  kind?: string;
  at?: string;
  name?: string;
  argc?: number;
  min?: number;
  max?: number;
};

// 与计算结果共用生命周期，筛选视图、历史版本与当前工作簿的诊断不混用。
export const formulaIssues = new WeakMap<Record<string, Value>, Map<string, FormulaIssue>>();
export type FormulaImage = { src: string; mode: number; w?: number; h?: number };
export const formulaImages = new WeakMap<Record<string, Value>, Map<string, FormulaImage>>();
export const formulaLinks = new WeakMap<Record<string, Value>, Map<string, string>>();

// 普通文本、粘贴值或拼接字符串即使与 IMAGE 的序列化结果相似，也不能发起图片请求。
export function imageAt(values: Record<string, Value>, ref: string) {
  return formulaImages.get(values)?.get(ref);
}

export function arrayAt(ref: string, ranges: Map<string, string> | undefined, mayBeResult: boolean) {
  if (!ranges?.size) return null;
  if (ranges.has(ref)) return { anchor: ref, end: ranges.get(ref)! };
  if (!mayBeResult) return null;
  const { col, row } = parseRef(ref);
  for (const [anchor, end] of ranges) {
    const b = parseRange(anchor + ":" + end);
    if (col >= b.c0 && col <= b.c1 && row >= b.r0 && row <= b.r1) return { anchor, end };
  }
  return null;
}

const messages: Record<string, string> = {
  "#DIV/0!": ui("除数为 0，或参与计算的区域没有数字。请检查引用的单元格。"),
  "#N/A": ui("找不到匹配结果或数据尚未就绪，请检查查找值和数据范围。"),
  "#NAME?": ui("无法识别函数或名称，请检查拼写。文本需要放在双引号中。"),
  "#NULL!": ui("指定的范围没有交集，请检查引用。"),
  "#NUM!": ui("数值超出计算范围，请检查参数大小和取值范围。"),
  "#REF!": ui("引用无效，请检查工作表、单元格地址和访问权限。"),
  "#VALUE!": ui("请检查参数类型是否正确，参与计算的数组大小是否一致。"),
  "#SPILL!": ui("数组结果无法展开，请检查引用的公式和结果区域。"),
  "#CIRCULAR!": ui("公式直接或间接引用了自己，请调整引用范围。"),
};

export function formulaDescription(issue: FormulaIssue) {
  const { kind, at, name, argc, min, max } = issue;
  switch (kind) {
    case "syntax": return ui("无法解析公式，请检查括号、引号和参数分隔符。");
    case "lookupVector": return ui("查找范围只能是一行或一列。请检查第 2 个参数。");
    case "lookupRows": return ui("纵向查找时，查找范围和结果范围的行数需要一致。");
    case "lookupCols": return ui("横向查找时，查找范围和结果范围的列数需要一致。");
    case "lookupKeyColumn": return ui("要一次返回多列，请把待查找的键值放在同一列中。");
    case "lookupKeyRow": return ui("要一次返回多行，请把待查找的键值放在同一行中。");
    case "matchMode": return ui("匹配模式可填 0 精确匹配、-1 较小值、1 较大值或 2 通配符。");
    case "searchMode": return ui("搜索模式可填 1 正向或 -1 反向。数据已经排序时，也可填 2 升序或 -2 降序。");
    case "function": return ui("无法识别函数 {0}，请检查拼写或改用支持的函数。", name);
    case "arguments": {
      const count = min === max ? min : Number(argc) < Number(min) ? ui("至少 {0}", min) : ui("最多 {0}", max);
      return ui("{0} 需要 {1} 个参数，当前为 {2} 个。", name, count, argc);
    }
    case "value": return ui("{0} 已有内容。请移开该单元格的内容，或将公式移到空白区域。", at);
    case "array": return ui("{0} 是另一条数组公式的结果。请调整两条公式的位置。", at);
    case "media": return ui("{0} 已有图片或附件，请将公式移到空白区域。", at);
    case "merge": return ui("结果区域包含合并单元格 {0}。请取消合并，或移动公式。", at);
    case "bounds": return ui("结果超出工作表的行列上限，请缩小数组或移动公式。");
    default: return messages[issue.code] ?? ui("请检查公式与引用的单元格。");
  }
}
