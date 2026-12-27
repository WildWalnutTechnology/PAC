import { isDeepStrictEqual } from "node:util";

import { boundsOf, evaluateView, verifyRead } from "./agentRange.js";
import { checkRule, conditionStyle, ruleSchema, styleSchema } from "./conditionalInput.js";
import { createCondStyleLookup } from "../shared/condition.js";
import { formatRange, refName } from "../shared/formula.js";
import { applyOps, conditionAreas, intersects, sheetById, uid } from "../shared/model.js";

const actions = ["set", "move", "remove", "clear"];
const previewLimit = 10000;
function normalizeRange(sheet, range) {
  const areas = typeof range === "string" && range.split(/[,，]/);
  if (!areas || areas.length > 128) throw new Error("请指定 1 至 128 个范围，多个范围用逗号分隔");
  return conditionAreas(areas.map((a) => formatRange(boundsOf(a.trim(), sheet))).join(",")).map(formatRange).join(",");
}

function plan(sheet, args) {
  const { action = "set", priority, ruleId } = args;
  if (!actions.includes(action)) throw new Error("请指定条件格式操作");
  const existing = ruleId === undefined ? null : sheet.condFormats.find((f) => f.id === ruleId);
  if ((ruleId !== undefined && !existing) || (["remove", "move"].includes(action) && !existing))
    throw new Error("找不到条件格式，请先用 range.read 的 withConditional 核对规则 ID");
  if ((action !== "set" && (args.rule !== undefined || args.style !== undefined)) ||
      (action === "clear" && ruleId !== undefined) ||
      (["remove", "move"].includes(action) && args.range !== undefined) ||
      (["remove", "clear"].includes(action) && priority !== undefined)) throw new Error("操作与参数不匹配，请检查范围、规则和优先级");
  const range = args.range === undefined && existing ? existing.range : normalizeRange(sheet, args.range);
  const base = { type: "condFormat", sheet: sheet.id };
  const id = existing?.id ?? (action === "set" ? uid("f") : undefined);
  const ops = [];
  if (action === "set") ops.push({ ...base, action: "upsert", format: { id, range, ...checkRule(args.rule, args.style) } });
  if (action === "clear") ops.push({ ...base, action, range });
  if (action === "remove") ops.push({ ...base, action, id });
  if (action === "move" || priority !== undefined) {
    const size = sheet.condFormats.length + (existing ? 0 : 1);
    if (!Number.isSafeInteger(priority) || priority < 1 || priority > size) throw new Error("优先级应在 1 至 " + size + " 之间");
    ops.push({ ...base, action: "move", id, index: priority - 1 });
  }
  return { ops, id, range, action, existing };
}

function lookup(doc, sheet, now) {
  const { values, spills, evaluate } = evaluateView(doc, sheet, null, { now });
  return createCondStyleLookup(sheet, { ...spills[sheet.name], ...values[sheet.name] }, evaluate, now);
}

// 清掉某一格还可能改变剩余区域的排名、重复值和颜色分布，预览须涵盖受影响的原规则。
function compare(doc, sheet, edit, draft) {
  const afterSheet = sheetById(draft, sheet.id);
  const now = new Date(), beforeAt = lookup(doc, sheet, now), afterAt = lookup(draft, afterSheet, now);
  const seen = new Set(), sample = [];
  const areas = conditionAreas(edit.range);
  if (edit.action === "clear") {
    const cuts = [...areas];
    for (const f of sheet.condFormats) {
      const parts = conditionAreas(f.range);
      if (parts.some((b) => cuts.some((a) => intersects(a, b)))) areas.push(...parts);
    }
  } else if (edit.existing && edit.range !== edit.existing.range) areas.push(...conditionAreas(edit.existing.range));
  let changed = 0, truncated = false;
  scan: for (const b of areas) {
    for (let r = b.r0; r <= b.r1; r++) for (let c = b.c0; c <= b.c1; c++) {
      const cell = refName(c, r);
      if (seen.has(cell)) continue;
      if (seen.size === previewLimit) { truncated = true; break scan; }
      seen.add(cell);
      const before = conditionStyle(beforeAt(cell)) ?? null, after = conditionStyle(afterAt(cell)) ?? null;
      if (isDeepStrictEqual(before, after)) continue;
      changed++;
      if (sample.length < 12) sample.push({ cell, before, after });
    }
  }
  return { inspected: seen.size, changed, truncated, sample };
}

export function conditionTools({ workbookProp, sheetProp, versionProp, resolve, apply }) {
  const properties = {
    workbook: workbookProp, sheet: sheetProp, expectedVersion: versionProp,
    action: { type: "string", enum: actions, description: "默认 set 新增或更新整条规则，move 调优先级，remove 删除指定规则，clear 仅清除指定范围内的条件格式" },
    range: { type: "string", description: "新增和 clear 必填，例如 A2:A30,C2:C30。更新时省略保留原范围" },
    ruleId: { type: "string", description: "更新、move、remove 需要指定 range.read(withConditional) 返回的规则 id" },
    priority: { type: "integer", minimum: 1, description: "1 优先级最高，move 必填，新增默认放到最后" },
    rule: ruleSchema, style: styleSchema,
  };
  return [true, false].map((preview) => ({
    name: preview ? "conditional.preview" : "conditional.set",
    description: preview ? "只读比较修改条件格式前后的叠加样式，最多核对一万格并返回 12 个变化样例。truncated 为 true 时 changed 只统计已检查的部分。" :
      "新增、更新、排序或清除条件格式。请先用 conditional.preview 确认效果，提交同一版本。支持公式、日期、色阶、图标和数据条。",
    inputSchema: { type: "object", properties, required: ["workbook", "sheet", ...(preview ? [] : ["expectedVersion"])] },
    annotations: { readOnlyHint: preview },
    handler: async (args, { visitor }) => {
      if (!args.workbook || !args.sheet) throw new Error("请指定工作簿和工作表");
      if (!preview && args.expectedVersion == null)
        throw Object.assign(new Error("请先用 conditional.preview 获取当前工作簿版本"), { code: "version_required" });
      const { id, sheet, doc } = await resolve(args);
      verifyRead(doc, args.expectedVersion);
      const edit = plan(sheet, args);
      const summary = { workbook: id, sheetId: sheet.id, sheet: sheet.name, version: doc.version, range: edit.range, action: edit.action };
      // 旧工具对自动化身份有例外。此处与智能填充一致，直接提交也先按实际身份校验。
      const draft = applyOps(structuredClone(doc), edit.ops, { visitor });
      if (preview) return { ...summary, ...compare(doc, sheet, edit, draft) };
      const next = await apply(id, edit.ops, doc.version, visitor);
      return { ...summary, ...(edit.id ? { ruleId: edit.id } : {}), beforeVersion: doc.version, version: next.version };
    },
  }));
}
