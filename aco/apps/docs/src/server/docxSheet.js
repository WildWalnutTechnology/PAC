// Word 导出：文档内电子表格导出成真正的 Word 表格（公式换成计算值），
// 行内的表格数据引用（sheetRef）换成被引用单元格的计算值。

import { Paragraph, TextRun, Table, TableRow, TableCell, WidthType, ShadingType, AlignmentType } from "docx";
import { computeGrid, createEvaluator, collectSheets, sheetRefText, colName } from "../shared/sheet.js";

const HEX = (v) => (typeof v === "string" && /^#?[0-9a-fA-F]{6}$/.test(v) ? v.replace("#", "") : undefined);
const ALIGN = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT };

export function sheetToDocx(node) {
  const a = node.attrs ?? {};
  const out = [];
  if (a.title) out.push(new Paragraph({ children: [new TextRun({ text: a.title, bold: true })] }));
  const grid = computeGrid(a);
  const ev = createEvaluator(a);
  const styles = a.styles && typeof a.styles === "object" ? a.styles : {};
  const widths = a.colWidths && typeof a.colWidths === "object" ? a.colWidths : {};
  const rows = grid.map(
    (row, r) =>
      new TableRow({
        tableHeader: r === 0 && !!a.freeze,
        children: row.map((text, c) => {
          const st = styles[`${colName(c)}${r + 1}`] ?? {};
          const header = r === 0 && !!a.freeze;
          const isNum = typeof ev.value(r, c) === "number";
          const fill = HEX(st.bg) ?? (header ? "F2F3F5" : undefined);
          return new TableCell({
            width: { size: Math.round((Number(widths[colName(c)]) || 100) * 15), type: WidthType.DXA },
            shading: fill ? { type: ShadingType.CLEAR, fill } : undefined,
            children: [
              new Paragraph({
                alignment: ALIGN[st.align] ?? (isNum ? AlignmentType.RIGHT : undefined),
                children: [new TextRun({ text, bold: !!st.b || header })],
              }),
            ],
          });
        }),
      }),
  );
  out.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
  out.push(new Paragraph({ children: [] }));
  return out;
}

// 把 JSON 文档里的 sheetRef 换成带颜色的文字节点（值取自同一文档里的 sheetBlock）。
export function resolveSheetRefs(docJson) {
  const sheets = collectSheets(docJson);
  const walk = (n) => {
    if (!n || typeof n !== "object") return n;
    if (n.type === "sheetRef") {
      const a = n.attrs ?? {};
      const text = sheetRefText(sheets.get(a.docBlockId), a.ref) || " ";
      return { type: "text", text, marks: [{ type: "textStyle", attrs: { color: "#1456F0" } }] };
    }
    if (!Array.isArray(n.content)) return n;
    return { ...n, content: n.content.map(walk) };
  };
  return walk(docJson);
}
