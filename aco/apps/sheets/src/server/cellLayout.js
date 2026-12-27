// 坐标索引与单元格记录写入同一条日志流。插入十万行只需一条指令。
// 读取时从当前位置往回找，碰到新行、新列或新表就停止，避免把已删除内容归到别的记录下。
import { createHash } from "node:crypto";
import { dimensionMove } from "../shared/dimensions.js";
import { parseRef, refName } from "../shared/formula.js";
import { MAX_COLS, MAX_ROWS } from "../shared/gridLimits.js";
import { sheetById } from "../shared/model.js";

const changes = new Set(["insertRows", "deleteRows", "insertCols", "deleteCols", "moveDimension", "deleteSheet", "insertCells"]);

// 先解析当前表名，再执行操作。同一批次内可能改名、插入多次或按同名新表操作。
export function trackLayout(map, doc, op, seq) {
  if (!changes.has(op?.type)) return;
  const sheet = sheetById(doc, op.sheet);
  const id = sheet.id;
  if (!map.has(id)) map.set(id, []);
  const steps = map.get(id);
  // 插入部分单元格也会增大工作表。撤销时只比较内容，不把它误判为整行列的结构变化。
  if (op.type === "insertCells") {
    steps.push({ seq, identity: true });
    return;
  }
  if (op.type === "deleteSheet") {
    steps.push({ seq, reset: true });
    return;
  }
  if (op.type === "moveDimension") {
    const { axis, from, count, to } = op;
    if (to < from || to > from + count) steps.push({ seq, axis, from, count, to });
    return;
  }
  const axis = op.type.endsWith("Rows") ? "row" : "col";
  const delta = Math.abs(op.count ?? 1) * (op.type.startsWith("delete") ? -1 : 1);
  steps.push({ seq, axis, index: op.index, delta });
}

function reverse(step) {
  if (step.identity) return { identity: true };
  if (step.reset) return { reset: true, recovered: true };
  const { axis, from, count, to, index, delta } = step;
  if (delta) return { axis, index, delta: -delta, recovered: delta < 0 };
  return { axis, count, from: to < from ? to : to - count, to: to < from ? from + count : from };
}

export function mapRef(ref, steps, backwards, seq = -1) {
  if (!steps?.length) return { ref };
  const p = parseRef(ref);
  for (let j = 0; j < steps.length; j++) {
    const original = steps[backwards ? steps.length - j - 1 : j];
    if (original.identity) continue;
    if (seq >= 0 && (original.seq ?? -1) <= seq) continue;
    if (original.reset) return { recovered: original.recovered };
    const step = backwards ? reverse(original) : original;
    const { axis, index, delta } = step;
    const limit = axis === "row" ? MAX_ROWS : MAX_COLS;
    const value = p[axis];
    if (delta) {
      if (value < index) continue;
      if (value < index - delta) return { recovered: original.recovered };
      p[axis] += delta;
    } else {
      p[axis] = dimensionMove(step, limit)?.index(value) ?? value;
    }
    if (p[axis] >= limit) return {};
  }
  return { ref: refName(p.col, p.row) };
}

// 撤销/重做使用整簿快照。只接受与服务端真实记录的前后内容相符的逆向移动。
// 不使用客户端提供的历史标记，也不在日志里重复保存整张表。
function fingerprint(sheet) {
  if (!sheet) return "-";
  const hash = createHash("sha256").update(JSON.stringify([sheet.rows, sheet.cols]));
  for (const ref of Object.keys(sheet.cells).sort()) hash.update(JSON.stringify([ref, sheet.cells[ref]]));
  return hash.digest("base64url");
}

export function layoutRecords(before, after, moves, ops, lines) {
  const prev = new Map(before.sheets.map((s) => [s.id, s]));
  const next = new Map(after.sheets.map((s) => [s.id, s]));
  const restoring = ops.some((op) => op.type === "restoreWorkbook");
  const records = new Map();
  for (const id of new Set([...prev.keys(), ...next.keys()])) {
    const a = prev.get(id), b = next.get(id);
    let steps = moves.get(id);
    if (!steps?.length && !restoring && a && b) continue;
    const x = fingerprint(a), y = fingerprint(b);
    if (!steps?.length && restoring) {
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].startsWith('{"kind":"structure"')) continue;
        let e;
        try { e = JSON.parse(lines[i]); } catch { continue; }
        if (e.sheet !== id) continue;
        if (e.x === y && e.y === x) {
          steps = e.steps.slice().reverse().map(reverse);
          break;
        }
      }
    }
    if (!steps?.length) {
      if (!a || !b || (restoring && (a.rows !== b.rows || a.cols !== b.cols))) {
        // 旧客户端/被截短的日志没有足够信息定位，不猜测哪行曾被删除。
        steps = [{ reset: true, recovered: restoring && !!b }];
      } else continue;
    }
    records.set(id, { kind: "structure", sheet: id, steps, x, y });
  }
  return records;
}
