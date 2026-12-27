// 给 Agent 用的 MCP 工具。和界面改的是同一份数据：工具一写，打开的表格窗口马上跟着变。

import { createMcpServer, VersionConflictError } from "@t3tools/pac-app-sdk";

import { formatRange, indexToCol, parseRange, parseRef, refName, usedBounds } from "../shared/formula.js";
import { parseInput } from "../shared/format.js";
import { formatOnly, literalCell, MAX_COLS, MAX_ROWS, mentionsIn, parseSelectionAddress, pivotSourceData, sheetById, uid } from "../shared/model.js";
import { AGGS, SHOWS, pivotAt, pivotDetail, pivotValueAt } from "../shared/pivot.js";
import { searchCells, searchPattern, searchText } from "../shared/search.js";
import { prepareImports } from "../shared/imports.js";
import { prepareNet } from "./net.js";
import * as F from "../shared/formula.js";
import { summary } from "./workbooks.js";
import { listedNames, nameTool, readArea } from "./agentNames.js";
import { chartEdit, chartProperties } from "./agentChart.js";
import { fillTools } from "./agentFill.js";
import { conditionTools } from "./agentCondition.js";
import { replaceTools } from "./agentReplace.js";
import { dropdownPage, validateInputs, validationEdit, validationSchema } from "./validation.js";
import { boundsOf, checkMatrix, evaluateView, pageProperties, readRange, readVersion, verifyRead, viewByName } from "./agentRange.js";
export { readRange } from "./agentRange.js";

const versionProp = { type: "integer", minimum: 0, description: "上次读取的工作簿版本，版本变化时取消写入" };

const workbookProp = { type: "string", description: "工作簿 ID。省略时用最近修改的工作簿" };
const sheetProp = { type: "string", description: "工作表名。省略时用第一个工作表" };
const cellValue = { type: ["string", "number", "boolean", "null"] };
const rangeProp = (d = "A1 形式的范围，如 B2:D9") => ({ type: "string", description: d });
const pivotDisplay = {
  valuesOnRows: "将多个值字段按行排列",
  rowTotal: "底部总计", colTotal: "右侧总计", subtotal: "行分类小计", colSubtotal: "列分类小计",
  stacked: "多级列标题分行显示", repeat: "重复行标签", repeatCols: "重复列标签", openPanel: "选中时自动打开配置",
  autoFit: "更新时自动调整结果所在列的宽度，默认关闭",
};

function columnIndex(label) {
  if (typeof label !== "string" || !/^[A-Z]{1,3}$/i.test(label)) throw new Error("请用列字母指定列");
  const index = parseRef(label + "1").col;
  if (index >= MAX_COLS) throw new Error("列超出工作表范围");
  return index;
}

function dimensionTarget(args, at) {
  if (args.axis !== "col" && args.axis !== "row") throw new Error("请指定行 row 或列 col");
  const index = args.axis === "col" ? columnIndex(at) : Number(at) - 1;
  const count = args.count ?? 1;
  if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(count) || count <= 0)
    throw new Error("请指定有效位置和正整数数量");
  return { index, count };
}

function filterColumns(filter) {
  return Object.fromEntries(Object.entries(filter.criteria ?? {}).map(([c, crit]) => [indexToCol(Number(c)), crit]));
}

function sheetOf(doc, name) {
  return name ? sheetById(doc, name) : doc.sheets.find((s) => !s.hidden) ?? doc.sheets[0];
}

/** 用户/Agent 输入的值 -> { raw, nf }：数字、百分比、日期、公式和界面输入时一样识别。 */
function toRaw(v, style) {
  if (v === null || v === undefined || v === "") return { raw: null };
  if (style?.nf === "@") return { raw: String(v) };
  if (typeof v === "number" || typeof v === "boolean") return { raw: v };
  const { value, nf } = parseInput(String(v));
  return { raw: String(v).startsWith("'") ? literalCell(value) : value ?? null, nf };
}

export function createSheetsMcp(svc, manifest) {
  const apply = (id, ops, expectedVersion, visitor) => svc.apply(id, ops, expectedVersion ?? null, visitor, { source: "agent" });
  const resolve = async (args) => {
    const id = await svc.resolveId(args.workbook);
    const doc = await svc.get(id);
    if (args.expectedVersion !== undefined && (!Number.isSafeInteger(args.expectedVersion) || args.expectedVersion < 0))
      throw new Error("expectedVersion 应为非负整数");
    return { id, doc, sheet: sheetOf(doc, args.sheet), version: args.expectedVersion ?? doc.version };
  };
  const done = (doc, extra = {}) => ({ workbook: doc.id, version: doc.version, ...extra });
  const STYLE_SCHEMA = {
    type: "object",
    description:
      "样式：b 加粗、i 斜体、u 下划线、s 删除线、fc 文字颜色(#rrggbb)、bg 填充色、fs 字号(pt)、ha 水平对齐(left|center|right)、va 垂直对齐(top|middle|bottom)、wrap(overflow|wrap|clip)、rot 文字旋转角度(-90..90)、vt 竖排(true)、nf 数字格式(如 #,##0.00、0%、yyyy/mm/dd、¥#,##0.00、@)、link 超链接。值为 null 表示去掉该项",
  };

  return createMcpServer({
    name: "pac.sheets",
    version: manifest.version,
    permissions: manifest.permissions,
    instructions:
      "表格应用。range.read 返回计算后的值、公式和版本号 version。range.write、range.name、range.fill、range.replace 和 conditional.set 必须带 expectedVersion。替换先用 replace.preview 核对数量、校验和样例。填充前用 fill.preview 核对范围和覆盖情况，条件格式先用 conditional.preview 比较前后效果，修改已有工作簿的其他工具均可传 expectedVersion。遇到 version_conflict 请重读并核对后再提交。字符串会像界面输入一样识别数字、百分比、日期和公式（= 开头）。工作表用名称指定。创建或更新完表格后，调用 pac_desktop_open(appId=\"pac.sheets\", target=\"<workbookId>\") 在右侧栏向用户展示实时表格。",
    tools: [
      {
        name: "workbook.list",
        description: "列出所有工作簿（ID、标题、版本、工作表名）。",
        inputSchema: { type: "object", properties: { query: { type: "string", description: "按标题搜索" } } },
        annotations: { readOnlyHint: true },
        handler: async (args) => ({ workbooks: await svc.list({ query: args.query ?? "" }) }),
      },
      {
        name: "workbook.create",
        description: "新建工作簿。可给 template（project | sales | budget | roster）或初始数据 rows（二维数组，写到 Sheet1 的 A1 起）。",
        inputSchema: {
          type: "object",
          properties: {
            title: { type: "string" },
            template: { type: "string" },
            rows: { type: "array", items: { type: "array", items: cellValue } },
          },
        },
        handler: async (args, { visitor }) => {
          if (args.rows !== undefined && (!Array.isArray(args.rows) || args.rows.length)) checkMatrix(args.rows, "rows");
          let doc = await svc.create(String(args.title ?? ""), visitor, { template: args.template });
          if (Array.isArray(args.rows) && args.rows.length) {
            const cells = {};
            const styles = {};
            args.rows.forEach((row, r) =>
              row.forEach((v, c) => {
                const { raw, nf } = toRaw(v);
                if (raw !== null) cells[refName(c, r)] = raw;
                if (nf) styles[refName(c, r)] = { nf };
              }),
            );
            doc = await apply(doc.id, [{ type: "setCells", sheet: doc.sheets[0].id, cells, styles }], doc.version, visitor);
          }
          return summary(doc);
        },
      },
      {
        name: "sheet.list",
        description: "列出工作表、已用区域、冻结、共享筛选、筛选视图、图表与透视表。withFilters=true 可查看完整筛选条件，withCharts=true 查看图表的位置与系列设置，withNames=true 查看每张表上的命名区域。",
        inputSchema: { type: "object", properties: { workbook: workbookProp, withFilters: { type: "boolean" }, withCharts: { type: "boolean" }, withNames: { type: "boolean" }, expectedVersion: readVersion } },
        annotations: { readOnlyHint: true },
        handler: async (args) => {
          const { doc } = await resolve(args);
          verifyRead(doc, args.expectedVersion);
          return {
            workbook: doc.id,
            version: doc.version,
            sheets: doc.sheets.map((s) => {
              const { c1, r1 } = usedBounds(s.cells);
              return {
                name: s.name,
                sheetId: s.id,
                usedRange: c1 < 0 ? null : formatRange({ c0: 0, r0: 0, c1, r1 }),
                rows: s.rows,
                cols: s.cols,
                frozen: s.frozen,
                ...(args.withNames ? { namedRanges: listedNames(doc, s) } : {}),
                filter: s.filter?.range ?? null,
                ...(args.withFilters && s.filter ? { criteria: filterColumns(s.filter) } : {}),
                filterViews: s.filterViews.map((v) => ({ id: v.id, name: v.name, range: v.range,
                  ...(args.withFilters ? { criteria: filterColumns(v) } : {}) })),
                validations: s.validations.length, conditionalFormats: s.condFormats.length,
                pivots: [s.pivot, ...s.pivots].filter(Boolean).map((p) => ({
                  id: p.id, range: p.out, source: p.source,
                  fields: p.values?.map(({ name, agg, show }) => ({ name, agg, show })),
                })),
                hidden: !!s.hidden,
                merges: s.merges.length,
                comments: Object.keys(s.comments).length,
                sparklines: s.sparklines?.length ?? 0,
                charts: s.charts.map((c) => ({ id: c.id, type: c.type, range: c.range, title: c.title,
                  ...(c.sourceSheet ? { sourceSheetId: c.sourceSheet, sourceSheet: doc.sheets.find((source) => source.id === c.sourceSheet)?.name } : {}),
                  ...(args.withCharts ? { options: c.options, frame: { x: c.x, y: c.y, w: c.w, h: c.h } } : {}) })),
              };
            }),
          };
        },
      },
      {
        name: "sheet.add",
        description: "新增工作表。",
        inputSchema: { type: "object", properties: { workbook: workbookProp, expectedVersion: versionProp, name: { type: "string" }, index: { type: "integer" } } },
        handler: async (args, { visitor }) => {
          const { id, version } = await resolve(args);
          const doc = await apply(id, [{ type: "addSheet", name: args.name, index: args.index }], version, visitor);
          return done(doc, { sheets: doc.sheets.map((s) => s.name) });
        },
      },
      {
        name: "sheet.update",
        description: "修改工作表：rename 重命名、color 标签颜色、hidden 隐藏、frozenRows/frozenCols 冻结行列、index 移动位置。",
        inputSchema: {
          type: "object",
          properties: {
            workbook: workbookProp, expectedVersion: versionProp,
            sheet: sheetProp,
            rename: { type: "string" },
            color: { type: ["string", "null"] },
            hidden: { type: "boolean" },
            frozenRows: { type: "integer" },
            frozenCols: { type: "integer" },
            index: { type: "integer" },
          },
        },
        handler: async (args, { visitor }) => {
          const { id, sheet, version } = await resolve(args);
          const ops = [];
          if ("color" in args || "hidden" in args)
            ops.push({ type: "sheetProps", sheet: sheet.id, props: { ...("color" in args ? { color: args.color } : {}), ...("hidden" in args ? { hidden: args.hidden } : {}) } });
          if (args.frozenRows !== undefined || args.frozenCols !== undefined)
            ops.push({ type: "freeze", sheet: sheet.id, rows: args.frozenRows ?? sheet.frozen.rows, cols: args.frozenCols ?? sheet.frozen.cols });
          if (args.index !== undefined) ops.push({ type: "moveSheet", sheet: sheet.id, index: args.index });
          if (args.rename) ops.push({ type: "renameSheet", sheet: sheet.id, name: args.rename });
          if (!ops.length) throw new Error("没有要改的内容");
          return done(await apply(id, ops, version, visitor));
        },
      },
      {
        name: "sheet.delete",
        description: "删除工作表（引用它的公式会变成 #REF!）。",
        inputSchema: { type: "object", properties: { workbook: workbookProp, expectedVersion: versionProp, sheet: sheetProp }, required: ["sheet"] },
        annotations: { destructiveHint: true },
        handler: async (args, { visitor }) => {
          const { id, sheet, version } = await resolve(args);
          return done(await apply(id, [{ type: "deleteSheet", sheet: sheet.id }], version, visitor));
        },
      },
      {
        name: "range.read",
        description: "读取单元格及公式，支持按行分页、筛选视图、跳过空行和显示文本。每页至多一万格。返回 nextOffset 时沿用原范围，传 offset=nextOffset 和 expectedVersion=version 继续。非连续结果按 rowNumbers 与 columns 核对原坐标。",
        inputSchema: {
          type: "object",
          properties: {
            workbook: workbookProp,
            sheet: sheetProp,
            range: rangeProp("如 B2:D9、B:D 或名称。局部名称优先，也可指定 分析!季度收入。省略时读已用区域，localOnly 仅接受明确的单元格地址"),
            ...pageProperties, expectedVersion: readVersion,
            withText: { type: "boolean" },
            withValidation: { type: "boolean", description: "返回选区内的数据验证规则和下拉选项" },
            withPivotRows: { type: "boolean", description: "指定一个透视表汇总格时，返回 pivotDetail 中的源工作表、分组和源行号（从 1 开始，每页 200 行）" },
            detailOffset: { type: "integer", minimum: 0, description: "跳过的明细条数，默认 0" },
            localOnly: { type: "boolean", description: "仅本工作簿，须指定工作簿 ID、工作表 ID 和范围。含外部公式时停止读取。" },
          },
        },
        annotations: { readOnlyHint: true },
        handler: async (args, { visitor }) => {
          if (args.localOnly === true) {
            if (args.withPivotRows || args.withValidation || Object.keys(pageProperties).some((key) => args[key] != null))
              throw new Error("仅核对选区时不能同时请求明细、格式、规则、筛选或分页");
            if (!args.workbook || !args.sheet || !args.range)
              throw Object.assign(new Error("请指定工作簿、工作表和选区"), { code: "invalid" });
            const doc = await svc.get(args.workbook);
            verifyRead(doc, args.expectedVersion);
            const sheet = doc.sheets.find((s) => s.id === args.sheet);
            if (doc.id !== args.workbook || !sheet)
              throw Object.assign(new Error("原工作表不可用"), { code: "not_found" });
            const b = parseRange(args.range);
            if (formatRange(b) !== args.range || b.c1 >= MAX_COLS || b.r1 >= MAX_ROWS ||
                (b.c1 - b.c0 + 1) * (b.r1 - b.r0 + 1) > 10000)
              throw Object.assign(new Error("请选择有效范围，最多一万个单元格"), { code: "invalid" });
            // Evaluation is workbook-wide. Never prefetch other workbooks or URLs for this read.
            if (doc.sheets.some((s) => Object.entries(s.cells ?? {}).some(([ref, v]) =>
              F.isFormulaCell(v, s.styles?.[ref]) && /\bIMPORT(?:RANGE|DATA|FEED|HTML|XML)\s*\(/i.test(v))))
              throw Object.assign(new Error("含外部公式，请先人工核对"), { code: "external_dependency" });
            return { ...readRange(doc, sheet, args.range, { withText: !!args.withText, localOnly: true }), localOnly: true };
          }
          const { doc, sheet: origin } = await resolve(args);
          verifyRead(doc, args.expectedVersion);
          const { sheet, range } = readArea(doc, origin, args.range);
          if (args.withPivotRows && (args.skipEmpty || args.visibleOnly || args.view != null || args.offset != null || args.limit != null))
            throw new Error("透视表明细请使用单格地址和 detailOffset 翻页");
          const sources = new Map();
          const imports = await prepareImports(doc, (rid) => svc.getImportSource(rid, visitor), sources);
          const opts = { ...imports, ...(await prepareNet(doc, F.netCalls, undefined, imports)) };
          if (args.withPivotRows) {
            const { col, row } = parseRef(range);
            const pivot = pivotValueAt(sheet, col, row);
            if (!pivot) throw new Error("请在 range 指定一个透视表汇总格");
            const offset = args.detailOffset ?? 0;
            if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("明细偏移量应为非负整数");
            const src = sheetById(doc, pivot.source.sheet);
            const { vals } = pivotSourceData(doc, pivot, src, { ...opts, importSources: sources });
            const { rows, ...detail } = pivotDetail(sheet, pivot, src, vals, range);
            return {
              ...readRange(doc, sheet, range, { withText: !!args.withText, withValidation: !!args.withValidation, withConditional: !!args.withConditional, withFormat: !!args.withFormat, opts }),
              pivotDetail: { ...detail, sheet: src.name, sheetId: src.id, range: pivot.source.range, total: rows.length,
                offset, rowNumbers: rows.slice(offset, offset + 200).map((r) => r + 1) },
            };
          }
          return readRange(doc, sheet, range, {
            withText: !!args.withText, withValidation: !!args.withValidation, withConditional: !!args.withConditional, withFormat: !!args.withFormat,
            offset: args.offset, limit: args.limit, visibleOnly: !!args.visibleOnly, view: args.view, skipEmpty: !!args.skipEmpty, opts,
          });
        },
      },
      nameTool({ workbookProp, versionProp, resolve, apply }),
      {
        name: "range.write",
        description:
          "把二维数组写入范围（从 range 的左上角开始）。以 = 开头的字符串是公式，null 清空单元格；\"12%\"、\"2026/11/28\"、\"¥1,200\" 会像界面输入一样识别并带上格式。必须带 expectedVersion，版本不一致时返回 version_conflict。",
        inputSchema: {
          type: "object",
          properties: {
            workbook: workbookProp,
            sheet: sheetProp,
            range: rangeProp("起点或完整范围，如 B2 或 B2:D3"),
            values: { type: "array", items: { type: "array", items: cellValue } },
            expectedVersion: { type: "integer", description: "上次读到的版本号" },
          },
          required: ["range", "values", "expectedVersion"],
        },
        handler: async (args, { visitor }) => {
          if (!Array.isArray(args.values) || !args.values.every(Array.isArray)) throw new Error("values 必须是二维数组");
          if (typeof args.expectedVersion !== "number") throw new Error("缺少 expectedVersion");
          const { id, sheet, doc: snapshot } = await resolve(args);
          const { c0, r0, c1, r1 } = boundsOf(args.range, sheet);
          const full = String(args.range).includes(":");
          const rows = args.values.length;
          const cols = checkMatrix(args.values, "values", r0, c0);
          if (full && (rows > r1 - r0 + 1 || cols > c1 - c0 + 1)) throw new Error("values 超出了 range 的大小");
          const cells = {};
          const styles = {};
          args.values.forEach((row, dr) =>
            row.forEach((v, dc) => {
              const ref = refName(c0 + dc, r0 + dr);
              const { raw, nf } = toRaw(v, sheet.styles[ref]);
              cells[ref] = raw;
              if (nf && !sheet.styles[ref]?.nf) styles[ref] = { nf };
            }),
          );
          const written = formatRange({ c0, r0, c1: c0 + Math.max(cols, 1) - 1, r1: r0 + Math.max(rows, 1) - 1 });
          try {
            if (args.expectedVersion === snapshot.version) validateInputs(snapshot, sheet, cells, styles);
            const doc = await apply(id, [{ type: "setCells", sheet: sheet.id, cells, styles }], args.expectedVersion, visitor);
            return { workbook: id, sheet: sheet.name, sheetId: sheet.id, range: written, beforeVersion: args.expectedVersion, version: doc.version };
          } catch (error) {
            // 6.11：冲突时告诉 Agent 被拒的范围现在是什么
            if (error instanceof VersionConflictError && error.latest) {
              const current = error.latest.sheets.find((s) => s.id === sheet.id);
              if (current) error.conflict = readRange(error.latest, current, written);
            }
            throw error;
          }
        },
      },
      ...fillTools({ workbookProp, sheetProp, versionProp, resolve, apply }),
      ...conditionTools({ workbookProp, sheetProp, versionProp, resolve, apply }),
      ...replaceTools({ workbookProp, sheetProp, versionProp, resolve, apply, svc }),
      {
        name: "rows.append",
        description: "在已用区域下方追加行。给了 keyColumn（如 A）时按业务键合并：键已存在的行就地更新，不重复追加。expectedVersion 可选。",
        inputSchema: {
          type: "object",
          properties: {
            workbook: workbookProp,
            sheet: sheetProp,
            rows: { type: "array", items: { type: "array", items: cellValue } },
            keyColumn: { type: "string", description: "业务键所在列，如 A" },
            expectedVersion: { type: "integer" },
          },
          required: ["rows"],
        },
        handler: async (args, { visitor }) => {
          checkMatrix(args.rows, "rows");
          const { id, doc, sheet } = await resolve(args);
          const { r1 } = usedBounds(sheet.cells);
          const keyCol = args.keyColumn == null ? null : columnIndex(args.keyColumn);
          const keyRows = new Map();
          if (keyCol !== null)
            for (let r = 0; r <= r1; r++) {
              const v = sheet.cells[refName(keyCol, r)];
              if (v !== undefined) keyRows.set(String(v), r);
            }
          const cells = {};
          const styles = {};
          let next = r1 + 1;
          let appended = 0;
          let updated = 0;
          for (const row of args.rows) {
            const key = keyCol !== null ? row[keyCol] : undefined;
            let target;
            if (key !== undefined && key !== null && keyRows.has(String(key))) {
              target = keyRows.get(String(key));
              updated++;
            } else {
              if (next >= MAX_ROWS) throw new Error("追加后将超出工作表行数上限");
              target = next++;
              appended++;
              if (key !== undefined && key !== null) keyRows.set(String(key), target);
            }
            row.forEach((v, c) => {
              const ref = refName(c, target);
              // 新行沿用上一行的格式（和飞书在表格末尾续写一样）
              const prevRef = target > 0 ? refName(c, target - 1) : null;
              const above = prevRef && (styles[prevRef] ?? sheet.styles[prevRef]);
              if (!sheet.styles[ref] && above && target >= r1 + 1) {
                const inherited = formatOnly(above);
                if (inherited) styles[ref] = inherited;
              }
              const style = sheet.styles[ref] ?? styles[ref];
              const { raw, nf } = toRaw(v, style);
              cells[ref] = raw;
              if (nf && !style?.nf) styles[ref] = { ...(styles[ref] ?? {}), nf };
            });
          }
          if ((args.expectedVersion ?? doc.version) === doc.version) validateInputs(doc, sheet, cells, styles);
          const written = await apply(id, [{ type: "setCells", sheet: sheet.id, cells, styles }], args.expectedVersion ?? doc.version, visitor);
          return { workbook: id, sheet: sheet.name, appended, updated, version: written.version };
        },
      },
      {
        name: "range.format",
        description: "设置范围的样式和数字格式；也可加边框 border（all|outer|inner|none|top|bottom|left|right）。",
        inputSchema: {
          type: "object",
          properties: {
            workbook: workbookProp, expectedVersion: versionProp,
            sheet: sheetProp,
            range: rangeProp(),
            style: STYLE_SCHEMA,
            border: { type: "string" },
            borderColor: { type: "string" },
            borderStyle: { type: "string", description: "thin|medium|thick|dashed|dotted|double" },
          },
          required: ["range"],
        },
        handler: async (args, { visitor }) => {
          const { id, sheet, version } = await resolve(args);
          const ops = [];
          const range = formatRange(boundsOf(args.range, sheet));
          if (args.style) ops.push({ type: "setStyle", sheet: sheet.id, ranges: [range], patch: args.style });
          if (args.border) {
            if (!["all", "outer", "inner", "none", "top", "bottom", "left", "right"].includes(args.border)) throw new Error("请选择有效边框");
            ops.push({ type: "border", sheet: sheet.id, range, mode: args.border, line: { c: args.borderColor ?? "#1f2329", s: args.borderStyle ?? "thin" } });
          }
          if (!ops.length) throw new Error("给 style 或 border");
          return done(await apply(id, ops, version, visitor));
        },
      },
      {
        name: "range.clear",
        description: "清除范围：what = content（内容，默认）| format（格式）| all（全部）| comments（评论）。",
        inputSchema: { type: "object", properties: { workbook: workbookProp, expectedVersion: versionProp, sheet: sheetProp, range: rangeProp(), what: { type: "string" } }, required: ["range"] },
        handler: async (args, { visitor }) => {
          const { id, sheet, version } = await resolve(args);
          const what = args.what ?? "content";
          if (!["content", "format", "all", "comments"].includes(what)) throw new Error("请选择有效的清除方式");
          const range = formatRange(boundsOf(args.range, sheet));
          return done(await apply(id, [{ type: "clear", sheet: sheet.id, ranges: [range], what }], version, visitor));
        },
      },
      {
        name: "range.merge",
        description: "合并或取消合并单元格。mode = all（合并全部，默认）| rows（按行合并）| cols（按列合并）| unmerge（取消合并）。合并只保留左上角内容。",
        inputSchema: { type: "object", properties: { workbook: workbookProp, expectedVersion: versionProp, sheet: sheetProp, range: rangeProp(), mode: { type: "string" } }, required: ["range"] },
        handler: async (args, { visitor }) => {
          const { id, sheet, version } = await resolve(args);
          const mode = args.mode ?? "all";
          if (!["all", "rows", "cols", "unmerge"].includes(mode)) throw new Error("请选择有效的合并方式");
          const range = formatRange(boundsOf(args.range, sheet));
          const op = mode === "unmerge" ? { type: "unmerge", sheet: sheet.id, ranges: [range] } : { type: "merge", sheet: sheet.id, range, mode };
          return done(await apply(id, [op], version, visitor));
        },
      },
      {
        name: "range.sort",
        description: "按多列稳定排序。可指定自定义显示值顺序 order，或设置 color 按底色 bg、字体色 fc 置顶，ascending=false 置底，color.conditional=true 时按条件格式叠加后的颜色排序。visibleOnly 仅重排可见行。",
        inputSchema: {
          type: "object",
          properties: {
            workbook: workbookProp, expectedVersion: versionProp,
            sheet: sheetProp,
            range: rangeProp(),
            keys: { type: "array", items: { type: "object", required: ["column"], properties: {
              column: { type: "string" }, ascending: { type: "boolean" }, order: { type: "array", items: { type: "string" } },
              color: { type: "object", required: ["kind", "value"], properties: {
                kind: { type: "string", enum: ["bg", "fc"] }, value: { type: "string", description: "#RRGGBB 或 none" }, conditional: { type: "boolean" },
              } },
            } } },
            visibleOnly: { type: "boolean" },
            hasHeader: { type: "boolean" },
          },
          required: ["range", "keys"],
        },
        handler: async (args, { visitor }) => {
          const { id, sheet, version } = await resolve(args);
          const keys = (args.keys ?? []).map((k) => ({
            col: columnIndex(k.column), asc: k.ascending !== false, color: k.color, order: k.order,
          }));
          const range = formatRange(boundsOf(args.range, sheet));
          return done(await apply(id, [{ type: "sort", sheet: sheet.id, range, keys, hasHeader: !!args.hasHeader, visibleOnly: !!args.visibleOnly }], version, visitor));
        },
      },
      {
        name: "dimension.insert",
        description: "插入行或列：axis = row | col，before 为插入位置（行号如 5，或列字母如 C），count 数量。公式引用自动调整。",
        inputSchema: {
          type: "object",
          properties: { workbook: workbookProp, expectedVersion: versionProp, sheet: sheetProp, axis: { type: "string" }, before: { type: ["string", "integer"] }, count: { type: "integer" } },
          required: ["axis", "before"],
        },
        handler: async (args, { visitor }) => {
          const { id, sheet, version } = await resolve(args);
          const { index, count } = dimensionTarget(args, args.before);
          return done(await apply(id, [{ type: args.axis === "col" ? "insertCols" : "insertRows", sheet: sheet.id, index, count }], version, visitor));
        },
      },
      {
        name: "dimension.delete",
        description: "删除行或列：axis = row | col，start 为起始（行号或列字母），count 数量。引用被删区域的公式变成 #REF!。",
        inputSchema: {
          type: "object",
          properties: { workbook: workbookProp, expectedVersion: versionProp, sheet: sheetProp, axis: { type: "string" }, start: { type: ["string", "integer"] }, count: { type: "integer" } },
          required: ["axis", "start"],
        },
        annotations: { destructiveHint: true },
        handler: async (args, { visitor }) => {
          const { id, sheet, version } = await resolve(args);
          const { index, count } = dimensionTarget(args, args.start);
          return done(await apply(id, [{ type: args.axis === "col" ? "deleteCols" : "deleteRows", sheet: sheet.id, index, count }], version, visitor));
        },
      },
      {
        name: "range.find",
        description: "查找可见工作表中的文字。按工作表、行、列排序，返回单元格、显示文本、类型、总数和版本。默认每页 200 项，可用 nextOffset 继续。",
        inputSchema: {
          type: "object",
          properties: {
            workbook: workbookProp, sheet: sheetProp, range: rangeProp("指定区域，可用整列地址"),
            view: pageProperties.view, expectedVersion: readVersion,
            query: { type: "string", minLength: 1 }, matchCase: { type: "boolean" }, wholeCell: { type: "boolean" },
            mode: { type: "string", enum: ["any", "display", "formula", "raw"], description: "默认 any 匹配显示值或原文，display 仅显示值，formula 按公式原文及普通格显示值，raw 仅读原始内容" },
            visibleOnly: { type: "boolean", description: "排除隐藏、折叠和共享筛选不可见的行列" },
            offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 200 },
          },
          required: ["query"],
        },
        annotations: { readOnlyHint: true },
        handler: async (args, { visitor }) => {
          const { doc, sheet } = await resolve(args);
          verifyRead(doc, args.expectedVersion);
          if (args.view != null && !args.sheet) throw new Error("按筛选视图查找时请指定工作表");
          const view = args.view == null ? undefined : viewByName(sheet, args.view);
          const { offset = 0, limit = 200, mode = "any" } = args;
          if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200)
            throw new Error("请指定非负偏移量，每页 1 至 200 项");
          if (typeof args.query !== "string" || !args.query.length || !["any", "display", "formula", "raw"].includes(mode))
            throw new Error("请输入查找内容和有效的查找方式");
          const pattern = searchPattern(args.query, { matchCase: !!args.matchCase, whole: !!args.wholeCell });
          if (!pattern) throw new Error("查找内容过长");
          const imports = await prepareImports(doc, (rid) => svc.getImportSource(rid, visitor));
          const { values, spills, evaluate } = evaluateView(doc, sheet, view, imports);
          const hits = [];
          let total = 0;
          for (const s of args.sheet ? [sheet] : doc.sheets) {
            if (s.hidden && !args.sheet) continue;
            const b = args.range && parseSelectionAddress(args.range, s);
            if (args.range !== undefined && !b) throw new Error("查找范围不正确");
            const data = spills[s.name] ? { ...spills[s.name], ...values[s.name] } : values[s.name];
            const matches = searchCells(s, data, pattern, { mode, areas: b ? [b] : null, visibleOnly: !!args.visibleOnly || !!view, filter: view ?? s.filter, evaluate });
            for (const { c, r } of matches.slice(Math.max(0, offset - total), Math.max(0, offset + limit - total))) {
              const ref = refName(c, r);
              const kind = s.cells[ref] == null ? "spill" : F.isFormulaCell(s.cells[ref], s.styles[ref]) ? "formula" : "value";
              hits.push({ sheet: s.name, sheetId: s.id, cell: ref, text: searchText(s, data, ref), kind });
            }
            total += matches.length;
          }
          return { workbook: doc.id, version: doc.version, hits, total, offset, ...(offset + limit < total ? { nextOffset: offset + limit } : {}) };
        },
      },
      {
        name: "filter.set",
        description: "设置共享筛选。range 含表头，criteria 按列字母指定，values 表示排除的显示值。color 传 kind 为 bg 或 fc、value 为 #RRGGBB 或 none，conditional=true 时包含条件格式。cond 指定 op、a、b，日期加 date=true，支持 today、thisWeek、last7Days、thisMonth 等相对日期。可用 join=and 或 or 加 second 第二条件。enabled=false 关闭共享筛选。传 newView 新建命名筛选视图，或传 view 更新现有视图，不改变共享筛选。",
        inputSchema: {
          type: "object",
          properties: {
            workbook: workbookProp, expectedVersion: versionProp, sheet: sheetProp, range: rangeProp(),
            criteria: { type: "object" }, enabled: { type: "boolean" },
            newView: { type: "string", description: "新视图的名称，不得与另一个视图重名" },
            view: { type: "string", description: "要更新的现有视图 ID 或名称，替换其筛选条件" },
          },
        },
        handler: async (args, { visitor }) => {
          const { id, sheet, version } = await resolve(args);
          const named = args.view !== undefined || args.newView !== undefined;
          if (named && args.enabled === false) throw new Error("enabled=false 仅用于关闭共享筛选");
          if (args.view !== undefined && args.newView !== undefined) throw new Error("新建和更新筛选视图只能选择一项");
          if (args.enabled === false) return done(await apply(id, [{ type: "filter", sheet: sheet.id, filter: null }], version, visitor));
          const existing = args.view === undefined ? null : viewByName(sheet, args.view);
          const name = existing?.name ?? (typeof args.newView === "string" ? args.newView.trim() : "");
          if (named && !name) throw new Error("请输入筛选视图名称");
          if (!existing && named && sheet.filterViews.some((v) => v.name === name)) throw new Error("已存在同名筛选视图");
          let range = args.range ?? existing?.range;
          if (range == null) {
            const { c1, r1 } = usedBounds(sheet.cells);
            range = formatRange({ c0: 0, r0: 0, c1: Math.max(c1, 0), r1: Math.max(r1, 0) });
          }
          const bounds = boundsOf(range, sheet);
          range = formatRange(bounds);
          const criteria = {};
          if (args.criteria != null && (typeof args.criteria !== "object" || Array.isArray(args.criteria))) throw new Error("请按列指定筛选条件");
          for (const [col, crit] of Object.entries(args.criteria ?? existing?.criteria ?? {})) {
            const c = /^\d+$/.test(col) ? Number(col) : columnIndex(col);
            if (c < bounds.c0 || c > bounds.c1 || Object.hasOwn(criteria, c)) throw new Error("筛选列超出范围或重复");
            criteria[c] = crit;
          }
          if (named) {
            const view = { id: existing?.id ?? uid("fv"), name, range, criteria };
            const op = { type: "filterView", action: existing ? "update" : "add", sheet: sheet.id, view };
            return done(await apply(id, [op], version, visitor), { viewId: view.id, name, range });
          }
          return done(await apply(id, [{ type: "filter", sheet: sheet.id, filter: { range, criteria } }], version, visitor));
        },
      },
      {
        name: "dropdown.list",
        description: "搜索工作簿内可复用的下拉列表，按每张表的相同规则合并。每项预览前 8 个选项，validation.set 的 reuse 使用返回的 sheetId、ruleId 及当前版本。",
        inputSchema: { type: "object", properties: {
          workbook: workbookProp, sheet: { type: "string", description: "仅查指定工作表，省略查全部可见表" },
          query: { type: "string", maxLength: 500 }, offset: { type: "integer", minimum: 0 },
          limit: { type: "integer", minimum: 1, maximum: 100 }, expectedVersion: readVersion,
        } },
        annotations: { readOnlyHint: true },
        handler: async (args, { visitor }) => {
          const { doc } = await resolve(args);
          verifyRead(doc, args.expectedVersion);
          return dropdownPage(doc, args, visitor);
        },
      },
      {
        name: "validation.set",
        description: "设置或移除数据验证。list 使用选项、引用范围或 reuse 复用已有列表。checkbox 用 1 和 0 表示勾选状态。number、date 和 textLength 的比较条件使用 a 和 b。strict 开启时，界面与 Agent 均拒绝无效直接输入。none 移除规则。",
        inputSchema: {
          type: "object",
          properties: {
            workbook: workbookProp, expectedVersion: versionProp, sheet: sheetProp,
            range: rangeProp("支持逗号分隔的多个区域和整列，如 A:A,C2:C10"),
            ...validationSchema,
          },
          required: ["range", "kind"],
        },
        handler: async (args, { visitor }) => {
          const { id, doc, sheet, version } = await resolve(args);
          if (args.reuse !== undefined) {
            if (args.expectedVersion === undefined) throw new Error("复用已有列表请先读取 dropdown.list 并传入 expectedVersion");
            verifyRead(doc, args.expectedVersion);
          }
          return done(await apply(id, [validationEdit(doc, sheet, args, visitor)], version, visitor));
        },
      },
      {
        name: "comment.add",
        description: "在单元格上加评论（已有未解决的评论时作为回复追加）。文字里写 @名字 可以提及他人。",
        inputSchema: { type: "object", properties: { workbook: workbookProp, sheet: sheetProp, cell: { type: "string" }, text: { type: "string" }, expectedVersion: { type: "integer" } }, required: ["cell", "text"] },
        handler: async (args, { visitor }) => {
          const { id, doc, sheet } = await resolve(args);
          return done(await apply(id, [{ type: "comment", sheet: sheet.id, action: "add", cell: args.cell, text: args.text, mentions: mentionsIn(args.text) }], args.expectedVersion ?? doc.version, visitor));
        },
      },
      {
        name: "pivot.create",
        description:
          "使用含标题行的数据源创建透视表。rows 和 cols 使用列字母，values 每项指定 column、汇总方式 agg 和显示方式 show。默认新建工作表，也可指定现有工作表 targetSheet 和起始格 at。可用 pivot.refresh 更新结果。",
        inputSchema: {
          type: "object",
          properties: {
            workbook: workbookProp, expectedVersion: versionProp,
            sheet: { type: "string", description: "数据源所在工作表" },
            source: rangeProp("数据源区域，如 A1:H100"),
            name: { type: "string", description: "新工作表名称" },
            targetSheet: { type: "string", description: "放置结果的现有工作表名，须同时指定 at" },
            at: rangeProp("结果左上角，如 G2"),
            rows: { type: "array", items: { type: "string" } },
            cols: { type: "array", items: { type: "string" } },
            values: { type: "array", items: { type: "object", required: ["column"], properties: {
              column: { type: "string" }, name: { type: "string", description: "自定义值字段名称" },
              agg: { type: "string", enum: Object.keys(AGGS), description: "默认求和。counta 计数，count 数值计数，distinct 去重计数，median 中位数" },
              show: { type: "string", enum: Object.keys(SHOWS), description: "默认原值，total、row、col、parentRow、parentCol 分别为总计、行、列、父行、父列占比，index 为指数" },
            } } },
            display: { type: "object", properties: Object.fromEntries(Object.entries(pivotDisplay)
              .map(([key, description]) => [key, { type: "boolean", description }])) },
          },
          required: ["source", "values"],
        },
        handler: async (args, { visitor }) => {
          const { id, doc, sheet, version } = await resolve(args);
          const col = (x) => {
            if (!/^[A-Z]{1,3}$/i.test(x ?? "")) throw new Error("请用列字母指定透视字段");
            return parseRef(`${x}1`).col;
          };
          const names = new Set(doc.sheets.map((s) => s.name));
          let name = args.name || "数据透视表";
          for (let i = 1; names.has(name); i++) name = `${args.name || "数据透视表"}${i}`;
          if (!!args.targetSheet !== !!args.at || (args.targetSheet && args.name)) throw new Error("放在现有工作表时，请指定 targetSheet 和 at，并省略 name");
          const target = args.targetSheet ? sheetById(doc, args.targetSheet) : null;
          if (target?.hidden) throw new Error("请先取消隐藏目标工作表");
          const at = target ? parseRef(args.at) : null;
          const newId = target?.id ?? uid("s");
          const display = { stacked: true };
          for (const [key, value] of Object.entries(args.display ?? {})) {
            if (!Object.hasOwn(pivotDisplay, key) || typeof value !== "boolean") throw new Error("请检查透视表展示配置");
            display[key] = value;
          }
          const pivot = {
            source: { sheet: sheet.id, range: formatRange(boundsOf(args.source, sheet)) },
            rows: (args.rows ?? []).map(col),
            cols: (args.cols ?? []).map(col),
            values: (args.values ?? []).map((v) => ({ col: col(v.column), agg: v.agg ?? "sum",
              ...(v.show != null && { show: v.show }), ...(v.name && { name: String(v.name) }) })),
            filters: {}, display, ...(at && { at: refName(at.col, at.row) }),
          };
          const ops = target ? [] : [{ type: "addSheet", id: newId, name }];
          const pivotId = target ? uid("pv") : undefined;
          ops.push({ type: "pivot", sheet: newId, id: pivotId, pivot });
          const next = await apply(id, ops, version, visitor);
          const created = sheetById(next, newId);
          const result = target ? created.pivots.find((item) => item.id === pivotId) : created.pivot;
          return readRange(next, created, result.out);
        },
      },
      {
        name: "pivot.refresh",
        description: "按数据源当前内容刷新数据透视表。",
        inputSchema: { type: "object", properties: { workbook: workbookProp, expectedVersion: versionProp, sheet: sheetProp,
          cell: rangeProp("现有工作表内透视表的任意单元格。同表有多个透视表时必填") }, required: ["sheet"] },
        handler: async (args, { visitor }) => {
          const { id, doc, sheet, version } = await resolve(args);
          const cell = args.cell ? parseRef(args.cell) : null;
          const target = cell ? pivotAt(sheet, cell.col, cell.row) : sheet.pivot ?? (sheet.pivots?.length === 1 && sheet.pivots[0]);
          if (!target) throw new Error("请在 cell 指定要刷新的数据透视表中的一个单元格");
          return done(await apply(id, [{ type: "pivot", sheet: sheet.id, id: target.id }], version, visitor));
        },
      },
      {
        name: "comment.list",
        description: "列出评论（含回复、谁 @ 了谁）。mentioned 只看提及某人（如 Agent）的评论；默认只返回未解决的。",
        inputSchema: { type: "object", properties: { workbook: workbookProp, sheet: sheetProp, mentioned: { type: "string" }, includeResolved: { type: "boolean" } } },
        annotations: { readOnlyHint: true },
        handler: async (args) => {
          const { doc } = await resolve({ workbook: args.workbook });
          const threads = [];
          for (const s of doc.sheets) {
            if (args.sheet && s.name !== args.sheet) continue;
            for (const [cell, t] of Object.entries(s.comments)) {
              if (t.resolved && !args.includeResolved) continue;
              if (args.mentioned && !t.items.some((m) => (m.mentions ?? mentionsIn(m.text)).includes(args.mentioned))) continue;
              threads.push({ sheet: s.name, cell, resolved: !!t.resolved, items: t.items.map((m) => ({
                author: m.author, text: m.text, at: m.at, mentions: m.mentions ?? mentionsIn(m.text),
                ...(m.editedAt && { editedAt: m.editedAt }),
                ...(m.images?.length && { imageCount: m.images.length }),
                ...(m.reactions?.length && { reactions: m.reactions.map((r) => r.emoji) }),
              })) });
            }
          }
          return { workbook: doc.id, version: doc.version, threads };
        },
      },
      {
        name: "comment.reply",
        description: "回复单元格上的评论，或用 resolve=true 把它标为已解决。",
        inputSchema: { type: "object", properties: { workbook: workbookProp, expectedVersion: versionProp, sheet: sheetProp, cell: { type: "string" }, text: { type: "string" }, resolve: { type: "boolean" } }, required: ["cell"] },
        handler: async (args, { visitor }) => {
          const { id, sheet, version } = await resolve(args);
          const ops = [];
          if (args.text) ops.push({ type: "comment", sheet: sheet.id, action: "reply", cell: args.cell, text: args.text, mentions: mentionsIn(args.text) });
          if (args.resolve) ops.push({ type: "comment", sheet: sheet.id, action: "resolve", cell: args.cell });
          if (!ops.length) throw new Error("给 text 或 resolve");
          return done(await apply(id, ops, version, visitor));
        },
      },
      {
        name: "chart.add",
        description: "根据数据区域插入图表。type = column（柱状）| bar（条形）| line（折线）| area（面积）| pie（饼图）| donut（环形）| scatter（散点）| bubble（气泡）| combo（组合）| radar（雷达）| wordcloud（词云）| funnel（漏斗）| pareto（排列图）| waterfall（瀑布）。range 可传对齐的多块区域。type=sparkline 可用 sparkline.at 在空白格放置迷你图。",
        inputSchema: {
          type: "object",
          properties: { workbook: workbookProp, expectedVersion: versionProp, sheet: sheetProp, range: rangeProp(), ...chartProperties },
          required: ["range"],
        },
        handler: async (args, { visitor }) => {
          const { id, doc, sheet, version } = await resolve(args);
          verifyRead(doc, args.expectedVersion);
          const { op, receipt } = chartEdit(doc, sheet, args);
          return done(await apply(id, [op], version, visitor), { sheetId: sheet.id, ...receipt });
        },
      },
    ],
  });
}
