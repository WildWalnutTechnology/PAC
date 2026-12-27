// 新建表格时可选的模板（对应飞书「从模板新建」）。

import { readFileSync } from "node:fs";
import { appLocale, appTranslator } from "@t3tools/pac-app-sdk/locale";
import { quoteSheetName, refName } from "../shared/formula.js";
import { newSheet } from "../shared/model.js";

// Only built-in examples are localized. Keep user workbooks and personal templates verbatim.
const source = (key) => key;
const catalogs = new Map([["zh", source]]);
export function templateMessages(tag) {
  // Internal callers and older clients use the original templates.
  if (!tag) return source;
  const locale = appLocale(tag);
  if (catalogs.has(locale)) return catalogs.get(locale);
  try {
    const path = new URL(`../shared/locales/${locale}.json`, import.meta.url);
    const ui = appTranslator(JSON.parse(readFileSync(path, "utf8")));
    catalogs.set(locale, ui);
    return ui;
  } catch {
    return locale === "en" ? source : templateMessages("en");
  }
}

const HEADER = { b: true, bg: "#e1eaff", fc: "#1f2329", ha: "center", va: "middle" };
const THIN = { c: "#bbbfc4", s: "thin" };
const BORDER = { bt: THIN, bb: THIN, bl: THIN, br: THIN };

function table(ui, name, rows, { widths = [], nf = {}, header = HEADER, freeze = 1 } = {}) {
  const sheet = newSheet(ui(name), "s1");
  rows.forEach((row, r) =>
    row.forEach((v, c) => {
      const ref = refName(c, r);
      if (v !== null && v !== undefined && v !== "") sheet.cells[ref] = typeof v === "string" && !v.startsWith("=") ? ui(v) : v;
      const style = { ...BORDER };
      if (r === 0) Object.assign(style, header);
      if (r > 0 && nf[c]) style.nf = nf[c];
      sheet.styles[ref] = style;
    }),
  );
  widths.forEach((w, c) => w && (sheet.colWidths[c] = w));
  sheet.rowHeights[0] = 32;
  sheet.frozen = { rows: freeze, cols: 0 };
  return sheet;
}

const STATUS = [
  { value: "未开始", color: "#dee0e3" },
  { value: "进行中", color: "#bacefd" },
  { value: "已完成", color: "#b7edb1" },
  { value: "已延期", color: "#fbbfbc" },
];
const PRIORITY = [
  { value: "P0", color: "#fbbfbc" },
  { value: "P1", color: "#fee7cd" },
  { value: "P2", color: "#dee0e3" },
];

// 日期序列号（1900 日期系统）
const serial = (y, m, d) => Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);

export const TEMPLATES = [
  {
    id: "project",
    title: "项目进度跟踪",
    description: "任务、负责人、优先级、状态和完成度，一眼看清项目进展",
    color: "#3370ff",
    build(ui = source) {
      const rows = [
        ["任务", "负责人", "优先级", "状态", "开始日期", "截止日期", "完成度", "备注"],
        ["需求评审", "张三", "P0", "已完成", serial(2026, 11, 2), serial(2026, 11, 4), 1, ""],
        ["交互设计", "李四", "P0", "已完成", serial(2026, 11, 5), serial(2026, 11, 11), 1, ""],
        ["前端开发", "王五", "P1", "进行中", serial(2026, 11, 12), serial(2026, 11, 26), 0.6, "表格编辑器"],
        ["后端接口", "赵六", "P1", "进行中", serial(2026, 11, 12), serial(2026, 11, 24), 0.75, ""],
        ["联调测试", "钱七", "P1", "未开始", serial(2026, 11, 27), serial(2026, 12, 3), 0, ""],
        ["上线发布", "张三", "P2", "未开始", serial(2026, 12, 4), serial(2026, 12, 5), 0, ""],
      ];
      const s = table(ui, "项目进度", rows, {
        widths: [160, 90, 80, 90, 110, 110, 90, 200],
        nf: { 4: "yyyy/mm/dd", 5: "yyyy/mm/dd", 6: "0%" },
      });
      s.validations.push({ id: "v1", range: "C2:C200", rule: { kind: "list", options: PRIORITY } });
      s.validations.push({ id: "v2", range: "D2:D200", rule: { kind: "list", options: STATUS.map((item) => ({ ...item, value: ui(item.value) })) } });
      s.condFormats.push({ id: "f1", range: "G2:G200", rule: { kind: "dataBar", color: "#3370ff" }, style: {} });
      s.filter = { range: "A1:H7", criteria: {} };
      return [s];
    },
  },
  {
    id: "sales",
    title: "销售业绩统计",
    description: "按区域和月份汇总销售额，自动求和与完成率",
    color: "#34c724",
    build(ui = source) {
      const rows = [
        ["区域", "负责人", "目标 (元)", "10 月", "11 月", "12 月", "合计", "完成率"],
        ["华东", "张三", 600000, 182000, 215000, 198000],
        ["华南", "李四", 500000, 156000, 149000, 171000],
        ["华北", "王五", 450000, 132000, 141000, 166000],
        ["西南", "赵六", 300000, 88000, 97000, 104000],
        ["西北", "钱七", 200000, 51000, 62000, 70000],
      ];
      for (let r = 1; r < rows.length; r++) {
        rows[r][6] = `=SUM(D${r + 1}:F${r + 1})`;
        rows[r][7] = `=G${r + 1}/C${r + 1}`;
      }
      rows.push(["总计", "", "=SUM(C2:C6)", "=SUM(D2:D6)", "=SUM(E2:E6)", "=SUM(F2:F6)", "=SUM(G2:G6)", "=G7/C7"]);
      const s = table(ui, "销售业绩", rows, {
        widths: [90, 90, 120, 110, 110, 110, 120, 90],
        nf: { 2: "#,##0", 3: "#,##0", 4: "#,##0", 5: "#,##0", 6: "#,##0", 7: "0.0%" },
      });
      for (let c = 0; c < 8; c++) s.styles[refName(c, 6)] = { ...s.styles[refName(c, 6)], b: true, bg: "#f5f6f7" };
      s.condFormats.push({ id: "f1", range: "H2:H6", rule: { kind: "cell", op: "gte", a: 1 }, style: { bg: "#d9f5d6", fc: "#1d7a1d" } });
      s.condFormats.push({ id: "f2", range: "H2:H6", rule: { kind: "cell", op: "lt", a: 0.9 }, style: { bg: "#fde2e2", fc: "#c02020" } });
      s.charts.push({ id: "c1", type: "column", range: "A1:A6,D1:F6", title: ui("各区域月度销售额"), x: 40, y: 230, w: 520, h: 300, options: { legend: "bottom" } });
      return [s];
    },
  },
  {
    id: "budget",
    title: "个人月度记账",
    description: "收支流水、分类和余额，月底一键汇总",
    color: "#ff8800",
    build(ui = source) {
      const rows = [
        ["日期", "类型", "分类", "金额", "备注"],
        [serial(2026, 11, 1), "收入", "工资", 18000, "11 月工资"],
        [serial(2026, 11, 2), "支出", "房租", 4500, ""],
        [serial(2026, 11, 5), "支出", "餐饮", 86.5, "周末聚餐"],
        [serial(2026, 11, 8), "支出", "交通", 120, "地铁充值"],
        [serial(2026, 11, 12), "支出", "购物", 399, ""],
        [serial(2026, 11, 20), "收入", "理财", 230.4, ""],
      ];
      const s = table(ui, "流水", rows, { widths: [110, 70, 90, 110, 200], nf: { 0: "yyyy/mm/dd", 3: "¥#,##0.00" } });
      s.validations.push({
        id: "v1",
        range: "B2:B500",
        rule: { kind: "list", options: [{ value: ui("收入"), color: "#b7edb1" }, { value: ui("支出"), color: "#fbbfbc" }] },
      });
      s.validations.push({
        id: "v2",
        range: "C2:C500",
        rule: {
          kind: "list",
          options: ["工资", "理财", "房租", "餐饮", "交通", "购物", "娱乐", "其他"].map((value) => ({ value: ui(value), color: "#e1eaff" })),
        },
      });
      const sum = newSheet(ui("汇总"), "s2");
      const ref = quoteSheetName(s.name);
      const sumIf = (kind) => `=SUMIF(${ref}!B:B,"${ui(kind).replaceAll('"', '""')}",${ref}!D:D)`;
      const summaryRows = [
        ["项目", "金额"],
        ["总收入", sumIf("收入")],
        ["总支出", sumIf("支出")],
        ["结余", "=B2-B3"],
      ];
      summaryRows.forEach((row, r) =>
        row.forEach((v, c) => {
          const ref = refName(c, r);
          sum.cells[ref] = v.startsWith("=") ? v : ui(v);
          sum.styles[ref] = { ...BORDER, ...(r === 0 ? HEADER : {}), ...(r > 0 && c === 1 ? { nf: "¥#,##0.00" } : {}) };
        }),
      );
      sum.colWidths[0] = 100;
      sum.colWidths[1] = 140;
      return [s, sum];
    },
  },
  {
    id: "roster",
    title: "员工信息登记",
    description: "姓名、部门、入职日期、联系方式，复选框标记是否转正",
    color: "#7f3bf5",
    build(ui = source) {
      const rows = [
        ["工号", "姓名", "部门", "职位", "入职日期", "手机号", "已转正"],
        ["E001", "张三", "研发", "前端工程师", serial(2024, 3, 1), "13800000001", true],
        ["E002", "李四", "设计", "交互设计师", serial(2025, 6, 15), "13800000002", true],
        ["E003", "王五", "研发", "后端工程师", serial(2026, 9, 1), "13800000003", false],
      ];
      const s = table(ui, "花名册", rows, { widths: [80, 90, 90, 120, 110, 130, 80], nf: { 4: "yyyy/mm/dd", 5: "@" } });
      s.validations.push({ id: "v1", range: "G2:G300", rule: { kind: "checkbox" } });
      s.validations.push({
        id: "v2",
        range: "C2:C300",
        rule: { kind: "list", options: ["研发", "设计", "产品", "市场", "行政"].map((value) => ({ value: ui(value), color: "#dee0e3" })) },
      });
      return [s];
    },
  },
];

// Pa3 37：这些尺寸是新建时的模板初值。打开已有文档、导入和复制个人模板不重排数据。
export function buildTemplate(template, phone = false, ui = source) {
  const sheets = template.build(ui);
  if (!phone) return sheets;
  const thin = { c: "#e1eae6", s: "thin" };
  for (const sheet of sheets) {
    for (const [ref, style] of Object.entries(sheet.styles)) {
      const row = Number(ref.match(/\d+$/)[0]) - 1;
      sheet.rowHeights[row] = 39;
      Object.assign(style, { bt: thin, bb: thin, bl: thin, br: thin });
      if (row === 0) Object.assign(style, { bg: "#e1f3eb", fc: "#155744" });
    }
  }
  if (template.id === "sales") {
    const [sheet] = sheets;
    sheet.frozen.cols = 1;
    [64, 80, 96, 80, 80, 80, 88, 84].forEach((width, i) => { sheet.colWidths[i] = width; });
    for (const [ref, style] of Object.entries(sheet.styles)) {
      style.ha = "center";
      if (ref.endsWith("7")) style.bg = "#eef4f2";
    }
    Object.assign(sheet.charts[0], {
      x: 0, y: 298, w: 344, h: 207,
      options: { legend: "bottom", titleSize: 15, fontSize: 12, fields: {
        "col:3": { color: "#188c72" }, "col:4": { color: "#72c9a0" }, "col:5": { color: "#75a2da" },
      } },
    });
  }
  return sheets;
}

// 只包含内置示例。用同一构造器生成预览和独立的工作簿，预览不读取或保存用户文件。
const previews = (phone, ui = source) => TEMPLATES.map((template) => {
  const { id, title, description, color } = template;
  return { id, title: ui(title), description: ui(description), color, preview: buildTemplate(template, phone, ui) };
});
export const TEMPLATE_PREVIEWS = previews(false);
export const PHONE_TEMPLATE_PREVIEWS = previews(true);

export function templatePreviews(phone, tag) {
  const ui = templateMessages(tag);
  if (ui === source) return phone ? PHONE_TEMPLATE_PREVIEWS : TEMPLATE_PREVIEWS;
  return previews(phone, ui);
}
