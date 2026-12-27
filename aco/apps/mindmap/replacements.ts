import { ui } from "./i18n.js";
import { annotate, change, label, limits, rename, searchPattern, type SearchScope, type Topic } from "./model.ts";
import { same } from "./merge.js";

export type Find = { query: string; sensitive: boolean; scope: SearchScope; replace: boolean };
type Edit = { item: Topic; title?: string; description?: string };
export type Replacements = { branch: string; edits: Map<string, Edit>; count: number; skipped: number; hideDone: boolean; branchDone: boolean };

// Produce a bounded, literal preview. Replacement strings such as "$&" must
// be inserted as typed. Don't build a huge expanded string and truncate it.
export function replacements(branch: string, items: Topic[], find: Find, replacement: string, hideDone: boolean, branchDone = false) {
  const pattern = searchPattern(find.query, find.sensitive);
  const edits = new Map<string, Edit>();
  const plan: Replacements = { branch, edits, count: 0, skipped: 0, hideDone, branchDone };
  if (!pattern) return plan;
  let budget = limits.file;
  function replace(value: string, max: number, mentions?: Uint8Array) {
    let next = "", last = 0;
    for (const match of value.matchAll(pattern!)) {
      const index = match.index;
      if (match[0] === replacement) continue;
      if (mentions?.subarray(index, index + match[0].length).includes(1)) {
        plan.skipped++;
        continue;
      }
      next += value.slice(last, index) + replacement;
      if (next.length > max) throw new Error(ui("替换后内容过长，请缩短替换文字"));
      last = index + match[0].length;
      plan.count++;
    }
    if (!last) return;
    next += value.slice(last);
    if (next.length > max) throw new Error(ui("替换后内容过长，请缩短替换文字"));
    budget -= next.length;
    if (budget < 0) throw new Error(ui("替换后导图过大，请分批替换"));
    return next;
  }
  for (const item of items) {
    const text = label(item);
    const refs = item.pacNote?.references;
    let mentions: Uint8Array | undefined;
    if (find.scope !== "description" && refs?.length) {
      mentions = new Uint8Array(text.length);
      for (const ref of refs) {
        const token = "@" + ref.label;
        for (let start = text.indexOf(token); start !== -1; start = text.indexOf(token, start + token.length)) {
          mentions.fill(1, start, start + token.length);
        }
      }
    }
    const title = find.scope === "description" ? undefined : replace(text, limits.title, mentions);
    const description = find.scope === "title" ? undefined : replace(item.pacNote?.description ?? "", limits.description);
    if (title != null && !title.trim()) throw new Error(ui("主题标题不能为空，请修改替换文字"));
    if (title != null || description != null) edits.set(item.id, { item, title, description });
  }
  return plan;
}

// Apply exactly what was previewed, in one undo step. Keep concurrent edits
// to other fields and reject a changed target, deletion or move out of scope.
export function applyReplacements(root: Topic, plan: Replacements) {
  let applied = 0;
  const stale = () => new Error(ui("预览中的主题已变动，请重新查找后再替换"));
  function visit(node: Topic): Topic {
    if (plan.hideDone && node.id !== plan.branch && node.pacNote?.done) return node;
    const edit = plan.edits.get(node.id);
    let result = node;
    if (edit) {
      applied++;
      const { item, title, description } = edit;
      if (title != null) {
        if (label(node) !== label(item) || !same(node.pacNote?.references, item.pacNote?.references)) throw stale();
        result = rename(result, title);
      }
      if (description != null) {
        if (node.pacNote?.description !== item.pacNote?.description) throw stale();
        result = annotate(result, { description });
      }
    }
    if (!node.children.length) return result;
    const children = node.children.map(visit);
    return children.every((n, i) => n === node.children[i]) ? result : { ...result, children };
  }
  const next = change(root, plan.branch, (branch) => {
    if (plan.hideDone && !!branch.pacNote?.done !== plan.branchDone) throw stale();
    return visit(branch);
  });
  if (applied !== plan.edits.size) throw stale();
  return next;
}
