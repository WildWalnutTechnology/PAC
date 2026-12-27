// Agent 始终明确指定工作表与范围，普通文本按字面替换，和界面通过相同的验证和保护检查。
import { boundsOf, evaluateView, pageProperties, verifyRead, viewByName } from "./agentRange.js";
import { editBytes } from "../shared/editSize.js";
import { formatRange, refName } from "../shared/formula.js";
import { prepareImports } from "../shared/imports.js";
import { applyOps } from "../shared/model.js";
import { hitKey, replacementFor, replacementPlan } from "../shared/replace.js";
import { searchCells, searchPattern } from "../shared/search.js";

const modes = ["display", "formula", "raw"];
const short = (v) => typeof v === "string" && v.length > 240 ? v.slice(0, 240) + "…" : v;

function excludedCells(sheet, bounds, exclude = []) {
  if (!Array.isArray(exclude) || exclude.length > 10000) throw new Error("排除项应为最多 10000 个单元格地址");
  const skip = new Set();
  for (const address of exclude) {
    const { c0, c1, r0, r1 } = boundsOf(address, sheet);
    if (c0 !== c1 || r0 !== r1 || c0 < bounds.c0 || c1 > bounds.c1 || r0 < bounds.r0 || r1 > bounds.r1)
      throw new Error("排除项必须为当前范围内的单个单元格地址");
    skip.add(hitKey({ sheetId: sheet.id, c: c0, r: r0 }));
  }
  return skip;
}

export function replaceTools({ workbookProp, sheetProp, versionProp, resolve, apply, svc }) {
  const properties = {
    workbook: workbookProp, sheet: sheetProp, expectedVersion: versionProp,
    range: { type: "string", description: "仅替换单张工作表中的指定范围，例如 B2:D10 或 B:B" },
    query: { type: "string", minLength: 1, maxLength: 8192, description: "按字面查找，不使用正则表达式" },
    replacement: { type: "string", maxLength: 8192, description: "替换内容，空字符串表示删除匹配的文字" },
    mode: { type: "string", enum: modes, description: "默认 display 以显示文本定位并跳过公式、格式化数值。formula 允许修改公式原文，raw 匹配并修改原始内容" },
    matchCase: { type: "boolean" }, wholeCell: { type: "boolean" },
    visibleOnly: pageProperties.visibleOnly, view: pageProperties.view,
    exclude: { type: "array", items: { type: "string" }, maxItems: 10000, description: "排除的单元格地址，如 [\"B2\",\"C3\"]" },
    expectedCount: { type: "integer", minimum: 0, description: "可传预览返回的 count，数量变化则停止写入" },
  };
  return [true, false].map((preview) => ({
    name: preview ? "replace.preview" : "range.replace",
    description: preview ? "只读预览指定区域的文本替换，返回匹配、可改、排除和跳过数量，以及最多 12 个样例。blocked 表示有不合规的替换，整批不能提交。" :
      "按版本一次提交文本替换。请先用 replace.preview 核对。跳过受保护或由公式生成的结果，严格验证不通过时整批不写入，原文本不会被当成新公式。",
    inputSchema: { type: "object", properties, required: ["workbook", "sheet", "range", "query", "replacement", ...(preview ? [] : ["expectedVersion"])] },
    annotations: { readOnlyHint: preview },
    handler: async (args, { visitor }) => {
      const { query, replacement, mode = "display", expectedCount, expectedVersion } = args;
      if (!args.workbook || !args.sheet || !args.range) throw new Error("请指定工作簿、工作表及范围");
      if (!preview && expectedVersion == null)
        throw Object.assign(new Error("请先用 replace.preview 获取工作簿版本"), { code: "version_required" });
      if (!modes.includes(mode) || typeof query !== "string" || !query || query.length > 8192 ||
          typeof replacement !== "string" || replacement.length > 8192) throw new Error("请指定有效的替换方式、查找和替换内容，文字上限 8192 个字符");
      for (const key of ["matchCase", "wholeCell", "visibleOnly"]) {
        if (args[key] !== undefined && typeof args[key] !== "boolean") throw new Error(key + " 应为布尔值");
      }
      if (expectedCount !== undefined && (!Number.isSafeInteger(expectedCount) || expectedCount < 0))
        throw new Error("expectedCount 应为非负整数");
      const { id, doc, sheet } = await resolve(args);
      verifyRead(doc, expectedVersion);
      const bounds = boundsOf(args.range, sheet);
      const skip = excludedCells(sheet, bounds, args.exclude);
      const view = args.view === undefined ? null : viewByName(sheet, args.view);
      const pattern = searchPattern(query, { matchCase: args.matchCase, whole: args.wholeCell });
      if (!pattern) throw new Error("请输入有效的查找内容");
      const imports = await prepareImports(doc, (rid) => svc.getImportSource(rid, visitor));
      const { values, spills, evaluate } = evaluateView(doc, sheet, view, imports);
      const computed = new Map();
      const valuesOf = (s) => {
        if (!computed.has(s.id)) computed.set(s.id, spills[s.name] ? { ...spills[s.name], ...values[s.name] } : values[s.name]);
        return computed.get(s.id);
      };
      const data = valuesOf(sheet);
      const matches = searchCells(sheet, data, pattern, {
        mode, areas: [bounds], visibleOnly: !!args.visibleOnly || !!view, filter: view ?? sheet.filter, evaluate,
      });
      const sources = new Map([[sheet.id, { sheet, values: data }]]);
      const change = replacementFor(doc, visitor, sources, pattern, mode, false, replacement, valuesOf);
      const sample = [], reasons = {};
      const plan = replacementPlan(matches, (hit) => {
        const result = change(hit);
        const cell = refName(hit.c, hit.r);
        if (result.reason) reasons[result.reason] = (reasons[result.reason] ?? 0) + 1;
        else if (sample.length < 12) sample.push({ cell, before: short(sheet.cells[cell]), after: short(result.value) });
        return result;
      }, skip);
      const summary = {
        workbook: id, sheetId: sheet.id, sheet: sheet.name, range: formatRange(bounds), matches: matches.length,
        version: doc.version, ...(view ? { viewId: view.id } : {}),
      };
      if (plan.error) {
        const m = matches[plan.error.index];
        const blocked = { cell: refName(m.c, m.r), reason: plan.error.reason };
        if (preview) return { ...summary, count: 0, blocked, sample: [] };
        throw new Error(blocked.cell + " " + blocked.reason + "，本次替换未写入");
      }
      const { ops, count, skipped, excluded } = plan;
      editBytes(ops);
      const detail = { ...summary, count, skipped, excluded, reasons };
      if (preview) return { ...detail, sample };
      if (expectedCount !== undefined && expectedCount !== count) throw new Error("可替换数量与预期不符，请重新预览");
      // 即使没有先预览也在当前版本检查写入范围。实际提交仍在工作簿写锁中校验版本。
      if (count) applyOps(structuredClone(doc), ops, { visitor });
      const next = count ? await apply(id, ops, doc.version, visitor) : doc;
      return { ...detail, beforeVersion: doc.version, version: next.version };
    },
  }));
}
