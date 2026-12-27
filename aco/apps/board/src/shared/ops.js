import { detach, editRelation, findDeep, insertTopic, isMindNode, isMindRoot, moveTopic, patchTopic } from "@t3tools/pac-mindmap/edits";
import { pruneRelations, validRelations } from "@t3tools/pac-mindmap/relations";
import { editableTopics, withinBudget } from "@t3tools/pac-mindmap/tree";
import { mergeMind } from "@t3tools/pac-mindmap/merge";
import { id } from "./elements.js";

// board.apply ops over the top-level `children` array — atomic:
// validate every op first, then mutate. Throws {status:400} on bad input.

function fail(message) {
  throw Object.assign(new Error(message), { status: 400, code: "bad_request" });
}

const deepCopy = (v) => JSON.parse(JSON.stringify(v));

function findEl(children, elId) {
  return children.find((e) => e && e.id === elId);
}

/** apply a shallow patch to an element; `patch` merges into the element. */
function applyPatch(el, patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v && typeof v === "object" && !Array.isArray(v) && el[k] && typeof el[k] === "object" && !Array.isArray(el[k])) {
      el[k] = { ...el[k], ...v };
    } else {
      el[k] = v;
    }
  }
}

export function applyOps(currentChildren, ops) {
  if (!Array.isArray(ops) || ops.length === 0) fail("ops 不能为空");
  const children = deepCopy(currentChildren ?? []);
  const results = [];
  const edited = new Set();
  for (const op of ops) {
    switch (op?.op) {
      case "add": {
        const el = op.element;
        if (!el || typeof el !== "object" || !el.id || !el.type) fail("add 需要 element（带 id 和 type）");
        if (findEl(children, el.id)) fail(`元素已存在：${el.id}`);
        children.push(el);
        results.push({ op: "add", id: el.id });
        break;
      }
      case "update": {
        const found = findDeep(children, op.id);
        if (!found) fail(`没有这个元素：${op.id}`);
        const patch = { ...op.patch };
        if (isMindNode(found.el)) {
          patchTopic(found.el, patch);
          edited.add(found.root);
        } else if (patch.text !== undefined) {
          found.el.text = { ...(found.el.text ?? { type: "paragraph" }), children: [{ text: String(patch.text) }] };
          delete patch.text;
        }
        applyPatch(found.el, patch);
        results.push({ op: "update", id: op.id });
        break;
      }
      case "addChild": {
        const found = findDeep(children, op.parentId);
        if (!found) fail(`没有这个父节点：${op.parentId}`);
        if (!isMindNode(found.el)) fail(`父节点不是思维导图节点：${op.parentId}`);
        const child = insertTopic(found.el, op, id);
        edited.add(found.root);
        results.push({ op: "addChild", id: child.id, parentId: op.parentId });
        break;
      }
      case "moveTopic": {
        edited.add(moveTopic(children, op));
        results.push({ op: "moveTopic", id: op.id, parentId: op.parentId });
        break;
      }
      case "relate":
      case "unrelate": {
        edited.add(editRelation(children, op));
        results.push({ op: op.op, id: op.id, targetId: op.targetId });
        break;
      }
      case "delete": {
        const found = findDeep(children, op.id);
        if (!found) fail(`没有这个元素：${op.id}`);
        if (found.parent && isMindRoot(found.root)) edited.add(found.root);
        detach(found);
        // also drop arrows bound to it (top-level elements only)
        for (let i = children.length - 1; i >= 0; i--) {
          const e = children[i];
          if (e?.type === "arrow-line" && (e.source?.boundId === op.id || e.target?.boundId === op.id)) {
            children.splice(i, 1);
          }
        }
        results.push({ op: "delete", id: op.id });
        break;
      }
      case "move": {
        const el = findEl(children, op.id);
        if (!el) fail(`没有这个元素：${op.id}`);
        const dx = Number(op.dx ?? 0), dy = Number(op.dy ?? 0);
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) fail("move 需要数值 dx/dy");
        if (Array.isArray(el.points)) {
          el.points = el.points.map((p) => (Array.isArray(p) ? [p[0] + dx, p[1] + dy] : p));
        }
        results.push({ op: "move", id: op.id });
        break;
      }
      default:
        fail(`不支持的操作：${op?.op}`);
    }
  }
  for (const root of edited) if (!withinBudget(root)) fail("导图过大，请减少主题数量、层级或图片");
  return { children: children.map((item) => edited.has(item) ? pruneRelations(item) : item), results };
}

// ------------------------------------------------------------------ merge

/**
 * 3-way merge by element id and, within each mind map, by topic id and note field.
 * base = last synced children, mine = local, theirs = server.
 * An element "changed" if JSON differs from base. When the same element
 * changed on both sides, LOCAL wins. The mind editor can opt into preserving
 * previously committed titles and descriptions with local draft recovery.
 * @param {import("@t3tools/pac-mindmap/merge").RecoveredText[]} [drafts]
 */
export function mergeElements(base, mine, theirs, drafts) {
  const key = (e) => e?.id;
  const bMap = new Map((base ?? []).map((e) => [key(e), e]));
  const tMap = new Map((theirs ?? []).map((e) => [key(e), e]));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const merged = [];
  const seen = new Set();
  // keep mine's order, then append server-only elements
  for (const m of mine ?? []) {
    const k = key(m);
    seen.add(k);
    const b = bMap.get(k), t = tMap.get(k);
    const mineChanged = !b || !same(m, b);
    const theirsChanged = !b || !same(t, b);
    if (!b) { merged.push(m); continue; }             // added locally
    if (t === undefined) {                            // deleted on server
      if (mineChanged) merged.push(m);                // local edits win
      continue;
    }
    if (theirsChanged && !mineChanged) merged.push(t);// take server version
    else if (mineChanged && theirsChanged && isMindRoot(b) && isMindRoot(m) && isMindRoot(t)) {
      // Native Drawnix handles custom and rich Plait titles itself. Its UI
      // cannot offer the private draft recovery used by the note editor.
      const recover = drafts && editableTopics(b) && editableTopics(m) && editableTopics(t);
      merged.push(mergeMind(b, m, t, [], recover ? { drafts, losingSide: "local" } : undefined));
    } else merged.push(m);
  }
  for (const t of theirs ?? []) {
    const k = key(t);
    if (seen.has(k)) continue;
    if (!bMap.has(k)) merged.push(t); // server additions only, preserve local deletions
  }
  return merged;
}

// ------------------------------------------------------------- read summary

function textOf(el) {
  const p = el?.text ?? el?.data?.topic;
  if (!p) return "";
  return (p.children ?? []).map((c) => c.text ?? "").join("");
}

function bboxOf(el) {
  if (el.points?.length >= 2) {
    const [a, b] = el.points;
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])].map((n) => Math.round(n));
  }
  if (el.points?.length === 1) return [...el.points[0].map(Math.round), el.width ?? 0, el.height ?? 0];
  return [0, 0, 0, 0];
}

function mindOutline(el, relations, included, depth = 0, lines = []) {
  included.add(el.id);
  if (el.pacRelations && validRelations(el.pacRelations, el.id)) {
    for (const edge of el.pacRelations) relations.push({ from: el.id, ...edge });
  }
  const note = el.pacNote ?? {};
  const pad = "  ".repeat(depth);
  const state = [el.isCollapsed && "折叠", note.picture && "有图片", note.link].filter(Boolean).join(" · ");
  lines.push(`${pad}- ${note.done ? "[x] " : ""}${note.icon ? note.icon + " " : ""}${textOf(el) || "（空）"} (id: ${el.id})${state ? " " + state : ""}`);
  if (note.description) lines.push(...String(note.description).split("\n").map((s) => pad + "  > " + s));
  for (const c of el.children ?? []) mindOutline(c, relations, included, depth + 1, lines);
  return lines;
}

export function summarizeElement(el) {
  const base = { id: el.id, type: el.type, shape: el.shape, bbox: bboxOf(el) };
  const text = textOf(el);
  if (text) base.text = text;
  if (el.type === "arrow-line") {
    base.source = { boundId: el.source?.boundId, connection: el.source?.connection, marker: el.source?.marker };
    base.target = { boundId: el.target?.boundId, connection: el.target?.connection, marker: el.target?.marker };
    if (el.texts?.length) base.texts = el.texts.map((t) => (t.text?.children ?? []).map((c) => c.text ?? "").join(""));
  }
  if (el.type === "mind" || el.type === "mindmap") {
    base.layout = el.layout;
    base.theme = el.pacTheme;
    const relations = [], included = new Set();
    base.outline = mindOutline(el, relations, included).join("\n");
    const links = relations.filter((r) => included.has(r.to));
    if (links.length) base.relations = links;
    delete base.text;
  }
  if (el.type === "image") base.url = el.url;
  return base;
}

export function summarizeBoard(doc) {
  return {
    boardId: doc.id,
    title: doc.title,
    version: doc.version,
    updatedAt: doc.updatedAt,
    updatedBy: doc.updatedBy,
    elementCount: (doc.children ?? []).length,
    elements: (doc.children ?? []).map(summarizeElement),
  };
}
