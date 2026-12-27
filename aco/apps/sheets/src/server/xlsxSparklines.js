// 使用 Office 2010 的工作表扩展；不从工作表外取数，也不执行来源公式。
import { parseRef } from "../shared/formula.js";
import { uid } from "../shared/model.js";
import { sparklineItem, sparklineOptions } from "../shared/sparklines.js";
import { escapeXml } from "./chartXml.js";
import { argb, hexOf } from "./xlsxFormatting.js";
import { scan } from "./xlsxArchive.js";

const extId = "{05C60535-1F16-4FD2-B633-F4F36F0B64E0}";
const x14 = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main";
const xm = "http://schemas.microsoft.com/office/excel/2006/main";
const on = (v) => v === "1" || v === "true";
const markerNames = [
  ["negative", "Negative"], ["all", "Markers"], ["first", "First"], ["last", "Last"], ["high", "High"], ["low", "Low"],
];

function groupXml(options, lines, sheetName) {
  const o = options;
  const a = { displayEmptyCellsAs: o.blanks ?? "span" };
  if (o.type !== "line") a.type = o.type === "winloss" ? "stacked" : "column";
  if (o.weight != null || o.type === "line") a.lineWeight = o.weight ?? 1.125;
  if (o.showHidden !== false) a.displayHidden = 1;
  if (o.reverse) a.rightToLeft = 1;
  if (o.axis) a.displayXAxis = 1;
  for (const [key, which] of [["min", "Min"], ["max", "Max"]]) {
    if (o[key] === "group") a[key + "AxisType"] = "group";
    if (Number.isFinite(o[key])) {
      a[key + "AxisType"] = "custom";
      a["manual" + which] = o[key];
    }
  }
  const colors = { Series: o.color, Negative: o.markers.negative ?? "#d83931", Axis: o.axisColor ?? "#888888" };
  for (const [key, name] of markerNames) {
    const value = o.markers[key] ?? (key === "negative" && o.type === "winloss" ? colors.Negative : null);
    if (!value) continue;
    a[key === "all" ? "markers" : key] = 1;
    colors[name] = value;
  }
  const prefix = escapeXml("'" + sheetName.replaceAll("'", "''") + "'!");
  return "<x14:sparklineGroup" + Object.entries(a).map(([k, v]) => " " + k + '="' + v + '"').join("") + ">" +
    Object.entries(colors).map(([k, v]) => "<x14:color" + k + ' rgb="' + argb(v) + '"/>').join("") +
    "<x14:sparklines>" + lines.map(({ cell, range }) =>
      "<x14:sparkline><xm:f>" + prefix + range + "</xm:f><xm:sqref>" + cell + "</xm:sqref></x14:sparkline>",
    ).join("") + "</x14:sparklines></x14:sparklineGroup>";
}

export function writeSparklines(xml, items, sheetName) {
  const groups = new Map();
  for (const sp of items) {
    try {
      const line = sparklineItem(sp, sp.group, sp.id);
      const options = sparklineOptions(line);
      const key = JSON.stringify([line.group, options]);
      if (!groups.has(key)) groups.set(key, { options, lines: [] });
      groups.get(key).lines.push(line);
    } catch { /* 旧版保存的不合法引用不能作为 XML 输出 */ }
  }
  if (!groups.size) return xml;
  const ext = '<ext xmlns:x14="' + x14 + '" uri="' + extId + '"><x14:sparklineGroups xmlns:xm="' + xm + '">' +
    [...groups.values()].map(({ options, lines }) => groupXml(options, lines, sheetName)).join("") +
    "</x14:sparklineGroups></ext>";
  // 只处理 ExcelJS 刚生成的工作表末尾，不能改写条件格式自身的 extLst。
  const end = "</extLst></worksheet>";
  return xml.endsWith(end) ? xml.slice(0, -end.length) + ext + end :
    xml.replace(/<\/worksheet>$/, () => "<extLst>" + ext + "</extLst></worksheet>");
}

const slots = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
export async function sparkTheme(zip) {
  const theme = [];
  let active = false, slot = -1;
  await scan(zip.file("xl/theme/theme1.xml"), (tag, a) => {
    if (tag === "clrScheme") active = true;
    if (!active) return;
    if (slots.includes(tag)) slot = slots.indexOf(tag);
    const rgb = tag === "srgbClr" ? a.val : tag === "sysClr" ? a.lastClr : "";
    if (slot >= 0 && /^[0-9a-f]{6}$/i.test(rgb)) theme[slot] = "#" + rgb.toLowerCase();
  }, (tag) => {
    if (tag === "clrScheme") active = false;
    if (tag === slots[slot]) slot = -1;
  });
  return theme;
}

function readColor(a, theme) {
  const color = a.rgb ? hexOf({ argb: a.rgb }) : theme[Number(a.theme)] ?? hexOf({ theme: Number(a.theme) });
  if (!color) return;
  const tint = Number(a.tint);
  if (!tint || Math.abs(tint) > 1) return color;
  const rgb = color.slice(1).match(/../g).map((v) => parseInt(v, 16) / 255);
  const lightness = (Math.max(...rgb) + Math.min(...rgb)) / 2;
  const target = tint < 0 ? lightness * (1 + tint) : lightness + (1 - lightness) * tint;
  const factor = Math.min(target, 1 - target) / (Math.min(lightness, 1 - lightness) || 1);
  return "#" + rgb.map((v) => Math.max(0, Math.min(255, Math.round((target + (v - lightness) * factor) * 255))).toString(16).padStart(2, "0")).join("");
}

function groupOptions(a, colors) {
  const type = !a.type || a.type === "line" ? "line" : a.type === "column" ? "column" : a.type === "stacked" ? "winloss" : null;
  const markers = {};
  for (const [key, name] of markerNames) {
    if (on(a[key === "all" ? "markers" : key])) markers[key] = colors[name] ?? (key === "negative" ? "#d83931" : "#de7802");
  }
  const extent = (key, which) => {
    const mode = a[key + "AxisType"];
    if (mode === "custom") return Number(a["manual" + which]);
    return mode === "group" ? "group" : "auto";
  };
  return sparklineOptions({
    type, markers, color: colors.Series ?? "#3370ff", weight: Number(a.lineWeight ?? 0.75),
    min: extent("min", "Min"), max: extent("max", "Max"), blanks: a.displayEmptyCellsAs ?? "zero",
    axis: on(a.displayXAxis), axisColor: colors.Axis ?? "#888888", reverse: on(a.rightToLeft), showHidden: on(a.displayHidden),
  });
}

function localRange(text, sheet) {
  const ref = text.trim().replace(/^=/, "");
  const at = ref.lastIndexOf("!");
  if (at < 0) return ref;
  const prefix = ref.slice(0, at);
  const name = prefix.startsWith("'") && prefix.endsWith("'") ? prefix.slice(1, -1).replaceAll("''", "'") : prefix;
  if (name.toLowerCase() !== sheet.toLowerCase()) return null;
  return ref.slice(at + 1);
}

export function sparkReader(sheet, theme) {
  const lines = [], cells = new Set();
  let active = false, attrs, group, colors, options, line, field;
  return {
    open(tag, a) {
      if (tag === "sparklineGroups") active = true;
      if (!active) return;
      if (tag === "sparklineGroup") {
        group = uid("g");
        attrs = a;
        colors = {};
        options = null;
      } else if (attrs && tag.startsWith("color")) {
        colors[tag.slice(5)] = readColor(a, theme);
      } else if (attrs && tag === "sparklines") {
        try { options = groupOptions(attrs, colors); } catch { options = null; }
      } else if (options && tag === "sparkline") {
        line = { f: "", sqref: "" };
      } else if (line && (tag === "f" || tag === "sqref")) field = tag;
    },
    text(value) {
      if (field && line && line[field].length <= 512) line[field] += value.slice(0, 513);
    },
    close(tag) {
      if (!active) return;
      if (tag === field) field = null;
      if (tag === "sparkline" && line) {
        try {
          const range = line.f.length <= 512 && localRange(line.f, sheet);
          const item = sparklineItem({ ...options, range, cell: line.sqref }, group, uid("sp"));
          if (!cells.has(item.cell)) {
            cells.add(item.cell);
            lines.push(item);
          }
        } catch { /* 忽略跨表、已删除或越界的来源 */ }
        line = null;
      }
      if (tag === "sparklineGroup") attrs = options = line = null;
      if (tag === "sparklineGroups") active = false;
    },
    lines,
  };
}

export function restoreSparklines(sheet, lines) {
  if (!lines?.length) return;
  sheet.sparklines = lines;
  for (const item of lines) {
    const { col, row } = parseRef(item.cell);
    sheet.cols = Math.max(sheet.cols, col + 1);
    sheet.rows = Math.max(sheet.rows, row + 1);
  }
}
