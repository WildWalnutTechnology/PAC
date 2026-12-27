import { hitKey as key, replacementFor as prepare, replacementPlan as plan } from "../shared/replace.js";
import type { Op, Raw, Sheet, Style, Value, Visitor, Workbook } from "./types";

export type Hit = { sheetId: string; c: number; r: number };
export type SearchSheet = { sheet: Sheet; values: Record<string, Value> };
export type Preview = { reason?: string; invalid?: boolean; next?: string; value?: Raw | null; patch?: Partial<Style> };
export type Replace = (hit: Hit) => Preview;
export const hitKey = (hit: Hit) => key(hit);

export function replacementFor(
  doc: Workbook, visitor: Visitor | null | undefined, sources: Map<string, SearchSheet>,
  pattern: RegExp, mode: string, regex: boolean, rep: string, valuesOf?: (sheet: Sheet) => Record<string, Value>,
): Replace {
  return prepare(doc, visitor, sources, pattern, mode, regex, rep, valuesOf);
}

export function replacementPlan(matches: Hit[], change: Replace, exclude: Set<string>):
  { error: { index: number; reason?: string } } | { error?: undefined; ops: Op[]; count: number; skipped: number; excluded: number } {
  return plan(matches, change, exclude);
}
