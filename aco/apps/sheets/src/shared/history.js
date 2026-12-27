// 历史项仅在本机使用。服务端仍接收普通操作，并用 expectedVersion 校验整个批次。
import { isFormulaCell, parseRange, parseRef, refName } from "./formula.js";
import { eachPresent } from "./rows.js";

const structural = new Set([
  "nameRange", "addSheet", "deleteSheet", "renameSheet", "moveSheet", "duplicateSheet",
  "insertRows", "deleteRows", "insertCols", "deleteCols", "insertCells", "deleteCells", "moveDimension", "restoreWorkbook",
]);

function same(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  for (const k of Object.keys(a)) if (!same(a[k], b[k])) return false;
  for (const k of Object.keys(b)) if (!Object.hasOwn(a, k) && b[k] !== undefined) return false;
  return true;
}

function isCellEdit(op) {
  return op.type === "setCells" || op.type === "setStyle" || op.type === "border" ||
    (op.type === "clear" && (op.what ?? "content") === "content");
}

function locks(s) {
  return [s.protectSheet ?? null, s.protected, s.pivot ?? null, s.pivots?.map((p) => p.out ?? p.at ?? "A1") ?? []];
}

// 修改源数据会让同页的透视表自动伸缩。仅当发生变化的结果区域触及本次编辑时，
// 才阻止稀疏单元格的重放。工作表保护、保护范围和结构操作仍要求完全相同。
function matchesLocks(sheet, saved, expected) {
  const current = locks(sheet);
  if (same(current, saved)) return true;
  if (!Array.isArray(saved) || !same(current.slice(0, 3), saved.slice(0, 3)) || !Array.isArray(saved[3])) return false;
  const edits = expected.filter((op) => op.sheet === sheet.id);
  if (!edits.length || !edits.every((op) => op.type === "setCells")) return false;
  const before = new Set(saved[3]), after = new Set(current[3]);
  const changed = [...before].filter((area) => !after.has(area)).concat([...after].filter((area) => !before.has(area)));
  if (changed.some((area) => typeof area !== "string")) return false;
  const bounds = changed.map(parseRange);
  for (const op of edits) {
    for (const map of [op.cells, op.styles]) {
      for (const ref of Object.keys(map ?? {})) {
        const { col, row } = parseRef(ref);
        if (bounds.some((b) => col >= b.c0 && col <= b.c1 && row >= b.r0 && row <= b.r1)) return false;
      }
    }
  }
  return true;
}

// 普通编辑只记发生变化的值和样式。写入前后各保留一份，撤销、重做和冲突重放共用。
function captureCells(before, after, ops, guardTouched) {
  const undo = { type: "setCells", sheet: before.id, cells: {}, styles: {}, replaceStyles: true };
  const redo = { ...undo, cells: {}, styles: {} };
  for (const field of ["cells", "styles"]) {
    const record = (ref) => {
      const a = before[field][ref];
      const b = after[field][ref];
      if (!guardTouched && same(a, b)) return;
      undo[field][ref] = a ?? null;
      redo[field][ref] = b ?? null;
      if (field === "cells" && before.styles[ref]?.remind && !same(before.styles[ref], after.styles[ref])) {
        undo.styles[ref] = before.styles[ref];
        redo.styles[ref] = after.styles[ref] ?? null;
      }
      // 改变等号文本的计算状态时连同原值一起保护。撤销格式不能激活别人后来写入的内容。
      if (field === "styles" && (isFormulaCell(before.cells[ref], a) !== isFormulaCell(after.cells[ref], b) ||
          !!a?.quotePrefix !== !!b?.quotePrefix)) {
        undo.cells[ref] = before.cells[ref] ?? null;
        redo.cells[ref] = after.cells[ref] ?? null;
      }
    };
    if (field === "styles" && ops.some((op) => op.type === "setStyle" || op.type === "border")) {
      for (const ref of Object.keys(before[field])) record(ref);
      for (const ref of Object.keys(after[field])) if (!Object.hasOwn(before[field], ref)) record(ref);
    } else {
      for (const op of ops) {
        if (op.type === "clear") {
          // 清空只会移除项，无需逐格扫描大范围或把无关区域加入冲突检查。
          for (const range of op.ranges ?? [op.range]) eachPresent(before[field], parseRange(range), record);
          continue;
        }
        for (const ref of Object.keys(op[field] ?? {})) {
          const { col, row } = parseRef(ref);
          const key = refName(col, row);
          record(key);
          if (field === "cells" && before.styles[key]?.quotePrefix && !same(before.styles[key], after.styles[key])) {
            undo.styles[key] = before.styles[key];
            redo.styles[key] = after.styles[key] ?? null;
            undo.cells[key] = before.cells[key] ?? null;
            redo.cells[key] = after.cells[key] ?? null;
          }
        }
      }
    }
  }
  return { undo, redo };
}

function isObjectEdit(op) {
  return op.type === "chart" || op.type === "image";
}

// 同批转换、剪切或删除多个图片时只回放目标对象。先移除新增项，再按原有层级从前往后插回。
function captureObjects(before, after, edits, undo, redo) {
  for (const type of ["chart", "image"]) {
    const keys = edits.filter((e) => e.type === type);
    if (!keys.length) continue;
    const field = type === "chart" ? "charts" : "images";
    const index = (s) => new Map(s[field].map((item, i) => [item.id, { item, index: i }]));
    const a = index(before), b = index(after);
    const ids = new Set(keys.map((e) => e.item?.id ?? e.id));
    if (ids.delete(undefined)) for (const id of b.keys()) if (!a.has(id)) ids.add(id);
    const changed = [...ids].filter((id) => !same(a.get(id)?.item, b.get(id)?.item));
    for (const [map, out] of [[a, undo], [b, redo]]) {
      const order = (id) => map.get(id)?.index ?? -1;
      for (const id of changed.sort((x, y) => order(x) - order(y))) {
        out.push(map.has(id) ? { type, sheet: before.id, action: "restore", ...map.get(id) }
          : { type, sheet: before.id, action: "remove", id });
      }
    }
  }
}

// 分组记录改变的尺寸。同一批次重复调整某列时，撤销一次应恢复到调整之前。
function captureResize(before, after, edits, undo, redo) {
  for (const axis of ["row", "col"]) {
    const field = axis === "row" ? "rowHeights" : "colWidths";
    const indices = new Set();
    for (const edit of edits) if (edit.axis === axis) for (const i of edit.indices) indices.add(i);
    for (const [sheet, out] of [[before, undo], [after, redo]]) {
      const groups = new Map();
      for (const i of indices) {
        if (before[field][i] === after[field][i]) continue;
        const size = sheet[field][i] ?? null;
        if (!groups.has(size)) groups.set(size, []);
        groups.get(size).push(i);
      }
      for (const [size, group] of groups) out.push({ type: "resize", sheet: sheet.id, axis, indices: group, size });
    }
  }
}

/** 生成独立的历史记录，避免工作表后续变动连带修改校验值。 */
export function captureHistory(before, after, ops, guardTouched = false) {
  const undo = [];
  const redo = [];
  const constraints = [];
  if (ops.some((op) => structural.has(op.type))) {
    undo.push({ type: "restoreWorkbook", sheets: before.sheets });
    redo.push({ type: "restoreWorkbook", sheets: after.sheets });
  } else {
    for (const sheet of before.sheets) {
      const edits = ops.filter((op) => op.sheet === sheet.id);
      if (!edits.length) continue;
      const next = after.sheets.find((s) => s.id === sheet.id);
      const ruleEdit = (op) => op.type === "condFormat" || op.type === "validation" || op.type === "restoreRules";
      if (edits.some(ruleEdit) && edits.every((op) => ruleEdit(op) || isCellEdit(op) || op.type === "grow")) {
        for (const field of ["condFormats", "validations"]) {
          if (same(sheet[field], next[field])) continue;
          undo.push({ type: "restoreRules", sheet: sheet.id, field, items: sheet[field] });
          redo.push({ type: "restoreRules", sheet: sheet.id, field, items: next[field] });
        }
        // 多选改成单选会同时改变少数单元格；撤销不应回滚协作者对其他数据的修改。
        if (edits.some(isCellEdit)) {
          const pair = captureCells(sheet, next, edits, guardTouched);
          if (Object.keys(pair.undo.cells).length || Object.keys(pair.undo.styles).length) {
            undo.push(pair.undo);
            redo.push(pair.redo);
          }
        }
        constraints.push({ id: sheet.id, locks: locks(next) });
      } else if (edits.every((op) => op.type === "comment")) {
        const capture = (s, cell) => ({ type: "comment", action: "restore", sheet: s.id, cell, thread: s.comments[cell] ?? null });
        for (const cell of new Set(edits.map((op) => op.cell.toUpperCase().replaceAll("$", "")))) {
          if (same(sheet.comments[cell], next.comments[cell])) continue;
          undo.push(capture(sheet, cell));
          redo.push(capture(next, cell));
        }
      } else if (edits.some((op) => isObjectEdit(op) || op.type === "resize") &&
          edits.every((op) => isObjectEdit(op) || op.type === "resize" || isCellEdit(op))) {
        captureObjects(sheet, next, edits, undo, redo);
        captureResize(sheet, next, edits.filter((op) => op.type === "resize"), undo, redo);
        if (edits.some(isCellEdit)) {
          const pair = captureCells(sheet, next, edits, guardTouched);
          if (Object.keys(pair.undo.cells).length || Object.keys(pair.undo.styles).length) {
            undo.push(pair.undo);
            redo.push(pair.redo);
          }
        }
        constraints.push({ id: sheet.id, locks: locks(next) });
      } else if (edits.every((op) => op.type === "filterView")) {
        // 仅保存本视图，允许撤销时保留协作者对其他视图或单元格的调整。
        const capture = (s, id) => {
          const index = s.filterViews.findIndex((v) => v.id === id);
          return { type: "filterView", action: "restore", sheet: s.id, id, index, view: s.filterViews[index] ?? null };
        };
        for (const id of new Set([...sheet.filterViews, ...next.filterViews].map((v) => v.id))) {
          const a = capture(sheet, id), b = capture(next, id);
          if (same(a.view, b.view)) continue;
          undo.push(a);
          redo.push(b);
        }
        constraints.push({ id: sheet.id, locks: locks(next) });
      } else if (edits.every((op) => op.type === "freeze" || op.type === "filter" || op.type === "filterCriteria")) {
        if (!same(sheet.frozen, next.frozen)) {
          undo.push({ type: "freeze", sheet: sheet.id, ...sheet.frozen });
          redo.push({ type: "freeze", sheet: sheet.id, ...next.frozen });
        }
        if (!same(sheet.filter, next.filter)) {
          undo.push({ type: "filter", sheet: sheet.id, filter: sheet.filter });
          redo.push({ type: "filter", sheet: sheet.id, filter: next.filter });
        }
        constraints.push({ id: sheet.id, locks: locks(next) });
      } else if (edits.some(isCellEdit) && edits.every((op) => isCellEdit(op) || op.type === "grow")) {
        // 剪切可能覆盖原来就为空的格子。重放前连这些格子也要确认没有新写入。
        const pair = captureCells(sheet, next, edits, guardTouched);
        if (!Object.keys(pair.undo.cells).length && !Object.keys(pair.undo.styles).length) continue;
        undo.push(pair.undo);
        redo.push(pair.redo);
        constraints.push({ id: sheet.id, locks: locks(next) });
      } else {
        undo.push({ type: "restoreSheet", data: sheet });
        redo.push({ type: "restoreSheet", data: next });
      }
    }
  }
  if (ops.some((op) => op.type === "title")) {
    undo.push({ type: "title", title: before.title });
    redo.push({ type: "title", title: after.title });
  }
  if (ops.some((op) => op.type === "star")) {
    undo.push({ type: "star", starred: !!before.starred });
    redo.push({ type: "star", starred: !!after.starred });
  }
  if (ops.some((op) => op.type === "settings")) {
    undo.push({ type: "settings", settings: before.settings ?? {} });
    redo.push({ type: "settings", settings: after.settings ?? {} });
  }
  const change = { undo, redo, constraints };
  return typeof structuredClone === "function" ? structuredClone(change) : JSON.parse(JSON.stringify(change));
}

/** 有协作者改过同一位置或权限时，整个动作失效，不用过期快照覆盖当前工作簿。 */
export function matchesHistory(doc, expected, constraints) {
  for (const { id, locks: saved } of constraints) {
    const sheet = doc.sheets.find((s) => s.id === id);
    if (!sheet || !matchesLocks(sheet, saved, expected)) return false;
  }
  return expected.every((op) => {
    if (op.type === "restoreWorkbook") return same(doc.sheets, op.sheets);
    if (op.type === "title") return doc.title === op.title;
    if (op.type === "star") return !!doc.starred === op.starred;
    if (op.type === "settings") return same(doc.settings ?? {}, op.settings);
    const sheet = doc.sheets.find((s) => s.id === (op.sheet ?? op.data?.id));
    if (!sheet) return false;
    if (op.type === "freeze") return sheet.frozen.rows === op.rows && sheet.frozen.cols === op.cols;
    if (op.type === "filter") return same(sheet.filter, op.filter);
    if (op.type === "comment") return op.action === "restore" && same(sheet.comments[op.cell] ?? null, op.thread);
    if (op.type === "chart" || op.type === "image") {
      const items = op.type === "chart" ? sheet.charts : sheet.images;
      return same(items.find((v) => v.id === (op.item?.id ?? op.id)), op.item);
    }
    if (op.type === "filterView") return same(sheet.filterViews.find((v) => v.id === op.id) ?? null, op.view);
    if (op.type === "restoreRules") return ["condFormats", "validations"].includes(op.field) && same(sheet[op.field], op.items);
    if (op.type === "resize") {
      const sizes = op.axis === "row" ? sheet.rowHeights : sheet.colWidths;
      return op.indices.every((i) => (sizes[i] ?? null) === op.size);
    }
    if (op.type === "restoreSheet") return same(sheet, op.data);
    if (op.type !== "setCells") return false;
    return ["cells", "styles"].every((field) =>
      Object.keys(op[field]).every((ref) => same(sheet[field][ref] ?? null, op[field][ref])),
    );
  });
}
