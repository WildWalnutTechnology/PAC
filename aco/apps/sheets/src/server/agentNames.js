// 读名称时以调用方工作表为作用域，回执始终返回实际工作表和 A1 地址。
// 写单元格仍需显式地址，避免隐式跨表修改。
import { findName, namePlan } from "../shared/namedRanges.js";
import { parseSelectionAddress, sheetById } from "../shared/model.js";
import { verifyRead } from "./agentRange.js";

function visibleScope(doc, id) {
  return doc.sheets.find((s) => s.id === id && !s.hidden);
}

export function listedNames(doc, sheet) {
  if (sheet.hidden) return [];
  const out = [];
  for (const item of sheet.namedRanges ?? []) {
    if (item.hidden) continue;
    const scope = item.scope && visibleScope(doc, item.scope);
    if (item.scope && !scope) continue;
    out.push({ name: item.name, range: item.range, ...(scope ? { scope: scope.name, scopeId: scope.id } : {}) });
  }
  return out;
}

export function readArea(doc, sheet, range) {
  if (range == null || (typeof range === "string" && parseSelectionAddress(range, sheet))) return { sheet, range };
  const entry = findName(doc.sheets, sheet.id, range);
  if (!entry || entry.item.hidden || entry.sheet.hidden || (entry.item.scope && !visibleScope(doc, entry.item.scope)))
    throw new Error("请指定有效的单元格范围或命名区域，可使用 sheet.list 的 withNames 核对");
  if (!parseSelectionAddress(entry.item.range, entry.sheet)) throw new Error("名称引用已失效，请重新指定区域");
  return { sheet: entry.sheet, range: entry.item.range };
}

export function nameTool({ workbookProp, versionProp, resolve, apply }) {
  return {
    name: "range.name",
    description: "新建、修改引用位置或删除命名区域。请先通过 sheet.list 的 withNames 核对工作表、名称和作用域。工作簿名称与局部名称独立。删除只移除名称，相关公式可能失效。",
    inputSchema: {
      type: "object",
      properties: {
        workbook: workbookProp, expectedVersion: versionProp,
        sheet: { type: "string", description: "名称引用的工作表名或 ID。update 指定新位置，remove 指定原位置" },
        name: { type: "string", description: "名称，如 季度收入" },
        scope: { type: "string", description: "仅对这张工作表生效，填工作表名或 ID。省略即全工作簿" },
        action: { type: "string", enum: ["add", "update", "remove"] },
        range: { type: "string", description: "新建和修改时必填，如 B2:B50、B:B。一个连续区域" },
      },
      required: ["workbook", "sheet", "name", "action", "expectedVersion"],
    },
    handler: async (args, { visitor }) => {
      if (![args.workbook, args.sheet].every((value) => typeof value === "string" && value.trim()) ||
          args.expectedVersion === undefined) throw new Error("请指定工作簿、引用工作表和 expectedVersion");
      const { doc, sheet, id, version } = await resolve(args);
      verifyRead(doc, version);
      const scope = args.scope === undefined ? null : sheetById(doc, args.scope);
      if (sheet.hidden || scope?.hidden) throw new Error("请先取消隐藏工作表");
      const op = { type: "nameRange", action: args.action, sheet: sheet.id, name: args.name, range: args.range, scope: scope?.id };
      const { error, previous, next } = namePlan(doc.sheets, sheet, op);
      if (error) throw new Error(error);
      if (previous?.sheet.hidden) throw new Error("请先取消隐藏原工作表");
      const updated = await apply(id, [op], version, visitor);
      const { name, range } = next ?? previous.item;
      return { workbook: id, sheet: sheet.name, sheetId: sheet.id, name, range, action: op.action,
        ...(scope ? { scope: scope.name, scopeId: scope.id } : {}), beforeVersion: version, version: updated.version };
    },
  };
}
