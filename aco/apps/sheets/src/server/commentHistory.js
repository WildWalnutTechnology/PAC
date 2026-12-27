// 结构撤销会从客户端发来整张工作表。只能移动评论，或撤销本账号真实提交过的评论集合变更。
// 服务端自己的历史版本来自数据卷，不使用这里的撤销校验记录。
import { createHash } from "node:crypto";
import { parseRef } from "../shared/formula.js";
import { MAX_COLS, MAX_ROWS } from "../shared/gridLimits.js";

const destructive = new Set(["deleteSheet", "duplicateSheet", "deleteRows", "deleteCols", "deleteCells",
  "insertCells", "moveRange", "clear", "dedupe", "sort"]);

function signature(sheet) {
  const contents = [];
  for (const thread of Object.values(sheet?.comments ?? {})) contents.push(JSON.stringify(thread));
  if (!contents.length) return "";
  const hash = createHash("sha256");
  for (const content of contents.sort()) hash.update(content).update("\n");
  return hash.digest("base64url");
}

function changes(doc, visitor, before, after) {
  const prev = new Map(before.map((s) => [s.id, s]));
  const next = new Map(after.map((s) => [s.id, s]));
  const keys = [];
  for (const id of new Set([...prev.keys(), ...next.keys()])) {
    const a = signature(prev.get(id)), b = signature(next.get(id));
    if (a === b) continue;
    const pair = JSON.stringify([doc.id, doc.createdAt, visitor?.kind, visitor?.id, id, ...[a, b].sort()]);
    keys.push(createHash("sha256").update(pair).digest("base64url"));
  }
  return keys;
}

// 与变更同一次原子落盘，服务端重启不丢失校验依据。保留最近 200 项，只保存摘要。
export function rememberCommentChanges(before, after, visitor, ops) {
  if (!ops.some((op) => destructive.has(op.type) && (op.type !== "clear" || ["comments", "all"].includes(op.what)))) return;
  const keys = changes(before, visitor, before.sheets, after.sheets);
  if (!keys.length) return;
  const pairs = new Set(before._commentUndo);
  for (const key of keys) {
    pairs.delete(key);
    pairs.add(key);
  }
  after._commentUndo = [...pairs].slice(-200);
}

export function verifyCommentRestore(doc, visitor, op) {
  if (op.type !== "restoreSheet" && op.type !== "restoreWorkbook") return;
  const one = op.type === "restoreSheet";
  if (one ? !op.data?.id : !Array.isArray(op.sheets) || op.sheets.some((s) => !s?.id)) {
    throw Object.assign(new Error("无法核对工作表标识"), { status: 400, code: "bad_request" });
  }
  const before = one ? doc.sheets.filter((s) => s.id === op.data.id) : doc.sheets;
  const after = one ? [op.data] : op.sheets;
  const seenSheets = new Set();
  for (const sheet of after) {
    const invalid = () => Object.assign(new Error("待还原的评论位置无效"), { status: 400, code: "bad_request" });
    if (typeof sheet.id !== "string" || seenSheets.has(sheet.id)) throw invalid();
    seenSheets.add(sheet.id);
    if (sheet.comments == null) continue;
    if (typeof sheet.comments !== "object" || Array.isArray(sheet.comments)) throw invalid();
    const seen = new Set();
    const original = before.find((s) => s.id === sheet.id);
    for (const [ref, thread] of Object.entries(sheet.comments)) {
      if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(ref) || !thread?.id || seen.has(thread.id)) throw invalid();
      const { col, row } = parseRef(ref);
      if (col >= Math.max(MAX_COLS, original?.cols ?? 0) || row >= Math.max(MAX_ROWS, original?.rows ?? 0)) throw invalid();
      seen.add(thread.id);
    }
  }
  if (changes(doc, visitor, before, after).some((key) => !doc._commentUndo?.includes(key))) {
    throw Object.assign(new Error("无法核对待还原的评论，请从历史记录还原"), { status: 403, code: "comment_history" });
  }
}
