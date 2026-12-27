import { isCreator } from "./permissions.js";
import { mentionSpans, validTargets } from "./commentMentions.js";

const invalid = (message) => Object.assign(new Error(message), { status: 400, code: "invalid_comment" });
const denied = () => Object.assign(new Error("只能编辑自己的评论，删除他人的评论需要表格创建者权限"), { status: 403, code: "forbidden" });
const stale = () => invalid("评论已被修改、移动或删除，请查看最新内容");
const validId = (id) => typeof id === "string" && /^[a-z0-9_-]{1,128}$/i.test(id);

export const REACTIONS = ["👍", "❤️", "👏", "🎉", "✅", "👀", "🙏", "😂"];
export const COMMENT_IMAGES = 9;
export const commentImageType = (type) => /^image\/(png|jpe?g|webp|gif|bmp)$/i.test(type);
export function validImages(images) {
  return Array.isArray(images) && images.length <= COMMENT_IMAGES &&
    images.every((f) => typeof f?.id === "string" && /^f[a-z0-9]{1,64}$/.test(f.id) &&
      Object.keys(f).every((k) => ["id", "name", "size", "type"].includes(k)) &&
      typeof f.name === "string" && f.name.length <= 200 && typeof f.type === "string" && commentImageType(f.type) &&
      Number.isSafeInteger(f.size) && f.size > 0 && f.size <= 20 * 1024 * 1024);
}

export function reacted(reaction, visitor) {
  return reaction.by.kind === (visitor?.kind ?? "local") && reaction.by.id === (visitor?.id ?? "");
}

export function mentionsIn(text, targets) {
  return [...new Set(mentionSpans(String(text ?? ""), targets).map((m) => m.label))];
}

// 网关同名账号不能互相修改。没有账号的本机模式只认无归属表格中的本地留言。
export function ownsComment(doc, visitor, item) {
  if (!item.by?.id) return !visitor && !doc.createdBy;
  return item.by.kind === visitor?.kind && item.by.id === visitor?.id;
}

export function mayDeleteThread(doc, visitor, thread) {
  return isCreator(doc, visitor) || thread.items.every((it) => ownsComment(doc, visitor, it));
}

function writeText(item, text, images = item.images ?? [], targets = []) {
  if (!validImages(images)) throw invalid("评论图片无效");
  if (typeof text !== "string" || (!text.trim() && !images.length)) throw invalid("评论不能为空");
  if (!validTargets(text, targets)) throw invalid("提及的账号或位置与正文不一致");
  const leading = text.length - text.trimStart().length;
  if (targets.length) item.targets = targets.map((t) => ({ ...t, start: t.start - leading }));
  else delete item.targets;
  if (images.length) item.images = images.map(({ id, name, size, type }) => ({ id, name, size, type }));
  else delete item.images;
  item.text = text.trim();
  const names = mentionsIn(item.text, item.targets);
  if (names.length) item.mentions = names;
  else delete item.mentions;
}

function checkThreadId(sheet, ref, id) {
  if (!validId(id) || Object.keys(sheet.comments).some((r) => r !== ref && sheet.comments[r].id === id)) {
    throw invalid("评论标识无效或重复");
  }
}

// 撤销只恢复该处讨论。对其他作者的回复只允许原样保留，不接受伪造的署名或改写内容。
function restore(doc, visitor, sheet, ref, next) {
  const before = sheet.comments[ref];
  if (next === null) {
    if (before && !mayDeleteThread(doc, visitor, before)) throw denied();
    delete sheet.comments[ref];
    return;
  }
  if (!Array.isArray(next?.items) || !next.items.length) throw invalid("无法还原评论");
  if ((before && before.id !== next.id) || (next.resolved != null && typeof next.resolved !== "boolean") ||
      Object.keys(next).some((key) => !["id", "items", "resolved"].includes(key))) throw invalid("评论内容无效");
  checkThreadId(sheet, ref, next.id);
  const prior = new Map((before?.items ?? []).map((it) => [it.id, it]));
  const seen = new Set();
  for (const it of next.items) {
    if (!validId(it?.id) || seen.has(it.id) || typeof it.author !== "string" ||
        typeof it.at !== "string" || typeof it.text !== "string") throw invalid("评论内容无效");
    seen.add(it.id);
    const old = prior.get(it.id);
    if (old && JSON.stringify(old) === JSON.stringify(it)) continue;
    if (Object.keys(it).some((k) => !["id", "text", "author", "by", "at", "editedAt", "mentions", "targets", "images", "reactions"].includes(k)) ||
        (it.by !== undefined && (typeof it.by?.id !== "string" || typeof it.by?.kind !== "string" ||
          Object.keys(it.by).some((k) => k !== "id" && k !== "kind")))) throw invalid("评论内容无效");
    if (JSON.stringify(it.reactions) !== JSON.stringify(old?.reactions)) throw denied();
    if (it.images !== undefined && !validImages(it.images)) throw invalid("评论图片无效");
    if ((it.targets !== undefined && !validTargets(it.text, it.targets)) ||
        (it.mentions !== undefined && (!Array.isArray(it.mentions) || JSON.stringify(it.mentions) !== JSON.stringify(mentionsIn(it.text, it.targets))))) {
      throw invalid("评论中的提及与正文不一致");
    }
    if (it.editedAt != null && typeof it.editedAt !== "string") throw invalid("评论时间无效");
    if (!ownsComment(doc, visitor, it) || (old && !ownsComment(doc, visitor, old)) ||
        ((visitor?.label ?? "我") !== it.author && old?.author !== it.author)) throw denied();
  }
  if (before?.items.some((it) => !seen.has(it.id) && !ownsComment(doc, visitor, it) && !isCreator(doc, visitor))) throw denied();
  sheet.comments[ref] = structuredClone(next);
}

export function applyComment(doc, sheet, ref, op, ctx, uid) {
  const thread = sheet.comments[ref];
  if (op.threadId && thread?.id !== op.threadId) throw stale();
  const visitor = ctx.visitor;
  const at = op.at ?? ctx.now ?? new Date().toISOString();
  if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) throw invalid("评论时间无效");
  if (op.action === "restore") return restore(doc, visitor, sheet, ref, op.thread);
  if (op.action === "add" || op.action === "reply") {
    if (op.action === "reply" && (!thread || thread.resolved)) throw stale();
    const id = op.itemId ?? uid("m");
    if (!validId(id) || thread?.items.some((it) => it.id === id)) throw invalid("留言标识无效或重复");
    const item = { id, author: visitor?.label ?? "我", at };
    if (visitor?.id) item.by = { kind: visitor.kind, id: visitor.id };
    writeText(item, op.text ?? "", op.images, op.targets);
    if (thread) {
      thread.items.push(item);
      delete thread.resolved;
    } else {
      const id = op.id ?? uid("t");
      checkThreadId(sheet, ref, id);
      sheet.comments[ref] = { id, items: [item] };
    }
    return;
  }
  if (!thread) throw stale();
  if (op.action === "resolve") {
    if (op.resolved === false) delete thread.resolved;
    else thread.resolved = true;
    return;
  }
  if (op.action === "delete") {
    if (!mayDeleteThread(doc, visitor, thread)) throw denied();
    delete sheet.comments[ref];
    return;
  }
  const item = thread.items.find((it) => it.id === op.itemId);
  if (!item || (op.expectedText !== undefined && item.text !== op.expectedText)) throw stale();
  if (op.expectedEditedAt !== undefined && op.expectedEditedAt !== (item.editedAt ?? null)) throw stale();
  if (op.action === "react") {
    if (!REACTIONS.includes(op.emoji) || typeof op.active !== "boolean") throw invalid("表情回应无效");
    const list = item.reactions ?? [];
    const match = (r) => r.emoji === op.emoji && reacted(r, visitor);
    if (op.active === list.some(match)) return;
    if (op.active) {
      const by = { kind: visitor?.kind ?? "local", id: visitor?.id ?? "", label: visitor?.label ?? "我" };
      item.reactions = [...list, { emoji: op.emoji, by }];
    } else {
      item.reactions = list.filter((r) => !match(r));
      if (!item.reactions.length) delete item.reactions;
    }
    return;
  }
  const own = ownsComment(doc, visitor, item);
  if (op.action === "edit") {
    if (!own) throw denied();
    writeText(item, op.text ?? "", op.images, op.targets);
    item.editedAt = at;
  } else if (op.action === "deleteItem") {
    if (!own && !isCreator(doc, visitor)) throw denied();
    thread.items = thread.items.filter((it) => it !== item);
    if (!thread.items.length) delete sheet.comments[ref];
  } else throw invalid("评论操作不对");
}
