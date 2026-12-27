import { ui } from "./i18n";
import { parseSelectionAddress } from "../shared/addresses.js";
import { namedEntries, nameReference } from "../shared/namedRanges.js";
import type { RangeName, Rect, Sheet } from "./types";

export type NamedHint = {
  name: string;
  category: string;
  syntax: string;
  description: string;
  source: string;
  bounds: Rect;
};

export function formulaNames(sheets: Sheet[], sheetId: string) {
  const hints = new Map<string, NamedHint>();
  const entries: { sheet: Sheet; item: RangeName }[] = namedEntries(sheets);
  const local = new Set(entries.filter(({ item }) => item.scope === sheetId).map(({ item }) => item.name.toUpperCase()));
  for (const entry of entries) {
    const { sheet, item } = entry;
    const key = item.name.toUpperCase();
    if (sheet.hidden || item.hidden || (item.scope ? item.scope !== sheetId : local.has(key))) continue;
    const bounds = parseSelectionAddress(item.range, sheet);
    if (!bounds) continue;
    hints.set(key, {
      name: item.name, category: item.scope ? ui("本表名称") : ui("工作簿名称"),
      syntax: nameReference(entry), description: sheet.name + "!" + item.range, source: sheet.name, bounds,
    });
  }
  return hints;
}
