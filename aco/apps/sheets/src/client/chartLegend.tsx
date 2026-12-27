import { ui } from "./i18n";
// 按同一组逻辑像素摆放 SVG 图例，缩放、打印和导出图片时无需再测量 DOM。
type Item = { name: string; color: string };

export function textWidth(text: string, size: number) {
  let result = 0;
  for (const c of text) result += c.charCodeAt(0) > 255 ? size : size * (/[MW@%]/.test(c) ? 0.84 : 0.56);
  return result;
}

export function fitText(text: string, max: number, size: number) {
  if (textWidth(text, size) <= max) return text;
  let value = "", width = size;
  for (const c of text) {
    width += textWidth(c, size);
    if (width > max) break;
    value += c;
  }
  return value + "…";
}

export function chartLegend(items: Item[], position: string, width: number, height: number, top: number, color: string, size: number) {
  const right = position === "right";
  const room = right ? Math.min(124, width * 0.32) : width - 32;
  const step = size + 8;
  const capacity = right ? Math.floor((height - top - 8) / step) : height < 240 ? 1 : 2;
  if (position === "none" || !items.length || capacity < 1 || height - top < step + 40 || room < 54) {
    return { legendH: 0, legendW: 0, legendNode: null };
  }
  const rows: { width: number; cells: (Item & { label: string; x: number })[] }[] = [{ width: 0, cells: [] }];
  for (const [index, item] of items.entries()) {
    let row = rows[rows.length - 1];
    const label = fitText(item.name, Math.min(room - 28, 120), size);
    const w = textWidth(label, size) + 24;
    if (row.cells.length && (right || row.width + w + 16 > room)) {
      if (rows.length === capacity) {
        const last = row.cells.at(-1)!;
        last.label = "+" + (items.length - index + 1);
        last.name = ui("另有 {0} 项", (items.length - index + 1));
        last.color = "transparent";
        break;
      }
      row = { width: 0, cells: [] };
      rows.push(row);
    }
    if (row.width) row.width += 16;
    row.cells.push({ ...item, label, x: row.width });
    row.width += w;
  }
  const legendH = right ? 0 : rows.length * step + 8;
  const legendW = right ? Math.max(...rows.map((row) => row.width)) + 12 : 0;
  const y = (position === "bottom" ? height - legendH : top) + step / 2 + 2;
  const legendNode = <g className="chart-legend" fontSize={size} fill={color}>
    {rows.map((row, i) => <g key={i} transform={`translate(${right ? width - legendW : (width - row.width) / 2}, ${y + i * step})`}>
      {row.cells.map((cell, j) => <g key={j} transform={`translate(${cell.x},0)`} className="legend-item">
        <title>{cell.name}</title>
        <rect x={0} y={-4} width={15} height={8} rx={1} fill={cell.color} />
        <text x={21} y={0} dominantBaseline="central">{cell.label}</text>
      </g>)}
    </g>)}
  </g>;
  return { legendH, legendW, legendNode };
}
