import { cleanNote, limits } from "./attributes.js";
import { badInput as fail, buildNode, countRight, dimensions, layouts, patchNote, themes, withinBudget } from "./tree.js";
import { pruneRelations, validRelations } from "./relations.js";

export const isMindRoot = (el) => el && (el.type === "mind" || el.type === "mindmap");
export const isMindNode = (el) => isMindRoot(el) || el?.type === "mind_child";

/** Depth-first search inside mind trees; returns {el, parentArr, index}. */
export function findDeep(children, elId) {
  const top = children.find((e) => e && e.id === elId);
  if (top) return { el: top, parentArr: children, index: children.indexOf(top), root: top };
  for (const root of children) {
    if (!isMindRoot(root)) continue;
    const stack = [root];
    while (stack.length) {
      const parent = stack.pop();
      const kids = parent.children ?? [];
      const idx = kids.findIndex((c) => c && c.id === elId);
      if (idx >= 0) return { el: kids[idx], parentArr: kids, index: idx, parent, root };
      stack.push(...kids.filter(Boolean));
    }
  }
  return null;
}

export function checkMindQuery(query, document = false) {
  const validId = (key) => typeof key === "string" && key.length > 0 && key.length <= 256;
  if (!query || typeof query !== "object" || Array.isArray(query) ||
      Object.keys(query).some((key) => key !== "topicId" && key !== "depth" && !(document && key === "blockId")) ||
      (query.blockId !== undefined && !validId(query.blockId)) ||
      (query.topicId !== undefined && (!validId(query.topicId) || (document && !query.blockId))) ||
      (query.depth !== undefined && (!Number.isInteger(query.depth) || query.depth < 0 || query.depth > limits.depth))) {
    fail(document ? "读取分支需提供 blockId 和 topicId，depth 可选 0 至 80" : "请检查 topicId 和 depth（0 至 80）");
  }
}

export function topicText(node) {
  return (node.data?.topic?.children ?? []).map((c) => c?.text ?? "").join("");
}

// A tool reading a single branch should not receive the board payload, image
// bytes, unrelated branches or descendants beyond the requested depth.
export function outlineSummary(root, { topicId, depth = Infinity } = {}) {
  const start = topicId ? findDeep([root], topicId)?.el : root;
  if (!start) return null;
  const included = new Set();
  const relations = [];
  function visit(node, level) {
    included.add(node.id);
    if (node.pacRelations && validRelations(node.pacRelations, node.id)) {
      for (const edge of node.pacRelations) relations.push({ from: node.id, ...edge });
    }
    const note = cleanNote(node.pacNote);
    const kids = node.children ?? [];
    const truncated = level >= depth && kids.length > 0;
    return {
      id: node.id, text: topicText(node), ...(node.isCollapsed ? { folded: true } : {}),
      ...(note ? { note: { ...note, ...(note.picture ? { picture: { width: note.picture.width, height: note.picture.height } } : {}) } } : {}),
      ...(truncated ? { childCount: kids.length } : {}),
      children: truncated ? [] : kids.map((child) => visit(child, level + 1)),
    };
  }
  const outline = visit(start, 0);
  const visible = relations.filter(({ to }) => included.has(to));
  return {
    rootId: root.id, layout: root.layout, view: root.pacView ?? "map",
    theme: root.pacTheme, shape: root.pacShape, line: root.branchShape, outline,
    ...(visible.length && { relations: visible }),
  };
}

// Work on the caller's cloned transaction, never directly on a live drawing.
export function editRelation(children, op) {
  const source = findDeep(children, op.id);
  const target = findDeep(children, op.targetId);
  if (!source || !target || !isMindNode(source.el) || !isMindNode(target.el) ||
      source.root !== target.root || source.el === target.el) fail("关联线需要同一张导图中的两个不同主题");
  const edges = source.el.pacRelations ?? [];
  if (!validRelations(edges, source.el.id)) fail("无效的关联线");
  const index = edges.findIndex((edge) => edge.to === target.el.id);
  if (op.op === "unrelate") {
    if (index < 0) fail("找不到这条关联线");
    edges.splice(index, 1);
  } else {
    const edge = { ...edges[index], to: target.el.id };
    for (const field of ["color", "label", "line", "arrow"]) {
      if (op[field] === null || (field === "label" && op[field] === "")) delete edge[field];
      else if (op[field] !== undefined) edge[field] = op[field];
    }
    if (!validRelations([edge], source.el.id)) fail("无效的关联线样式或说明");
    if (index < 0) edges.push(edge);
    else edges[index] = edge;
  }
  if (edges.length) source.el.pacRelations = edges;
  else delete source.el.pacRelations;
  return source.root;
}

export function patchTopic(node, patch) {
  if ("pacRelations" in patch) fail("请使用 relate 或 unrelate 修改关联线");
  if (patch.text !== undefined) {
    const title = String(patch.text);
    if (title.length > limits.title) fail("主题文字过长");
    if (node.pacNote?.references) {
      const kept = node.pacNote.references.filter((ref) => title.includes("@" + ref.label));
      if (kept.length) node.pacNote.references = kept;
      else {
        delete node.pacNote.references;
        if (!Object.keys(node.pacNote).length) delete node.pacNote;
      }
    }
    const topic = node.data?.topic;
    const leaf = topic?.children?.length === 1 ? topic.children[0] : {};
    node.data = { ...node.data, topic: { ...topic, children: [{ ...leaf, text: title }], type: "paragraph" } };
    if (!node.manualWidth) Object.assign(node, dimensions(title, isMindRoot(node)), { pacAutosize: true });
    delete patch.text;
  }
  const note = patch.note === undefined ? patch.pacNote : patch.note;
  if (note !== undefined) {
    const updated = patchNote(node.pacNote, note);
    if (updated) node.pacNote = updated;
    else delete node.pacNote;
    delete patch.note;
    delete patch.pacNote;
  }
  if ("folded" in patch) {
    patch.isCollapsed = patch.folded;
    delete patch.folded;
  }
  if ("isCollapsed" in patch && typeof patch.isCollapsed !== "boolean") fail("folded 需要布尔值");
  if (patch.layout !== undefined && (!isMindRoot(node) || !Object.hasOwn(layouts, patch.layout))) fail("无效的导图布局");
  if (patch.pacTheme !== undefined && (!isMindRoot(node) || !Object.hasOwn(themes, patch.pacTheme))) fail("无效的导图配色");
  if (patch.pacView !== undefined && (!isMindRoot(node) || !["map", "outline"].includes(patch.pacView))) fail("导图视图无效");
  if (patch.pacShape !== undefined && (!isMindRoot(node) || !["line", "round", "pill"].includes(patch.pacShape))) fail("主题形状无效");
  if (patch.branchShape !== undefined && (!isMindRoot(node) || !["polyline", "bight"].includes(patch.branchShape))) fail("连线样式无效");
  if (patch.pacColor !== undefined && (!Number.isSafeInteger(patch.pacColor) || patch.pacColor < 0)) fail("分支颜色无效");
  if (patch.layout === "standard" && node.layout !== "standard" && patch.rightNodeCount === undefined) {
    patch.rightNodeCount = Math.ceil(node.children.length / 2);
  }
}

export function detach({ parent, parentArr, index }) {
  if (isMindRoot(parent)) {
    const right = countRight(parent);
    parent.rightNodeCount = right - Number(index < right);
  }
  return parentArr.splice(index, 1)[0];
}

export function attach(parent, node, index) {
  const kids = (parent.children ??= []);
  const right = countRight(parent);
  const standard = isMindRoot(parent) && parent.layout === "standard";
  const autoRight = standard && right <= kids.length - right;
  const at = Number.isInteger(index) ? Math.max(0, Math.min(index, kids.length)) : autoRight ? right : kids.length;
  if (isMindRoot(parent)) {
    const addRight = Number.isInteger(index) ? at < right || (at === right && right === kids.length) : autoRight;
    parent.rightNodeCount = standard ? right + Number(addRight) : kids.length + 1;
  }
  kids.splice(at, 0, node);
  if (parent.isCollapsed) parent.isCollapsed = false;
}


export function moveTopic(children, op) {
  const from = findDeep(children, op.id), to = findDeep(children, op.parentId);
  if (!from?.parent || !to || from.root !== to.root || !isMindNode(to.el)) fail("需要同一张导图中的子主题和目标父主题");
  if (from.el === to.el || findDeep([{ ...from.el, type: "mindmap" }], op.parentId)) fail("不能移动到自己或后代下");
  attach(to.el, detach(from), op.index);
  return from.root;
}

export function insertTopic(parent, op, id) {
  const child = buildNode({
    ...op.outline, text: op.text ?? op.outline?.text ?? "", note: op.note ?? op.outline?.note,
  }, { childrenOnly: true, id });
  attach(parent, child, op.index);
  return child;
}

// In a document, only edit supported topic properties. The containing block and unrelated Plait data stay intact.
export function editMindmap(source, ops) {
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > 500) fail("需要 1 至 500 个主题操作");
  const root = structuredClone(source);
  const results = [];
  for (const op of ops) {
    if (op?.op === "moveTopic") moveTopic([root], op);
    else if (op?.op === "relate" || op?.op === "unrelate") editRelation([root], op);
    else {
      const target = findDeep([root], op?.op === "addChild" ? op.parentId : op?.id);
      if (!target || !isMindNode(target.el)) fail("没有找到对应的主题");
      if (op.op === "addChild") {
        const added = insertTopic(target.el, op);
        results.push({ op: op.op, id: added.id });
        continue;
      }
      if (op.op === "delete" && target.parent) detach(target);
      else if (op.op === "update") {
        const patch = { ...op.patch };
        const allowed = ["text", "note", "folded", "layout", "pacTheme", "pacShape", "pacColor", "pacView", "branchShape"];
        if (Object.keys(patch).some((k) => !allowed.includes(k))) fail("不支持的主题字段");
        patchTopic(target.el, patch);
        Object.assign(target.el, patch);
      } else fail("请使用 update、addChild、moveTopic、relate、unrelate 或 delete，不能删除中心主题");
    }
    results.push({ op: op.op, id: op.id });
  }
  if (!withinBudget(root)) fail("导图过大，请减少层级或图片后重试");
  return { root: pruneRelations(root), results };
}
