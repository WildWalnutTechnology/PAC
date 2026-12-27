// 只为已提交的新留言、新提及和新增表情生成通知。按账号去重，撤销、历史还原和操作重放不重复通知。
const key = (v) => v?.id ? JSON.stringify([v.kind, v.id]) : null;

export function noteComment(changes, sheet, items, op, cell) {
  if (!["add", "reply", "edit", "react"].includes(op.action)) return;
  const id = op.itemId ?? items.at(-1)?.id;
  const thread = sheet.comments[cell].id;
  const emoji = op.action === "react" ? op.emoji : "";
  const change = JSON.stringify([sheet.id, thread, id, emoji]);
  changes.set(change, { sheet: sheet.id, cell, thread, id, emoji, action: changes.get(change)?.action ?? op.action });
}

export function publishCommentNotices(before, doc, actor, changes, listeners) {
  if (!changes.size || !listeners.size) return;
  const inbox = new Map();
  const sender = key(actor);
  for (const { id, res, visitor } of listeners) {
    const to = key(visitor);
    if (id !== doc.id || res.destroyed || res.writableEnded || !to || to === sender) continue;
    if (!inbox.has(to)) inbox.set(to, []);
    inbox.get(to).push({ res, visitor });
  }
  if (!inbox.size) return;
  const byId = (sheet, c) => {
    if (sheet?.comments[c.cell]?.id === c.thread) return [c.cell, sheet.comments[c.cell]];
    return Object.entries(sheet?.comments ?? {}).find(([, th]) => th.id === c.thread) ?? [];
  };
  const sent = new Map();
  for (const c of changes.values()) {
    const sheet = doc.sheets.find((s) => s.id === c.sheet);
    const [cell, thread] = byId(sheet, c);
    const item = thread?.items.find((it) => it.id === c.id);
    if (!item) continue;
    const [, prior] = byId(before.sheets.find((s) => s.id === c.sheet), c);
    const prev = prior?.items.find((it) => it.id === c.id);
    const recipients = new Map();
    const add = (by, kind, label) => {
      const to = key(by);
      if (inbox.has(to)) recipients.set(to, { kind, label });
    };
    if (c.emoji) {
      const match = (r) => r.emoji === c.emoji && key(r.by) === sender;
      if (prev?.reactions?.some(match) || !item.reactions?.some(match)) continue;
      add(item.by, "reaction");
    } else {
      if (key(item.by) !== sender) continue;
      if (!prev && c.action !== "edit") {
        add(doc.createdBy, "comment");
        for (const old of prior?.items ?? []) add(old.by, "reply");
      }
      for (const target of item.targets ?? []) {
        if (!prev?.targets?.some((t) => key(t) === key(target))) add(target, "mention", target.label);
      }
    }
    for (const [to, { kind, label }] of recipients) {
      for (const { res, visitor } of inbox.get(to)) {
        // 文本里的姓名或 Agent 别名不能用来推测身份。显式选中的账号应与当前会话相符。
        if (label && label !== visitor.label) continue;
        const payload = { sheet: c.sheet, cell, threadId: c.thread, itemId: item.id, kind,
          actor: actor?.label ?? "访客", emoji: c.emoji, version: doc.version };
        // 一个批次只提示最后一次相关变动，优先保留直接提及。
        if (kind === "mention" || sent.get(res)?.kind !== "mention") sent.set(res, payload);
      }
    }
  }
  for (const [res, data] of sent) {
    try {
      res.write("event: commentNotice\ndata: " + JSON.stringify(data) + "\n\n");
    } catch {
      // 浏览器可能在事务提交后立即关闭连接，不影响写入回执。
    }
  }
}
