// 网格和 Agent 都按工作表、行、列的顺序查找。只遍历原始单元格和实际展开的数组结果。
import { isFormulaCell, parseRef } from "./formula.js";
import { formatValue } from "./format.js";
import { nonVisibleCols, nonVisibleRows } from "./model.js";
import { areaTest } from "./rangeIndex.js";

export function searchPattern(query, { matchCase = false, whole = false, regex = false } = {}) {
  if (!query) return null;
  const escaped = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    return new RegExp(whole ? "^(?:" + escaped + ")$" : escaped, matchCase ? "" : "i");
  } catch {
    return null;
  }
}

export function searchText(sheet, values, ref, mode = "display") {
  const raw = sheet.cells[ref];
  if (mode === "raw") return String(raw ?? "");
  if (mode === "formula" && isFormulaCell(raw, sheet.styles[ref])) return raw;
  const v = values[ref];
  if (v == null || v === "" || typeof v === "string" && v.startsWith("\u0001IMG:")) return "";
  try {
    return formatValue(v, sheet.styles[ref]?.nf);
  } catch {
    return String(v);
  }
}

function visibility(sheet, values, filter, evaluate) {
  const rows = nonVisibleRows({ ...sheet, filter }, values, (_, ref) => searchText(sheet, values, ref), evaluate);
  const cols = nonVisibleCols(sheet);
  return (c, r) => !rows.has(r) && !cols.has(c);
}

/**
 * @param {{ mode?: string, areas?: Array<{c0:number,c1:number,r0:number,r1:number}> | null,
 *   visibleOnly?: boolean, filter?: object | null, evaluate?: Function }} [options]
 */
export function searchCells(sheet, values, pattern, options = {}) {
  const { mode = "display", areas, visibleOnly = false, filter = sheet.filter } = options;
  const inside = areas ? areaTest(areas) : null;
  const visible = visibleOnly ? visibility(sheet, values, filter, options.evaluate) : null;
  const hits = [];
  const visit = (ref) => {
    const { col: c, row: r } = parseRef(ref);
    if (inside && !inside(c, r) || visible && !visible(c, r)) return;
    const raw = sheet.cells[ref];
    if (!pattern.test(searchText(sheet, values, ref, mode)) &&
        !(mode === "any" && typeof raw === "string" && pattern.test(raw))) return;
    hits.push({ sheetId: sheet.id, c, r });
  };
  for (const ref of Object.keys(sheet.cells)) visit(ref);
  if (mode !== "raw" && values !== sheet.cells)
    for (const ref of Object.keys(values)) if (!Object.hasOwn(sheet.cells, ref)) visit(ref);
  hits.sort((a, b) => a.r - b.r || a.c - b.c);
  return hits;
}
