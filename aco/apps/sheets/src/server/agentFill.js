// 预览与写入都从相同版本重算。工作表名、筛选视图和源地址只在当前工作簿解析。
import { boundsOf, evaluateView, verifyRead, viewByName } from "./agentRange.js";
import { currentRules } from "./validation.js";
import { computeFill, defaultFillMode } from "../shared/fill.js";
import { calendarUnits } from "../shared/fillSeries.js";
import { formatRange } from "../shared/formula.js";
import { formatValue } from "../shared/format.js";
import { applyOps, filterHiddenRows, nonVisibleRows } from "../shared/model.js";
import { allows } from "../shared/permissions.js";
import { editBytes } from "../shared/editSize.js";

const modes = ["auto", "series", "copy", "format", "noformat", ...Object.keys(calendarUnits)];
const example = (v) => typeof v === "string" && v.length > 180 ? v.slice(0, 180) + "…" : v ?? null;

function plan(doc, sheet, args, visitor) {
  if (!allows(doc, visitor, "copy")) throw new Error("表格创建者已限制复制内容");
  const src = boundsOf(args.source, sheet), target = boundsOf(args.range, sheet);
  const { mode = "auto", skipHiddenRows = false, overwrite = false } = args;
  if (!modes.includes(mode) || typeof skipHiddenRows !== "boolean" || typeof overwrite !== "boolean")
    throw new Error("请指定有效的填充方式和布尔开关");
  const view = args.view === undefined ? null : viewByName(sheet, args.view);
  const current = view ? { ...sheet, filter: view } : sheet;
  const calculated = evaluateView(doc, sheet, view);
  const spill = calculated.spills[sheet.name] ?? {};
  const values = { ...spill, ...calculated.values[sheet.name] };
  const hidden = skipHiddenRows || view ? nonVisibleRows(current, values, undefined, calculated.evaluate) :
    filterHiddenRows(sheet, values, (v, ref) => formatValue(v, sheet.styles[ref]?.nf), calculated.evaluate);
  const resolvedMode = mode === "auto" ? defaultFillMode(sheet, src) : mode;
  const { cells, styles, rules } = computeFill(sheet, src, target, resolvedMode, hidden, false, {
    forceSeries: mode === "series", resolveRule: currentRules(doc, sheet, calculated),
  });
  const refs = Object.keys(resolvedMode === "format" ? styles : cells);
  if (!refs.length) throw new Error("请选择包含填充源及可见目标格的范围");
  const ops = (rules ?? []).map((rule) => ({ type: "validation", sheet: sheet.id, ...rule }));
  if (target.r1 >= sheet.rows || target.c1 >= sheet.cols)
    ops.push({ type: "grow", sheet: sheet.id, rows: target.r1 + 1, cols: target.c1 + 1 });
  ops.push({ type: "setCells", sheet: sheet.id, cells, styles, replaceStyles: true });
  editBytes(ops);
  let existing = 0;
  const sample = [], occupied = [];
  const sparks = new Set((sheet.sparklines ?? []).map((sp) => sp.cell));
  for (const [i, ref] of refs.entries()) {
    const style = sheet.styles[ref];
    if (resolvedMode !== "format") {
      if (Object.hasOwn(spill, ref) && sheet.cells[ref] == null) throw new Error(ref + " 属于数组公式结果，请调整范围");
      if (sparks.has(ref)) throw new Error(ref + " 已有迷你图，请调整范围");
      if (sheet.cells[ref] != null || style?.img || style?.files?.length || style?.remind) {
        existing++;
        if (occupied.length < 12) occupied.push(ref);
      }
    }
    if (i < 11 || i === refs.length - 1) sample.push({
      cell: ref, before: example(sheet.cells[ref]), after: example(resolvedMode === "format" ? sheet.cells[ref] : cells[ref]),
      numberFormat: (resolvedMode === "noformat" ? style : styles[ref])?.nf ?? null,
    });
  }
  // 使用隔离草稿做完整预检，包括受保护的单元格、图表及透视表结果。预览不产生事件或历史。
  applyOps(structuredClone(doc), ops, { visitor });
  const summary = {
    workbook: doc.id, sheetId: sheet.id, sheet: sheet.name, source: formatRange(src), range: formatRange(target),
    mode: resolvedMode, count: refs.length, existing, version: doc.version, ...(view ? { viewId: view.id } : {}),
  };
  return { ops, summary, occupied, sample };
}

export function fillTools({ workbookProp, sheetProp, versionProp, resolve, apply }) {
  const properties = {
    workbook: workbookProp, sheet: sheetProp,
    source: { type: "string", description: "源选区，如 B2:B3" },
    range: { type: "string", description: "包含源选区且向一侧延伸的完整范围，如 B2:B100。跳过被筛选的行" },
    mode: { type: "string", enum: modes, description: "auto 自动识别，series 强制序列，copy 重复复制，format 仅格式，noformat 不带格式，weekdays 仅周一至周五" },
    view: { type: "string", description: "可传已保存的筛选视图名或 ID，仅填充视图可见行" },
    skipHiddenRows: { type: "boolean", description: "还跳过手动隐藏或折叠的行" },
    overwrite: { type: "boolean", description: "填充到有内容的目标格需明确为 true，默认保留并停止整次写入" },
    expectedVersion: versionProp,
  };
  return [true, false].map((preview) => ({
    name: preview ? "fill.preview" : "range.fill",
    description: preview ? "只读预览智能填充，返回版本、数量、已有内容的位置和前后样例。不会修改工作簿。" :
      "智能填充序列、公式、周期、日期或格式。使用 fill.preview 的版本，保留目标验证规则，公式按实际坐标平移。",
    inputSchema: { type: "object", properties, required: ["workbook", "sheet", "source", "range", ...(preview ? [] : ["expectedVersion"])] },
    annotations: { readOnlyHint: preview },
    handler: async (args, { visitor }) => {
      if (!args.workbook || !args.sheet) throw new Error("请指定工作簿和工作表");
      if (!preview && args.expectedVersion == null)
        throw Object.assign(new Error("请先用 fill.preview 获取当前工作簿版本"), { code: "version_required" });
      const { id, sheet, doc } = await resolve(args);
      verifyRead(doc, args.expectedVersion);
      const { ops, summary, sample, occupied } = plan(doc, sheet, args, visitor);
      if (preview) return { ...summary, sample, occupied, needsOverwrite: summary.existing > 0 && !args.overwrite };
      if (summary.existing && !args.overwrite) throw new Error(occupied[0] + " 等 " + summary.existing + " 个目标格已有内容，请核对预览后明确指定 overwrite");
      const next = await apply(id, ops, doc.version, visitor);
      return { ...summary, beforeVersion: doc.version, version: next.version };
    },
  }));
}
