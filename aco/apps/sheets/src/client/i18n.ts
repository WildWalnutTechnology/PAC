import type { Presence } from "./types";
import { appErrorTranslator, appLocale, appVisitorLabel, loadAppLocale } from "@t3tools/pac-app-sdk/locale";

// Load only this window's language, before building static menus.
export const { ui, uiLocale } = await loadAppLocale(
  (locale) => import(`../shared/locales/${locale}.json`),
  typeof document === "undefined" ? "zh" : appLocale(),
);

export const listSeparator = uiLocale === "zh" || uiLocale === "ja" ? "、" : ", ";
export const colon = uiLocale === "zh" || uiLocale === "ja" ? "：" : uiLocale === "fr" ? " : " : ": ";

export function presenceName(person: Presence) {
  return appVisitorLabel(ui, { kind: person.kind, id: person.visitorId ?? "local", label: person.name });
}

const diagnostic = appErrorTranslator(ui, [
  "没有这个工作簿：{0}",
  "没有这个工作表：{0}",
  "不认识的边框：{0}",
  "数据透视表与合并单元格 {0} 重叠，请先取消合并或更换位置",
  "数据透视表会覆盖 {0}，请先移走该处内容或更换放置位置",
  "已经有叫「{0}」的工作表",
  "不认识的操作：{0}",
  "{0} 有单元格图片，请先删除或转为浮动图片",
  "文件太大，上限为 {0} MB",
  "数据超过 {0} 行，请拆分文件后导入",
  "数据超过 {0} 列，请检查分隔符或拆分文件",
  "{0} 已有迷你图，请更换放置位置",
  "{0} 已有内容，请选择空白位置",
  "源数据中找不到「{0}」，请重新选择字段",
  "源数据中有多个「{0}」，请先修改重复的列标题",
  "{0} 属于数组公式结果，请调整范围",
  "{0} 已有迷你图，请调整范围",
  "{0} 不符合数据验证要求，本次写入已取消",
  "计算字段不支持 {0} 函数",
  "条件格式不支持 {0} 函数",
  "{0} 函数的参数数量不正确",
]);

// Older hosts include a sheet name, range and optional note in one diagnostic.
export function sheetError(message: string): string {
  const size = /^数据超过单张工作表的 (\d+) 行或 (\d+) 列，请拆分文件后导入$/.exec(message);
  if (size) return ui("数据超过单张工作表的 {0} 行或 {1} 列，请拆分文件后导入", size[1], size[2]);
  const limit = "范围过大，单次编辑最多 20 MB，请缩小范围或分批操作";
  if (typeof message === "string" && message.endsWith(limit))
    return ui("{0}范围过大，单次编辑最多 20 MB，请缩小范围或分批操作", ui(message.slice(0, -limit.length)));
  const suffix = "，请联系设置人或表格创建者";
  const blocked = " 已被保护";
  if (typeof message === "string" && message.startsWith("「") && message.endsWith(suffix)) {
    const index = message.indexOf(blocked);
    if (index > 0 && index === message.lastIndexOf(blocked)) {
      const raw = message.slice(0, index);
      const close = raw.lastIndexOf("」");
      const name = raw.slice(1, close);
      const range = raw.slice(close + 1);
      const note = message.slice(index + blocked.length, -suffix.length);
      if (close > 0 && (!note || (note.startsWith("（") && note.endsWith("）")))) {
        const target = range === "工作表" ? ui("工作表「{0}」", name) : ui("「{0}」", name) + " " + range;
        return ui("{0} 已被保护，请联系设置人或表格创建者", note ? ui("{0}（{1}）", target, note.slice(1, -1)) : target);
      }
    }
  }
  return diagnostic(message);
}

const importDetail = appErrorTranslator(ui, [
  "{0} 张透视表可刷新",
  "{0} 张透视表仅保留结果",
  "{0} 个名称无法作为固定区域读取",
]);

// Preserve the workbook receipt and localize just the status shown in this window.
export function conversionMessage(note: string) {
  return note.split("，").map(importDetail).join(listSeparator);
}
