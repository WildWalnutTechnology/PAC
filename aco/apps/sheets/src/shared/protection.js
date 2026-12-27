// 客户端预检与写锁内的校验共用一套规则。操作由调用方指定，不能信任操作内自报的身份。
import { parseRange, parseRef } from "./formula.js";
import { intersects as overlap, parseSelectionAddress } from "./addresses.js";
import { isCreator } from "./permissions.js";
import { movedBounds } from "./rows.js";
import { dimensionMove } from "./dimensions.js";

function sameUser(a, b) {
  return !!a?.id && a.kind === b?.kind && a.id === b?.id;
}

export function canEditProtection(doc, visitor, p) {
  if (!p || isCreator(doc, visitor)) return true;
  if (p.ownerIdentity?.id ? sameUser(p.ownerIdentity, visitor) : !p.owner || p.owner === (visitor?.label ?? "我")) return true;
  if (!visitor) return false;
  // 已知身份即使改名也能编辑。同名用户不能继承其权限。旧表或手填的名字仍按名称兼容。
  const accounts = p.editorAccounts ?? [];
  if (accounts.some((v) => sameUser(v, visitor))) return true;
  return !!p.editors?.includes(visitor.label) && !accounts.some((v) => v.label === visitor.label);
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const touches = (range, b) => String(range).split(/[,，]/).some((r) => overlap(parseRange(r.trim()), b));

function deny(s, p) {
  const where = "「" + s.name + "」" + (p.range ?? "工作表");
  const note = p.note ? "（" + p.note + "）" : "";
  throw Object.assign(new Error(where + " 已被保护" + note + "，请联系设置人或表格创建者"), { status: 403, code: "forbidden" });
}

// 局部名称的作用域和数据可能分属不同的表。按作用域对比，允许用户调整不相关的内容或表序。
function checkScopeRestore(doc, before, after, visitor) {
  const locked = doc.sheets.filter((s) => !canEditProtection(doc, visitor, s.protectSheet));
  if (!locked.length) return;
  const collect = (sheets) => {
    const groups = new Map();
    for (const s of sheets) for (const { scope, name, range, hidden } of s.namedRanges ?? []) {
      if (!scope) continue;
      if (!groups.has(scope)) groups.set(scope, []);
      groups.get(scope).push(JSON.stringify([s.id, name, range, !!hidden]));
    }
    return groups;
  };
  const old = collect(before), next = collect(after);
  for (const s of locked) {
    if (!same(old.get(s.id)?.sort(), next.get(s.id)?.sort())) deny(s, s.protectSheet);
  }
}

// 恢复旧版本或撤销时，允许恢复保护区之外的编辑，但不能借此删除保护或覆盖保护区。
function checkRestore(doc, sheet, next, visitor) {
  if (!canEditProtection(doc, visitor, sheet.protectSheet) && !same(sheet, next)) deny(sheet, sheet.protectSheet);
  for (const p of sheet.protected ?? []) {
    if (canEditProtection(doc, visitor, p)) continue;
    if (!next || !same(p, next.protected?.find((v) => v.id === p.id))) deny(sheet, p);
    const b = parseRange(p.range);
    const names = (s) => (s.namedRanges ?? []).filter((entry) => {
      const area = parseSelectionAddress(entry.range, s);
      return area && overlap(area, b);
    });
    if (!same(names(sheet), names(next))) deny(sheet, p);
    const sparklines = (s) => (s.sparklines ?? []).filter((v) => touches(v.cell, b));
    if (!same(sparklines(sheet), sparklines(next))) deny(sheet, p);
    for (const key of ["cells", "styles"]) {
      const a = sheet[key] ?? {}, z = next[key] ?? {};
      for (const ref of new Set([...Object.keys(a), ...Object.keys(z)])) {
        if (!same(a[ref], z[ref]) && touches(ref, b)) deny(sheet, p);
      }
    }
    for (const field of ["validations", "condFormats", "merges"]) {
      const protectedItems = (s) => (s[field] ?? []).filter((v) => touches(v.range ?? v, b));
      if (!same(protectedItems(sheet), protectedItems(next))) deny(sheet, p);
    }
  }
}

function touchesLock(s, op, p, b) {
  const hits = (range) => touches(range, b);
  switch (op.type) {
    case "sparkline":
      return (s.sparklines ?? []).some((sp) => (op.group ? sp.group === op.group : sp.id === op.id) && hits(sp.cell)) ||
        (op.action === "set" && Array.isArray(op.items) && op.items.some((sp) => hits(sp.cell)));
    case "setCells":
      for (const map of [op.cells, op.styles]) {
        for (const ref of Object.keys(map ?? {})) {
          const { col, row } = parseRef(ref);
          if (b.c0 <= col && col <= b.c1 && b.r0 <= row && row <= b.r1) return true;
        }
      }
      return false;
    case "setStyle":
    case "validation":
      return (op.ranges ?? [op.range]).some(hits);
    case "clear":
    case "merge":
    case "unmerge": {
      const areas = op.type === "merge" ? [op.range] : op.ranges ?? [op.range];
      if (areas.some(hits)) return true;
      if (op.type === "clear" && !["format", "all"].includes(op.what)) return false;
      return s.merges.some((m) => hits(m) && areas.some((r) => touches(r, parseRange(m))));
    }
    case "border": {
      const a = parseRange(op.range);
      if (op.mode !== "none") return overlap(a, b);
      // 清除边框也会擦除相邻格子共享的那条边。
      return overlap({ ...a, c0: a.c0 - 1, c1: a.c1 + 1 }, b) || overlap({ ...a, r0: a.r0 - 1, r1: a.r1 + 1 }, b);
    }
    case "sort":
    case "dedupe":
      return hits(op.range);
    case "moveDimension": {
      const move = dimensionMove(op, op.axis === "row" ? s.rows : s.cols);
      return move && move.first <= b[move.hi] && b[move.lo] <= move.last;
    }
    case "insertRows":
    case "deleteRows":
      return op.index <= b.r1;
    case "insertCols":
    case "deleteCols":
      return op.index <= b.c1;
    case "insertCells":
    case "deleteCells": {
      const a = parseRange(op.range);
      return overlap(op.shift === "up" || op.shift === "down" ? { ...a, r1: Infinity } : { ...a, c1: Infinity }, b);
    }
    case "moveRange": {
      const a = parseRange(op.from);
      return (op.copy !== true && overlap(a, b)) || overlap(movedBounds(a, op.toCol, op.toRow), b);
    }
    case "condFormat":
      if (op.action === "clear") return hits(op.range);
      return s.condFormats.some((x) => x.id === (op.format?.id ?? op.id) && hits(x.range)) ||
        !!op.format && hits(op.format.range);
    case "restoreRules": {
      if (!["validations", "condFormats"].includes(op.field)) return true;
      const affected = (items) => items.filter((v) => hits(v.range));
      return !same(affected(s[op.field]), affected(op.items));
    }
    case "pivot": {
      const old = s.pivots?.find((v) => v.id === op.id);
      return !op.id || !!old?.out && hits(old.out);
    }
    case "protect":
      if (op.action === "sheet") return !op.off;
      if (op.action === "remove") return op.id === p.id;
      if (op.action === "update") return op.id === p.id || !!op.patch?.range && hits(op.patch.range);
      return hits(op.range);
    case "deleteSheet":
      return true;
    default:
      return false;
  }
}

// 生成区不能接受会在下一次刷新时无声丢失的输入。结构操作另有整体平移与拆分校验。
const resultEdits = new Set(["setCells", "setStyle", "clear", "merge", "sort", "dedupe", "moveRange", "sparkline"]);
// 图片和附件存放在样式中，却会遮住生成值。保留纯格式修改和移除遗留媒体的能力。
const addsMedia = (patch) => !!(patch?.img || patch?.files?.length);
export function editsPivotResult(sheet, op) {
  if (!sheet.pivot && !sheet.pivots?.length) return false;
  if (op.type === "filter") return !!sheet.pivot && !!op.filter;
  if (op.type === "sparkline" && op.action === "remove") return false;
  if (!resultEdits.has(op.type)) return false;
  if (op.type === "setStyle" && !addsMedia(op.patch)) return false;
  if (op.type === "setCells") {
    const media = Object.entries(op.styles ?? {}).filter(([, patch]) => addsMedia(patch));
    if (!Object.keys(op.cells ?? {}).length && !media.length) return false;
    op = { type: "setCells", cells: op.cells, styles: Object.fromEntries(media) };
  }
  if (op.type === "clear" && op.what === "format") return false;
  return !!sheet.pivot || sheet.pivots.some((p) => touchesLock(sheet, op, p, parseRange(p.out ?? p.at ?? "A1")));
}

export function checkProtection(doc, sheet, op, visitor) {
  if (isCreator(doc, visitor) || op.type === "comment") return;
  if (op.type === "restoreSheet") {
    const prior = doc.sheets.find((s) => s.id === op.data?.id);
    checkScopeRestore(doc, prior ? [prior] : [], [op.data], visitor);
    if (prior) checkRestore(doc, prior, op.data, visitor);
    return;
  }
  if (op.type === "restoreWorkbook") {
    checkScopeRestore(doc, doc.sheets, op.sheets, visitor);
    for (const s of doc.sheets) checkRestore(doc, s, op.sheets.find((v) => v.id === s.id), visitor);
    return;
  }
  if (!sheet) return;
  if (!canEditProtection(doc, visitor, sheet.protectSheet)) deny(sheet, sheet.protectSheet);
  for (const p of sheet.protected ?? []) {
    if (!canEditProtection(doc, visitor, p) && touchesLock(sheet, op, p, parseRange(p.range))) deny(sheet, p);
  }
}
