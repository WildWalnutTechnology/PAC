import { parseRef } from "./formula.js";

// 差异比较的是还原将写入的原始值（含公式），不把易变函数的显示结果误计为编辑。
const metadata = [
  ["工作表属性", ["name", "hidden", "color", "gridlines"]],
  ["行列布局", ["rows", "cols", "rowHeights", "colWidths", "hiddenRows", "hiddenCols", "groups", "frozen", "merges"]],
  ["筛选", ["filter", "filterViews"]],
  ["条件格式", ["condFormats"]],
  ["数据验证", ["validations"]],
  ["命名区域", ["namedRanges"]],
  ["图表", ["charts", "sparklines"]],
  ["浮动图片", ["images"]],
  ["透视表", ["pivot", "pivots"]],
  ["保护", ["protected", "protectSheet"]],
];

function equal(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => equal(x, b[i]));
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]));
}

export const MAX_CHANGE_LINKS = 10000;
export function changedStyles(a, b) {
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  return [...keys].filter((key) => !equal(a?.[key], b?.[key]));
}

function original(key, value) {
  return key.replace("{0}", () => value);
}

export function revisionDiff(current, historical, ui = original, separator = "、") {
  const indexes = (doc) => new Map(doc.sheets.map((s) => [s.id, s]));
  const now = indexes(current), then = indexes(historical);
  const areas = [];
  const cells = [];
  let count = 0;
  if (current.title !== historical.title) areas.push(ui("表格标题"));
  const retained = historical.sheets.filter((t) => now.has(t.id));
  if (current.sheets.filter((s) => then.has(s.id)).some((s, i) => retained[i]?.id !== s.id)) {
    areas.push(ui("工作表顺序"));
  }
  for (const id of new Set([...then.keys(), ...now.keys()])) {
    const a = now.get(id), b = then.get(id);
    if (!a) areas.push(ui("恢复工作表「{0}」", b.name));
    else if (!b) areas.push(ui("移除工作表「{0}」", a.name));
    else {
      const fields = metadata.filter(([, keys]) => keys.some((k) => !equal(a[k], b[k]))).map(([name]) => name);
      if (fields.length) areas.push(b.name + " · " + fields.map((field) => ui(field)).join(separator));
    }
    const inspect = (ref) => {
      const before = a?.cells[ref] ?? null, after = b?.cells[ref] ?? null;
      const content = before !== after;
      const style = !equal(a?.styles[ref], b?.styles[ref]);
      const note = !equal(a?.comments[ref], b?.comments[ref]);
      if (!content && !style && !note) return;
      count++;
      if (cells.length >= MAX_CHANGE_LINKS) return;
      const { col: c, row: r } = parseRef(ref);
      if (c < 0 || r < 0) return;
      const kind = [content && "内容", style && "格式或附件", note && "评论"].filter(Boolean).map((field) => ui(field)).join(separator);
      cells.push({ sheetId: id, ref, c, r, name: (b ?? a).name, kind, before, after, note,
        live: !!a && c < a.cols && r < a.rows, historical: !!b && c < b.cols && r < b.rows });
    };
    // 稀疏遍历。无需展开矩形范围，也无需把百万个现有地址再复制到 Set。
    const sources = [b?.cells, a?.cells, b?.styles, a?.styles, b?.comments, a?.comments].filter(Boolean);
    for (let i = 0; i < sources.length; i++) {
      refs: for (const ref of Object.keys(sources[i])) {
        for (let j = 0; j < i; j++) if (Object.hasOwn(sources[j], ref)) continue refs;
        inspect(ref);
      }
    }
  }
  const order = new Map([...new Set([...then.keys(), ...now.keys()])].map((id, i) => [id, i]));
  cells.sort((a, b) => order.get(a.sheetId) - order.get(b.sheetId) || a.r - b.r || a.c - b.c);
  const matches = new Map();
  const positions = new Map();
  for (const [index, change] of cells.entries()) {
    if (!matches.has(change.sheetId)) matches.set(change.sheetId, []);
    matches.get(change.sheetId).push(change);
    positions.set(change.sheetId + "!" + change.ref, index);
  }
  return { areas, count, cells, matches, positions };
}
