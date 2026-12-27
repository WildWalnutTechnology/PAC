import { ui } from "./i18n";
// 复制粘贴：对外是 TSV + HTML 表格（能贴进飞书、Excel、Numbers），对内保留原始值、
// 公式和样式，粘贴公式时按位移平移引用。

import { inputLink } from "../shared/links.js";
import { formatCell, parseInput } from "../shared/format.js";
import { isFormulaCell, parseRange, refName, shiftFormula, usedBounds } from "../shared/formula.js";
import { formatOnly, MAX_COLS, MAX_ROWS, validationAt, withoutReminder } from "../shared/model.js";
import { EditBudget } from "../shared/editSize.js";
import { tileValidations, type RuleChange } from "../shared/validationTiles.js";
import { literalCell } from "./cellData";
import type { Op, Raw, Rect, Sheet, Style, Value } from "./types";

export type ClipData = {
  id: string;
  sheetId: string;
  src: Rect;
  sourceRows: number[];
  cells: (Raw | undefined)[][];
  values: (Value | undefined)[][];
  styles: (Style | undefined)[][];
  cut: boolean;
  merges: Rect[];
  spills?: Uint8Array;
  rules: (unknown | null)[][];
};

let internal: ClipData | null = null;
export const getInternalClip = () => internal;
export const clearInternalClip = () => (internal = null);

function esc(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function css(st: Style | undefined) {
  if (!st) return "";
  const out: string[] = [];
  if (st.b) out.push("font-weight:bold");
  if (st.i) out.push("font-style:italic");
  if (st.u || st.s) out.push(`text-decoration:${[st.u && "underline", st.s && "line-through"].filter(Boolean).join(" ")}`);
  if (st.fc) out.push(`color:${st.fc}`);
  if (st.bg) out.push(`background-color:${st.bg}`);
  if (st.fs) out.push(`font-size:${st.fs}pt`);
  if (st.ha) out.push(`text-align:${st.ha}`);
  if (st.va) out.push(`vertical-align:${st.va}`);
  for (const [k, side] of [["bt", "top"], ["bb", "bottom"], ["bl", "left"], ["br", "right"]] as const) {
    const b = st[k];
    if (b) out.push(`border-${side}:${b.s === "thick" ? 3 : b.s === "medium" ? 2 : 1}px ${b.s === "dashed" ? "dashed" : b.s === "dotted" ? "dotted" : b.s === "double" ? "double" : "solid"} ${b.c}`);
  }
  return out.join(";");
}

/** 只有整行/整列选择才裁去末尾空白，公式展开的结果、样式和合并区域都属于已用范围。 */
export function clipRange(sheet: Sheet, values: Record<string, Value>, b: Rect) {
  const allRows = b.r0 === 0 && b.r1 === sheet.rows - 1;
  const allCols = b.c0 === 0 && b.c1 === sheet.cols - 1;
  if (!allRows && !allCols) return b;
  const data = usedBounds(values);
  const styles = usedBounds(sheet.styles);
  let r = Math.max(0, data.r1, styles.r1);
  let c = Math.max(0, data.c1, styles.c1);
  for (const range of sheet.merges) {
    const end = parseRange(range);
    r = Math.max(r, end.r1);
    c = Math.max(c, end.c1);
  }
  return { ...b, r1: allRows ? Math.min(b.r1, r) : b.r1, c1: allCols ? Math.min(b.c1, c) : b.c1 };
}

const FULL_ARRAY = 1;
const PARTIAL_ARRAY = 2;
const CLIP_LIMIT = 4 * 1024 * 1024;
const encoder = new TextEncoder();

function checkSize(value: string) {
  // JS 字符串长度以 UTF-16 码元计数，剪贴板上限按 UTF-8 字节判断。
  if (value.length > CLIP_LIMIT || (value.length * 3 > CLIP_LIMIT && encoder.encode(value).length > CLIP_LIMIT)) {
    throw new Error(ui("剪贴板内容超过 4 MB，请分批复制粘贴"));
  }
}

export function buildClip(sheet: Sheet, values: Record<string, Value>, b: Rect, cut: boolean, hiddenRows: Set<number>, spillEnds?: ReadonlyMap<string, string>) {
  // 包含整个数组时保留锚点公式。只复制部分结果、转置或跨越筛选隐藏行时使用对应的计算值。
  const w = b.c1 - b.c0 + 1;
  const sourceRows: number[] = [];
  for (let r = b.r0; r <= b.r1; r++) if (!hiddenRows.has(r)) sourceRows.push(r);
  if (!sourceRows.length) throw new Error(ui("选区内没有可见行"));
  if (sourceRows.length * w > CLIP_LIMIT) throw new Error(ui("复制区域过大，请分批复制"));
  const spills = spillEnds?.size ? new Uint8Array(w * (b.r1 - b.r0 + 1)) : undefined;
  if (spills && spillEnds) for (const [anchor, end] of spillEnds) {
    const a = parseRange(anchor + ":" + end);
    if (a.r1 < b.r0 || a.r0 > b.r1 || a.c1 < b.c0 || a.c0 > b.c1) continue;
    if (a.r0 === b.r0 && a.c0 === b.c0 && b.r0 === b.r1 && b.c0 === b.c1) continue;
    let full = a.r0 >= b.r0 && a.c0 >= b.c0 && a.r1 <= b.r1 && a.c1 <= b.c1;
    if (full && hiddenRows.size) for (let r = a.r0; r <= a.r1; r++) if (hiddenRows.has(r)) { full = false; break; }
    if (cut && !full) throw new Error(ui("不能剪切数组的部分结果，请选择公式所在单元格或整个数组"));
    for (let r = Math.max(b.r0, a.r0); r <= Math.min(b.r1, a.r1); r++) {
      const start = (r - b.r0) * w - b.c0;
      spills.fill(full ? FULL_ARRAY : PARTIAL_ARRAY, start + Math.max(b.c0, a.c0), start + Math.min(b.c1, a.c1) + 1);
    }
  }
  const rules: (unknown | null)[][] = [];
  // 对外输出的 HTML 表格和内部粘贴用同一份合并范围，跳过被 rowspan / colspan 覆盖的格子。
  const merges: Rect[] = [];
  const anchors = new Map<number, Rect>();
  if (sheet.merges.length) {
    const index = new Map(sourceRows.map((r, i) => [r, i]));
    for (const range of sheet.merges) {
      const m = parseRange(range);
      if (m.c0 < b.c0 || m.c1 > b.c1) continue;
      const r0 = index.get(m.r0);
      const r1 = index.get(m.r1);
      if (r0 === undefined || r1 === undefined || r1 - r0 !== m.r1 - m.r0) continue;
      const merged = { c0: m.c0 - b.c0, r0, c1: m.c1 - b.c0, r1 };
      merges.push(merged);
      anchors.set(r0 * w + merged.c0, merged);
    }
  }
  const busyUntil = new Int32Array(w);
  const cells: (Raw | undefined)[][] = [];
  const calculated: (Value | undefined)[][] = [];
  const styles: (Style | undefined)[][] = [];
  const tsv: string[] = [];
  const html: string[] = [];
  const id = Math.random().toString(36).slice(2);
  html.push(`<table data-pac-sheets="${id}" style="border-collapse:collapse">`);
  let htmlSize = html[0].length;
  for (const [i, r] of sourceRows.entries()) {
    const row: (Raw | undefined)[] = [];
    const vrow: (Value | undefined)[] = [];
    const ruleRow: (unknown | null)[] = [];
    const srow: (Style | undefined)[] = [];
    const trow: string[] = [];
    html.push("<tr>");
    for (let c = b.c0; c <= b.c1; c++) {
      const ref = refName(c, r);
      row.push(sheet.cells[ref]);
      srow.push(sheet.styles[ref]);
      const v = values[ref];
      vrow.push(v);
      ruleRow.push(validationAt(sheet, c, r)?.rule ?? null);
      const text = v === null || v === undefined ? "" : (formatCell(v, sheet.styles[ref]?.nf) as { text: string }).text;
      trow.push(/[\t\n"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
      const j = c - b.c0;
      if (busyUntil[j] > i) continue;
      const merge = anchors.get(i * w + j);
      let attrs = "";
      if (merge) {
        if (merge.r1 > i) attrs += ` rowspan="${merge.r1 - i + 1}"`;
        if (merge.c1 > j) attrs += ` colspan="${merge.c1 - j + 1}"`;
        busyUntil.fill(merge.r1 + 1, j, merge.c1 + 1);
      }
      const formatted = css(sheet.styles[ref]);
      if (formatted) attrs += ` style="${esc(formatted)}"`;
      const part = `<td${attrs}>${esc(text).replace(/\n/g, "<br>")}</td>`;
      htmlSize += part.length;
      if (htmlSize > CLIP_LIMIT) throw new Error(ui("剪贴板内容超过 4 MB，请分批复制粘贴"));
      html.push(part);
    }
    html.push("</tr>");
    htmlSize += 9;
    cells.push(row);
    calculated.push(vrow);
    rules.push(ruleRow);
    styles.push(srow);
    tsv.push(trow.join("\t"));
  }
  html.push("</table>");
  const result = { text: tsv.join("\n"), html: html.join("") };
  checkSize(result.text);
  checkSize(result.html);
  internal = { id, sheetId: sheet.id, src: b, sourceRows, cells, values: calculated, styles, cut, merges, rules, spills };
  return result;
}

/** 源和目标一起提交。只清除实际剪切的可见单元格，若协作方已改过源内容则取消整个动作。 */
export function cutSourceOps(clip: ClipData, sheet: Sheet | undefined): Op[] {
  if (!sheet) throw new Error(ui("剪切的工作表已删除，请重新选择要移动的内容"));
  const cells: Record<string, null> = {};
  const styles: Record<string, null> = {};
  for (const [i, r] of clip.sourceRows.entries()) {
    for (let c = clip.src.c0; c <= clip.src.c1; c++) {
      const ref = refName(c, r);
      const j = c - clip.src.c0;
      if (sheet.cells[ref] !== clip.cells[i][j] || JSON.stringify(sheet.styles[ref]) !== JSON.stringify(clip.styles[i][j])) {
        throw new Error(ui("剪切后 {0} 已更改，请重新剪切", ref));
      }
      cells[ref] = null;
      styles[ref] = null;
    }
  }
  const ops: Op[] = [{ type: "setCells", sheet: sheet.id, cells, styles }];
  for (const m of clip.merges) {
    const start = refName(clip.src.c0 + m.c0, clip.sourceRows[m.r0]);
    const end = refName(clip.src.c0 + m.c1, clip.sourceRows[m.r1]);
    ops.push({ type: "unmerge", sheet: sheet.id, range: start + ":" + end });
  }
  return ops;
}

function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const t = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (quoted) {
      if (ch === '"' && t[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === "\t") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  row.push(field);
  rows.push(row);
  return rows;
}

function colorToHex(c: string) {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c);
  if (m) return `#${[m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, "0")).join("")}`;
  if (/^#[0-9a-f]{6}$/i.test(c)) return c.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(c)) return `#${[...c.slice(1)].map((x) => x + x).join("")}`.toLowerCase();
  return undefined;
}

/** 从外部 HTML 表格读取文本、基础样式和合并区域。模板内容不挂载到页面。 */
function parseHtmlTable(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const table = template.content.querySelector("table");
  if (!table) return null;
  table.querySelectorAll("script,style,noscript").forEach((node) => node.remove());
  table.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
  const values: string[][] = [];
  const styles: (Style | undefined)[][] = [];
  const merges: Rect[] = [];
  const busyUntil: number[] = [];
  if (table.rows.length > MAX_ROWS) throw new Error(ui("粘贴内容超出工作表行数上限"));
  let width = 0;
  let height = table.rows.length;
  for (const [ri, tr] of Array.from(table.rows).entries()) {
    values[ri] ??= [];
    styles[ri] ??= [];
    let ci = 0;
    for (const el of Array.from(tr.cells)) {
      while (busyUntil[ci] > ri) ci++;
      const rs = el.rowSpan || table.rows.length - ri;
      const cs = el.colSpan;
      if (ci + cs > MAX_COLS || ri + rs > MAX_ROWS) throw new Error(ui("粘贴内容超出工作表行列上限"));
      values[ri][ci] = (el.textContent ?? "").replace(/ /g, " ");
      const st: Style = {};
      const s = el.style;
      if (s.fontWeight === "bold" || Number(s.fontWeight) >= 600 || el.querySelector("b,strong")) st.b = true;
      if (s.fontStyle === "italic" || el.querySelector("i,em")) st.i = true;
      if (s.textDecoration.includes("underline")) st.u = true;
      if (s.textDecoration.includes("line-through")) st.s = true;
      const fc = s.color && colorToHex(s.color);
      if (fc && fc !== "#000000") st.fc = fc;
      const bg = s.backgroundColor && colorToHex(s.backgroundColor);
      if (bg && bg !== "#ffffff") st.bg = bg;
      if (["left", "center", "right"].includes(s.textAlign)) st.ha = s.textAlign as Style["ha"];
      styles[ri][ci] = Object.keys(st).length ? st : undefined;
      if (rs > 1 || cs > 1) merges.push({ r0: ri, c0: ci, r1: ri + rs - 1, c1: ci + cs - 1 });
      for (let dc = 0; dc < cs; dc++) busyUntil[ci + dc] = ri + rs;
      ci += cs;
      width = Math.max(width, ci);
      height = Math.max(height, ri + rs);
    }
  }
  return { values, styles, merges, width, height };
}

export type PasteResult = {
  cells: Record<string, Raw | null>;
  styles: Record<string, Style | null>;
  rows: number;
  cols: number;
  internal: ClipData | null;
  merges: Rect[];
  rules?: RuleChange[];
};

export type PasteMode = "all" | "values" | "formats" | "formulas" | "validation";

/**
 * 粘贴到 at（左上角）。mode: all | values | formats。
 * 如果选中区域是源区域大小的整数倍，就平铺（和飞书一致）。
 */
export function preparePaste(
  data: { text: string; html: string },
  at: Rect,
  mode: PasteMode,
  hidden: Set<number>,
  transpose = false,
  destinationStyles: Sheet["styles"] = {},
  destination?: Sheet,
): PasteResult {
  checkSize(data.text);
  checkSize(data.html);
  const token = /data-pac-sheets="([a-z0-9]+)"/.exec(data.html)?.[1];
  const clip = internal && token === internal.id ? internal : null;
  if (!clip && (transpose || mode === "validation")) throw new Error(ui("请先在当前工作簿复制单元格"));
  const parsed = !clip && data.html ? parseHtmlTable(data.html) : null;
  const grid = parsed?.width ? parsed.values : clip ? [] : parseTsv(data.text);
  const srcH = clip ? clip.cells.length : parsed?.width ? parsed.height : grid.length;
  const srcW = clip ? clip.cells[0]?.length ?? 0 : parsed?.width || grid.reduce((w, row) => Math.max(w, row.length), 0);
  const h = transpose ? srcW : srcH;
  const w = transpose ? srcH : srcW;
  if (!h || !w) throw new Error(ui("没有可粘贴的可见单元格"));
  // 目标选区的可见行决定平铺次数，公式、格式、验证规则共用同一组实际行号。
  let selH = at.r1 - at.r0 + 1;
  if (hidden.size) for (let r = at.r0; r <= at.r1; r++) if (hidden.has(r)) selH--;
  if (!selH) throw new Error(ui("选区内没有可见行"));
  const selW = at.c1 - at.c0 + 1;
  const height = !clip?.cut && selH % h === 0 ? selH : h;
  const width = !clip?.cut && selW % w === 0 ? selW : w;
  if (at.r0 + height > MAX_ROWS || at.c0 + width > MAX_COLS) throw new Error(ui("粘贴内容超出工作表行列上限"));
  if (height * width > CLIP_LIMIT) throw new Error(ui("粘贴区域过大，请分批粘贴"));
  const rows: number[] = [];
  for (let r = at.r0; rows.length < height; r++) {
    if (r >= MAX_ROWS) throw new Error(ui("筛选后没有足够的可见行，请调整粘贴位置"));
    if (!hidden.has(r)) rows.push(r);
  }

  const cells: Record<string, Raw | null> = {};
  const styles: Record<string, Style | null> = {};
  const merges: Rect[] = [];
  const result: PasteResult = { cells, styles, rows: rows[height - 1] - at.r0 + 1, cols: width, internal: clip, merges };
  const rules = () => tileValidations(rows, at.c0, width, h,
    (x, y) => transpose ? clip!.rules[x % w][y] : clip!.rules[y][x % w], destination, mode === "validation");
  if (mode === "validation") return { ...result, rules: rules() };
  const budget = new EditBudget(ui("粘贴"));
  budget.check(height * width, mode === "all" ? 15 : 7);
  if (mode === "all" && clip?.rules.some((row) => row.some(Boolean))) result.rules = rules();
  for (let y = 0; y < height; y += h) {
    for (let x = 0; x < width; x += w) {
      if (mode === "all") for (const m of clip?.merges ?? parsed?.merges ?? []) {
        const c0 = x + (transpose ? m.r0 : m.c0);
        const c1 = x + (transpose ? m.r1 : m.c1);
        const a = y + (transpose ? m.c0 : m.r0);
        const b = y + (transpose ? m.c1 : m.r1);
        if (rows[b] - rows[a] !== b - a) throw new Error(ui("合并区域跨越筛选隐藏行，请调整粘贴位置"));
        merges.push({ c0, c1, r0: rows[a] - at.r0, r1: rows[b] - at.r0 });
      }
      for (let r = 0; r < h; r++) {
        const dr = rows[y + r];
        for (let c = 0; c < w; c++) {
          const dc = at.c0 + x + c;
          const ref = refName(dc, dr);
          const plain = destinationStyles[ref]?.nf === "@";
          if (clip) {
            const i = transpose ? c : r;
            const j = transpose ? r : c;
            if (mode !== "formats") {
              let raw = clip.cells[i][j] ?? null;
              const spill = clip.spills?.[(clip.sourceRows[i] - clip.src.r0) * srcW + j];
              const split = rows[y + h - 1] - rows[y] !== h - 1;
              const asValue = mode === "values" || (mode === "all" && (spill === PARTIAL_ARRAY || (spill === FULL_ARRAY && (transpose || split))));
              if (asValue) {
                if (spill && clip.cut && mode === "all") throw new Error(ui("移动数组时目标区域必须连续，且不能转置"));
                const value = clip.values[i][j] ?? null;
                const asText = mode === "values" ? plain : clip.styles[i][j]?.nf === "@";
                raw = asText && value != null ? String(value) : literalCell(value);
              } else if (isFormulaCell(raw, clip.styles[i][j])) {
                if (!clip.cut) raw = shiftFormula(raw, dr - clip.sourceRows[i], dc - clip.src.c0 - j);
              } else if (mode === "formulas" && !plain) {
                raw = literalCell(raw);
              }
              cells[ref] = raw;
            }
            if (mode === "all") styles[ref] = clip.cut ? clip.styles[i][j] ?? null : withoutReminder(clip.styles[i][j]);
            if (mode === "formats") styles[ref] = formatOnly(clip.styles[i][j], destinationStyles[ref]);
          } else {
            const field = grid[r]?.[c] ?? "";
            const asText = (plain && mode !== "formats") || (mode === "all" && parsed?.styles[r]?.[c]?.nf === "@");
            const { value, nf } = asText ? { value: field || null, nf: "@" } : parseInput(field);
            if (mode !== "formats") {
              cells[ref] = !asText && (mode === "values" || field.startsWith("'")) ? literalCell(value ?? null) : value ?? null;
            }
            if (mode === "all" || mode === "formats") {
              const st: Style = { ...parsed?.styles[r]?.[c] };
              if (nf) st.nf = nf;
              const link = mode === "all" && !asText && !field.startsWith("'") && inputLink(value);
              if (link) st.link = link;
              styles[ref] = mode === "formats" ? formatOnly(st, destinationStyles[ref]) : Object.keys(st).length ? st : null;
            }
          }
          budget.cell(ref, cells[ref], styles[ref]);
        }
      }
    }
  }
  return result;
}
